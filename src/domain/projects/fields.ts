import { z } from "zod";
import { isDate } from "../calendar/time.ts";
import { storableText } from "../storable.ts";

/**
 * Custom fields of work packages and the forms that show them. Everything here is data from closed
 * lists, never code, and the server and the browser ask the same functions. Whether an id of a
 * person, a document or a package exists and may be seen is the server's to check: `linkedIds`
 * says which ones to look at.
 */

export const FIELD_TYPES = [
  "text",
  "long",
  "integer",
  "decimal",
  "percent",
  "money",
  "date",
  "datetime",
  "boolean",
  "select",
  "user",
  "team",
  "project",
  "package",
  "document",
  "url",
  "email",
  "minutes",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Those whose value is the id of something else in Grafito. */
const LINKS = ["user", "team", "project", "package", "document"] as const;
export type LinkType = (typeof LINKS)[number];
export const isLink = (type: FieldType): type is LinkType =>
  (LINKS as readonly string[]).includes(type);

/** What somebody without an account may fill in. */
export const forAnybody = (field: Field): boolean => !isLink(field.type) && !field.archived;

export const allowsMany = (type: FieldType): boolean => type === "select" || isLink(type);

/**
 * As kept in `work_package.fields`, so that the filters of the database work on it: numbers as
 * numbers, days as YYYY-MM-DD, instants in UTC, several values as a list.
 */
export type FieldValue = string | number | boolean | string[];
export type FieldValues = Record<string, FieldValue>;

export type Choice = { id: string; name: string; color?: string; archived?: boolean };
export type FieldOptions = {
  min?: number;
  max?: number;
  decimals?: number;
  currency?: string;
  choices?: Choice[];
  /** A value, or «today» for a day, «now» for an instant and «me» for a person. */
  default?: FieldValue;
};
export type Field = {
  id: string;
  name: string;
  type: FieldType;
  multiple: boolean;
  options: FieldOptions;
  archived: boolean;
};

/** Why something is refused: a sentence for `t()` and its figures. */
export type Fault = { message: string; vars?: Record<string, string | number> };
/** The same, of one field: its name as in `nameOf`, or the one of a column. */
export type Problem = Fault & { field: string };

export const MAX_LINE = 500;
export const MAX_LONG = 50_000;
export const MAX_VALUES = 50;
export const MAX_CHOICES = 200;
export const MAX_FIELDS = 100;
const MAX_URL = 2000;

/** Columns of a package that a condition or a workflow may name. */
export const COLUMNS = [
  "title",
  "description",
  "acceptance",
  "parent_id",
  "priority_id",
  "severity_id",
  "resolution_id",
  "assignee_id",
  "responsible_id",
  "team_id",
  "level",
  "start_date",
  "end_date",
  "deadline",
  "labels",
  "found_version_id",
  "target_version_id",
] as const;
const columns: ReadonlySet<string> = new Set(COLUMNS);
export const isColumn = (name: string): boolean => columns.has(name);

/** How a custom field is named beside the columns: `fields.<id>`. */
export const nameOf = (fieldId: string): string => `fields.${fieldId}`;
const idIn = (name: string) => (name.startsWith("fields.") ? name.slice(7) : null);

/** A package as conditions and workflows see it. */
export type Draft = { columns: Record<string, unknown>; fields: FieldValues };

export function valueAt(draft: Draft, name: string): unknown {
  const id = idIn(name);
  const from: Record<string, unknown> = id === null ? draft.columns : draft.fields;
  return Object.hasOwn(from, id ?? name) ? from[id ?? name] : null;
}

/** «No» and zero are answers; an empty text or list is not. */
export function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && !value.trim()) ||
    (Array.isArray(value) && !value.length)
  );
}

// ---------------------------------------------------------------------------- Values

const fault = (message: string, vars?: Fault["vars"]): Fault =>
  vars ? { message, vars } : { message };
const INSTANT =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

function checkText(value: unknown, max: number): string | Fault {
  if (typeof value !== "string") return fault("Escribe un texto.");
  const text = storableText(value);
  return text.length > max ? fault("Como máximo {max} caracteres.", { max }) : text;
}

