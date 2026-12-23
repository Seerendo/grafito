import type { Sql } from "@/lib/db";
import { PERMISSION } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { isWorkspaceRoot, runWorkspaceOwner } from "@/server/share";

/** Who may share something, or publish it. */

export async function sharer(userId: string): Promise<{ sql: Sql; canShare: boolean }> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return { sql, canShare: allows(profile, PERMISSION.notesShare) };
}

/**
 * Whose items are shared: the caller's own, or, with `via` (a workspace's share), the
 * workspace's, when the caller runs it. Null when they do not.
 */
export async function sharerFor(
  userId: string,
  via: string | undefined,
  target?: { kind: "document" | "portfolio"; targetId: string },
) {
  const { sql, canShare } = await sharer(userId);
  if (!via) return { sql, canShare, ownerId: userId };
  const ownerId = await runWorkspaceOwner(sql, userId, via);
  if (!ownerId || (target && (await isWorkspaceRoot(sql, ownerId, target)))) return null;
  return { sql, canShare, ownerId };
}

export const NOT_YOURS = "Solo quien administra el espacio de trabajo comparte lo que hay en él.";
