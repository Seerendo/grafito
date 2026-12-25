import type { Sql } from "@/lib/db";
import { federationMode } from "@/domain/federation/mode";
import { PERMISSION } from "@/domain/permissions";
import { isGuest } from "@/server/guests";
import { requireLease } from "@/server/lease";
import { allows, isSystemAdmin, readUserProfile } from "@/server/profile";
import { isWorkspaceRoot, NO_OUTSIDE, runWorkspaceOwner } from "@/server/share";

/** Who may share something, or publish it. */

export async function sharer(
  userId: string,
): Promise<{ sql: Sql; canShare: boolean; outside: boolean }> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return {
    sql,
    canShare: allows(profile, PERMISSION.notesShare),
    outside: await maySharePast(sql, userId),
  };
}

/** Whether somebody may share with people of other instances: a permission no role has at first. */
export async function maySharePast(sql: Sql, userId: string): Promise<boolean> {
  if (federationMode(process.env.FEDERATION_MODE) === "standalone") return false;
  const profile = await readUserProfile(sql, userId);
  return allows(profile, PERMISSION.federationShare) || (await isSystemAdmin(sql, userId));
}

/**
 * Why somebody may not give this person, in what they run, more than they had; "" when they may.
 * Taking away is always possible.
 */
export async function outsideRefusal(
  sql: Sql,
  actorId: string,
  userId: string,
  before: string | null,
  after: string | null,
): Promise<string> {
  const rank = (level: string | null) => ["read", "edit", "admin"].indexOf(level ?? "");
  if (rank(after) <= rank(before) || !(await isGuest(sql, userId))) return "";
  return (await maySharePast(sql, actorId)) ? "" : NO_OUTSIDE;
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
  const { sql, canShare, outside } = await sharer(userId);
  if (!via) return { sql, canShare, outside, ownerId: userId };
  const ownerId = await runWorkspaceOwner(sql, userId, via);
  if (!ownerId || (target && (await isWorkspaceRoot(sql, ownerId, target)))) return null;
  return { sql, canShare, outside, ownerId };
}

export const NOT_YOURS = "Solo quien administra el espacio de trabajo comparte lo que hay en él.";
