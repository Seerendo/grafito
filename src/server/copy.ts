import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import type { ManualLink } from "@/domain/vault/types";
import { copiedText, copyName } from "@/domain/vault/copy-name";
import { descendantIds } from "@/domain/vault/portfolios";
import { isAppName } from "@/domain/vault/app";
import { isTableName } from "@/domain/vault/table";
import { LEVELS } from "@/domain/classification";
import { deleteBlob, putBlob, readBlob } from "./blobs";
import { classesOf } from "./classification";
import { recordVersion } from "./history";
import { newFileKey } from "./files";
import { checkSpace } from "./space";
import { renameInTables } from "./table-ids";
import { freeTitle, nextRevision, VaultError } from "./vault";

/**
 * Copy documents and folders of a vault into one of its folders, as copy and paste does: the
 * copies have files of their own, and tables their columns, rows and views, and applications
 * their pages. Versions, comments,
 * signatures, forms and shares stay with the originals.
 */

export type CopyItems = { documents: string[]; portfolios: string[] };

/** More than this is not one paste: the request would take too long. */
const MAX_DOCS = 1000;
const MAX_BYTES = 2 * 1024 ** 3;
/** Files copied at once; each is held whole in memory. */
const LANES = 2;

const NEW_LINE = "\n";
const list = (ids: readonly string[]) => ids.join(NEW_LINE);

export async function copyItems(
  sql: Sql,
  input: { ownerId: string; items: CopyItems; to: string | null; actor: string },
): Promise<{ documents: number; portfolios: number }> {
  const { ownerId, items, to, actor } = input;
  const folders = (
    await sql<{
      id: string;
      name: string;
      parent_id: string | null;
      links_json: string;
      color: string;
    }>`
      select id, name, parent_id, links_json, color from vault_portfolio
      where user_id = ${ownerId} and not deleted
    `
  ).map((row) => ({ ...row, parentId: row.parent_id }));
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  if (to && !byId.has(to)) throw new VaultError("Ese portafolio no existe.", 404);
  const chosen = items.portfolios.filter((id) => byId.has(id));
  const inside = new Set<string>();
  for (const id of chosen) for (const below of descendantIds(folders, id)) inside.add(below);
  const tops = new Set(chosen.filter((id) => !inside.has(byId.get(id)!.parentId ?? "")));
  const docs = await sql<{
    id: string;
    title: string;
    kind: "markdown" | "file";
    portfolio_id: string | null;
    content: string;
    file_name: string | null;
    file_mime: string | null;
    file_key: string | null;
    file_size: unknown;
    links_json: string | null;
  }>`
    select id, title, kind, portfolio_id, content, file_name, file_mime, file_key, file_size, links_json
    from vault_doc
    where user_id = ${ownerId} and not deleted
      and (id = any(string_to_array(${list(items.documents)}, ${NEW_LINE}))
        or portfolio_id = any(string_to_array(${list([...inside])}, ${NEW_LINE})))
    order by created_at limit ${MAX_DOCS + 1}
  `;
  if (docs.length + inside.size === 0) throw new VaultError("Eso ya no está.", 404);
  const bytes = docs.reduce((sum, doc) => sum + Number(doc.file_size ?? 0), 0);
  if (docs.length > MAX_DOCS || bytes > MAX_BYTES)
    throw new VaultError("Es demasiado para copiarlo de una vez. Cópialo por partes.", 413);
  const full = await checkSpace(sql, {
    ownerId,
    portfolioId: to,
    uploaderId: ownerId,
    bytes,
  });
  if (full) throw new VaultError(full, 413);

  const classes = await classesOf(sql, ownerId);
  const strict = (folder: string | null) => LEVELS.indexOf(classes.level(folder));
  // A folder takes its level along; a document on its own has nowhere to keep it.
  if (
    classes.any &&
    docs.some((doc) => !inside.has(doc.portfolio_id ?? "") && strict(doc.portfolio_id) > strict(to))
  )
    throw new VaultError("Ahí quedaría con una clasificación menos estricta.", 403);

  const docIds = new Map(docs.map((doc) => [doc.id, randomUUID()]));
  const folderIds = new Map([...inside].map((id) => [id, randomUUID()]));
  const keys = await copyFiles(sql, ownerId, docs);
  try {
    await sql.transaction(async (tx) => {
      const rev = await nextRevision(tx, ownerId);
      const linksOf = (json: string | null) =>
        JSON.stringify(
          (JSON.parse(json || "[]") as ManualLink[]).map((link) => {
            const ids = link.target === "portfolio" ? folderIds : docIds;
            const target = link.shareId ? undefined : ids.get(link.targetId);
            return target ? { ...link, targetId: target } : link;
          }),
        );
      const names = new Set(
        folders
          .filter((folder) => folder.parentId === to)
          .map((folder) => folder.name.toLowerCase()),
      );
      for (const [id, next] of folderIds) {
        const folder = byId.get(id)!;
        const top = tops.has(id);
        const name = top ? copyName(folder.name, names) : folder.name;
        await tx`
          insert into vault_portfolio (user_id, id, name, parent_id, rev, deleted, links_json, color)
          values (${ownerId}, ${next}, ${name}, ${top ? to : folderIds.get(folder.parentId!)!},
            ${rev}, false, ${linksOf(folder.links_json)}, ${folder.color})
        `;
        await tx`
          insert into folder_class (owner_id, portfolio_id, level, set_by)
          select owner_id, ${next}, level, set_by from folder_class
          where owner_id = ${ownerId} and portfolio_id = ${id}
        `;
        if (top && classes.any && strict(id) > strict(to))
          await tx`
            insert into folder_class (owner_id, portfolio_id, level, set_by)
            values (${ownerId}, ${next}, ${classes.level(id)}, ${ownerId})
            on conflict (owner_id, portfolio_id) do update set level = excluded.level
          `;
      }
      const beside = await tx<{ title: string }>`
        select title from vault_doc where user_id = ${ownerId} and not deleted and kind = 'file'
          and coalesce(portfolio_id, '') = ${to ?? ""}
      `;
      const titles = new Set(beside.map((row) => row.title.toLowerCase()));
      const now = Date.now();
      for (const doc of docs) {
        const next = docIds.get(doc.id)!;
        const top = !inside.has(doc.portfolio_id ?? "");
        let title = doc.title;
        let content = doc.content;
        // Notes are linked by title, so no two have the same one; files only among neighbors.
        if (doc.kind === "markdown") {
          title = await freeTitle(tx, ownerId, `${doc.title} copia`);
          content = copiedText(content, doc.title, title);
        } else if (top) title = copyName(doc.title, titles);
        const extension = /\.[^.\s]{1,10}$/.exec(doc.file_name ?? "")?.[0] ?? "";
        const fileName =
          doc.file_name === null || title === doc.title
            ? doc.file_name
            : title.toLowerCase().endsWith(extension.toLowerCase())
              ? title
              : `${title}${extension}`;
        await tx`
          insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime,
            file_key, file_size, links_json, pinned, created_at, updated_at, created_by, updated_by,
            uploaded_by, rev, deleted)
          values (${ownerId}, ${next}, ${title}, ${doc.kind},
            ${top ? to : folderIds.get(doc.portfolio_id!)!}, ${content}, ${fileName}, ${doc.file_mime},
            ${keys.get(doc.id) ?? null}, ${doc.file_size === null ? null : Number(doc.file_size)},
            ${linksOf(doc.links_json)}, false, ${now}, ${now}, ${actor}, ${actor},
            ${doc.kind === "file" ? ownerId : null}, ${rev}, false)
        `;
        if (doc.kind === "markdown")
          await recordVersion(tx, ownerId, { id: next, title, content, author: actor, at: now });
      }
      await copyTables(
        tx,
        ownerId,
        docs
          .filter(({ file_name: name }) => isTableName(name ?? "") || isAppName(name ?? ""))
          .map((doc) => doc.id),
        docIds,
        folderIds,
        actor,
      );
    });
  } catch (error) {
    for (const key of keys.values()) await deleteBlob(sql, key).catch(() => undefined);
    throw error;
  }
  return { documents: docs.length, portfolios: inside.size };
}

