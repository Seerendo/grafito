import type { Sql } from "@/lib/db";
import { formatBytes } from "@/domain/space";
import { descendantIds } from "@/domain/vault/portfolios";
import { vaultIndex, type IndexPortfolio } from "./vault-index";
import { workspaceByOwner, workspaceOwnLimit } from "./workspace";
import { isSystemAdmin } from "./profile";
import { isGuest } from "./guests.ts";

export { checkShares, formatBytes } from "@/domain/space";

/**
 * Count current file versions, including trash until purge, against uploader and portfolio
 * ancestors. Optional quotas apply to new uploads; do not interrupt existing Office/drawing
 * saves and risk losing work. See migration 0022.
 */

export const DEFAULT_USER_KEY = "space_default_user";

/** Personal uploader usage excludes workspace vaults, which charge workspace allocations. */
export async function userUsage(sql: Sql, userId: string): Promise<number> {
  // Use separate indexed sums for explicit uploaders and legacy ownership instead of scanning with coalesce.
  const rows = await sql<{ bytes: unknown }>`
    select (
      (select coalesce(sum(file_size), 0) from vault_doc
        where kind = 'file' and uploaded_by = ${userId} and user_id not in (select owner_id from workspace))
      + (select coalesce(sum(file_size), 0) from vault_doc
        where user_id = ${userId} and kind = 'file' and uploaded_by is null)
      + (select coalesce(sum(size), 0) from chat_file where uploader_id = ${userId})
      + (select coalesce(sum(size), 0) from work_file where uploader_id = ${userId})
    )::bigint as bytes
  `;
  return Number(rows[0]?.bytes ?? 0);
}

