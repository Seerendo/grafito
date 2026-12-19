import type { FolderLevel, OwnLevel, WorkspaceGrants } from "@/domain/workspace-view";
import type { Sql } from "@/lib/db";

/**
 * Who has access to each folder and document of a workspace. A folder has people's own rows
 * (workspace_access) and the organization's default (workspace_default_access), read through
 * workspace_effective_access. A document has its folder's access unless it was given its own,
 * for a person (workspace_doc_access) or for everyone (workspace_doc_default).
 *
 * The rule for documents is one: workspace_document_level in SQL for one document, and
 * documentLevel (domain/workspace-view.ts) over workspaceGrants for many. Whoever reads or
 * writes a document asks it, never its folder. See migrations 0032, 0065, 0067, 0069 and 0070.
 */

export type { FolderLevel, OwnLevel, WorkspaceGrants };

const levelOf = (access: string | undefined): FolderLevel | null =>
  access === "read" || access === "edit" ? access : null;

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
  return levelOf(rows[0]?.access);
}

/** User access to a workspace document; null: for them it does not exist. */
export async function workspaceDocumentLevel(
  sql: Sql,
  ownerId: string,
  docId: string,
  userId: string,
): Promise<FolderLevel | null> {
  const rows = await sql<{ access: string }>`
    select workspace_document_level(
      d.user_id, d.id, d.portfolio_id, ${userId}, workspace_member(d.user_id, ${userId})
    ) as access
    from vault_doc d where d.user_id = ${ownerId} and d.id = ${docId}
    limit 1
  `;
  return levelOf(rows[0]?.access);
}

/** Everyone who can read a workspace document through its access or its folder's. */
export async function workspaceDocumentReaders(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select p.user_id from vault_doc d
    join workspace_person p on p.owner_id = d.user_id
    where d.user_id = ${ownerId} and d.id = ${docId}
      and workspace_document_level(d.user_id, d.id, d.portfolio_id, p.user_id, p.member) <> 'none'
  `;
  return rows.map((row) => row.user_id);
}

/**
 * Everything a person was given in a workspace, to apply the rule to many documents at once
 * (see documentLevel): the folders they can open, and the documents with an access of their own.
 */
export async function workspaceGrants(
  sql: Sql,
  ownerId: string,
  userId: string,
): Promise<WorkspaceGrants> {
  const [folders, docs] = await Promise.all([
    sql<{ portfolio_id: string; access: string }>`
      select portfolio_id, access from workspace_effective_access
      where owner_id = ${ownerId} and user_id = ${userId}
    `,
    sql<{ doc_id: string; access: OwnLevel }>`
      select doc_id, access from workspace_doc_access
      where owner_id = ${ownerId} and user_id = ${userId}
      union all
      select d.doc_id, case when m.member then d.access else 'none' end
      from workspace_doc_default d
      cross join (select workspace_member(${ownerId}, ${userId}) as member) m
      where d.owner_id = ${ownerId} and not exists (
        select 1 from workspace_doc_access x
        where x.owner_id = d.owner_id and x.doc_id = d.doc_id and x.user_id = ${userId}
      )
    `,
  ]);
  return {
    folders: Object.fromEntries(
      folders.flatMap((row) => {
        const level = levelOf(row.access);
        return level ? [[row.portfolio_id, level] as const] : [];
      }),
    ),
    docs: Object.fromEntries(docs.map((row) => [row.doc_id, row.access])),
  };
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
 * follow the organization). One statement: a large tree is changed whole or not at all.
 *
 * inherit: the access also goes to subfolders created later, and to the documents of all these
 * portfolios, whatever they had of their own for this person.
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
      with docs as (
        delete from workspace_doc_access x using vault_doc d
        where ${inherit} and x.owner_id = ${ownerId} and x.user_id = ${userId}
          and d.user_id = x.owner_id and d.id = x.doc_id and not d.deleted
          and d.portfolio_id = any(string_to_array(${listed(portfolioIds)}, E'\\n'))
      )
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
    ),
    -- A document follows its folder again, unless it has something else for everyone.
    docs as (
      select d.id, coalesce(
        (select g.access <> ${access}::text from workspace_doc_default g
          where g.owner_id = ${ownerId} and g.doc_id = d.id), false) as keep
      from vault_doc d join target t on d.portfolio_id = t.id
      where ${inherit} and d.user_id = ${ownerId} and not d.deleted
    ),
    docs_gone as (
      delete from workspace_doc_access x using docs d
      where x.owner_id = ${ownerId} and x.user_id = ${userId} and x.doc_id = d.id and not d.keep
    ),
    docs_set as (
      insert into workspace_doc_access (owner_id, doc_id, user_id, access)
      select ${ownerId}, id, ${userId}, ${access} from docs where keep
      on conflict (owner_id, doc_id, user_id) do update set access = excluded.access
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
 * or in a subfolder stays out. With the documents it is the same: what one gave on its own gives
 * way, and one closed to a person or to everyone stays closed.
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
      with docs as (
        delete from workspace_doc_default x using vault_doc d
        where ${inherit} and x.owner_id = ${ownerId} and x.access <> 'none'
          and d.user_id = x.owner_id and d.id = x.doc_id and not d.deleted
          and d.portfolio_id = any(string_to_array(${listed(portfolioIds)}, E'\\n'))
      )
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
    ),
    docs as (
      select d.id from vault_doc d
      where ${inherit} and d.user_id = ${ownerId} and not d.deleted
        and d.portfolio_id = any(string_to_array(${listed(portfolioIds)}, E'\\n'))
        and not exists (
          select 1 from workspace_doc_default g
          where g.owner_id = d.user_id and g.doc_id = d.id and g.access = 'none'
        )
    ),
    docs_gone as (
      delete from workspace_doc_access x using docs d
      where x.owner_id = ${ownerId} and x.doc_id = d.id and x.access <> 'none'
        and not exists (select 1 from above a where a.user_id = x.user_id)
    ),
    docs_all_gone as (
      delete from workspace_doc_default x using docs d
      where x.owner_id = ${ownerId} and x.doc_id = d.id
    )
    insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
    select ${ownerId}, id, ${access}, ${inherit}
    from unnest(string_to_array(${listed(portfolioIds)}, E'\\n')) as t(id)
    on conflict (owner_id, portfolio_id)
      do update set access = excluded.access, inherit = excluded.inherit
  `;
}

