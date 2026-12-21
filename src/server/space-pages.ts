import type { Sql } from "@/lib/db";
import { containing, PAGE, type PageQuery } from "./people.ts";

/**
 * Space used, for the administration screens: of a page of people or of portfolios, of all the
 * workspaces, and the sums of the installation. Each is read in a few queries, never one by one.
 */

/** Bytes uploaded by each of some people, with or without what they put in workspaces. */
export async function uploadedBy(
  sql: Sql,
  ids: readonly string[],
  { workspaces }: { workspaces: boolean },
): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  // Two indexed reads instead of a coalesce over every file; see userUsage.
  const rows = await sql<{ id: string; bytes: unknown }>`
    with who as (select unnest(string_to_array(${ids.join("\n")}, E'\\n')) as id)
    select f.id, sum(f.bytes)::text as bytes from (
      select d.uploaded_by as id, d.user_id as owner, d.file_size as bytes
      from vault_doc d where d.kind = 'file' and d.uploaded_by in (select id from who)
      union all
      select d.user_id, d.user_id, d.file_size
      from vault_doc d
      where d.kind = 'file' and d.uploaded_by is null and d.user_id in (select id from who)
    ) f
    where ${workspaces} or f.owner not in (select owner_id from workspace)
    group by f.id
  `;
  return new Map(rows.map((row) => [row.id, Number(row.bytes ?? 0)]));
}

/** The space given to each of some people. */
export async function ownLimits(sql: Sql, ids: readonly string[]): Promise<Map<string, number>> {
  const rows = await sql<{ user_id: string; bytes: unknown }>`
    select user_id, bytes from space_user
    where user_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
  `;
  return new Map(rows.map((row) => [row.user_id, Number(row.bytes)]));
}

/** Everybody's space together: given, used, and used by those who have a limit. */
export async function peopleTotals(
  sql: Sql,
  fallback: number | null,
): Promise<{ assigned: number; used: number; usedOfAssigned: number }> {
  const [row] = await sql<{ assigned: unknown; used: unknown; limited: unknown }>`
    with person as (
      select u.id, coalesce(s.bytes, ${fallback}::bigint) as given
      from "user" u left join space_user s on s.user_id = u.id
      where u.id not in (select owner_id from workspace)
    ), file as (
      select coalesce(d.uploaded_by, d.user_id) as id, sum(d.file_size) as bytes
      from vault_doc d
      where d.kind = 'file' and d.user_id not in (select owner_id from workspace)
      group by 1
    )
    select sum(p.given)::text as assigned, sum(f.bytes)::text as used,
      (sum(f.bytes) filter (where p.given is not null))::text as limited
    from person p left join file f on f.id = p.id
  `;
  return {
    assigned: Number(row?.assigned ?? 0),
    used: Number(row?.used ?? 0),
    usedOfAssigned: Number(row?.limited ?? 0),
  };
}

/** Bytes in the folders of each workspace, by its account; of some of them, or of all. */
export async function workspacesUsed(
  sql: Sql,
  ownerIds: readonly string[] | null,
): Promise<Map<string, number>> {
  const rows = await sql<{ owner_id: string; bytes: unknown }>`
    with recursive folder(owner_id, id) as (
      select owner_id, root_portfolio_id from workspace
      where ${ownerIds === null}
        or owner_id = any(string_to_array(${(ownerIds ?? []).join("\n")}, E'\\n'))
      union
      select p.user_id, p.id from vault_portfolio p
      join folder f on p.user_id = f.owner_id and p.parent_id = f.id
      where not p.deleted
    )
    select f.owner_id, sum(d.file_size)::text as bytes
    from folder f join vault_doc d on d.user_id = f.owner_id and d.portfolio_id = f.id
    where d.kind = 'file' group by f.owner_id
  `;
  return new Map(rows.map((row) => [row.owner_id, Number(row.bytes ?? 0)]));
}

export type PortfolioSpace = {
  ownerId: string;
  ownerName: string;
  id: string;
  path: string;
  used: number;
  limit: number | null;
};

/**
 * Portfolios of `owners` (a query of ids) with their path; one whose parent is gone is a root.
 * Owner by owner, in the order of the list, so a page is read without going through the rest.
 */
const pathsOf = (owners: string, condition: string, offset: string) => `
  select o.id as owner_id, o.name as owner_name, t.id, t.path
  from (
    select id, name from "user" where id in (${owners})
      and id not in (select owner_id from workspace)
    order by name, id offset 0
  ) o cross join lateral (
    with recursive tree(id, path) as (
      select p.id, p.name from vault_portfolio p
      where p.user_id = o.id and not p.deleted and (p.parent_id is null or not exists (
        select 1 from vault_portfolio x
        where x.user_id = o.id and x.id = p.parent_id and not x.deleted))
      union all
      select p.id, tree.path || ' / ' || p.name from tree
      join vault_portfolio p on p.user_id = o.id and p.parent_id = tree.id
      where not p.deleted
    )
    select id, path from tree
  ) t
  where ${condition}
  order by o.name, o.id, t.path, t.id limit ${PAGE + 1} offset ${offset}`;

