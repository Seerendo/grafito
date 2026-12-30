import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import type { ManualLink } from "@/domain/vault/types";
import { descendantIds } from "@/domain/vault/portfolios";
import { LEVELS, type Level } from "@/domain/classification";
import { closeAppLinks, personName } from "./access-trace";
import { classesOf } from "./classification";
import { archiveShare } from "./share";
import { checkSpace, userLimit, userUsage, formatBytes } from "./space";
import { renameInTables } from "./table-ids";
import { detachLinks, freeTitle, nextRevision, VaultError } from "./vault";
import { grantFolderCreator } from "./workspace-access";

/**
 * Give documents and folders of one's own vault to another person: they leave it and appear in
 * the Carpeta Personal of the other, with their versions, comments, signatures, table rows and
 * forms. Who they were shared with keeps them; the shares are now the new owner's.
 */

export type TransferItems = { documents: string[]; portfolios: string[] };

const NEW_LINE = "\n";
const list = (ids: readonly string[]) => ids.join(NEW_LINE);

/** Rows that go with a document: table, column of the owner, column of the document. */
const WITH_DOCUMENT = [
  ["vault_doc_version", "user_id", "doc_id"],
  ["doc_comment", "owner_id", "doc_id"],
  ["doc_signature", "owner_id", "doc_id"],
  ["doc_signature_file", "owner_id", "doc_id"],
  ["doc_signature_stamp", "owner_id", "doc_id"],
  ["doc_signature_copy", "owner_id", "doc_id"],
  ["doc_signature_document", "owner_id", "doc_id"],
  ["data_field", "owner_id", "doc_id"],
  ["data_row", "owner_id", "doc_id"],
  ["data_row_history", "owner_id", "doc_id"],
  ["data_meta", "owner_id", "doc_id"],
  ["data_form", "owner_id", "doc_id"],
  ["app_link", "owner_id", "doc_id"],
  ["data_form_invite", "owner_id", "doc_id"],
  ["mail_archive_reference", "document_owner_id", "document_id"],
  ["work_document", "owner_id", "doc_id"],
] as const;

/** Read again from the documents themselves: the search text of the previous owner goes. */
const READ_AGAIN = [
  ["doc_index", "user_id", "doc_id"],
  ["content_index", "user_id", "doc_id"],
  ["published_doc", "owner_id", "doc_id"],
] as const;

/** A folder of a workspace, instead of the Carpeta Personal of a person. */
export type Into = { folderId: string; mover: string; grantMover: boolean };

type Transfer = { from: string; to: string; items: TransferItems; into?: Into };

/**
 * Move documents and folders of one's own vault to a folder of a workspace. They become the
 * organization's: whoever sees that folder sees them, the shares and links they had end, and
 * what they take counts for the workspace.
 */
export const moveToWorkspaceFolder = (
  sql: Sql,
  input: Transfer & { into: Into },
): Promise<{ documents: number; portfolios: number; titles: string[] }> =>
  sql.transaction((tx) => transfer(tx, input));

export async function transferItems(
  sql: Sql,
  input: Omit<Transfer, "into">,
): Promise<{ documents: number; portfolios: number; titles: string[] }> {
  return sql.transaction((tx) => transfer(tx, input));
}

