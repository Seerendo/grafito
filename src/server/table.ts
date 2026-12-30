import { randomBytes, randomUUID } from "node:crypto";
import { placed, type Place } from "../domain/vault/order.ts";
import type { Sql } from "@/lib/db";
import { storableText } from "@/domain/storable";
import {
  allowsMultiple,
  cleanCell,
  cleanFieldCell,
  cleanLayout,
  clampWidth,
  isMultiple,
  duplicateIdentifier,
  FIELD_TYPES,
  identifierKey,
  isPublicField,
  isRefType,
  cellRefs,
  chosenOptions,
  refKey,
  isTableName,
  isVaultRef,
  MAX_FIELDS,
  MAX_FORM_TEXT,
  MAX_ROWS,
  TABLE_MIME,
  emptyTableFile,
  type CellValue,
  type FieldType,
  type FormFieldView,
  type FormInvite,
  type TableField,
  type TableForm,
  type TableLayout,
  type TableRow,
  type VaultRef,
} from "@/domain/vault/table";
import { computeFormulas, type FormulaValue } from "@/domain/vault/formula";
import {
  endFormLink,
  noteAccess,
  readTrail,
  retireExpired,
  type AccessHit,
  type GrantPeriod,
} from "@/server/access-trace";
import type { Document, ManualLink } from "@/domain/vault/types";
import { VaultError, nextRevision, pushChanges } from "./vault";
import { readFields, safeJson } from "./table-fields";
import { cellLabels, namedValue, type CellLabels, type Viewer } from "./table-refs";
import { copyDocumentAccess } from "./workspace-access";
import { moduleOnFor } from "@/server/switches";

export { readFields };

/**
 * Table persistence is scoped by vault owner and document. table.functions.ts enforces access;
 * see migration 0026 and domain/vault/table.ts.
 */

type DataRow = {
  id: string;
  position: unknown;
  cells: unknown;
  updated_at: unknown;
  updated_by: string;
  deleted?: unknown;
};

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === 1;
}

function toRow(row: DataRow): TableRow {
  const cells =
    typeof row.cells === "string"
      ? (JSON.parse(row.cells) as Record<string, CellValue>)
      : ((row.cells ?? {}) as Record<string, CellValue>);
  return {
    id: row.id,
    position: Number(row.position),
    cells,
    updatedAt: Number(row.updated_at),
    updatedBy: row.updated_by,
  };
}

/** Columns and rows; new tables start without columns. */
export async function readTable(
  sql: Sql,
  ownerId: string,
  docId: string,
  viewer: Viewer,
): Promise<
  CellLabels & {
    fields: TableField[];
    rows: TableRow[];
    form: TableForm | null;
    layout: TableLayout;
    at: number;
  }
> {
  const at = Date.now();
  const fields = await readFields(sql, ownerId, docId);
  const rows = await sql<DataRow>`
    select id, position, cells, updated_at, updated_by from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted
    order by position limit ${MAX_ROWS}
  `;
  const mapped = rows.map(toRow);
  await indexTable(sql, ownerId, docId);
  return {
    fields,
    rows: mapped,
    at,
    ...(await cellLabels(sql, ownerId, fields, mapped, viewer)),
    form: await readForm(sql, ownerId, docId),
    layout: await readLayout(sql, ownerId, docId),
  };
}

/** Changes since a timestamp, including deleted rows, for incremental refresh. */
export async function rowsSince(
  sql: Sql,
  ownerId: string,
  docId: string,
  since: number,
  viewer: Viewer,
): Promise<CellLabels & { rows: TableRow[]; deleted: string[]; fields: TableField[]; at: number }> {
  const at = Date.now();
  const changed = await sql<DataRow>`
    select id, position, cells, updated_at, updated_by, deleted from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and updated_at > ${since}
    order by updated_at limit ${MAX_ROWS}
  `;
  const fields = await readFields(sql, ownerId, docId);
  const rows = changed.filter((row) => !flag(row.deleted)).map(toRow);
  return {
    rows,
    deleted: changed.filter((row) => flag(row.deleted)).map((row) => row.id),
    fields,
    ...(await cellLabels(sql, ownerId, fields, rows, viewer)),
    at,
  };
}

export async function saveField(
  sql: Sql,
  ownerId: string,
  docId: string,
  field: Omit<TableField, "position"> & { position?: number },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const name = storableText(field.name).trim().slice(0, 120) || "Columna";
  const type = (FIELD_TYPES as readonly string[]).includes(field.type) ? field.type : "text";
  const choices =
    type === "select"
      ? [
          ...new Set(
            (field.choices ?? []).map((choice) => choice.trim().slice(0, 120)).filter(Boolean),
          ),
        ].slice(0, 100)
      : undefined;
  const related =
    type === "relation" && field.relatedTableId ? field.relatedTableId.slice(0, 80) : undefined;
  const shown = related && field.shownFieldId ? field.shownFieldId.slice(0, 80) : undefined;
  const formula = type === "formula" ? (field.formula ?? "").trim().slice(0, 500) : undefined;
  const existing = await sql<{ id: string; type: string }>`
    select id, type from data_field where owner_id = ${ownerId} and doc_id = ${docId}
  `;
  const current = existing.find((row) => row.id === field.id);
  const before = current
    ? (await readFields(sql, ownerId, docId)).find((item) => item.id === field.id)
    : undefined;
  // A change that does not say keeps what the column held, while it stays the same type.
  const asked = typeof field.multiple === "boolean" ? field.multiple : undefined;
  const kept = before?.type === type ? before.multiple : undefined;
  const multiple = allowsMultiple(type as FieldType) ? (asked ?? kept) : undefined;
  const options = JSON.stringify({
    ...(choices ? { choices } : {}),
    ...(multiple !== undefined ? { multiple } : {}),
    ...(related ? { tableId: related } : {}),
    ...(shown ? { shownFieldId: shown } : {}),
    ...(formula ? { formula } : {}),
  });
  const width =
    field.width === undefined
      ? (before?.width ?? null)
      : field.width === null
        ? null
        : clampWidth(field.width);
  if (!current && existing.length >= MAX_FIELDS)
    return { ok: false, error: `Una tabla tiene como mucho ${MAX_FIELDS} columnas.` };
  // Convert to identifier only when existing values are unique.
  if (current && current.type !== type && type === "identifier") {
    const repeated = duplicateIdentifier(await columnValues(sql, ownerId, docId, field.id));
    if (repeated)
      return { ok: false, error: "Hay valores repetidos: no se puede usar como identificador." };
  }
  const position =
    field.position ??
    (current
      ? undefined
      : (
          await sql<{ next: unknown }>`
      select coalesce(max(position), -1) + 1 as next from data_field where owner_id = ${ownerId} and doc_id = ${docId}
    `
        )[0]?.next);
  await sql`
    insert into data_field (owner_id, doc_id, id, name, type, options, position, width)
    values (${ownerId}, ${docId}, ${field.id}, ${name}, ${type}, ${options},
      ${Number(position ?? 0)}, ${width})
    on conflict (owner_id, doc_id, id) do update set
      name = excluded.name, type = excluded.type, options = excluded.options,
      position = coalesce(${field.position ?? null}, data_field.position), width = excluded.width
  `;
  // Convert or clear values incompatible with a changed column type, or with one value or several.
  const next = { type: type as FieldType, multiple };
  if (current && (current.type !== type || (before && isMultiple(before) !== isMultiple(next))))
    await convertColumn(sql, ownerId, docId, field.id, next);
  const touchesLinks = (kind: string | undefined) =>
    kind === "link" || kind === "file" || kind === "relation";
  if (touchesLinks(current?.type) || touchesLinks(type)) await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
  return { ok: true };
}

