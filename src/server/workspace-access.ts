import type { Sql } from "@/lib/db";

/**
 * Who has access to each folder of a workspace: people's own rows (workspace_access) and the
 * organization's default (workspace_default_access), read through workspace_effective_access.
 * The documents of a folder have its access: there is none of their own. See migrations 0032,
 * 0065 and 0067.
 */

export type FolderLevel = "read" | "edit";

/**
 * User access to a workspace portfolio; null hides its contents. Their own grant, else the
 * default of the workspace's organization for that folder (see migration 0065).
 */
export async function workspaceFolderLevel(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
  userId: string,
): Promise<FolderLevel | null> {
  const rows = await sql<{ access: string }>`
    select access from workspace_effective_access
    where owner_id = ${ownerId} and portfolio_id = ${portfolioId} and user_id = ${userId}
    limit 1
  `;
  const access = rows[0]?.access;
  return access === "read" || access === "edit" ? access : null;
}

/** User workspace grants used to filter the tree: their own and the organization's default. */
export async function workspaceGrants(
  sql: Sql,
  ownerId: string,
  userId: string,
): Promise<[string, FolderLevel][]> {
  const rows = await sql<{ portfolio_id: string; access: string }>`
    select portfolio_id, access from workspace_effective_access
    where owner_id = ${ownerId} and user_id = ${userId}
  `;
  return rows.flatMap((row) =>
    row.access === "read" || row.access === "edit"
      ? [[row.portfolio_id, row.access] as [string, FolderLevel]]
      : [],
  );
}

/**
 * A folder and every folder under it, the folder first. Read from the table rather than the vault
 * index: a folder an upload created a moment ago is already there. Folders in the trash count:
 * restored, they keep the access given meanwhile.
 */