async function transfer(
  sql: Sql,
  { from, to, items, into }: Transfer,
): Promise<{ documents: number; portfolios: number; titles: string[] }> {
  // Both vaults are held until the end, always in the same order.
  const revisions = new Map<string, number>();
  for (const owner of [from, to].sort()) revisions.set(owner, await nextRevision(sql, owner));
  const leaving = revisions.get(from)!;
  const arriving = revisions.get(to)!;

  const folders = (
    await sql<{ id: string; name: string; parent_id: string | null; links_json: string }>`
      select id, name, parent_id, links_json from vault_portfolio
      where user_id = ${from} and not deleted
    `
  ).map((row) => ({ ...row, parentId: row.parent_id }));
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const asked = new Set(items.portfolios.filter((id) => byId.has(id)));
  const moving = new Set<string>();
  for (const id of asked) for (const inside of descendantIds(folders, id)) moving.add(inside);
  // A folder chosen together with the one it is in goes inside it.
  const tops = [...asked].filter((id) => !moving.has(byId.get(id)!.parentId ?? ""));

  const docs = await sql<{
    id: string;
    title: string;
    kind: string;
    portfolio_id: string | null;
    file_name: string | null;
    file_size: unknown;
    links_json: string | null;
  }>`
    select id, title, kind, portfolio_id, file_name, file_size, links_json from vault_doc
    where user_id = ${from} and not deleted
      and (id = any(string_to_array(${list(items.documents)}, ${NEW_LINE}))
        or portfolio_id = any(string_to_array(${list([...moving])}, ${NEW_LINE})))
  `;
  if (docs.length + moving.size === 0) throw new VaultError("Eso ya no está.", 404);

  const classes = await classesOf(sql, from);
  const strict = (level: Level) => LEVELS.indexOf(level);
  const target = into ? (await classesOf(sql, to)).level(into.folderId) : classes.level(null);
  if (into) {
    const there = await sql`
      select 1 from vault_portfolio
      where user_id = ${to} and id = ${into.folderId} and not deleted
    `;
    if (!there.length) throw new VaultError("Ese portafolio ya no está.", 404);
    if (
      docs.some(
        (doc) =>
          !moving.has(doc.portfolio_id ?? "") &&
          strict(target) < strict(classes.level(doc.portfolio_id)),
      )
    )
      throw new VaultError("Ahí quedaría con una clasificación menos estricta.", 403);
  } else if (
    classes.any &&
    docs.some(
      (doc) =>
        !moving.has(doc.portfolio_id ?? "") &&
        classes.level(doc.portfolio_id) !== classes.level(null),
    )
  )
    throw new VaultError(
      "Está en una carpeta clasificada: transfiere la carpeta, para que conserve su clasificación.",
      403,
    );

  const bytes = docs.reduce((sum, doc) => sum + Number(doc.file_size ?? 0), 0);
  const limit = into ? { bytes: null } : await userLimit(sql, to);
  if (into && bytes > 0) {
    const full = await checkSpace(sql, {
      ownerId: to,
      portfolioId: into.folderId,
      uploaderId: into.mover,
      bytes,
    });
    if (full) throw new VaultError(full, 413);
  }
  if (bytes > 0 && limit.bytes !== null) {
    const used = await userUsage(sql, to);
    if (used + bytes > limit.bytes)
      throw new VaultError(
        `No le queda espacio personal: usa ${formatBytes(used)} de ${formatBytes(limit.bytes)}.`,
        413,
      );
  }

  const docIds = await freeIds(
    sql,
    to,
    "vault_doc",
    docs.map((doc) => doc.id),
  );
  const folderIds = await freeIds(sql, to, "vault_portfolio", [...moving]);
  const names = await takenNames(sql, to, into?.folderId ?? null);
  if (into) await endShares(sql, from, docs, moving);
  const titles: string[] = [];

  // What stays loses its links to what goes; those in the trash of links are not coming back.
  const gone = [...moving, ...docs.map((doc) => doc.id)];
  await detachLinks(sql, from, gone, leaving, Date.now());
  await sql`
    delete from trash_link where user_id = ${from}
      and (target_id = any(string_to_array(${list(gone)}, ${NEW_LINE}))
        or source_id = any(string_to_array(${list(gone)}, ${NEW_LINE})))
  `;
  /** Links among what goes are kept; those to what stays would lead nowhere. */
  const linksOf = (json: string | null) =>
    JSON.stringify(
      (JSON.parse(json || "[]") as ManualLink[]).flatMap((link) => {
        if (link.shareId) return [];
        const target = (link.target === "portfolio" ? folderIds : docIds).get(link.targetId);
        return target ? [{ ...link, targetId: target }] : [];
      }),
    );

  const now = Date.now();
  for (const id of moving) {
    const folder = byId.get(id)!;
    const top = tops.includes(id);
    const name = top ? names.folder(folder.name) : folder.name;
    if (top) titles.push(name);
    const parent = top ? null : folderIds.get(folder.parentId!)!;
    await sql`
      update vault_portfolio set user_id = ${to}, id = ${folderIds.get(id)!}, name = ${name},
        parent_id = ${parent}, rev = ${arriving}, links_json = ${linksOf(folder.links_json)}
      where user_id = ${from} and id = ${id}
    `;
    // The browsers of who gave it learn that it is gone. It is in no trash.
    await sql`
      insert into vault_portfolio (user_id, id, name, parent_id, rev, deleted, deleted_at)
      values (${from}, ${id}, ${folder.name}, null, ${leaving}, true, null)
    `;
    // The strictest level of the folders it was in goes with it.
    const level = classes.level(id);
    if (top && (level !== classes.level(null) || strict(target) < strict(level)))
      await sql`
        insert into folder_class (owner_id, portfolio_id, level, set_by)
        values (${from}, ${id}, ${level}, ${from})
        on conflict (owner_id, portfolio_id) do update set level = excluded.level
      `;
  }
  // Now, with all that is inside in its place: what the folder it enters gives to its subfolders
  // reaches every one of them (migration 0067).
  if (into)
    await sql`
      update vault_portfolio set parent_id = ${into.folderId}
      where user_id = ${to}
        and id = any(string_to_array(${list(tops.map((id) => folderIds.get(id)!))}, ${NEW_LINE}))
    `;
  // Remove private references before changing the owner. Unfollowing clears the
  // source's queue by cascade. Another watch can still point at a departing target.
  const all = list(docs.map((doc) => doc.id));
  if (docs.length) {
    await sql`delete from discovery_watch where user_id=${from}
      and source=any(string_to_array(${all},${NEW_LINE}))`;
    await sql`delete from discovery_alert where user_id=${from}
      and target=any(string_to_array(${all},${NEW_LINE}))`;
    await sql`delete from vault_derivation where user_id=${from}
      and (child=any(string_to_array(${all},${NEW_LINE})) or parent=any(string_to_array(${all},${NEW_LINE})))`;
  }
  for (const doc of docs) {
    const top = !moving.has(doc.portfolio_id ?? "");
    let title = doc.title;
    // Notes are linked by their title, unique in the vault; files, only beside the others.
    if (doc.kind === "markdown") title = await freeTitle(sql, to, doc.title);
    else if (top) title = names.file(doc.title);
    const fileName = doc.file_name && top ? names.fileName(doc.file_name) : doc.file_name;
    if (top) titles.push(title);
    await sql`
      update vault_doc set user_id = ${to}, id = ${docIds.get(doc.id)!}, title = ${title},
        file_name = ${fileName}, portfolio_id = ${top ? (into?.folderId ?? null) : folderIds.get(doc.portfolio_id!)!},
        links_json = ${linksOf(doc.links_json)}, pinned = false, uploaded_by = ${into?.mover ?? null}, rev = ${arriving}
      where user_id = ${from} and id = ${doc.id}
    `;
    await sql`
      insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev, deleted, deleted_at)
      values (${from}, ${doc.id}, ${doc.title}, ${doc.kind}, '', ${now}, ${now}, ${leaving}, true, null)
    `;
  }

  for (const [table, , column] of READ_AGAIN)
    await sql.query(
      `delete from ${table} where ${ownerOf(table)} = $1 and ${column} = any(string_to_array($2, E'\\n'))`,
      [from, all],
    );
  for (const [table, owner, column] of WITH_DOCUMENT)
    await rehome(sql, { table, owner, column, from, to, ids: docIds });
  await rehome(sql, {
    table: "work_document",
    owner: "owner_id",
    column: "doc_id",
    from,
    to,
    ids: folderIds,
    only: "kind = 'portfolio'",
  });
  await rehome(sql, {
    table: "folder_class",
    owner: "owner_id",
    column: "portfolio_id",
    from,
    to,
    ids: folderIds,
  });
  const allFolders = list([...moving]);
  // Space given out inside one's own, and links to one's own repositories, stay behind.
  await sql`delete from space_portfolio where owner_id = ${from}
    and portfolio_id = any(string_to_array(${allFolders}, ${NEW_LINE}))`;
  await sql`delete from git_link where user_id = ${from}
    and portfolio_id = any(string_to_array(${allFolders}, ${NEW_LINE}))`;
  await sql`delete from published_portfolio where owner_id = ${from}
    and portfolio_id = any(string_to_array(${allFolders}, ${NEW_LINE}))`;

  await renameInTables(sql, to, [...docIds.values()], [...docIds, ...folderIds]);
  for (const [id, next] of docIds)
    if (id !== next)
      await sql`
        update doc_signature_document set source_doc_id = ${next}
        where owner_id = ${to} and source_doc_id = ${id}
          and doc_id = any(string_to_array(${list([...docIds.values()])}, ${NEW_LINE}))
      `;
  await rehomeShares(sql, from, to, docIds, folderIds);
  // Whoever brings a folder goes on editing it, as whoever creates one there.
  if (into?.grantMover)
    for (const id of moving) await grantFolderCreator(sql, to, folderIds.get(id)!, into.mover);
  return { documents: docs.length, portfolios: moving.size, titles };
}