async function convertColumn(
  sql: Sql,
  ownerId: string,
  docId: string,
  fieldId: string,
  field: Pick<TableField, "type" | "multiple">,
): Promise<void> {
  const { type } = field;
  const rows = await sql<{ id: string; value: unknown }>`
    select id, cells -> ${fieldId}::text as value from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted and cells ? ${fieldId}::text
  `;
  const now = Date.now();
  for (const row of rows) {
    const raw = typeof row.value === "string" ? safeJson(row.value) : row.value;
    const keepsLists = type === "link" || type === "file" || isRefType(type) || type === "select";
    const value = cleanFieldCell(field, Array.isArray(raw) && !keepsLists ? null : raw);
    await writeCell(sql, ownerId, docId, row.id, fieldId, value, null, now);
  }
}

/** Column values used for identifier uniqueness checks. */
async function columnValues(
  sql: Sql,
  ownerId: string,
  docId: string,
  fieldId: string,
): Promise<unknown[]> {
  const rows = await sql<{ value: unknown }>`
    select cells -> ${fieldId}::text as value from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted and cells ? ${fieldId}::text
  `;
  return rows.map((row) => (typeof row.value === "string" ? safeJson(row.value) : row.value));
}

/** Whether another row has the identifier; empty values do not collide. */
async function identifierTaken(
  sql: Sql,
  ownerId: string,
  docId: string,
  fieldId: string,
  key: string,
  exceptRowId?: string,
): Promise<boolean> {
  if (!key) return false;
  const rows = await sql<{ id: string; value: unknown }>`
    select id, cells -> ${fieldId}::text as value from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted and cells ? ${fieldId}::text
  `;
  for (const row of rows) {
    if (row.id === exceptRowId) continue;
    const raw = typeof row.value === "string" ? safeJson(row.value) : row.value;
    if (identifierKey(cleanCell("identifier", raw)) === key) return true;
  }
  return false;
}

/** Move a column before or after another; every person who opens the table sees the new order. */
export async function moveField(
  sql: Sql,
  ownerId: string,
  docId: string,
  fieldId: string,
  place: Place,
): Promise<TableField[]> {
  const fields = placed(await readFields(sql, ownerId, docId), fieldId, place);
  await sql`
    update data_field f set position = o.n - 1
    from unnest(string_to_array(${fields.map((field) => field.id).join("\n")}, ${"\n"})) with ordinality o(id, n)
    where f.owner_id = ${ownerId} and f.doc_id = ${docId} and f.id = o.id and f.position <> o.n - 1
  `;
  return fields.map((field, position) => ({ ...field, position }));
}

export async function deleteField(
  sql: Sql,
  ownerId: string,
  docId: string,
  fieldId: string,
): Promise<void> {
  const field = (await readFields(sql, ownerId, docId)).find((item) => item.id === fieldId);
  await sql`delete from data_field where owner_id = ${ownerId} and doc_id = ${docId} and id = ${fieldId}`;
  await sql`
    update data_row set cells = cells - ${fieldId}::text, updated_at = ${Date.now()}
    where owner_id = ${ownerId} and doc_id = ${docId} and cells ? ${fieldId}::text
  `;
  if (field?.type === "link" || field?.type === "file" || field?.type === "relation")
    await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
}

/** The last change of each table in this process, so those waiting hold no connection. */
const turns = new Map<string, Promise<unknown>>();

/**
 * Change a table alone, also among several instances: two rows checked at once would both find
 * their identifier free, and both would be written.
 */
