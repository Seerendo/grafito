import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { personName } from "@/server/access-trace";
import { BLOCKED, linkAllowed } from "@/server/classification";
import { requireLease } from "@/server/lease";
import { deliverNotice } from "@/server/notify";
import { allows, readUserProfile } from "@/server/profile";
import { isTextAnchor } from "@/domain/vault/anchor";
import type { ManualLink } from "@/domain/vault/types";
import { changeSharedLink } from "@/server/shared-link";
import {
  ownerShares,
  revokeShareLink,
  revokeShareSubject,
  shareActivity,
  peopleQuery,
  shareCandidates,
  shareOrgCandidates,
  sharedDocText,
  sharedWith,
  writePublished,
  writeShare,
} from "@/server/share";

/** Sharing server functions; see server/share.ts. */

const id = z.string().min(1).max(80);

/** About 1.5 MB per data-URL file, allowing headroom over the legacy upload limit. */
const MAX_FILE_DATA = 1_500_000;

const publishedDoc = z.object({
  id,
  title: z.string().max(200),
  kind: z.enum(["markdown", "file"]),
  portfolioId: id.nullable(),
  content: z.string().max(400_000),
  file: z
    .object({
      name: z.string().max(200),
      mime: z.string().max(120),
      dataUrl: z.string().max(MAX_FILE_DATA).optional(),
    })
    .nullable(),
  updatedBy: z.string().max(80),
  updatedAt: z.string().max(40),
});

const publishedPortfolio = z.object({ id, name: z.string().max(120), parentId: id.nullable() });

async function sharer(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return { sql, canShare: allows(profile, PERMISSION.notesShare) };
}

/** User-owned shares and their recipients. */
export const myShares = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    return ownerShares(sql, context.userId);
  });

/** Available user recipients. */
export const shareUsers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => peopleQuery.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return [];
    return shareCandidates(sql, context.userId, data.query, data.keep);
  });

/** Available organization recipients. */
export const shareOrgs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return [];
    return shareOrgCandidates(sql);
  });

/** Change visibility of an owned note or portfolio. */
export const setShare = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["document", "portfolio"]),
        targetId: id,
        title: z.string().max(200),
        visibility: z.enum(["private", "shared", "public"]),
        access: z.enum(["read", "edit", "admin"]).default("read"),
        userIds: z.array(id).max(200),
        orgIds: z.array(id).max(200).default([]),
        expiresAt: z.number().int().nullable().optional(),
        linkExpiresAt: z.number().int().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    if (data.visibility === "shared" && data.userIds.length === 0 && data.orgIds.length === 0) {
      return { ok: false as const, error: "Elige al menos un usuario u organización." };
    }
    if (
      data.visibility === "public" &&
      !(await linkAllowed(sql, context.userId, data.kind, data.targetId))
    )
      return { ok: false as const, error: BLOCKED.publicLink };
    const written = await writeShare(sql, context.userId, data);
    const notice =
      written.shareId && (written.addedUserIds.length > 0 || written.addedOrgIds.length > 0)
        ? await deliverNotice(sql, {
            actorId: context.userId,
            actorName: await personName(sql, context.userId),
            title: data.title,
            path: `/shared/${written.shareId}`,
            userIds: written.addedUserIds,
            orgIds: written.addedOrgIds,
            kind: "share",
          })
        : { missing: [] as string[], mailed: 0, failed: 0, mailOff: false };
    return { ok: true as const, shares: await ownerShares(sql, context.userId), notice };
  });

const target = z.object({ kind: z.enum(["document", "portfolio"]), targetId: id });

/** Remove a recipient and archive its grant interval. */
export const revokeShareGrant = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    target.extend({ subjectKind: z.enum(["user", "org"]), subjectId: id }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    const done = await revokeShareSubject(sql, context.userId, data);
    if (!done) return { ok: false as const, error: "Ese permiso ya no está." };
    return { ok: true as const, shares: await ownerShares(sql, context.userId) };
  });

/** Revoke the public link; access requires creating a new one. */
export const revokePublicShare = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    const done = await revokeShareLink(sql, context.userId, data);
    if (!done) return { ok: false as const, error: "No hay un enlace que revocar." };
    return { ok: true as const, shares: await ownerShares(sql, context.userId) };
  });

/** Grant periods and recent openings for an owned share. */
export const shareTrail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return { periods: [], events: [] };
    return shareActivity(sql, context.userId, data);
  });

/** Publish the owner's read-only shared-content backup. */
export const publishShared = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        documentIds: z.array(id).max(5000),
        portfolios: z.array(publishedPortfolio).max(2000),
        documents: z.array(publishedDoc).max(500),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await writePublished(sql, context.userId, data);
    return { ok: true as const, shares: await ownerShares(sql, context.userId) };
  });

/** Items shared with the current user. */
export const sharedWithMe = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    // Owner IDs are needed server-side by the MCP tools, not by the browser.
    return (await sharedWith(sql, context.userId)).map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      ownerName: item.ownerName,
      access: item.access,
      workspace: item.workspace,
    }));
  });

/** Fetch shared document text on opening; tree payloads omit it. */
export const sharedDocContent = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id, docId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    return sharedDocText(sql, { userId: context.userId, shareId: data.shareId }, data.docId);
  });

const sharedAnchor = z.object({
  page: z.number().int().min(1).max(10000),
  exact: z.string().min(1).max(300),
  prefix: z.string().max(80),
  suffix: z.string().max(80),
});

const sharedLink = z.object({
  targetId: id,
  kind: z.enum(["referencia", "llama"]),
  target: z.literal("portfolio").optional(),
  anchor: sharedAnchor.optional(),
});

/** Add/remove links on workspace or shared-portfolio documents. */
export const setSharedLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        docId: id,
        add: sharedLink.optional(),
        remove: z.object({ targetId: id, anchor: sharedAnchor.optional() }).optional(),
      })
      .refine((value) => Boolean(value.add) !== Boolean(value.remove))
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const add: ManualLink | undefined = data.add
      ? {
          targetId: data.add.targetId,
          kind: data.add.kind,
          ...(data.add.target ? { target: data.add.target } : {}),
          ...(data.add.anchor && isTextAnchor(data.add.anchor) ? { anchor: data.add.anchor } : {}),
        }
      : undefined;
    return changeSharedLink(sql, {
      userId: context.userId,
      actor: profile.displayName || profile.loginName || "Alguien",
      canLink: allows(profile, PERMISSION.linksManage),
      shareId: data.shareId,
      docId: data.docId,
      add,
      remove: data.remove,
    });
  });

/** Equivalent public-link access without a session. */
export const publicDocContent = createServerFn({ method: "GET" })
  .validator((input: unknown) =>
    z.object({ token: z.string().min(16).max(64), docId: id }).parse(input),
  )
  .handler(async ({ data }) => {
    const { getSql } = await import("@/lib/db");
    return sharedDocText(await getSql(), { token: data.token }, data.docId);
  });