/** What was shared by its owner stops being: in a workspace, its folders say who sees it. */
async function endShares(
  sql: Sql,
  from: string,
  docs: readonly { id: string }[],
  folders: ReadonlySet<string>,
): Promise<void> {
  const endedBy = await personName(sql, from);
  const targets = [
    ...docs.map(({ id }) => ({ kind: "document" as const, targetId: id })),
    ...[...folders].map((id) => ({ kind: "portfolio" as const, targetId: id })),
  ];
  for (const target of targets) {
    const shares = await sql<{ id: string }>`
      select id from share_item
      where owner_id = ${from} and kind = ${target.kind} and target_id = ${target.targetId}
    `;
    for (const { id } of shares) {
      await archiveShare(sql, from, id, endedBy);
      await sql`delete from share_item where id = ${id}`;
    }
    if (target.kind === "document") await closeAppLinks(sql, from, target, endedBy);
  }
}

function ownerOf(table: (typeof READ_AGAIN)[number][0]): string {
  return READ_AGAIN.find(([name]) => name === table)![1];
}

/** Give the rows of the documents or folders to the new owner, under their new ids. */
async function rehome(
  sql: Sql,
  input: {
    table: string;
    owner: string;
    column: string;
    from: string;
    to: string;
    ids: Map<string, string>;
    /** Which rows, when the table holds more than these. */
    only?: string;
  },
): Promise<void> {
  const { table, owner, column, from, to, ids } = input;
  const only = input.only ? ` and ${input.only}` : "";
  const same = [...ids].filter(([id, next]) => id === next).map(([id]) => id);
  if (same.length)
    await sql.query(
      `update ${table} set ${owner} = $2
       where ${owner} = $1 and ${column} = any(string_to_array($3, E'\\n'))${only}`,
      [from, to, list(same)],
    );
  for (const [id, next] of ids)
    if (id !== next)
      await sql.query(
        `update ${table} set ${owner} = $2, ${column} = $4 where ${owner} = $1 and ${column} = $3${only}`,
        [from, to, id, next],
      );
}