/**
 * Leave everything inside a folder with exactly its permissions, the organization's and each
 * person's, whatever it had before: the folders get them, also those created later, and the
 * documents follow their folder again (ownDocuments in workspaceReach says how many had their
 * own). What is in the trash keeps its own: restored, nobody finds it more open than it was.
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
    docs as (
      select d.id from vault_doc d join target t on d.portfolio_id = t.id
      where d.user_id = ${ownerId} and not d.deleted
    ),
    docs_gone as (
      delete from workspace_doc_access x using docs d
      where x.owner_id = ${ownerId} and x.doc_id = d.id
    ),
    docs_all_gone as (
      delete from workspace_doc_default x using docs d
      where x.owner_id = ${ownerId} and x.doc_id = d.id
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

/**
 * Whether a folder's access goes to its subfolders, how many it has, and how many documents in
 * it or inside it have an access of their own.
 */
export async function workspaceReach(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<{ replicated: boolean; subfolders: number; ownDocuments: number }> {
  const rows = await sql<{ replicated: unknown; subfolders: unknown; documents: unknown }>`
    with recursive tree(id) as (
      select ${portfolioId}::text
      union
      select p.id from vault_portfolio p join tree t on p.parent_id = t.id
      where p.user_id = ${ownerId} and not p.deleted
    )
    select (select count(*) - 1 from tree) as subfolders,
      (
        select count(*) from (
          select doc_id from workspace_doc_access where owner_id = ${ownerId}
          union
          select doc_id from workspace_doc_default where owner_id = ${ownerId}
        ) o
        join vault_doc d on d.user_id = ${ownerId} and d.id = o.doc_id and not d.deleted
        join tree t on t.id = d.portfolio_id
      ) as documents,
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
    ownDocuments: Number(rows[0]?.documents ?? 0),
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
  return levelOf(rows[0]?.access);
}

/** Give a person an access of their own in these documents; null: they follow the rest. */
export async function setDocumentAccess(
  sql: Sql,
  ownerId: string,
  docIds: readonly string[],
  userId: string,
  access: OwnLevel | null,
): Promise<void> {
  if (access === null) {
    await sql`
      delete from workspace_doc_access
      where owner_id = ${ownerId} and user_id = ${userId}
        and doc_id = any(string_to_array(${listed(docIds)}, E'\\n'))
    `;
    return;
  }
  await sql`
    insert into workspace_doc_access (owner_id, doc_id, user_id, access)
    select ${ownerId}, id, ${userId}, ${access}
    from unnest(string_to_array(${listed(docIds)}, E'\\n')) as t(id)
    on conflict (owner_id, doc_id, user_id) do update set access = excluded.access
  `;
}

/** What everyone without an access of their own has in these documents; null: their folder's. */
export async function setDocumentDefault(
  sql: Sql,
  ownerId: string,
  docIds: readonly string[],
  access: OwnLevel | null,
): Promise<void> {
  if (access === null) {
    await sql`
      delete from workspace_doc_default
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${listed(docIds)}, E'\\n'))
    `;
    return;
  }
  await sql`
    insert into workspace_doc_default (owner_id, doc_id, access)
    select ${ownerId}, id, ${access}
    from unnest(string_to_array(${listed(docIds)}, E'\\n')) as t(id)
    on conflict (owner_id, doc_id) do update set access = excluded.access
  `;
}

/** These documents go back to their folder's permissions, for everyone. */
export async function clearDocumentAccess(
  sql: Sql,
  ownerId: string,
  docIds: readonly string[],
): Promise<void> {
  await sql`
    with people as (
      delete from workspace_doc_access
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${listed(docIds)}, E'\\n'))
    )
    delete from workspace_doc_default
    where owner_id = ${ownerId} and doc_id = any(string_to_array(${listed(docIds)}, E'\\n'))
  `;
}

/**
 * Give a document exactly the own permissions of another: what is made from a document (its
 * copy for signing, a file attached to a table) is not more open than it. Asked before the new
 * one is stored, so there is no moment in which it follows the folder.
 */
export async function copyDocumentAccess(
  sql: Sql,
  ownerId: string,
  fromId: string,
  toId: string,
): Promise<void> {
  await clearDocumentAccess(sql, ownerId, [toId]);
  await sql`
    with people as (
      insert into workspace_doc_access (owner_id, doc_id, user_id, access)
      select owner_id, ${toId}, user_id, access from workspace_doc_access
      where owner_id = ${ownerId} and doc_id = ${fromId}
      on conflict (owner_id, doc_id, user_id) do update set access = excluded.access
    )
    insert into workspace_doc_default (owner_id, doc_id, access)
    select owner_id, ${toId}, access from workspace_doc_default
    where owner_id = ${ownerId} and doc_id = ${fromId}
    on conflict (owner_id, doc_id) do update set access = excluded.access
  `;
}

/**
 * A document takes the place of another, as when a program saves by writing a new file and
 * giving it the old one's name. In the same folder and without permissions of its own it gets
 * exactly the other's; otherwise nobody gets more than either of them gave.
 */
export async function replaceDocumentAccess(
  sql: Sql,
  ownerId: string,
  oldId: string,
  newId: string,
  sameFolder: boolean,
): Promise<void> {
  if (oldId === newId) return;
  const rows = await sql<{ doc_id: string }>`
    select doc_id from workspace_doc_access
    where owner_id = ${ownerId} and doc_id in (${oldId}, ${newId})
    union
    select doc_id from workspace_doc_default
    where owner_id = ${ownerId} and doc_id in (${oldId}, ${newId})
  `;
  const own = new Set(rows.map((row) => row.doc_id));
  if (!own.has(oldId)) return;
  if (sameFolder && !own.has(newId)) await copyDocumentAccess(sql, ownerId, oldId, newId);
  else await sql`select workspace_document_narrow(${ownerId}, ${newId}, ${oldId})`;
}

/** What a document has for everyone on its own; null when it follows its folder. */
export async function documentDefault(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<OwnLevel | null> {
  const rows = await sql<{ access: OwnLevel }>`
    select access from workspace_doc_default
    where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  return rows[0]?.access ?? null;
}