function checkNumber(field: Field, value: unknown): number | Fault {
  const { type, options } = field;
  if (typeof value !== "number" || !Number.isFinite(value)) return fault("Escribe un número.");
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return fault("Ese número es demasiado grande.");
  if (type === "integer" || type === "minutes") {
    if (!Number.isInteger(value)) return fault("Escribe un número entero.");
  } else {
    const decimals = options.decimals ?? (type === "money" ? 2 : 6);
    if (Number(value.toFixed(decimals)) !== value)
      return decimals
        ? fault("Como máximo {n} decimales.", { n: decimals })
        : fault("Escribe un número entero.");
  }
  const min = options.min ?? (type === "percent" || type === "minutes" ? 0 : undefined);
  const max = options.max ?? (type === "percent" ? 100 : undefined);
  if (min !== undefined && value < min) return fault("El mínimo es {min}.", { min });
  if (max !== undefined && value > max) return fault("El máximo es {max}.", { max });
  // -0 is written as 0 in JSON and would look like a change.
  return value === 0 ? 0 : value;
}

/** One value. `kept`: those it already had, which stay although their choice was archived. */
function checkOne(field: Field, value: unknown, kept: readonly unknown[]): FieldValue | Fault {
  switch (field.type) {
    case "text": {
      const text = checkText(value, MAX_LINE);
      return typeof text === "string" ? text.trim().replace(/\s+/g, " ") : text;
    }
    case "long":
      return checkText(value, MAX_LONG);
    case "integer":
    case "decimal":
    case "percent":
    case "money":
    case "minutes":
      return checkNumber(field, value);
    case "date":
      return isDate(value) ? value : fault("Escribe una fecha que exista.");
    case "datetime": {
      const day = typeof value === "string" ? INSTANT.exec(value)?.[1] : undefined;
      // Without its offset nobody knows which instant it is.
      return isDate(day)
        ? new Date(value as string).toISOString()
        : fault("Escribe una fecha y una hora que existan.");
    }
    case "boolean":
      return typeof value === "boolean" ? value : fault("Elige sí o no.");
    case "select": {
      const choice = field.options.choices?.find((item) => item.id === value);
      return choice && (!choice.archived || kept.includes(value))
        ? choice.id
        : fault("Elige una opción de la lista.");
    }
    case "url": {
      const text = checkText(value, MAX_URL);
      if (typeof text !== "string") return text;
      // Only the web: a «javascript:» link would run in the page of whoever clicks it.
      return /^https?:\/\/[^\s/]/i.test(text.trim()) && URL.canParse(text.trim())
        ? text.trim()
        : fault("Escribe una dirección que empiece por http:// o https://.");
    }
    case "email": {
      const text = checkText(value, 320);
      if (typeof text !== "string") return text;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim())
        ? text.trim()
        : fault("Escribe un correo válido.");
    }
    default:
      // A document is `<owner>:<document>`: two ids.
      return typeof value === "string" && /^[\w.:-]{1,160}$/.test(value)
        ? value
        : fault("Elige un elemento de la lista.");
  }
}

const isFault = (value: FieldValue | Fault): value is Fault =>
  typeof value === "object" && !Array.isArray(value);

/** A value as it is kept, null when it is empty, or why it cannot be. */
export function checkValue(
  field: Field,
  value: unknown,
  current?: FieldValue | null,
): { value: FieldValue | null } | Fault {
  if (isEmpty(value)) return { value: null };
  const kept = Array.isArray(current) ? current : [current];
  if (!field.multiple) {
    const one = checkOne(field, value, kept);
    return isFault(one) ? one : { value: isEmpty(one) ? null : one };
  }
  if (!Array.isArray(value)) return fault("Este campo lleva una lista de valores.");
  if (value.length > MAX_VALUES) return fault("Como máximo {max} valores.", { max: MAX_VALUES });
  const list = new Set<string>();
  for (const item of value) {
    const one = checkOne(field, item, kept);
    if (isFault(one)) return one;
    list.add(String(one));
  }
  return { value: [...list] };
}

export const sameValue = (a: unknown, b: unknown): boolean =>
  isEmpty(a) ? isEmpty(b) : JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------- Definition

const id = z.string().regex(/^[\w-]{1,64}$/);
const base = { default: z.unknown().optional() };
const limits = { ...base, min: z.number().optional(), max: z.number().optional() };
const decimals = z.number().int().min(0).max(6).optional();
const choice = z.strictObject({
  id,
  name: z.string().trim().min(1).max(120),
  color: z.string().max(40).optional(),
  archived: z.boolean().optional(),
});
const SHAPES: Partial<Record<FieldType, z.ZodType>> = {
  integer: z.strictObject(limits),
  minutes: z.strictObject(limits),
  decimal: z.strictObject({ ...limits, decimals }),
  percent: z.strictObject({ ...limits, decimals }),
  money: z.strictObject({ ...limits, decimals, currency: z.string().regex(/^[A-Z]{3}$/) }),
  select: z.strictObject({ ...base, choices: z.array(choice).max(MAX_CHOICES) }),
};