export async function alone<T>(
  sql: Sql,
  ownerId: string,
  docId: string,
  change: (sql: Sql) => Promise<T>,
): Promise<T> {
  const key = `${ownerId}/${docId}`;
  const turn = (turns.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() =>
      sql.transaction(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`table:${key}`}, 0))`;
        return change(tx);
      }),
    );
  turns.set(key, turn);
  try {
    return await turn;
  } finally {
    if (turns.get(key) === turn) turns.delete(key);
  }
}

/** Append rows, optionally populated during import, and return created rows. */
export async function addRows(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { cells: Record<string, unknown> }[],
  actor: string,
): Promise<{ ok: true; rows: TableRow[] } | { ok: false; error: string }> {
  const added = await alone(sql, ownerId, docId, (tx) =>
    insertRows(tx, ownerId, docId, input, actor),
  );
  if (!added.ok) return added;
  if (added.linked) await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
  return { ok: true, rows: added.rows };
}

async function insertRows(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { cells: Record<string, unknown> }[],
  actor: string,
): Promise<{ ok: true; rows: TableRow[]; linked: boolean } | { ok: false; error: string }> {
  const fields = await readFields(sql, ownerId, docId);
  const stats = await sql<{ count: unknown; last: unknown }>`
    select count(*) as count, coalesce(max(position), 0) as last from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted
  `;
  if (Number(stats[0]?.count ?? 0) + input.length > MAX_ROWS)
    return { ok: false, error: `Una tabla tiene como mucho ${MAX_ROWS} filas.` };
  for (const field of fields) {
    if (field.type !== "identifier") continue;
    const seen = new Set<string>();
    for (const value of await columnValues(sql, ownerId, docId, field.id)) {
      const key = identifierKey(cleanCell("identifier", value));
      if (key) seen.add(key);
    }
    for (const row of input) {
      const cleaned = cleanCell("identifier", row.cells[field.id]);
      const key = identifierKey(cleaned);
      if (!key || typeof cleaned !== "string") continue;
      if (seen.has(key)) return { ok: false, error: `«${cleaned}» ya está en esta columna.` };
      seen.add(key);
    }
  }
  let position = Number(stats[0]?.last ?? 0);
  const now = Date.now();
  const created: TableRow[] = [];
  for (const row of input) {
    const cells: Record<string, CellValue> = {};
    for (const field of fields) {
      const value = cleanFieldCell(field, row.cells[field.id]);
      if (value !== null) cells[field.id] = value;
    }
    position += 1;
    const id = randomUUID();
    await sql`
      insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
      values (${ownerId}, ${docId}, ${id}, ${position}, ${JSON.stringify(cells)}::jsonb, ${now}, ${now}, ${actor})
    `;
    created.push({ id, position, cells, updatedAt: now, updatedBy: actor });
    await rememberRow(
      sql,
      ownerId,
      docId,
      id,
      actor,
      "create",
      diffCells({}, cells),
      now + created.length,
    );
  }
  return {
    ok: true,
    rows: created,
    linked: fields.some((field) => field.type === "link" || field.type === "file"),
  };
}

async function writeCell(
  sql: Sql,
  ownerId: string,
  docId: string,
  rowId: string,
  fieldId: string,
  value: CellValue,
  actor: string | null,
  now: number,
): Promise<void> {
  // Update only this cell so concurrent edits to other cells survive.
  if (value === null) {
    await sql`
      update data_row set cells = cells - ${fieldId}::text, updated_at = ${now}, updated_by = coalesce(${actor}, updated_by)
      where owner_id = ${ownerId} and doc_id = ${docId} and id = ${rowId} and not deleted
    `;
    return;
  }
  await sql`
    update data_row set cells = cells || jsonb_build_object(${fieldId}::text, ${JSON.stringify(value)}::jsonb),
      updated_at = ${now}, updated_by = coalesce(${actor}, updated_by)
    where owner_id = ${ownerId} and doc_id = ${docId} and id = ${rowId} and not deleted
  `;
}

export async function updateCell(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { rowId: string; fieldId: string; value: unknown },
  actor: string,
): Promise<{ ok: true; row: TableRow } | { ok: false; error: string }> {
  const field = (await readFields(sql, ownerId, docId)).find((item) => item.id === input.fieldId);
  if (!field) return { ok: false, error: "Esa columna ya no existe." };
  if (field.type === "formula")
    return { ok: false, error: "Una fórmula se cambia en la columna, no en la celda." };
  const change = (on: Sql) => changeCell(on, ownerId, docId, field, input, actor);
  const saved =
    field.type === "identifier" ? await alone(sql, ownerId, docId, change) : await change(sql);
  if (!saved.ok) return saved;
  if (field.type === "link" || field.type === "file") await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
  return saved;
}

async function changeCell(
  sql: Sql,
  ownerId: string,
  docId: string,
  field: TableField,
  input: { rowId: string; fieldId: string; value: unknown },
  actor: string,
): Promise<{ ok: true; row: TableRow } | { ok: false; error: string }> {
  const value = cleanFieldCell(field, input.value);
  if (
    field.type === "identifier" &&
    typeof value === "string" &&
    (await identifierTaken(sql, ownerId, docId, field.id, identifierKey(value), input.rowId))
  ) {
    return { ok: false, error: "Ese identificador ya está en la tabla." };
  }
  const before = await sql<{ cells: unknown }>`
    select cells from data_row where owner_id = ${ownerId} and doc_id = ${docId} and id = ${input.rowId} and not deleted limit 1
  `;
  if (!before[0]) return { ok: false, error: "Esa fila ya no existe." };
  const previous = cellMap(before[0].cells);
  const now = Date.now();
  await writeCell(sql, ownerId, docId, input.rowId, input.fieldId, value, actor, now);
  const rows = await sql<DataRow>`
    select id, position, cells, updated_at, updated_by from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and id = ${input.rowId} and not deleted limit 1
  `;
  if (!rows[0]) return { ok: false, error: "Esa fila ya no existe." };
  const after = toRow(rows[0]);
  if (JSON.stringify(previous[input.fieldId] ?? null) !== JSON.stringify(value)) {
    await rememberRow(
      sql,
      ownerId,
      docId,
      input.rowId,
      actor,
      "update",
      [{ fieldId: input.fieldId, from: previous[input.fieldId] ?? null, to: value }],
      now,
    );
  }
  return { ok: true, row: after };
}

/** One value for a column of many rows, each with its line of history. */
export async function updateRows(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { rowIds: string[]; fieldId: string; value: unknown },
  actor: string,
): Promise<{ ok: true; rows: TableRow[] } | { ok: false; error: string }> {
  const { fieldId, value } = input;
  const field = (await readFields(sql, ownerId, docId)).find((item) => item.id === fieldId);
  if (!field) return { ok: false, error: "Esa columna ya no existe." };
  if (field.type === "formula")
    return { ok: false, error: "Una fórmula se cambia en la columna, no en la celda." };
  if (field.type === "identifier")
    return { ok: false, error: "Un identificador no puede ser el mismo en varias filas." };
  const rows: TableRow[] = [];
  for (const rowId of new Set(input.rowIds)) {
    const saved = await changeCell(sql, ownerId, docId, field, { rowId, fieldId, value }, actor);
    // Somebody deleted it meanwhile: the others are still changed.
    if (saved.ok) rows.push(saved.row);
  }
  if (field.type === "link" || field.type === "file") await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
  return { ok: true, rows };
}

export async function deleteRows(
  sql: Sql,
  ownerId: string,
  docId: string,
  ids: string[],
  actor: string,
): Promise<void> {
  const now = Date.now();
  for (const id of ids) {
    const existing = await sql<{ cells: unknown }>`
      select cells from data_row where owner_id = ${ownerId} and doc_id = ${docId} and id = ${id} and not deleted limit 1
    `;
    if (!existing[0]) continue;
    const cells = cellMap(existing[0].cells);
    await sql`
      update data_row set deleted = true, cells = '{}'::jsonb, updated_at = ${now}, updated_by = ${actor}
      where owner_id = ${ownerId} and doc_id = ${docId} and id = ${id} and not deleted
    `;
    await rememberRow(sql, ownerId, docId, id, actor, "delete", diffCells(cells, {}), now);
  }
  const fields = await readFields(sql, ownerId, docId);
  if (fields.some((field) => field.type === "link" || field.type === "file"))
    await syncTableLinks(sql, ownerId, docId);
  await indexTable(sql, ownerId, docId);
}

/**
 * Publish cell-derived links as table-document manual links for graph/mentions. Advance
 * revision for client synchronization and shared-tree indexing.
 */
export async function syncTableLinks(sql: Sql, ownerId: string, docId: string): Promise<void> {
  const fields = await readFields(sql, ownerId, docId);
  const linked = fields.filter((field) => field.type === "link" || field.type === "file");
  const refs = new Map<string, VaultRef>();
  for (const field of fields) {
    if (field.type === "relation" && field.relatedTableId && field.relatedTableId !== docId) {
      refs.set(`document:${field.relatedTableId}`, { id: field.relatedTableId, kind: "document" });
    }
  }
  if (linked.length) {
    const rows = await sql<{ cells: unknown }>`
      select cells from data_row where owner_id = ${ownerId} and doc_id = ${docId} and not deleted
    `;
    for (const row of rows) {
      const cells = (typeof row.cells === "string" ? JSON.parse(row.cells) : row.cells) as Record<
        string,
        CellValue
      >;
      for (const field of linked) {
        const value = cells[field.id];
        if (Array.isArray(value))
          for (const ref of value) if (isVaultRef(ref)) refs.set(`${ref.kind}:${ref.id}`, ref);
      }
    }
  }
  const derived: ManualLink[] = [...refs.values()]
    .filter((ref) => ref.id !== docId)
    .map((ref) => ({
      targetId: ref.id,
      kind: "referencia",
      ...(ref.kind === "portfolio" ? { target: "portfolio" as const } : {}),
    }));
  const current = await sql<{ links_json: string | null }>`
    select links_json from vault_doc where user_id = ${ownerId} and id = ${docId} limit 1
  `;
  if (!current[0]) return;
  const meta = await sql<{ derived_links: string }>`
    select derived_links from data_meta where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  const key = (link: ManualLink) =>
    `${link.target ?? "doc"}:${link.targetId}:${link.kind}:${link.anchor ? JSON.stringify(link.anchor) : ""}`;
  const before = new Set((safeJson(meta[0]?.derived_links ?? "[]") as ManualLink[]).map(key));
  // Preserve manually added links while replacing prior cell-derived links.
  const manual = (safeJson(current[0].links_json ?? "[]") as ManualLink[]).filter(
    (link) => !before.has(key(link)),
  );
  const merged = [...new Map([...manual, ...derived].map((link) => [key(link), link])).values()];
  await sql`
    insert into data_meta (owner_id, doc_id, derived_links) values (${ownerId}, ${docId}, ${JSON.stringify(derived)})
    on conflict (owner_id, doc_id) do update set derived_links = excluded.derived_links
  `;
  const next = JSON.stringify(merged);
  if ((current[0].links_json ?? "[]") === next) return;
  const rev = await nextRevision(sql, ownerId);
  await sql`update vault_doc set links_json = ${next}, rev = ${rev} where user_id = ${ownerId} and id = ${docId}`;
}