type PathRow = { owner_id: string; id: string; path: string; owner_name: string };

/** One more than a page of portfolios, by owner and path. */
async function portfolioRows(sql: Sql, { query, page }: PageQuery): Promise<PathRow[]> {
  const from = page * PAGE;
  if (query.trim()) {
    // Each word is in the owner's name or in one of their portfolios': only those owners' are
    // read whole, to look for the text in «owner path».
    const words = [...new Set(query.toLowerCase().split(/[\s/]+/))].filter(Boolean).slice(0, 8);
    const having = words.map((_, index) => {
      const word = `$${index + 2}`;
      return `(select id from "user" where lower(name) like ${word}
        union select user_id from vault_portfolio where not deleted and lower(name) like ${word})`;
    });
    return sql.query<PathRow>(
      pathsOf(
        having.join(" intersect ") || `select id from "user"`,
        "lower(trim(o.name) || ' ' || t.path) like $1",
        String(from),
      ),
      [containing(query), ...words.map(containing)],
    );
  }
  // Whose portfolios fall in the page: people are walked by name, adding up how many each has.
  const owners = await sql.query<{ id: string; before: unknown }>(
    `select id, before::text as before from (
       select u.id, u.name, p.n,
         sum(p.n) over (order by u.name, u.id rows unbounded preceding) - p.n as before
       from "user" u cross join lateral (
         select count(*) as n from vault_portfolio v where v.user_id = u.id and not v.deleted) p
       where u.id not in (select owner_id from workspace)
     ) o where n > 0 and before + n > $1 order by name, o.id limit ${PAGE + 1}`,
    [from],
  );
  if (!owners.length) return [];
  return sql.query<PathRow>(pathsOf(`select unnest(string_to_array($1, E'\\n'))`, "true", "$2"), [
    owners.map((owner) => owner.id).join("\n"),
    from - Number(owners[0].before),
  ]);
}

/** A page of people's portfolios, with what each holds and the space it was given. */
export async function portfolioSpaces(
  sql: Sql,
  ask: PageQuery,
): Promise<{ portfolios: PortfolioSpace[]; more: boolean }> {
  const found = await portfolioRows(sql, ask);
  const rows = found.slice(0, PAGE);
  if (!rows.length) return { portfolios: [], more: false };
  const owners = [...new Set(rows.map((row) => row.owner_id))].join("\n");
  const key = (owner: string, id: string) => `${owner}/${id}`;
  // Each file counts in its portfolio and in those above it.
  const sums = await sql<{ owner_id: string; id: string; bytes: unknown }>`
    with recursive direct as (
      select d.user_id, d.portfolio_id, sum(d.file_size) as bytes from vault_doc d
      where d.kind = 'file' and d.portfolio_id is not null
        and d.user_id = any(string_to_array(${owners}, E'\\n'))
      group by 1, 2
    ), up(owner_id, id, parent_id, source) as (
      select p.user_id, p.id, p.parent_id, p.id from vault_portfolio p
      join direct d on d.user_id = p.user_id and d.portfolio_id = p.id where not p.deleted
      union
      select p.user_id, p.id, p.parent_id, up.source from vault_portfolio p
      join up on p.user_id = up.owner_id and p.id = up.parent_id where not p.deleted
    )
    select up.owner_id, up.id, sum(d.bytes)::text as bytes
    from up join direct d on d.user_id = up.owner_id and d.portfolio_id = up.source
    group by 1, 2
  `;
  const used = new Map(sums.map((row) => [key(row.owner_id, row.id), Number(row.bytes ?? 0)]));
  const limits = new Map(
    (
      await sql<{ owner_id: string; portfolio_id: string; bytes: unknown }>`
        select owner_id, portfolio_id, bytes from space_portfolio
        where owner_id = any(string_to_array(${owners}, E'\\n'))
      `
    ).map((row) => [key(row.owner_id, row.portfolio_id), Number(row.bytes)]),
  );
  return {
    more: found.length > PAGE,
    portfolios: rows.map((row) => ({
      ownerId: row.owner_id,
      ownerName: row.owner_name.trim(),
      id: row.id,
      path: row.path,
      used: used.get(key(row.owner_id, row.id)) ?? 0,
      limit: limits.get(key(row.owner_id, row.id)) ?? null,
    })),
  };
}