/**
 * The id each one has in the other vault: its own, unless something else has it there (the
 * sample folders are the same for everyone). What was purged there leaves its id free.
 */
async function freeIds(
  sql: Sql,
  owner: string,
  table: "vault_doc" | "vault_portfolio",
  ids: string[],
): Promise<Map<string, string>> {
  await sql.query(
    `delete from ${table} where user_id = $1 and deleted and deleted_at is null
       and id = any(string_to_array($2, E'\\n'))`,
    [owner, list(ids)],
  );
  const taken = new Set(
    (
      await sql.query<{ id: string }>(
        `select id from ${table} where user_id = $1 and id = any(string_to_array($2, E'\\n'))`,
        [owner, list(ids)],
      )
    ).map((row) => row.id),
  );
  return new Map(ids.map((id) => [id, taken.has(id) ? randomUUID() : id]));
}

/** Names nothing in that place of the other vault (null, its root) has: «Informe», «Informe 2»… */
async function takenNames(sql: Sql, owner: string, place: string | null) {
  const folders = await sql<{ name: string }>`
    select name from vault_portfolio where user_id = ${owner} and not deleted
      and parent_id is not distinct from ${place}
  `;
  const files = await sql<{ title: string; file_name: string | null }>`
    select title, file_name from vault_doc
    where user_id = ${owner} and not deleted and kind = 'file'
      and portfolio_id is not distinct from ${place}
  `;
  const chooser = (names: (string | null)[]) => {
    const taken = new Set(names.map((name) => (name ?? "").toLowerCase()));
    return (name: string) => {
      const [, stem, extension] = /^(.+?)(\.[^.\s]{1,10})?$/s.exec(name) ?? [null, name, ""];
      let free = name;
      for (let index = 2; taken.has(free.toLowerCase()); index += 1)
        free = `${stem} ${index}${extension ?? ""}`;
      taken.add(free.toLowerCase());
      return free;
    };
  };
  return {
    folder: chooser(folders.map((row) => row.name)),
    file: chooser(files.map((row) => row.title)),
    fileName: chooser(files.map((row) => row.file_name)),
  };
}