export async function liveSubtree(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    with recursive tree(id) as (
      select id from vault_portfolio where user_id = ${ownerId} and id = ${portfolioId}
      union
      select p.id from vault_portfolio p join tree t on p.parent_id = t.id
      where p.user_id = ${ownerId}
    )
    select id from tree
  `;
  return [portfolioId, ...rows.map((row) => row.id).filter((id) => id !== portfolioId)];
}

const listed = (ids: readonly string[]) => ids.join("\n");

/**
 * Grant, change or remove a user's own access to these portfolios. "none" leaves them without
 * access in each one, also where their organization sees it; null removes their own row (they
 * follow the organization). inherit: the access also goes to subfolders created later. One
 * statement: a large tree is changed whole or not at all.
 */
export async function grantWorkspaceFolders(
  sql: Sql,
  ownerId: string,
  portfolioIds: readonly string[],
  userId: string,
  access: FolderLevel | "none" | null,
  inherit = false,
): Promise<void> {
  if (access === null) {
    await sql`
      delete from workspace_access
      where owner_id = ${ownerId} and user_id = ${userId}
        and portfolio_id = any(string_to_array(${listed(portfolioIds)}, E'\\n'))
    `;
    return;
  }
  // Where the organization has nothing, no access is no row at all.
  await sql`
    with target as (
      select t.id, ${access}::text <> 'none' or exists (
        select 1 from workspace_default_access d
        where d.owner_id = ${ownerId} and d.portfolio_id = t.id
      ) as keep
      from unnest(string_to_array(${listed(portfolioIds)}, E'\\n')) as t(id)
    ),
    gone as (
      delete from workspace_access x using target t
      where x.owner_id = ${ownerId} and x.user_id = ${userId} and x.portfolio_id = t.id
        and not t.keep
    )
    insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
    select ${ownerId}, id, ${userId}, ${access}, ${inherit} from target where keep
    on conflict (owner_id, portfolio_id, user_id)
      do update set access = excluded.access, inherit = excluded.inherit
  `;
}

/** Whoever creates a folder edits it: their own row, only when they would not already. */
export async function grantFolderCreator(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
  userId: string,
): Promise<void> {
  if ((await workspaceFolderLevel(sql, ownerId, portfolioId, userId)) === "edit") return;
  await grantWorkspaceFolders(sql, ownerId, [portfolioId], userId, "edit");
}

/**
 * What everyone in the workspace's organization has in these portfolios (the folder first, then
 * those inside it), unless they have their own access; null removes the default. inherit:
 * subfolders created later get it too.
 *
 * Giving it to the subfolders gives it to everyone there: an access of their own that somebody
 * had only in a subfolder, put there before, gives way. Two things stay: whoever has their own
 * access in the folder itself keeps it below, and whoever was left out ("none") in the folder
 * or in a subfolder stays out.
 */
export async function setWorkspaceDefault(
  sql: Sql,
  ownerId: string,
  portfolioIds: readonly string[],
  access: FolderLevel | null,
  inherit = false,
): Promise<void> {
  if (access === null) {
    await sql`
      delete from workspace_default_access
      where owner_id = ${ownerId}
        and portfolio_id = any(string_to_array(${listed(portfolioIds)}, E'\\n'))
    `;
    return;
  }
  const [top = "", ...inside] = portfolioIds;
  await sql`
    with inside as (select id from unnest(string_to_array(${listed(inside)}, E'\\n')) as t(id)),
    above as (
      select user_id, access from workspace_access
      where owner_id = ${ownerId} and portfolio_id = ${top}
    ),
    gone as (
      delete from workspace_access x using inside i
      where x.owner_id = ${ownerId} and x.portfolio_id = i.id and x.access <> 'none'
        and not exists (select 1 from above a where a.user_id = x.user_id)
    ),
    out as (
      insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
      select ${ownerId}, i.id, a.user_id, 'none', ${inherit} from inside i cross join above a
      where a.access = 'none'
      on conflict (owner_id, portfolio_id, user_id) do nothing
    )
    insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
    select ${ownerId}, id, ${access}, ${inherit}
    from unnest(string_to_array(${listed(portfolioIds)}, E'\\n')) as t(id)
    on conflict (owner_id, portfolio_id)
      do update set access = excluded.access, inherit = excluded.inherit
  `;
}

/**
 * Leave every folder inside a folder with exactly its permissions, the organization's and each
 * person's, whatever they had before; folders created later get them too.
 */
export async function copyWorkspaceAccess(
  sql: Sql,
  ownerId: string,
  portfolioIds: readonly string[],
): Promise<void> {
  const [top = ""] = portfolioIds;
  const all = listed(portfolioIds);
  await sql`
    with target as (select id from unnest(string_to_array(${all}, E'\\n')) as t(id)),
    own as (
      select user_id, access from workspace_access
      where owner_id = ${ownerId} and portfolio_id = ${top}
    ),
    org as (
      select access from workspace_default_access
      where owner_id = ${ownerId} and portfolio_id = ${top}
    ),
    own_gone as (
      delete from workspace_access x using target t
      where x.owner_id = ${ownerId} and x.portfolio_id = t.id
        and not exists (select 1 from own where own.user_id = x.user_id)
    ),
    org_gone as (
      delete from workspace_default_access d using target t
      where d.owner_id = ${ownerId} and d.portfolio_id = t.id and not exists (select 1 from org)
    ),
    org_set as (
      insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
      select ${ownerId}, t.id, org.access, true from target t cross join org
      on conflict (owner_id, portfolio_id) do update set access = excluded.access, inherit = true
    )
    insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
    select ${ownerId}, t.id, own.user_id, own.access, true from target t cross join own
    on conflict (owner_id, portfolio_id, user_id)
      do update set access = excluded.access, inherit = true
  `;
}

/** Whether a folder's access goes to its subfolders, and how many it has. */
export async function workspaceReach(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<{ replicated: boolean; subfolders: number }> {
  const rows = await sql<{ replicated: unknown; subfolders: unknown }>`
    with recursive tree(id) as (
      select ${portfolioId}::text
      union
      select p.id from vault_portfolio p join tree t on p.parent_id = t.id
      where p.user_id = ${ownerId} and not p.deleted
    )
    select (select count(*) - 1 from tree) as subfolders,
      (
        exists (select 1 from workspace_access
          where owner_id = ${ownerId} and portfolio_id = ${portfolioId} and inherit)
        or exists (select 1 from workspace_default_access
          where owner_id = ${ownerId} and portfolio_id = ${portfolioId} and inherit)
      ) as replicated
  `;
  const replicated = rows[0]?.replicated;
  return {
    replicated: replicated === true || replicated === "t",
    subfolders: Number(rows[0]?.subfolders ?? 0),
  };
}

/** The organization's default access to a workspace portfolio; null when there is none. */
export async function workspaceDefault(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<FolderLevel | null> {
  const rows = await sql<{ access: string }>`
    select access from workspace_default_access
    where owner_id = ${ownerId} and portfolio_id = ${portfolioId}
    limit 1
  `;
  const access = rows[0]?.access;
  return access === "read" || access === "edit" ? access : null;
}