/** What «today», «now» and «me» are: the day depends on the time zone of whoever asks. */
export type Now = { today: string; now: string; me: string };

function defaultOf(field: Field, now: Now): unknown {
  const value = field.options.default;
  if (field.type === "date" && value === "today") return now.today;
  if (field.type === "datetime" && value === "now") return now.now;
  if (field.type === "user" && value === "me") return field.multiple ? [now.me] : now.me;
  return value;
}

/** The options of a field before it is saved, or why they cannot be. */
export function checkOptions(
  type: FieldType,
  multiple: boolean,
  raw: unknown,
): { options: FieldOptions } | Fault {
  if (multiple && !allowsMany(type)) return fault("Ese tipo de campo lleva un solo valor.");
  const read = (SHAPES[type] ?? z.strictObject(base)).safeParse(raw);
  if (!read.success) return fault("Las opciones del campo no son válidas.");
  const options = read.data as FieldOptions;
  const { min, max, choices } = options;
  if (min !== undefined && max !== undefined && min > max)
    return fault("El mínimo es mayor que el máximo.");
  if (type === "select") {
    if (!choices?.some((item) => !item.archived)) return fault("La lista no tiene opciones.");
    if (new Set(choices.map((item) => item.id)).size < choices.length)
      return fault("Hay dos opciones iguales en la lista.");
    const live = choices.filter((item) => !item.archived).map((item) => item.name.toLowerCase());
    if (new Set(live).size < live.length) return fault("Hay dos opciones iguales en la lista.");
  }
  if (isEmpty(options.default)) delete options.default;
  else {
    const field: Field = { id: "", name: "", type, multiple, options, archived: false };
    const sample = { today: "2026-01-01", now: "2026-01-01T00:00:00Z", me: "me" };
    if (!("value" in checkValue(field, defaultOf(field, sample))))
      return fault("El valor inicial no es válido para este campo.");
  }
  return { options };
}

// ---------------------------------------------------------------------------- Forms

const condition = z.union([
  z.strictObject({
    field: z.string().max(80),
    in: z
      .array(z.union([z.string().max(200), z.number(), z.boolean()]))
      .min(1)
      .max(MAX_VALUES),
  }),
  z.strictObject({ field: z.string().max(80), filled: z.boolean() }),
]);
/** When a field is shown: all of its conditions hold. */
export const shownWhenSchema = z.array(condition).min(1).max(5);
export type ShownWhen = z.infer<typeof shownWhenSchema>;

/** A row of `work_type_field`. Without a project it is of the type. */
export type FormRow = {
  typeId: string;
  projectId: string | null;
  fieldId: string;
  section: string;
  position: number;
  required: boolean;
  hidden: boolean;
  shownWhen: ShownWhen | null;
};
export type FormField = {
  field: Field;
  section: string;
  position: number;
  required: boolean;
  shownWhen: ShownWhen | null;
};
export type FormOf = {
  typeId: string;
  projectId: string | null;
  /** Ids of the fields that the flow of the type asks for (`neededFields`). */
  needed?: ReadonlySet<string>;
};

const rowsOf = (rows: readonly FormRow[], typeId: string, projectId: string | null) =>
  rows.filter((row) => row.typeId === typeId && row.projectId === projectId);

/**
 * The form of a type in a project, in order. What the project says goes over what the type says,
 * except for a field the type requires: that one is neither hidden, nor optional, nor given
 * another condition, whatever its row says, because the type may have changed after it. One that the
 * flow asks for is not hidden either, or hiding it would be a way around the flow.
 */
