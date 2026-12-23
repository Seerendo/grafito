import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { signToken } from "@/server/file-links";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { VaultError } from "@/server/vault";
import { planExport, planShared } from "@/server/export";

/**
 * Short-lived signed ZIP export link limited to document types the caller's role may export;
 * see the portfolio download route.
 */

const TTL_SECONDS = 5 * 60;

export type ZipTicket = {
  kind: "zip";
  ownerId: string;
  portfolioId: string;
  notes: boolean;
  files: boolean;
};

export const portfolioZipLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ portfolioId: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const allow = {
      notes: allows(profile, PERMISSION.notesExport),
      files: allows(profile, PERMISSION.filesDownload),
    };
    if (!allow.notes && !allow.files)
      return { ok: false as const, error: "Tu rol no puede descargar." };
    try {
      const plan = await planExport(sql, context.userId, data.portfolioId, allow);
      if (plan.entries.length === 0)
        return { ok: false as const, error: "No hay nada que descargar." };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
    const ticket: ZipTicket = {
      kind: "zip",
      ownerId: context.userId,
      portfolioId: data.portfolioId,
      ...allow,
    };
    const { token } = signToken(ticket, TTL_SECONDS);
    return {
      ok: true as const,
      url: `/api/portfolios/${encodeURIComponent(data.portfolioId)}/download?t=${token}`,
    };
  });

export type SharedZipTicket = { kind: "shared-zip"; userId: string; shareId: string };

const ids = z.array(z.string().min(1).max(80)).max(5000);
export const sharedItems = z.object({ portfolios: ids, documents: ids });

/**
 * Where to ask for what was chosen of a share or a workspace. The link says who asks, not what
 * they may take: that is looked at again when it is used.
 */
export const sharedZipLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ shareId: z.string().min(1).max(80), items: sharedItems }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const allow = {
      notes: allows(profile, PERMISSION.notesExport),
      files: allows(profile, PERMISSION.filesDownload),
    };
    if (!allow.notes && !allow.files)
      return { ok: false as const, error: "Tu rol no puede descargar." };
    try {
      const plan = await planShared(sql, context.userId, data.shareId, data.items, allow);
      if (plan.entries.length === 0)
        return { ok: false as const, error: "No hay nada que puedas descargar." };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
    const ticket: SharedZipTicket = {
      kind: "shared-zip",
      userId: context.userId,
      shareId: data.shareId,
    };
    return {
      ok: true as const,
      url: `/api/shared/${encodeURIComponent(data.shareId)}/download`,
      ticket: signToken(ticket, TTL_SECONDS).token,
    };
  });
