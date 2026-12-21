import type { Sql } from "@/lib/db";
import { allowsMultiple, FIELD_TYPES, type FieldType, type TableField } from "@/domain/vault/table";

/** The columns of a table, as stored. */

type FieldRow = {
  id: string;
  name: string;
  type: string;
  options: string;
  position: unknown;
  width: unknown;
};
function toField(row: FieldRow): TableField {
  let options: {
    choices?: unknown;
    tableId?: unknown;
    shownFieldId?: unknown;
    formula?: unknown;
    multiple?: unknown;
  } = {};
  try {
    options = JSON.parse(row.options) as typeof options;
  } catch {
    /* No choices. */
  }
  const type = (FIELD_TYPES as readonly string[]).includes(row.type)
    ? (row.type as FieldType)
    : "text";
  const formula = typeof options.formula === "string" ? options.formula.slice(0, 500) : "";
  return {
    id: row.id,
    name: row.name,
    type,
    ...(Array.isArray(options.choices)
      ? {
          choices: options.choices.filter((choice): choice is string => typeof choice === "string"),
        }
      : {}),
    ...(typeof options.tableId === "string" && options.tableId
      ? { relatedTableId: options.tableId }
      : {}),
    ...(typeof options.shownFieldId === "string" && options.shownFieldId
      ? { shownFieldId: options.shownFieldId }
      : {}),
    ...(type === "formula" ? { formula } : {}),
    ...(typeof options.multiple === "boolean" && allowsMultiple(type)
      ? { multiple: options.multiple }
      : {}),
    position: Number(row.position),
    width: row.width === null || row.width === undefined ? null : Number(row.width),
  };
}

export async function readFields(sql: Sql, ownerId: string, docId: string): Promise<TableField[]> {
  const rows = await sql<FieldRow>`
    select id, name, type, options, position, width from data_field
    where owner_id = ${ownerId} and doc_id = ${docId} order by position, name
  `;
  return rows.map(toField);
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