export function formOf(
  fields: readonly Field[],
  rows: readonly FormRow[],
  { typeId, projectId, needed }: FormOf,
): FormField[] {
  const known = new Map(fields.map((field) => [field.id, field]));
  const merged = new Map(rowsOf(rows, typeId, null).map((row) => [row.fieldId, row]));
  for (const row of projectId === null ? [] : rowsOf(rows, typeId, projectId)) {
    const type = merged.get(row.fieldId);
    const fixed = type && !type.hidden && (type.required || needed?.has(row.fieldId));
    merged.set(row.fieldId, {
      ...row,
      required: row.required || !!(fixed && type.required),
      hidden: row.hidden && !fixed,
      shownWhen: fixed ? type.shownWhen : (row.shownWhen ?? type?.shownWhen ?? null),
    });
  }
  const form: FormField[] = [];
  for (const { fieldId, hidden, section, position, required, shownWhen } of merged.values()) {
    const field = known.get(fieldId);
    if (field && !field.archived && !hidden)
      form.push({ field, section, position, required, shownWhen });
  }
  const order = new Intl.Collator("es", { numeric: true });
  return form.sort((a, b) => a.position - b.position || order.compare(a.field.name, b.field.name));
}

/** The fields that apply with these values. The value of one that is not shown counts as empty. */
export function shownFields(form: readonly FormField[], draft: Draft): FormField[] {
  const byId = new Map(form.map((item) => [item.field.id, item]));
  const known = new Map<string, boolean>();
  const shown = (item: FormField): boolean => {
    const before = known.get(item.field.id);
    if (before !== undefined) return before;
    // Two that depend on each other are refused by `checkForm`; here they are shown, not looped.
    known.set(item.field.id, true);
    const holds = (item.shownWhen ?? []).every((test) => {
      const fieldId = idIn(test.field);
      const other = fieldId === null ? null : byId.get(fieldId);
      const value = fieldId === null || (other && shown(other)) ? valueAt(draft, test.field) : null;
      if ("filled" in test) return test.filled === !isEmpty(value);
      return (Array.isArray(value) ? value : [value]).some((one) => test.in.includes(one));
    });
    known.set(item.field.id, holds);
    return holds;
  };
  return form.filter(shown);
}

/** The ids of the required fields that apply and have no value. */
export function missingFields(form: readonly FormField[], draft: Draft): string[] {
  return shownFields(form, draft)
    .filter((item) => item.required && isEmpty(valueAt(draft, nameOf(item.field.id))))
    .map((item) => item.field.id);
}

/** What stops saving the form of a type, or what a project changes in it. */
export function checkForm(
  fields: readonly Field[],
  rows: readonly FormRow[],
  of: FormOf,
): Problem[] {
  const problems: Problem[] = [];
  const add = (fieldId: string, message: string, vars?: Fault["vars"]) =>
    problems.push({ field: nameOf(fieldId), ...fault(message, vars) });
  const known = new Map(fields.map((field) => [field.id, field]));
  const type = new Map(rowsOf(rows, of.typeId, null).map((row) => [row.fieldId, row]));
  const seen = new Set<string>();
  for (const row of rowsOf(rows, of.typeId, of.projectId)) {
    if (seen.has(row.fieldId)) add(row.fieldId, "Ese campo está dos veces en el formulario.");
    seen.add(row.fieldId);
    if (known.get(row.fieldId)?.archived !== false)
      add(row.fieldId, "Ese campo no existe o está archivado.");
    const above = of.projectId === null ? undefined : type.get(row.fieldId);
    if (!above || above.hidden) continue;
    const other = row.shownWhen && !sameValue(row.shownWhen, above.shownWhen);
    if (above.required && (row.hidden || !row.required || other))
      add(row.fieldId, "El tipo exige este campo: el proyecto no puede hacerlo opcional.");
    else if (of.needed?.has(row.fieldId) && (row.hidden || other))
      add(row.fieldId, "El flujo pide este campo: el proyecto no puede ocultarlo.");
  }

  const form = formOf(fields, rows, of);
  if (form.length > MAX_FIELDS)
    problems.push({
      field: "",
      ...fault("Un formulario lleva como máximo {max} campos.", { max: MAX_FIELDS }),
    });
  const byId = new Map(form.map((item) => [item.field.id, item]));
  const needs = new Map<string, string[]>();
  for (const { field, shownWhen } of form) {
    const on: string[] = [];
    for (const test of shownWhen ?? []) {
      const fieldId = idIn(test.field);
      const other = fieldId === null ? undefined : byId.get(fieldId)?.field;
      if (!other && !isColumn(test.field)) {
        add(field.id, "Su condición depende de un campo que no está en el formulario.");
        continue;
      }
      if (!other) continue;
      on.push(other.id);
      const single = { ...other, multiple: false };
      // An archived choice may stay in a condition: there are packages that have it.
      if ("in" in test && !test.in.every((one) => "value" in checkValue(single, one, one)))
        add(field.id, "Su condición pide un valor que ese campo no puede tener.");
    }
    needs.set(field.id, on);
  }
  for (const start of needs.keys()) {
    const reached = new Set<string>();
    const pending = [...needs.get(start)!];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (reached.has(next)) continue;
      reached.add(next);
      pending.push(...(needs.get(next) ?? []));
    }
    if (reached.has(start)) add(start, "Su condición acaba dependiendo de él mismo.");
  }
  return problems;
}