/** Cell text for vault search. */
export async function indexTable(sql: Sql, ownerId: string, docId: string): Promise<void> {
  const fields = await readFields(sql, ownerId, docId);
  const rows = await sql<{ cells: unknown }>`
    select cells from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted
    order by position limit 2000
  `;
  const parts: string[] = [];
  for (const row of rows) {
    const cells = (typeof row.cells === "string" ? safeJson(row.cells) : row.cells) as Record<
      string,
      CellValue
    >;
    const computed = computeFormulas(fields, cells ?? {});
    for (const field of fields) {
      const value = field.type === "formula" ? computed.values[field.id] : cells?.[field.id];
      if (field.type === "select" && Array.isArray(value)) {
        const text = chosenOptions(value).join(", ");
        if (text) parts.push(text);
        continue;
      }
      if (value === null || value === undefined || Array.isArray(value) || value === false)
        continue;
      const text = String(value).trim();
      if (text) parts.push(text);
    }
  }
  const search = parts.join("\n").slice(0, 8000);
  await sql`
    insert into data_meta (owner_id, doc_id, derived_links, search_text)
    values (${ownerId}, ${docId}, '[]', ${search})
    on conflict (owner_id, doc_id) do update set search_text = excluded.search_text
  `;
  // Background indexing rebuilds the document/file-plus-cells body.
  await sql`delete from content_index where user_id = ${ownerId} and doc_id = ${docId}`;
}

/** Previously indexed text for browser search and command palette. */
export async function tableDigests(sql: Sql, ownerId: string): Promise<Record<string, string>> {
  const rows = await sql<{ doc_id: string; search_text: string }>`
    select m.doc_id, m.search_text from data_meta m
    join vault_doc d on d.user_id = m.owner_id and d.id = m.doc_id and not d.deleted
    where m.owner_id = ${ownerId} and m.search_text <> ''
    limit 300
  `;
  return Object.fromEntries(rows.map((row) => [row.doc_id, row.search_text.slice(0, 4000)]));
}

