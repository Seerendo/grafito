import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  APP_MIME,
  appText,
  cleanDesign,
  emptyAppFile,
  isAppName,
  MAX_PAGES,
  MAX_TABLES,
  type AppDesign,
} from "@/domain/vault/app";
import { proposedPage } from "@/domain/vault/propose";
import { MAX_ROWS, type CellValue, type TableField, type TableRow } from "@/domain/vault/table";
import type { Document } from "@/domain/vault/types";
import { readFields, safeJson } from "./table-fields";
import { cellLabels, type CellLabels, type Viewer } from "./table-refs";
import { pushChanges, VaultError } from "./vault";

/**
 * Applications: their design, and the rows they show. Opening one only reads: the tables are
 * not indexed again, and of each one only the columns the page shows are sent.
 * app.functions.ts enforces access; see domain/vault/app.ts.
 */

export async function appDocument(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<{ title: string } | null> {
  const rows = await sql<{ title: string; file_name: string | null }>`
    select title, file_name from vault_doc
    where user_id = ${ownerId} and id = ${docId} and not deleted limit 1
  `;
  return rows[0] && isAppName(rows[0].file_name ?? "") ? { title: rows[0].title } : null;
}

export async function readDesign(sql: Sql, ownerId: string, docId: string): Promise<AppDesign> {
  const rows = await sql<{ layout: string | null }>`
    select layout from data_meta where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  return cleanDesign(safeJson(rows[0]?.layout ?? ""));
}

/** Save what was made from revision `design.rev`; null when another one was saved meanwhile. */
export async function saveDesign(
  sql: Sql,
  ownerId: string,
  docId: string,
  design: AppDesign,
): Promise<AppDesign | null> {
  return sql.transaction(async (tx) => {
    await tx`
      insert into data_meta (owner_id, doc_id, derived_links) values (${ownerId}, ${docId}, '[]')
      on conflict (owner_id, doc_id) do nothing
    `;
    await tx`
      select 1 from data_meta where owner_id = ${ownerId} and doc_id = ${docId} for update
    `;
    const now = await readDesign(tx, ownerId, docId);
    if (now.rev !== design.rev) return null;
    const next = cleanDesign({ ...design, rev: now.rev + 1 });
    await tx`
      update data_meta set layout = ${JSON.stringify(next)}, search_text = ${appText(next)},
        changed_at = ${Date.now()}
      where owner_id = ${ownerId} and doc_id = ${docId}
    `;
    await tx`delete from content_index where user_id = ${ownerId} and doc_id = ${docId}`;
    return next;
  });
}

/** Rows of a table with some of its columns, or with all of them. */
export async function readColumns(
  sql: Sql,
  ownerId: string,
  tableId: string,
  columns: readonly string[] | null,
  viewer: Viewer,
): Promise<CellLabels & { fields: TableField[]; rows: TableRow[]; at: number }> {
  const at = Date.now();
  const fields = await readFields(sql, ownerId, tableId);
  type Row = { id: string; position: unknown; cells: unknown };
  const found = columns
    ? await sql<Row>`
        select id, position, (
          select coalesce(jsonb_object_agg(cell.key, cell.value), '{}'::jsonb)
          from jsonb_each(cells) cell
          where cell.key = any(string_to_array(${columns.join("\n")}, ${"\n"}))
        ) as cells
        from data_row where owner_id = ${ownerId} and doc_id = ${tableId} and not deleted
        order by position limit ${MAX_ROWS}
      `
    : await sql<Row>`
        select id, position, cells from data_row
        where owner_id = ${ownerId} and doc_id = ${tableId} and not deleted
        order by position limit ${MAX_ROWS}
      `;
  const rows = found.map((row): TableRow => ({
    id: row.id,
    position: Number(row.position),
    cells: ((typeof row.cells === "string" ? safeJson(row.cells) : row.cells) ?? {}) as Record<
      string,
      CellValue
    >,
    updatedAt: 0,
    updatedBy: "",
  }));
  const shown = columns ? fields.filter((field) => columns.includes(field.id)) : fields;
  return { at, fields, rows, ...(await cellLabels(sql, ownerId, shown, rows, viewer)) };
}

/**
 * Add a page for each of these tables, already made from its columns (domain/vault/propose.ts).
 * Null when somebody saved another design meanwhile.
 */
export async function proposePages(
  sql: Sql,
  ownerId: string,
  docId: string,
  tables: readonly { id: string; title: string; ownerId?: string }[],
): Promise<AppDesign | null> {
  const design = await readDesign(sql, ownerId, docId);
  const pages = [...design.pages];
  for (const table of tables) {
    const fields = await readFields(sql, table.ownerId ?? ownerId, table.id);
    if (fields.length) pages.push(proposedPage({ ...table, fields }, randomUUID));
  }
  if (pages.length > MAX_PAGES)
    throw new VaultError(`Como mucho ${MAX_PAGES} páginas por aplicación.`, 409);
  const chosen = [
    ...design.tables,
    ...tables
      .filter(({ id }) => !design.tables.some((table) => table.tableId === id))
      .map(({ id, ownerId: of }) => ({
        tableId: id,
        ...(of && of !== ownerId ? { ownerId: of } : {}),
      })),
  ];
  if (new Set(chosen.map(({ tableId }) => tableId)).size > MAX_TABLES)
    throw new VaultError(`Como mucho ${MAX_TABLES} tablas por aplicación.`, 409);
  return saveDesign(sql, ownerId, docId, cleanDesign({ ...design, pages, tables: chosen }));
}

/** Create the .aplicacion vault file, without pages. */
export async function createApp(
  sql: Sql,
  userId: string,
  input: { title: string; portfolioId: string | null; actor: string },
): Promise<{ id: string; title: string }> {
  if (input.portfolioId) {
    const found = await sql<{ id: string }>`
      select id from vault_portfolio
      where user_id = ${userId} and id = ${input.portfolioId} and not deleted limit 1
    `;
    if (!found[0]) throw new VaultError("Ese portafolio no existe.", 404);
  }
  const title =
    input.title
      .replace(/\.aplicacion$/i, "")
      .replace(/[\\/]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180) || "Aplicación";
  const bytes = Buffer.from(emptyAppFile(), "utf8");
  const { checkSpace } = await import("./space");
  const full = await checkSpace(sql, {
    ownerId: userId,
    portfolioId: input.portfolioId,
    uploaderId: userId,
    bytes: bytes.byteLength,
  });
  if (full) throw new VaultError(full, 413);
  const { newFileKey } = await import("./files");
  const { putBlob } = await import("./blobs");
  const key = newFileKey(userId);
  await putBlob(sql, key, bytes, APP_MIME);
  const now = Date.now();
  const doc: Document = {
    id: randomUUID(),
    title,
    portfolioId: input.portfolioId,
    kind: "file",
    content: "",
    file: { name: `${title}.aplicacion`, mime: APP_MIME, key, size: bytes.byteLength },
    links: [],
    pinned: false,
    createdAt: now,
    updatedAt: now,
    createdBy: input.actor,
    updatedBy: input.actor,
  };
  await pushChanges(sql, userId, {
    docs: [doc],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
  });
  return { id: doc.id, title };
}