/** A file of its own for each copy; none is left behind when one fails. */
async function copyFiles(
  sql: Sql,
  ownerId: string,
  docs: { id: string; title: string; file_key: string | null; file_mime: string | null }[],
): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  const waiting = docs.filter((doc) => doc.file_key);
  const lane = async () => {
    for (let doc = waiting.shift(); doc; doc = waiting.shift()) {
      const bytes = await readBlob(sql, doc.file_key!);
      if (!bytes) throw new VaultError(`No se pudo leer «${doc.title}».`, 409);
      const key = newFileKey(ownerId);
      keys.set(doc.id, key);
      await putBlob(sql, key, bytes, doc.file_mime ?? "application/octet-stream");
    }
  };
  const done = await Promise.allSettled(Array.from({ length: LANES }, lane));
  const failed = done.find((result) => result.status === "rejected");
  if (failed) {
    for (const key of keys.values()) await deleteBlob(sql, key).catch(() => undefined);
    throw failed.reason;
  }
  return keys;
}

async function copyTables(
  sql: Sql,
  ownerId: string,
  tables: string[],
  docIds: Map<string, string>,
  folderIds: Map<string, string>,
  actor: string,
): Promise<void> {
  const now = Date.now();
  for (const id of tables) {
    const next = docIds.get(id)!;
    await sql`
      insert into data_field (owner_id, doc_id, id, name, type, options, position, width)
      select owner_id, ${next}, id, name, type, options, position, width from data_field
      where owner_id = ${ownerId} and doc_id = ${id}
    `;
    await sql`
      insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
      select owner_id, ${next}, id, position, cells, ${now}, ${now}, ${actor} from data_row
      where owner_id = ${ownerId} and doc_id = ${id} and not deleted
    `;
    await sql`
      insert into data_meta (owner_id, doc_id, derived_links, search_text, layout)
      select owner_id, ${next}, derived_links, search_text, layout from data_meta
      where owner_id = ${ownerId} and doc_id = ${id}
    `;
  }
  await renameInTables(
    sql,
    ownerId,
    tables.map((id) => docIds.get(id)!),
    [...docIds, ...folderIds],
  );
}