export async function readForm(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<TableForm | null> {
  const rows = await sql<{
    title: string;
    description: string;
    fields: string;
    public_token: string | null;
    enabled: unknown;
    opened_at: unknown;
    expires_at: unknown;
    revoked_at: unknown;
    invite_token: string | null;
  }>`
    select title, description, fields, public_token, enabled, opened_at, expires_at, revoked_at, invite_token from data_form
    where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  let fields: { id: string; required: boolean }[] = [];
  try {
    const parsed = JSON.parse(row.fields) as { id?: unknown; required?: unknown }[];
    if (Array.isArray(parsed)) {
      fields = parsed
        .filter((item) => item && typeof item.id === "string")
        .map((item) => ({ id: item.id as string, required: Boolean(item.required) }))
        .slice(0, MAX_FIELDS);
    }
  } catch {
    /* No columns. */
  }
  const stamp = (value: unknown) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
  };
  return {
    title: row.title,
    description: row.description,
    fields,
    publicToken: row.public_token,
    enabled: flag(row.enabled),
    openedAt: stamp(row.opened_at),
    expiresAt: stamp(row.expires_at),
    revokedAt: stamp(row.revoked_at),
    inviteToken: row.invite_token,
    invites: await readInvites(sql, ownerId, docId),
  };
}

async function readInvites(sql: Sql, ownerId: string, docId: string): Promise<FormInvite[]> {
  const rows = await sql<{ kind: string; subject_id: string }>`
    select kind, subject_id from data_form_invite
    where owner_id = ${ownerId} and doc_id = ${docId}
    order by granted_at
  `;
  return rows.flatMap((row) =>
    row.kind === "user" || row.kind === "org"
      ? [{ kind: row.kind, subjectId: row.subject_id }]
      : [],
  );
}

/**
 * Replace form invitations while preserving the stable invitation token. Return newly added
 * recipients for notification.
 */
export async function syncFormInvites(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { userIds: string[]; orgIds: string[] },
): Promise<{ form: TableForm; addedUserIds: string[]; addedOrgIds: string[] } | null> {
  const current = await readForm(sql, ownerId, docId);
  if (!current) return null;
  const userIds = [...new Set(input.userIds.filter((id) => id && id !== ownerId))].slice(0, 200);
  const orgIds = [...new Set(input.orgIds.filter(Boolean))].slice(0, 200);
  const hadUser = new Set(
    current.invites.filter((item) => item.kind === "user").map((item) => item.subjectId),
  );
  const hadOrg = new Set(
    current.invites.filter((item) => item.kind === "org").map((item) => item.subjectId),
  );
  const keepUser = new Set(userIds);
  const keepOrg = new Set(orgIds);
  for (const item of current.invites) {
    const keep = item.kind === "user" ? keepUser : keepOrg;
    if (keep.has(item.subjectId)) continue;
    await sql`
      delete from data_form_invite
      where owner_id = ${ownerId} and doc_id = ${docId} and kind = ${item.kind} and subject_id = ${item.subjectId}
    `;
  }
  const now = Date.now();
  const addedUserIds: string[] = [];
  const addedOrgIds: string[] = [];
  for (const userId of userIds) {
    if (hadUser.has(userId)) continue;
    const inserted = await sql<{ subject_id: string }>`
      insert into data_form_invite (owner_id, doc_id, kind, subject_id, granted_at)
      select ${ownerId}, ${docId}, 'user', u.id, ${now} from "user" u where u.id = ${userId}
      on conflict do nothing
      returning subject_id
    `;
    if (inserted[0]) addedUserIds.push(inserted[0].subject_id);
  }
  for (const orgId of orgIds) {
    if (hadOrg.has(orgId)) continue;
    const inserted = await sql<{ subject_id: string }>`
      insert into data_form_invite (owner_id, doc_id, kind, subject_id, granted_at)
      select ${ownerId}, ${docId}, 'org', o.id, ${now} from app_org o where o.id = ${orgId}
      on conflict do nothing
      returning subject_id
    `;
    if (inserted[0]) addedOrgIds.push(inserted[0].subject_id);
  }
  if ((userIds.length > 0 || orgIds.length > 0) && !current.inviteToken) {
    const token = randomBytes(16).toString("hex");
    await sql`
      update data_form set invite_token = ${token}
      where owner_id = ${ownerId} and doc_id = ${docId} and invite_token is null
    `;
  }
  const form = await readForm(sql, ownerId, docId);
  return form ? { form, addedUserIds, addedOrgIds } : null;
}

export async function saveForm(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: {
    title: string;
    description: string;
    fields: { id: string; required: boolean }[];
    publish: boolean;
    expiresAt?: number | null;
  },
  endedBy = "",
): Promise<{ ok: true; form: TableForm } | { ok: false; error: string }> {
  const known = new Set((await readFields(sql, ownerId, docId)).map((field) => field.id));
  const fields = input.fields.filter((field) => known.has(field.id)).slice(0, MAX_FIELDS);
  if (fields.length === 0)
    return { ok: false, error: "El formulario necesita al menos una columna." };
  const title = input.title.trim().slice(0, 160) || "Formulario";
  const description = input.description.trim().slice(0, MAX_FORM_TEXT);
  const current = await readForm(sql, ownerId, docId);
  const now = Date.now();
  let token = current?.publicToken ?? null;
  let openedAt = current?.openedAt ?? null;
  const expiresAt = input.expiresAt !== undefined ? input.expiresAt : (current?.expiresAt ?? null);
  let revokedAt = current?.revokedAt ?? null;
  if (input.publish) {
    if (!token || revokedAt) {
      token = randomBytes(16).toString("hex");
      openedAt = now;
      revokedAt = null;
    }
  } else if (token && current?.enabled) {
    await endFormLink(sql, {
      ownerId,
      docId,
      title: current.title,
      grantedAt: openedAt,
      expiresAt: current.expiresAt ?? null,
      endedBy,
    });
    token = null;
    revokedAt = now;
  }
  await sql`
    insert into data_form (owner_id, doc_id, title, description, fields, public_token, enabled, opened_at, expires_at, revoked_at)
    values (${ownerId}, ${docId}, ${title}, ${description}, ${JSON.stringify(fields)}, ${token}, ${input.publish}, ${openedAt}, ${expiresAt}, ${revokedAt})
    on conflict (owner_id, doc_id) do update set
      title = excluded.title, description = excluded.description, fields = excluded.fields,
      public_token = excluded.public_token, enabled = excluded.enabled,
      opened_at = excluded.opened_at, expires_at = excluded.expires_at, revoked_at = excluded.revoked_at
  `;
  const form = await readForm(sql, ownerId, docId);
  return form ? { ok: true, form } : { ok: false, error: "No se pudo guardar el formulario." };
}

/** Invalidate the form link. */
export async function revokeFormLink(
  sql: Sql,
  ownerId: string,
  docId: string,
  endedBy: string,
): Promise<TableForm | null> {
  const current = await readForm(sql, ownerId, docId);
  if (!current?.publicToken) return null;
  await endFormLink(sql, {
    ownerId,
    docId,
    title: current.title,
    grantedAt: current.openedAt ?? null,
    expiresAt: current.expiresAt ?? null,
    endedBy,
  });
  await sql`
    update data_form set enabled = false, public_token = null, revoked_at = ${Date.now()}
    where owner_id = ${ownerId} and doc_id = ${docId}
  `;
  return readForm(sql, ownerId, docId);
}

export async function formActivity(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<{ periods: GrantPeriod[]; events: AccessHit[] }> {
  await retireExpired(sql);
  const trail = await readTrail(sql, ownerId, "form", docId);
  const current = await readForm(sql, ownerId, docId);
  const open =
    current?.enabled && current.publicToken
      ? [
          {
            subjectKind: "link" as const,
            subjectId: "",
            subjectName: current.title,
            grantedAt: current.openedAt ?? 0,
            expiresAt: current.expiresAt ?? null,
            endedAt: null,
            endKind: "" as const,
          },
        ]
      : [];
  return { periods: [...open, ...trail.periods], events: trail.events };
}

/** Where the table is, there are forms. */
const formsOn = (sql: Sql, ownerId: string) => moduleOnFor(sql, "tablas", ownerId);

async function formByToken(sql: Sql, token: string) {
  await retireExpired(sql);
  const rows = await sql<{
    owner_id: string;
    doc_id: string;
    title: string;
    description: string;
    fields: string;
    enabled: unknown;
  }>`
    select f.owner_id, f.doc_id, f.title, f.description, f.fields, f.enabled
    from data_form f
    join vault_doc d on d.user_id = f.owner_id and d.id = f.doc_id and not d.deleted
    where f.public_token = ${token} and f.enabled and f.revoked_at is null
      and (f.expires_at is null or f.expires_at > ${Date.now()})
    limit 1
  `;
  return rows[0] && (await formsOn(sql, rows[0].owner_id)) ? rows[0] : null;
}

function formFields(raw: string, columns: TableField[], publicOnly: boolean): FormFieldView[] {
  let listed: { id: string; required: boolean }[] = [];
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; required?: unknown }[];
    if (Array.isArray(parsed)) {
      listed = parsed
        .filter((item) => item && typeof item.id === "string")
        .map((item) => ({ id: item.id as string, required: Boolean(item.required) }));
    }
  } catch {
    listed = [];
  }
  const byId = new Map(columns.map((field) => [field.id, field]));
  return listed.flatMap((item) => {
    const field = byId.get(item.id);
    if (!field) return [];
    if (publicOnly && !isPublicField(field.type)) return [];
    return [
      {
        id: field.id,
        name: field.name,
        type: field.type,
        ...(field.choices ? { choices: field.choices } : {}),
        ...(allowsMultiple(field.type) ? { multiple: isMultiple(field) } : {}),
        required: item.required,
        ...(field.relatedTableId ? { relatedTableId: field.relatedTableId } : {}),
        ...(field.shownFieldId ? { shownFieldId: field.shownFieldId } : {}),
      },
    ];
  });
}

function shownOnPublic(field: FormFieldView): boolean {
  return isPublicField(field.type) || field.type === "file";
}

/** Public form view excludes rows. */
export async function publicFormView(
  sql: Sql,
  token: string,
): Promise<
  | { ok: true; title: string; description: string; fields: FormFieldView[] }
  | { ok: false; error: string }
> {
  const form = await formByToken(sql, token);
  if (!form || !flag(form.enabled))
    return { ok: false, error: "Este formulario no está disponible." };
  await noteAccess(sql, {
    ownerId: form.owner_id,
    formDocId: form.doc_id,
    channel: "form",
    actorId: "view",
    actorName: "Alguien abrió el formulario",
  }).catch(() => undefined);
  const fields = formFields(
    form.fields,
    await readFields(sql, form.owner_id, form.doc_id),
    false,
  ).filter(shownOnPublic);
  return { ok: true, title: form.title, description: form.description, fields };
}

/** Add a row through a public link without returning the table. */
export async function submitPublicForm(
  sql: Sql,
  token: string,
  cells: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const form = await formByToken(sql, token);
  if (!form || !flag(form.enabled))
    return { ok: false, error: "Este formulario no está disponible." };
  const fields = formFields(
    form.fields,
    await readFields(sql, form.owner_id, form.doc_id),
    false,
  ).filter(shownOnPublic);
  const clean: Record<string, unknown> = {};
  for (const field of fields) {
    const value = cleanFieldCell(field, cells[field.id]);
    if (field.required && (value === null || value === false))
      return { ok: false, error: `Falta «${field.name}».` };
    if (value !== null) clean[field.id] = value;
  }
  const created = await addRows(
    sql,
    form.owner_id,
    form.doc_id,
    [{ cells: clean }],
    "Formulario público",
  );
  if (created.ok) {
    await noteAccess(sql, {
      ownerId: form.owner_id,
      formDocId: form.doc_id,
      channel: "form",
      actorId: "submit",
      actorName: "Alguien envió el formulario",
    }).catch(() => undefined);
  }
  return created.ok ? { ok: true } : created;
}

/** Create a vault document for an uploaded attachment in the table's portfolio and return its ID. */
export async function attachFile(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { name: string; mime: string; key: string; size: number; actor: string },
): Promise<{ ok: true; id: string; title: string } | { ok: false; error: string }> {
  const { ownsKey } = await import("./files");
  const { checkSpace } = await import("./space");
  if (!ownsKey(ownerId, input.key))
    return { ok: false, error: "Ese archivo no es de esta bóveda." };
  const docs = await sql<{ portfolio_id: string | null; title: string }>`
    select portfolio_id, title from vault_doc where user_id = ${ownerId} and id = ${docId} and not deleted limit 1
  `;
  if (!docs[0]) return { ok: false, error: "Esa tabla ya no existe." };
  const full = await checkSpace(sql, {
    ownerId,
    portfolioId: docs[0].portfolio_id,
    uploaderId: ownerId,
    bytes: input.size,
  });
  if (full) return { ok: false, error: full };
  const now = Date.now();
  const base =
    input.name
      .replace(/\.[^.]+$/, "")
      .trim()
      .slice(0, 200) ||
    input.name.slice(0, 200) ||
    "Archivo";
  const file: Document = {
    id: randomUUID(),
    title: base,
    portfolioId: docs[0].portfolio_id,
    kind: "file",
    content: "",
    file: {
      name: input.name.slice(0, 200),
      mime: input.mime.slice(0, 120) || "application/octet-stream",
      key: input.key,
      size: input.size,
    },
    links: [],
    pinned: false,
    createdAt: now,
    updatedAt: now,
    createdBy: input.actor,
    updatedBy: input.actor,
  };
  // What a table keeps closed, its attachments keep too.
  await copyDocumentAccess(sql, ownerId, docId, file.id);
  await pushChanges(sql, ownerId, {
    docs: [file],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
  });
  return { ok: true, id: file.id, title: file.title };
}

/** What a cell of references says; those whoever asks cannot open are left out. */
function refsText(field: TableField, value: CellValue, labels: Record<string, string>): string {
  return cellRefs(value)
    .map((ref) => labels[refKey(field.id, ref)])
    .filter(Boolean)
    .join(", ");
}

/** Rows keyed by column names (MCP), bounded by limit. */
export async function queryRows(
  sql: Sql,
  ownerId: string,
  docId: string,
  query: string,
  limit: number,
  viewer: Viewer,
): Promise<{ fields: string[]; rows: Record<string, string>[] } | null> {
  const fields = await readFields(sql, ownerId, docId);
  if (fields.length === 0) return null;
  const needle = query.trim().toLowerCase();
  const rows = await sql<DataRow>`
    select id, position, cells, updated_at, updated_by from data_row
    where owner_id = ${ownerId} and doc_id = ${docId} and not deleted
    order by position limit ${MAX_ROWS}
  `;
  const matched: Record<string, string>[] = [];
  const mapped = rows.map(toRow);
  const { labels } = await cellLabels(sql, ownerId, fields, mapped, viewer);
  for (const row of mapped) {
    const record: Record<string, string> = { id: row.id };
    const blob: string[] = [];
    const computed = computeFormulas(fields, row.cells);
    for (const field of fields) {
      const value = field.type === "formula" ? computed.values[field.id] : row.cells[field.id];
      const text = isRefType(field.type)
        ? refsText(field, value ?? null, labels)
        : field.type === "select"
          ? chosenOptions(value ?? null).join(", ")
          : value === null || value === undefined || Array.isArray(value) || value === false
            ? ""
            : String(value);
      record[field.name] = text;
      if (text) blob.push(text);
    }
    if (needle && !blob.join("\n").toLowerCase().includes(needle)) continue;
    matched.push(record);
    if (matched.length >= limit) break;
  }
  return { fields: fields.map((field) => field.name), rows: matched };
}

/** Create a row from named columns for MCP and internal forms. */
export async function addNamedRow(
  sql: Sql,
  ownerId: string,
  docId: string,
  named: Record<string, unknown>,
  actor: string,
  viewer: Viewer,
): Promise<{ ok: true; row: TableRow } | { ok: false; error: string }> {
  const fields = await readFields(sql, ownerId, docId);
  if (fields.length === 0) return { ok: false, error: "Esa tabla no tiene columnas." };
  const cells: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(named)) {
    const field = fields.find(
      (item) => item.name.trim().toLowerCase() === name.trim().toLowerCase() || item.id === name,
    );
    if (!field) return { ok: false, error: `No existe la columna «${name}».` };
    if (field.type === "formula") return { ok: false, error: `«${field.name}» es una fórmula.` };
    const meant = await namedValue(sql, ownerId, field, value, viewer);
    if (!meant.ok) return meant;
    cells[field.id] = meant.value;
  }
  const created = await addRows(sql, ownerId, docId, [{ cells }], actor);
  if (!created.ok) return created;
  const row = created.rows[0];
  return row ? { ok: true, row } : { ok: false, error: "No se pudo añadir la fila." };
}

/** Public form attachments enter the owner's vault. */
export async function attachPublicFile(
  sql: Sql,
  token: string,
  input: { name: string; mime: string; base64: string },
): Promise<{ ok: true; id: string; title: string } | { ok: false; error: string }> {
  const form = await formByToken(sql, token);
  if (!form || !flag(form.enabled))
    return { ok: false, error: "Este formulario no está disponible." };
  const columns = formFields(form.fields, await readFields(sql, form.owner_id, form.doc_id), false);
  if (!columns.some((field) => field.type === "file"))
    return { ok: false, error: "Este formulario no admite archivos." };
  let bytes: Buffer;
  try {
    bytes = Buffer.from(input.base64, "base64");
  } catch {
    return { ok: false, error: "El archivo no se pudo leer." };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > 6 * 1024 * 1024)
    return { ok: false, error: "El archivo debe pesar entre 1 byte y 6 MB." };
  const { newFileKey } = await import("./files");
  const { putBlob } = await import("./blobs");
  const key = newFileKey(form.owner_id);
  await putBlob(sql, key, bytes, input.mime || "application/octet-stream");
  const { blockUnsafeBlob } = await import("./clamav");
  const blocked = await blockUnsafeBlob(sql, key);
  if (blocked) return { ok: false, error: blocked.message };
  return attachFile(sql, form.owner_id, form.doc_id, {
    name: input.name,
    mime: input.mime || "application/octet-stream",
    key,
    size: bytes.byteLength,
    actor: "Formulario público",
  });
}

type InviteFormRow = {
  owner_id: string;
  doc_id: string;
  title: string;
  description: string;
  fields: string;
};

async function formByInvite(sql: Sql, token: string): Promise<InviteFormRow | null> {
  const rows = await sql<InviteFormRow>`
    select f.owner_id, f.doc_id, f.title, f.description, f.fields
    from data_form f
    join vault_doc d on d.user_id = f.owner_id and d.id = f.doc_id and not d.deleted
    where f.invite_token = ${token}
    limit 1
  `;
  return rows[0] && (await formsOn(sql, rows[0].owner_id)) ? rows[0] : null;
}

/** Direct invitee or member of an invited organization or descendant. */
async function userInvited(
  sql: Sql,
  ownerId: string,
  docId: string,
  userId: string,
): Promise<boolean> {
  const rows = await sql<{ ok: number }>`
    with recursive mine(id) as (
      select o.id from app_org o
      join app_org_member m on m.org_id = o.id and m.user_id = ${userId}
      union
      select p.parent_id from app_org p
      join mine c on p.id = c.id
      where p.parent_id is not null
    )
    select 1 as ok from data_form_invite i
    where i.owner_id = ${ownerId} and i.doc_id = ${docId}
      and (
        (i.kind = 'user' and i.subject_id = ${userId})
        or (i.kind = 'org' and i.subject_id in (select id from mine))
      )
    limit 1
  `;
  return Boolean(rows[0]);
}

/** Invited form view exposes questions, not table data. */
export async function invitedFormView(
  sql: Sql,
  token: string,
  userId: string,
): Promise<
  | { ok: true; title: string; description: string; fields: FormFieldView[] }
  | { ok: false; error: string }
> {
  const form = await formByInvite(sql, token);
  if (!form) return { ok: false, error: "Este formulario no está disponible." };
  if (!(await userInvited(sql, form.owner_id, form.doc_id, userId)))
    return { ok: false, error: "No tienes invitación a este formulario." };
  await noteAccess(sql, {
    ownerId: form.owner_id,
    formDocId: form.doc_id,
    channel: "form",
    actorId: userId,
    actorName: "",
  }).catch(() => undefined);
  const fields = formFields(
    form.fields,
    await readFields(sql, form.owner_id, form.doc_id),
    false,
  ).filter(shownOnPublic);
  return { ok: true, title: form.title, description: form.description, fields };
}

/** Add a row from an emailed invitation form. */
export async function submitInvitedForm(
  sql: Sql,
  token: string,
  userId: string,
  actor: string,
  cells: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const form = await formByInvite(sql, token);
  if (!form) return { ok: false, error: "Este formulario no está disponible." };
  if (!(await userInvited(sql, form.owner_id, form.doc_id, userId)))
    return { ok: false, error: "No tienes invitación a este formulario." };
  const fields = formFields(
    form.fields,
    await readFields(sql, form.owner_id, form.doc_id),
    false,
  ).filter(shownOnPublic);
  const clean: Record<string, unknown> = {};
  for (const field of fields) {
    const value = cleanFieldCell(field, cells[field.id]);
    if (field.required && (value === null || value === false))
      return { ok: false, error: `Falta «${field.name}».` };
    if (value !== null) clean[field.id] = value;
  }
  const created = await addRows(sql, form.owner_id, form.doc_id, [{ cells: clean }], actor);
  if (created.ok) {
    await noteAccess(sql, {
      ownerId: form.owner_id,
      formDocId: form.doc_id,
      channel: "form",
      actorId: userId,
      actorName: actor,
    }).catch(() => undefined);
  }
  return created.ok ? { ok: true } : created;
}

/** Invited-form attachments enter the table owner's vault. */
export async function attachInvitedFile(
  sql: Sql,
  token: string,
  userId: string,
  actor: string,
  input: { name: string; mime: string; base64: string },
): Promise<{ ok: true; id: string; title: string } | { ok: false; error: string }> {
  const form = await formByInvite(sql, token);
  if (!form) return { ok: false, error: "Este formulario no está disponible." };
  if (!(await userInvited(sql, form.owner_id, form.doc_id, userId)))
    return { ok: false, error: "No tienes invitación a este formulario." };
  const columns = formFields(form.fields, await readFields(sql, form.owner_id, form.doc_id), false);
  if (!columns.some((field) => field.type === "file"))
    return { ok: false, error: "Este formulario no admite archivos." };
  let bytes: Buffer;
  try {
    bytes = Buffer.from(input.base64, "base64");
  } catch {
    return { ok: false, error: "El archivo no se pudo leer." };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > 6 * 1024 * 1024)
    return { ok: false, error: "El archivo debe pesar entre 1 byte y 6 MB." };
  const { newFileKey } = await import("./files");
  const { putBlob } = await import("./blobs");
  const key = newFileKey(form.owner_id);
  await putBlob(sql, key, bytes, input.mime || "application/octet-stream");
  const { blockUnsafeBlob } = await import("./clamav");
  const blocked = await blockUnsafeBlob(sql, key);
  if (blocked) return { ok: false, error: blocked.message };
  return attachFile(sql, form.owner_id, form.doc_id, {
    name: input.name,
    mime: input.mime || "application/octet-stream",
    key,
    size: bytes.byteLength,
    actor,
  });
}

// Phase three: layouts, history and REST API support.

const MAX_HISTORY = 40;

type StoredChange = { fieldId: string; from: CellValue; to: CellValue };

export type HistoryEntry = {
  id: string;
  at: number;
  actor: string;
  kind: "create" | "update" | "delete";
  changes: { field: string; type?: FieldType; from: string; to: string }[];
};

function cellMap(raw: unknown): Record<string, CellValue> {
  const cells = typeof raw === "string" ? safeJson(raw) : raw;
  return cells && typeof cells === "object" && !Array.isArray(cells)
    ? (cells as Record<string, CellValue>)
    : {};
}

function diffCells(
  before: Record<string, CellValue>,
  after: Record<string, CellValue>,
): StoredChange[] {
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: StoredChange[] = [];
  for (const fieldId of ids) {
    const from = before[fieldId] ?? null;
    const to = after[fieldId] ?? null;
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    changes.push({ fieldId, from, to });
  }
  return changes;
}

function historyText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "sí" : "no";
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value.join(", ");
  if (Array.isArray(value)) return value.length ? String(value.length) : "";
  return String(value);
}

/** Record a row change and retain the latest MAX_HISTORY entries. */
async function rememberRow(
  sql: Sql,
  ownerId: string,
  docId: string,
  rowId: string,
  actor: string,
  kind: HistoryEntry["kind"],
  changes: StoredChange[],
  at: number,
): Promise<void> {
  await sql`
    insert into data_row_history (owner_id, doc_id, id, row_id, at, actor, kind, changes)
    values (${ownerId}, ${docId}, ${randomUUID()}, ${rowId}, ${at}, ${actor}, ${kind}, ${JSON.stringify(changes)}::jsonb)
  `;
  const extra = await sql<{ id: string }>`
    select id from data_row_history
    where owner_id = ${ownerId} and doc_id = ${docId} and row_id = ${rowId}
    order by at desc offset ${MAX_HISTORY}
  `;
  for (const row of extra) {
    await sql`delete from data_row_history where owner_id = ${ownerId} and doc_id = ${docId} and id = ${row.id}`;
  }
}

export async function readLayout(sql: Sql, ownerId: string, docId: string): Promise<TableLayout> {
  const rows = await sql<{ layout: string | null }>`
    select layout from data_meta where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  if (!rows[0]?.layout) return cleanLayout(null);
  try {
    return cleanLayout(JSON.parse(rows[0].layout));
  } catch {
    return cleanLayout(null);
  }
}

export async function saveLayout(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: Omit<TableLayout, "widgets" | "frozen"> & { widgets?: unknown; frozen?: string[] },
): Promise<{ ok: true; layout: TableLayout }> {
  // Who only changes the view does not send the dashboard: another person may have edited it.
  const before = await readLayout(sql, ownerId, docId);
  const layout = cleanLayout({
    ...input,
    widgets: input.widgets ?? before.widgets,
    frozen: input.frozen ?? before.frozen,
  });
  await sql`
    insert into data_meta (owner_id, doc_id, derived_links, layout, changed_at)
    values (${ownerId}, ${docId}, '[]', ${JSON.stringify(layout)}, ${Date.now()})
    on conflict (owner_id, doc_id) do update set layout = excluded.layout,
      changed_at = excluded.changed_at
  `;
  return { ok: true, layout };
}

/** Recent row changes, newest first. */
export async function rowHistory(
  sql: Sql,
  ownerId: string,
  docId: string,
  rowId: string,
  viewer: Viewer,
): Promise<HistoryEntry[]> {
  const fields = await readFields(sql, ownerId, docId);
  const rows = await sql<{
    id: string;
    at: unknown;
    actor: string;
    kind: string;
    changes: unknown;
  }>`
    select id, at, actor, kind, changes from data_row_history
    where owner_id = ${ownerId} and doc_id = ${docId} and row_id = ${rowId}
    order by at desc limit ${MAX_HISTORY}
  `;
  const entries = rows.map((row) => {
    const raw = (typeof row.changes === "string" ? safeJson(row.changes) : row.changes) as {
      fieldId?: string;
      from?: CellValue;
      to?: CellValue;
    }[];
    return { row, raw: Array.isArray(raw) ? raw : [] };
  });
  const values = entries.flatMap(({ raw }) =>
    raw.flatMap((change) =>
      [change.from, change.to].map((value) => ({
        cells: { [change.fieldId ?? ""]: value ?? null },
      })),
    ),
  );
  const { labels } = await cellLabels(sql, ownerId, fields, values, viewer);
  return entries.map(({ row, raw }) => {
    const changes = raw.map((change) => {
      const field = fields.find((item) => item.id === change.fieldId);
      const text = (value: CellValue) =>
        (field && isRefType(field.type) && refsText(field, value, labels)) || historyText(value);
      return {
        field: field?.name ?? "Columna",
        ...(field ? { type: field.type } : {}),
        from: text(change.from ?? null),
        to: text(change.to ?? null),
      };
    });
    const kind = row.kind === "create" || row.kind === "delete" ? row.kind : "update";
    return { id: row.id, at: Number(row.at), actor: row.actor, kind, changes };
  });
}

export function presentField(field: TableField) {
  return {
    id: field.id,
    name: field.name,
    type: field.type,
    position: field.position,
    ...(field.choices ? { choices: field.choices } : {}),
    ...(allowsMultiple(field.type) ? { multiple: isMultiple(field) } : {}),
    ...(field.relatedTableId ? { relatedTableId: field.relatedTableId } : {}),
    ...(field.shownFieldId ? { shownFieldId: field.shownFieldId } : {}),
    ...(field.type === "formula" ? { formula: field.formula ?? "" } : {}),
  };
}

/** API row with cells keyed by column name and evaluated formulas; references say their name. */
export function presentRow(
  fields: TableField[],
  row: TableRow,
  labels: Record<string, string> = {},
) {
  const computed = computeFormulas(fields, row.cells);
  const cells: Record<string, unknown> = {};
  const formulas: Record<string, FormulaValue> = {};
  for (const field of fields) {
    if (field.type === "formula") {
      formulas[field.name] = computed.values[field.id] ?? null;
      continue;
    }
    const value = row.cells[field.id];
    if (value === undefined || value === null) continue;
    cells[field.name] = isRefType(field.type)
      ? cellRefs(value).map((ref) => ({ ...ref, label: labels[refKey(field.id, ref)] ?? "" }))
      : value;
  }
  return { id: row.id, cells, formulas, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

export async function listTables(
  sql: Sql,
  userId: string,
): Promise<{ id: string; title: string; portfolioId: string | null; updatedAt: number }[]> {
  const rows = await sql<{
    id: string;
    title: string;
    portfolio_id: string | null;
    updated_at: unknown;
  }>`
    select id, title, portfolio_id, updated_at from vault_doc
    where user_id = ${userId} and not deleted and kind = 'file' and file_name ilike '%.tabla'
    order by updated_at desc limit 500
  `;
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    portfolioId: row.portfolio_id,
    updatedAt: Number(row.updated_at),
  }));
}

