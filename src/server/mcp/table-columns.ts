import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  allowsMultiple,
  clampWidth,
  FIELD_TYPES,
  isMultiple,
  parseFieldType,
  type FieldType,
  type TableField,
} from "@/domain/vault/table";
import { deleteField, readFields, saveField } from "@/server/table";
import { shownColumns } from "@/server/table-refs";
import { yesNo } from "./tools/args.ts";

/**
 * The columns of a table as agents change them: by name, with any type, its options, one value or
 * several, a formula, a width, and for a relation the table it points to and the column of it
 * that is shown. corpus.ts picks the table and checks that it may be changed.
 */

/** What an agent writes for a column; every text may be empty. */
export type ColumnInput = {
  /** The column to change, by name or id; empty to add one. */
  column?: string;
  name?: string;
  type?: string;
  /** Options of a selection, separated by commas. */
  choices?: string;
  multiple?: unknown;
  formula?: string;
  width?: unknown;
  /** The related table, already picked and checked by the caller. */
  related?: { id: string; title: string } | null;
  /** The related table's column to show, by name or id. */
  shownColumn?: string;
};

type Done = { ok: true; field: TableField } | { ok: false; error: string; [key: string]: unknown };

const fold = (text: string) => text.trim().toLowerCase();

/** A column by its name, without case, or by its id. */
export function findColumn(fields: TableField[], ref: string): TableField | undefined {
  const key = fold(ref);
  return fields.find((field) => fold(field.name) === key || field.id === ref.trim());
}

/** A column as agents read it: what each setting is, by name. */
export async function presentColumn(
  sql: Sql,
  ownerId: string,
  field: TableField,
  titleOf: (docId: string) => string | null,
) {
  const shown =
    field.type === "relation" && field.relatedTableId
      ? (await shownColumns(sql, ownerId, field.relatedTableId)).find(
          (column) => column.id === field.shownFieldId,
        )
      : undefined;
  return {
    id: field.id,
    name: field.name,
    type: field.type,
    ...(allowsMultiple(field.type) ? { multiple: isMultiple(field) } : {}),
    ...(field.type === "select" ? { choices: field.choices ?? [] } : {}),
    ...(field.type === "formula" ? { formula: field.formula ?? "" } : {}),
    ...(field.type === "relation"
      ? {
          related_table: field.relatedTableId
            ? { id: field.relatedTableId, title: titleOf(field.relatedTableId) ?? "" }
            : null,
          shown_column: shown?.name ?? null,
        }
      : {}),
    ...(field.width ? { width: field.width } : {}),
  };
}

export async function listColumns(
  sql: Sql,
  ownerId: string,
  docId: string,
  titleOf: (docId: string) => string | null,
) {
  const fields = await readFields(sql, ownerId, docId);
  return Promise.all(fields.map((field) => presentColumn(sql, ownerId, field, titleOf)));
}

/**
 * Add a column (no `column`) or change one. What is not written stays as it was; a new type
 * converts the cells as in the table. A relation needs its table; an event, the calendar.
 */