/** Live owner portfolios from the in-memory vault index. */
async function ownerPortfolios(sql: Sql, ownerId: string): Promise<IndexPortfolio[]> {
  const index = await vaultIndex(sql, ownerId);
  if (index) return index.portfolios;
  const rows = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from vault_portfolio where user_id = ${ownerId} and not deleted
  `;
  return rows.map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id }));
}

/** Portfolio and all descendants. */
export async function subtree(sql: Sql, ownerId: string, portfolioId: string): Promise<string[]> {
  return [...descendantIds(await ownerPortfolios(sql, ownerId), portfolioId)];
}

/** Owner portfolio lineage including portfolioId through the root. */
export async function portfolioLineage(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<string[]> {
  const parent = new Map(
    (await ownerPortfolios(sql, ownerId)).map((row) => [row.id, row.parentId]),
  );
  const out: string[] = [];
  for (
    let id: string | null = portfolioId;
    id && parent.has(id) && !out.includes(id);
    id = parent.get(id) ?? null
  )
    out.push(id);
  return out;
}

/** Read owner-vault usage grouped by portfolio and uploader in one query. */
async function fileSums(
  sql: Sql,
  ownerId: string,
): Promise<{ uploader: string; portfolioId: string | null; bytes: number }[]> {
  const rows = await sql<{ uploader: string; portfolio_id: string | null; bytes: unknown }>`
    select coalesce(uploaded_by, user_id) as uploader, portfolio_id, coalesce(sum(file_size), 0)::bigint as bytes
    from vault_doc where user_id = ${ownerId} and kind = 'file'
    group by 1, 2
  `;
  return rows.map((row) => ({
    uploader: row.uploader,
    portfolioId: row.portfolio_id,
    bytes: Number(row.bytes),
  }));
}

function usageOf(
  sums: { uploader: string; portfolioId: string | null; bytes: number }[],
  ids: Set<string>,
): { total: number; byUser: Map<string, number> } {
  const byUser = new Map<string, number>();
  let total = 0;
  for (const row of sums) {
    if (!row.portfolioId || !ids.has(row.portfolioId)) continue;
    total += row.bytes;
    byUser.set(row.uploader, (byUser.get(row.uploader) ?? 0) + row.bytes);
  }
  return { total, byUser };
}

/** Portfolio subtree usage, total and per uploader. */
export async function portfolioUsage(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
  /** Only of what opens to who asks (classification.ts). */
  opens: ((portfolioId: string) => boolean) | null = null,
): Promise<{ total: number; byUser: Map<string, number> }> {
  const all = descendantIds(await ownerPortfolios(sql, ownerId), portfolioId);
  const ids = opens ? new Set([...all].filter(opens)) : all;
  return usageOf(await fileSums(sql, ownerId), ids);
}

export async function defaultUserLimit(sql: Sql): Promise<number | null> {
  const rows = await sql<{
    value: string;
  }>`select value from app_setting where key = ${DEFAULT_USER_KEY} limit 1`;
  const value = Number(rows[0]?.value);
  return rows[0] && Number.isFinite(value) && value >= 0 ? value : null;
}

/** User-specific or default quota; null means unlimited, as for a system administrator. */
export async function userLimit(
  sql: Sql,
  userId: string,
): Promise<{ bytes: number | null; own: boolean }> {
  if (await isSystemAdmin(sql, userId)) return { bytes: null, own: false };
  const rows = await sql<{
    bytes: unknown;
  }>`select bytes from space_user where user_id = ${userId} limit 1`;
  if (rows[0]) return { bytes: Number(rows[0].bytes), own: true };
  // Somebody of another instance has none of their own until it is given to them.
  if (await isGuest(sql, userId)) return { bytes: 0, own: false };
  return { bytes: await defaultUserLimit(sql), own: false };
}

export async function portfolioLimit(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<number | null> {
  const rows = await sql<{ bytes: unknown }>`
    select bytes from space_portfolio where owner_id = ${ownerId} and portfolio_id = ${portfolioId} limit 1
  `;
  if (rows[0]) return Number(rows[0].bytes);
  // Workspace root uses its remaining allocation.
  const workspace = await workspaceByOwner(sql, ownerId);
  return workspace && workspace.root_portfolio_id === portfolioId
    ? workspaceOwnLimit(sql, ownerId)
    : null;
}

export async function memberLimits(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<Map<string, number>> {
  const rows = await sql<{ user_id: string; bytes: unknown }>`
    select user_id, bytes from space_member where owner_id = ${ownerId} and portfolio_id = ${portfolioId}
  `;
  return new Map(rows.map((row) => [row.user_id, Number(row.bytes)]));
}

/** The limit of every folder of a vault that has one, the workspace's own included. */
async function folderLimits(sql: Sql, ownerId: string): Promise<Map<string, number>> {
  const limits = new Map(
    (
      await sql<{ portfolio_id: string; bytes: unknown }>`
        select portfolio_id, bytes from space_portfolio where owner_id = ${ownerId}
      `
    ).map((row) => [row.portfolio_id, Number(row.bytes)]),
  );
  const workspace = await workspaceByOwner(sql, ownerId);
  if (workspace && !limits.has(workspace.root_portfolio_id)) {
    const own = await workspaceOwnLimit(sql, ownerId);
    if (own !== null) limits.set(workspace.root_portfolio_id, own);
  }
  return limits;
}

/**
 * Whether what moves inside a vault fits in the folders it enters; a reason when it does not.
 * `entered` leaves out the folders that hold it already, whose sum does not change.
 */
export async function checkMove(
  sql: Sql,
  input: {
    ownerId: string;
    entered: readonly string[];
    moved: readonly { uploader: string; bytes: number }[];
  },
): Promise<string | null> {
  const added = new Map<string, number>();
  for (const { uploader, bytes } of input.moved)
    if (bytes > 0) added.set(uploader, (added.get(uploader) ?? 0) + bytes);
  if (added.size === 0 || input.entered.length === 0) return null;
  const limits = await folderLimits(sql, input.ownerId);
  const members = await sql<{ portfolio_id: string; user_id: string; bytes: unknown }>`
    select portfolio_id, user_id, bytes from space_member where owner_id = ${input.ownerId}
  `;
  const portfolios = await ownerPortfolios(sql, input.ownerId);
  const total = [...added.values()].reduce((sum, bytes) => sum + bytes, 0);
  let sums: Awaited<ReturnType<typeof fileSums>> | null = null;
  for (const id of input.entered) {
    const limit = limits.get(id) ?? null;
    const own = members.filter((row) => row.portfolio_id === id && added.has(row.user_id));
    if (limit === null && own.length === 0) continue;
    sums ??= await fileSums(sql, input.ownerId);
    const usage = usageOf(sums, descendantIds(portfolios, id));
    const name = portfolios.find((row) => row.id === id)?.name ?? "";
    if (limit !== null && usage.total + total > limit)
      return `El portafolio «${name}» está lleno: ${formatBytes(usage.total)} de ${formatBytes(limit)}.`;
    for (const row of own) {
      if (await isSystemAdmin(sql, row.user_id)) continue;
      const used = usage.byUser.get(row.user_id) ?? 0;
      if (used + (added.get(row.user_id) ?? 0) > Number(row.bytes))
        return `No cabe en «${name}»: quien subió los archivos usa ${formatBytes(used)} de ${formatBytes(Number(row.bytes))}.`;
    }
  }
  return null;
}

/**
 * Check whether uploaderId may add bytes to ownerId's portfolio or root; return a reason when
 * capacity is insufficient.
 */
export async function checkSpace(
  sql: Sql,
  input: { ownerId: string; portfolioId: string | null; uploaderId: string; bytes: number },
): Promise<string | null> {
  // Workspace uploads do not consume personal quotas, and no per-person limit binds a system
  // administrator; the space of the folder still does.
  const admin = await isSystemAdmin(sql, input.uploaderId);
  const mine =
    admin || (await workspaceByOwner(sql, input.ownerId))
      ? { bytes: null }
      : await userLimit(sql, input.uploaderId);
  if (mine.bytes !== null) {
    const used = await userUsage(sql, input.uploaderId);
    if (used + input.bytes > mine.bytes) {
      return `No te queda espacio personal: usas ${formatBytes(used)} de ${formatBytes(mine.bytes)}.`;
    }
  }
  if (!input.portfolioId) return null;
  // Fetch all quota data at once instead of querying each ancestor separately.
  const portfolios = await ownerPortfolios(sql, input.ownerId);
  const parent = new Map(portfolios.map((row) => [row.id, row.parentId]));
  const lineage: string[] = [];
  for (
    let id: string | null = input.portfolioId;
    id && parent.has(id) && !lineage.includes(id);
    id = parent.get(id) ?? null
  ) {
    lineage.push(id);
  }
  const limits = await folderLimits(sql, input.ownerId);
  const members = new Map(
    admin
      ? []
      : (
          await sql<{ portfolio_id: string; bytes: unknown }>`
            select portfolio_id, bytes from space_member where owner_id = ${input.ownerId} and user_id = ${input.uploaderId}
          `
        ).map((row) => [row.portfolio_id, Number(row.bytes)]),
  );
  let sums: Awaited<ReturnType<typeof fileSums>> | null = null;
  for (const id of lineage) {
    const limit = limits.get(id) ?? null;
    const member = members.get(id) ?? null;
    if (limit === null && member === null) continue;
    sums ??= await fileSums(sql, input.ownerId);
    const usage = usageOf(sums, descendantIds(portfolios, id));
    const name = portfolios.find((row) => row.id === id)?.name ?? "";
    if (limit !== null && usage.total + input.bytes > limit) {
      return `El portafolio «${name}» está lleno: ${formatBytes(usage.total)} de ${formatBytes(limit)}.`;
    }
    const yours = usage.byUser.get(input.uploaderId) ?? 0;
    if (member !== null && yours + input.bytes > member) {
      return `Tu espacio en «${name}» no alcanza: usas ${formatBytes(yours)} de ${formatBytes(member)}.`;
    }
  }
  return null;
}