/** The shares of what goes, with their trail. The new owner needs none on what is theirs. */
async function rehomeShares(
  sql: Sql,
  from: string,
  to: string,
  docIds: Map<string, string>,
  folderIds: Map<string, string>,
): Promise<void> {
  for (const [kind, ids] of [
    ["document", docIds],
    ["portfolio", folderIds],
  ] as const) {
    const arriving = list([...ids.values()]);
    await sql`
      delete from share_item where owner_id = ${to} and kind = ${kind}
        and target_id = any(string_to_array(${arriving}, ${NEW_LINE}))
    `;
    await sql`
      delete from share_public_exclusion where kind = ${kind}
        and target_id = any(string_to_array(${list([...ids.keys()])}, ${NEW_LINE}))
        and share_id in (select id from share_item where owner_id = ${from}
          and not (kind = ${kind} and target_id = any(string_to_array(${list([...ids.keys()])}, ${NEW_LINE}))))
    `;
    await rehome(sql, {
      table: "share_item",
      owner: "owner_id",
      column: "target_id",
      from,
      to,
      ids,
      only: `kind = '${kind}'`,
    });
    const shares = list(
      (
        await sql<{ id: string }>`
          select id from share_item where owner_id = ${to} and kind = ${kind}
            and target_id = any(string_to_array(${arriving}, ${NEW_LINE}))
        `
      ).map((row) => row.id),
    );
    await sql`
      delete from share_grant where user_id = ${to}
        and share_id = any(string_to_array(${shares}, ${NEW_LINE}))
    `;
    await sql`
      delete from share_item s where s.id = any(string_to_array(${shares}, ${NEW_LINE}))
        and s.visibility = 'shared'
        and not exists (select 1 from share_grant g where g.share_id = s.id)
        and not exists (select 1 from share_org_grant g where g.share_id = s.id)
    `;
    await sql`update access_event set owner_id = ${to} where owner_id = ${from}
      and share_id = any(string_to_array(${shares}, ${NEW_LINE}))`;
    await sql`update access_grant_log set owner_id = ${to} where owner_id = ${from}
      and scope = 'share' and scope_id = any(string_to_array(${shares}, ${NEW_LINE}))`;
  }
  await rehome(sql, {
    table: "access_event",
    owner: "owner_id",
    column: "form_doc_id",
    from,
    to,
    ids: docIds,
  });
  await rehome(sql, {
    table: "access_grant_log",
    owner: "owner_id",
    column: "scope_id",
    from,
    to,
    ids: docIds,
    only: "scope = 'form'",
  });
}

/** Who can be given something: someone with a role here, who may have a vault. */
export async function transferTarget(
  sql: Sql,
  userId: string,
): Promise<{ id: string; name: string } | null> {
  const rows = await sql<{ id: string; name: string | null }>`
    select u.id, u.name from "user" u
    where u.id = ${userId} and u.id not in (select owner_id from workspace)
      and (exists (select 1 from app_user_role r
          where r.user_id = u.id and r.source <> 'federation')
        or exists (select 1 from app_admin a where a.user_id = u.id))
  `;
  return rows[0] ? { id: rows[0].id, name: rows[0].name?.trim() || "Sin nombre" } : null;
}

/** The organization whose workspace this account holds; null when it is a person's. */
export async function transferPlace(sql: Sql, ownerId: string): Promise<{ name: string } | null> {
  const rows = await sql<{ name: string }>`
    select o.name from workspace w join app_org o on o.id = w.org_id where w.owner_id = ${ownerId}
  `;
  return rows[0] ?? null;
}