/** Return the document only if it is this owner's table. */
export async function tableDocument(
  sql: Sql,
  userId: string,
  docId: string,
): Promise<{ title: string } | null> {
  const rows = await sql<{ title: string; file_name: string | null }>`
    select title, file_name from vault_doc where user_id = ${userId} and id = ${docId} and not deleted limit 1
  `;
  if (!rows[0] || !isTableName(rows[0].file_name ?? "")) return null;
  return { title: rows[0].title };
}

/** Create the .tabla vault file; columns initialize when read. */
export async function createTable(
  sql: Sql,
  userId: string,
  input: { title: string; portfolioId: string | null; actor: string },
): Promise<{ id: string; title: string }> {
  if (input.portfolioId) {
    const found = await sql<{ id: string }>`
      select id from vault_portfolio where user_id = ${userId} and id = ${input.portfolioId} and not deleted limit 1
    `;
    if (!found[0]) throw new VaultError("Ese portafolio no existe.", 404);
  }
  const title =
    input.title
      .trim()
      .replace(/\.tabla$/i, "")
      .replace(/[\\/]/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 180) || "Tabla";
  const bytes = Buffer.from(emptyTableFile(), "utf8");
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
  await putBlob(sql, key, bytes, TABLE_MIME);
  const now = Date.now();
  const doc: Document = {
    id: randomUUID(),
    title,
    portfolioId: input.portfolioId,
    kind: "file",
    content: "",
    file: { name: `${title}.tabla`, mime: TABLE_MIME, key, size: bytes.byteLength },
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

/** Update cells by column name; reject formula writes. */
export async function patchNamedCells(
  sql: Sql,
  ownerId: string,
  docId: string,
  rowId: string,
  named: Record<string, unknown>,
  actor: string,
  viewer: Viewer,
): Promise<{ ok: true; row: TableRow } | { ok: false; error: string }> {
  const fields = await readFields(sql, ownerId, docId);
  const names = Object.entries(named);
  if (names.length === 0) return { ok: false, error: "Nada que cambiar." };
  // All of them are understood before any is written: a refused change leaves the row as it was.
  const changes: { field: TableField; value: unknown }[] = [];
  for (const [name, value] of names) {
    const field = fields.find(
      (item) => item.name.trim().toLowerCase() === name.trim().toLowerCase() || item.id === name,
    );
    if (!field) return { ok: false, error: `No existe la columna «${name}».` };
    if (field.type === "formula") return { ok: false, error: `«${field.name}» es una fórmula.` };
    const meant = await namedValue(sql, ownerId, field, value, viewer);
    if (!meant.ok) return meant;
    changes.push({ field, value: meant.value });
  }
  // Identifiers first: they are the ones that can still be refused, when another row has them.
  changes.sort(
    (a, b) => Number(b.field.type === "identifier") - Number(a.field.type === "identifier"),
  );
  let last: TableRow | null = null;
  for (const { field, value } of changes) {
    const saved = await updateCell(sql, ownerId, docId, { rowId, fieldId: field.id, value }, actor);
    if (!saved.ok) return saved;
    last = saved.row;
  }
  return last ? { ok: true, row: last } : { ok: false, error: "Esa fila ya no existe." };
}

/** `presentRow` with what its references say. */
export async function describeRow(
  sql: Sql,
  ownerId: string,
  docId: string,
  row: TableRow,
  viewer: Viewer,
) {
  const fields = await readFields(sql, ownerId, docId);
  return presentRow(fields, row, (await cellLabels(sql, ownerId, fields, [row], viewer)).labels);
}
