import { createServerFn } from "@tanstack/react-start";
import { PERMISSION } from "@/domain/permissions";
import { authMiddleware } from "@/lib/auth/middleware";
import { signToken } from "@/server/file-links";
import { requireLease } from "@/server/lease";
import { planPersonalData, type Allow } from "@/server/personal-data";
import { allows, readUserProfile } from "@/server/profile";
import { VaultError } from "@/server/vault";

const TTL_SECONDS = 5 * 60;

export type PersonalTicket = { kind: "personal"; userId: string; allow: Allow };

/** A short-lived link to everything Grafito keeps about whoever asks, and nobody else. */
export const personalDataLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const allow = {
      notes: allows(profile, PERMISSION.notesExport),
      files: allows(profile, PERMISSION.filesDownload),
    };
    try {
      await planPersonalData(sql, context.userId, allow);
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
    const ticket: PersonalTicket = { kind: "personal", userId: context.userId, allow };
    return {
      ok: true as const,
      url: `/api/account/data?t=${signToken(ticket, TTL_SECONDS).token}`,
    };
  });