// ---------------------------------------------------------------------------- Writing

/** Only what was touched: `undefined` is not sent, and null or empty takes the value away. */
export type Change = { columns?: Record<string, unknown>; fields?: Record<string, unknown> };
export type Checked = {
  /** For `fields - removed || set`, so two people on different fields do not undo each other. */
  set: FieldValues;
  removed: string[];
  /** The package once changed. */
  after: Draft;
  problems: Problem[];
};

/** The draft of a new package with the initial values of the fields that apply and were not sent. */
export function withDefaults(form: readonly FormField[], change: Change, now: Now): Change {
  const sent = change.fields ?? {};
  const all: Record<string, unknown> = { ...sent };
  for (const { field } of form) {
    const value = defaultOf(field, now);
    if (all[field.id] === undefined && !isEmpty(value)) all[field.id] = value;
  }
  const draft = { columns: change.columns ?? {}, fields: all as FieldValues };
  const shown = new Set(shownFields(form, draft).map((item) => item.field.id));
  const kept = Object.entries(all).filter(([key]) => shown.has(key) || Object.hasOwn(sent, key));
  return { ...change, fields: Object.fromEntries(kept) };
}

/**
 * The custom fields of a change, checked against the form. `stored` is the package as it is, or
 * null for a new one. An old package may lack a field that became required later: that does not
 * stop changing something else, only emptying one or making one appear without filling it.
 */
export function checkFields(
  form: readonly FormField[],
  stored: Draft | null,
  change: Change,
): Checked {
  const before: Draft = stored ?? { columns: {}, fields: {} };
  const byId = new Map(form.map((item) => [item.field.id, item.field]));
  const set: FieldValues = {};
  const removed: string[] = [];
  const problems: Problem[] = [];
  for (const [fieldId, value] of Object.entries(change.fields ?? {})) {
    if (value === undefined) continue;
    const field = byId.get(fieldId);
    if (!field) {
      problems.push({ field: nameOf(fieldId), message: "Ese campo no está en el formulario." });
      continue;
    }
    const current = valueAt(before, nameOf(fieldId)) as FieldValue | null;
    if (sameValue(value, current)) continue;
    const checked = checkValue(field, value, current);
    if (!("value" in checked)) problems.push({ field: nameOf(fieldId), ...checked });
    else if (sameValue(checked.value, current)) continue;
    else if (checked.value === null) removed.push(fieldId);
    else set[fieldId] = checked.value;
  }

  const fields = { ...before.fields, ...set };
  for (const fieldId of removed) delete fields[fieldId];
  const after: Draft = { columns: { ...before.columns, ...change.columns }, fields };
  const shown = new Set(shownFields(form, after).map((item) => item.field.id));
  for (const fieldId of Object.keys(set))
    if (!shown.has(fieldId))
      problems.push({ field: nameOf(fieldId), message: "Ese campo no se usa con estos valores." });
  const lacked = new Set(stored ? missingFields(form, stored) : []);
  const wrong = new Set(problems.map((problem) => problem.field));
  for (const fieldId of missingFields(form, after))
    if (!lacked.has(fieldId) && !wrong.has(nameOf(fieldId)))
      problems.push({ field: nameOf(fieldId), message: "Este campo es obligatorio." });
  return { set, removed, after, problems };
}

/** The people, documents and the rest named in some values: whoever writes them must reach them. */
export function linkedIds(
  form: readonly FormField[],
  values: FieldValues,
): { field: string; type: LinkType; id: string }[] {
  return form.flatMap(({ field }) => {
    const { type } = field;
    const value = Object.hasOwn(values, field.id) ? values[field.id] : null;
    if (!isLink(type) || isEmpty(value)) return [];
    return [value].flat().map((one) => ({ field: nameOf(field.id), type, id: String(one) }));
  });
}