export async function saveColumn(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: ColumnInput,
  allowed: { calendar: boolean },
): Promise<Done> {
  const fields = await readFields(sql, ownerId, docId);
  const names = fields.map((field) => field.name);
  const current = input.column?.trim() ? findColumn(fields, input.column) : undefined;
  if (input.column?.trim() && !current)
    return { ok: false, error: `No existe la columna «${input.column.trim()}».`, columns: names };
  const name = (input.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120) || current?.name;
  if (!name) return { ok: false, error: "Escribe el nombre de la columna." };
  const clash = fields.find((field) => field !== current && fold(field.name) === fold(name));
  if (clash) return { ok: false, error: `Ya hay una columna «${clash.name}».`, columns: names };

  const written = input.type?.trim() ? parseFieldType(input.type) : null;
  if (input.type?.trim() && !written)
    return {
      ok: false,
      error: `«${input.type.trim()}» no es un tipo de columna.`,
      types: [...FIELD_TYPES],
    };
  const type: FieldType = written?.type ?? (input.related ? "relation" : current?.type) ?? "text";
  if (type === "event" && current?.type !== "event" && !allowed.calendar)
    return { ok: false, error: "Tu rol no usa el calendario: no puede crear columnas de eventos." };

  const asked = yesNo(input.multiple);
  if (input.multiple !== undefined && input.multiple !== "" && asked === undefined)
    return { ok: false, error: "multiple es sí o no." };
  const multiple = allowsMultiple(type) ? (asked ?? written?.multiple) : undefined;

  const choices =
    type !== "select"
      ? undefined
      : input.choices !== undefined && input.choices !== ""
        ? input.choices
            .split(",")
            .map((choice) => choice.trim())
            .filter(Boolean)
        : current?.type === "select"
          ? current.choices
          : [];

  const formula =
    type !== "formula"
      ? undefined
      : input.formula !== undefined && input.formula !== ""
        ? input.formula.trim()
        : current?.type === "formula"
          ? (current.formula ?? "")
          : "";
  if (type === "formula" && !formula)
    return { ok: false, error: "Una columna de fórmula necesita su fórmula." };

  let relatedTableId: string | null = null;
  let shownFieldId: string | null = null;
  if (type === "relation") {
    relatedTableId =
      input.related?.id ?? (current?.type === "relation" ? (current.relatedTableId ?? null) : null);
    if (!relatedTableId)
      return {
        ok: false,
        error: "Una relación necesita la tabla a la que apunta (related_table).",
      };
    if (relatedTableId === docId)
      return { ok: false, error: "Una tabla no se relaciona consigo misma." };
    const offered = await shownColumns(sql, ownerId, relatedTableId);
    const keeps = !input.related || input.related.id === current?.relatedTableId;
    shownFieldId = keeps ? (current?.shownFieldId ?? null) : null;
    if (input.shownColumn?.trim()) {
      const key = fold(input.shownColumn);
      const found = offered.find((column) => fold(column.name) === key || column.id === key);
      if (!found)
        return {
          ok: false,
          error: `«${input.shownColumn.trim()}» no es una columna que se pueda mostrar de esa tabla.`,
          columns: offered.map((column) => column.name),
        };
      shownFieldId = found.id;
    }
  }

  let width: number | null | undefined;
  if (input.width !== undefined && input.width !== "" && input.width !== null) {
    const number = Number(input.width);
    if (!Number.isFinite(number)) return { ok: false, error: "width es un número de píxeles." };
    width = clampWidth(number);
  }

  const id = current?.id ?? randomUUID();
  const saved = await saveField(sql, ownerId, docId, {
    id,
    name,
    type,
    ...(choices ? { choices } : {}),
    ...(multiple !== undefined ? { multiple } : {}),
    ...(formula !== undefined ? { formula } : {}),
    relatedTableId,
    shownFieldId,
    ...(width !== undefined ? { width } : {}),
  });
  if (!saved.ok) return saved;
  const field = (await readFields(sql, ownerId, docId)).find((item) => item.id === id);
  return field ? { ok: true, field } : { ok: false, error: "No se pudo guardar la columna." };
}

/** Remove a column and its values, once the agent repeats its name. */
export async function removeColumn(
  sql: Sql,
  ownerId: string,
  docId: string,
  column: string,
  confirm: string,
): Promise<{ ok: true; name: string } | { ok: false; error: string; [key: string]: unknown }> {
  const fields = await readFields(sql, ownerId, docId);
  const field = findColumn(fields, column);
  if (!field)
    return {
      ok: false,
      error: `No existe la columna «${column.trim()}».`,
      columns: fields.map((item) => item.name),
    };
  if (fold(confirm) !== fold(field.name) && confirm.trim() !== field.id)
    return {
      ok: false,
      error: `Para borrar «${field.name}» y sus valores, pregunta a la persona y, cuando confirme, repite su nombre en confirm.`,
    };
  await deleteField(sql, ownerId, docId, field.id);
  return { ok: true, name: field.name };
}
