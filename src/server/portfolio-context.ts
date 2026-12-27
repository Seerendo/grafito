import type { Sql } from "@/lib/db";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { portfolioAccess, shareForUser } from "@/server/share";
import { subtree } from "@/server/space";

// Shared only by server handlers. Exporting this from a client RPC module pulls in the database in Vite dev.
export const SPACE_MANAGE = "space.manage";

export type PortfolioContext = {
  sql: Sql;
  ownerId: string;
  portfolioId: string;
  /** May allocate member storage and change access. */
  canManage: boolean;
  /** May set any limit, of portfolios and of people. */
  sysadmin: boolean;
};

export async function portfolioContext(
  userId: string,
  input: { portfolioId: string; shareId?: string },
): Promise<PortfolioContext | null> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const sysadmin = allows(profile, SPACE_MANAGE);
  if (!input.shareId) {
    const rows = await sql<{ id: string }>`
      select id from vault_portfolio where user_id = ${userId} and id = ${input.portfolioId} and not deleted limit 1
    `;
    return rows[0]
      ? { sql, ownerId: userId, portfolioId: input.portfolioId, canManage: true, sysadmin }
      : null;
  }
  const share = await shareForUser(sql, userId, input.shareId);
  if (!share || share.kind !== "portfolio") return null;
  if (!(await subtree(sql, share.ownerId, share.targetId)).includes(input.portfolioId)) return null;
  const access = await portfolioAccess(sql, share.ownerId, input.portfolioId, userId);
  if (!access) return null;
  return {
    sql,
    ownerId: share.ownerId,
    portfolioId: input.portfolioId,
    canManage: access === "admin" || sysadmin,
    sysadmin,
  };
}
