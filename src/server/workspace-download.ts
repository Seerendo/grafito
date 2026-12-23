import type { Sql } from "@/lib/db";

/**
 * Who may download what is in a workspace, apart from reading it (migration 0086). Each folder
 * may say it for everybody and for one person, and it covers what is inside until a folder below
 * says something else. What was said for the person counts before what was said for everybody.
 * The role and the classification are asked apart. Whoever runs the workspace always may.
 */

export const NO_DOWNLOAD = "En esta carpeta no puedes descargar.";

/** The key of everybody, beside those of people. */
const EVERYONE = "";

export type DownloadRules = {
  /** For what is in this folder. */
  allows: (portfolioId: string | null) => boolean;
  /** For somebody else, or for everybody (null). */
  of: (portfolioId: string | null, userId: string | null) => boolean;
  /** Changes with the rules of this person, for what is kept built from them; "" without any. */
  stamp: string;
};

const flag = (value: unknown) => value === true || value === "t";

/** The rules of a workspace: those of one person, or of all of them (null) for who runs it. */
export async function downloadRules(
  sql: Sql,
  ownerId: string,
  userId: string | null,
): Promise<DownloadRules> {
  const rows = await sql<{ portfolio_id: string; user_id: string; allowed: unknown }>`
    select portfolio_id, user_id, allowed from workspace_download
    where owner_id = ${ownerId}
      and (${userId}::text is null or user_id = ${EVERYONE} or user_id = ${userId})
    order by portfolio_id, user_id
  `;
  const said = new Map(
    rows.map((row) => [`${row.user_id}:${row.portfolio_id}`, flag(row.allowed)]),
  );
  const parents = new Map<string, string | null>();
  if (rows.length) {
    const folders = await sql<{ id: string; parent_id: string | null }>`
      select id, parent_id from vault_portfolio where user_id = ${ownerId}
    `;
    for (const folder of folders) parents.set(folder.id, folder.parent_id);
  }
  const nearest = (from: string | null, who: string): boolean | undefined => {
    const seen = new Set<string>();
    for (let at = from; at && !seen.has(at); at = parents.get(at) ?? null) {
      const value = said.get(`${who}:${at}`);
      if (value !== undefined) return value;
      seen.add(at);
    }
    return undefined;
  };
  const of = (portfolioId: string | null, who: string | null) =>
    (who ? nearest(portfolioId, who) : undefined) ?? nearest(portfolioId, EVERYONE) ?? true;
  return {
    of,
    allows: (portfolioId) => of(portfolioId, userId),
    stamp: rows.map((row) => `${row.user_id}:${row.portfolio_id}:${flag(row.allowed)}`).join(","),
  };
}

/**
 * Say whether a person, or everybody (null), may download what is in a folder. When that is what
 * they would have without it, nothing is written down and they go on following the rest.
 */
export async function setDownload(
  sql: Sql,
  input: { ownerId: string; portfolioId: string; userId: string | null; allowed: boolean },
): Promise<void> {
  const { ownerId, portfolioId, allowed } = input;
  const who = input.userId ?? EVERYONE;
  await sql`
    delete from workspace_download
    where owner_id = ${ownerId} and portfolio_id = ${portfolioId} and user_id = ${who}
  `;
  const rules = await downloadRules(sql, ownerId, null);
  if (rules.of(portfolioId, input.userId) === allowed) return;
  await sql`
    insert into workspace_download (owner_id, portfolio_id, user_id, allowed)
    values (${ownerId}, ${portfolioId}, ${who}, ${allowed})
    on conflict (owner_id, portfolio_id, user_id) do update set allowed = excluded.allowed
  `;
}

/**
 * Whether somebody a document reaches through a share may download it. Outside workspaces, and
 * for whoever edits or runs the whole share, their role says it.
 */
export async function mayDownload(
  sql: Sql,
  share: { ownerId: string; access: string },
  userId: string,
  docId: string,
): Promise<boolean> {
  if (share.access !== "read" || userId === share.ownerId) return true;
  const rules = await downloadRules(sql, share.ownerId, userId);
  if (!rules.stamp) return true;
  const rows = await sql<{ portfolio_id: string | null }>`
    select portfolio_id from vault_doc where user_id = ${share.ownerId} and id = ${docId} limit 1
  `;
  return rules.allows(rows[0]?.portfolio_id ?? null);
}
