/**
 * Typed data tables are .tabla vault files inheriting portfolios, sharing, workspaces and
 * trash, with rows stored in server/table.ts. Relations, attachments, forms and search text
 * extend the model; layouts, formulas and row history support richer views. Relative imports
 * permit direct Node tests.
 */

import { storable, storableText } from "../storable.ts";
import { cleanWidgets, type Widget } from "./pivot.ts";

export const TABLE_MIME = "application/vnd.grafito.table+json";
export const TABLE_EXTENSION = ".tabla";

export function isTableName(name: string): boolean {
  return /\.tabla$/i.test(name);
}

/** Column names for a new table, split on commas, without duplicates. */
export function tableColumnNames(value: string, limit = 30): string[] {
  const names: string[] = [];
  for (const part of value.split(",")) {
    const name = part.trim().replace(/\s+/g, " ").slice(0, 120);
    if (!name || names.some((item) => item.toLowerCase() === name.toLowerCase())) continue;
    names.push(name);
    if (names.length >= limit) break;
  }
  return names;
}

/** File content only identifies a table; its data is stored separately. */
export function emptyTableFile(): string {
  return JSON.stringify({ type: "grafito-table", version: 1 });
}

export const FIELD_TYPES = [
  "text",
  "identifier",
  "number",
  "date",
  "time",
  "select",
  "checkbox",
  "link",
  "relation",
  "user",
  "event",
  "file",
  "formula",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** What a column type is called in Spanish and in English, for agents and the API. */
const TYPE_NAMES: Record<string, { type: FieldType; multiple?: boolean }> = {
  texto: { type: "text" },
  identificador: { type: "identifier" },
  id: { type: "identifier" },
  numero: { type: "number" },
  fecha: { type: "date" },
  calendario: { type: "date" },
  calendar: { type: "date" },
  hora: { type: "time" },
  seleccion: { type: "select", multiple: false },
  opcion: { type: "select", multiple: false },
  opciones: { type: "select", multiple: true },
  "seleccion multiple": { type: "select", multiple: true },
  multiselect: { type: "select", multiple: true },
  "multi select": { type: "select", multiple: true },
  casilla: { type: "checkbox" },
  booleano: { type: "checkbox" },
  boolean: { type: "checkbox" },
  vinculo: { type: "link" },
  enlace: { type: "link" },
  relacion: { type: "relation" },
  usuario: { type: "user", multiple: false },
  usuarios: { type: "user", multiple: true },
  persona: { type: "user", multiple: false },
  personas: { type: "user", multiple: true },
  people: { type: "user", multiple: true },
  users: { type: "user", multiple: true },
  evento: { type: "event", multiple: false },
  eventos: { type: "event", multiple: true },
  events: { type: "event", multiple: true },
  adjunto: { type: "file" },
  archivo: { type: "file" },
  attachment: { type: "file" },
  formula: { type: "formula" },
};

/**
 * A column type from how someone writes it: its id (text, select…), its Spanish name, or a name
 * that also says one or several (usuarios, selección múltiple). Null when it is none of them.
 */
export function parseFieldType(text: string): { type: FieldType; multiple?: boolean } | null {
  const key = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!key) return null;
  if ((FIELD_TYPES as readonly string[]).includes(key)) return { type: key as FieldType };
  return TYPE_NAMES[key] ?? null;
}

/**
 * Public-form field types. Links, relations and formulas require vault access; attachments are
 * handled separately.
 */
export const PUBLIC_FIELD_TYPES = [
  "text",
  "identifier",
  "number",
  "date",
  "time",
  "select",
  "checkbox",
] as const;
export type PublicFieldType = (typeof PUBLIC_FIELD_TYPES)[number];

export function isPublicField(type: FieldType): type is PublicFieldType {
  return (PUBLIC_FIELD_TYPES as readonly string[]).includes(type);
}

export type TableField = {
  id: string;
  name: string;
  type: FieldType;
  /** Selection-column choices. */
  choices?: string[];
  /**
   * Whether a cell holds several values. Only selections, relations, people and events can; a
   * selection holds one unless it says so, the others several (as they always did).
   */
  multiple?: boolean;
  /** Related table's .tabla document ID. */
  relatedTableId?: string | null;
  /** The related table's column a relation shows; without it, its first text column. */
  shownFieldId?: string | null;
  /** Formula expression belongs to the column, not individual cells; see formula.ts. */
  formula?: string | null;
  position: number;
  width?: number | null;
};

/** Link or attachment cells reference notes, files or portfolios. */
export type VaultRef = { id: string; kind: "document" | "portfolio" };

/** Relation cells reference rows in another table. */
export type RowRef = { tableId: string; rowId: string };

/** People cells keep only the id; whoever reads them gets the name and nothing else. */
export type UserRef = { userId: string };

/** Event cells reference a calendar event, and its day when it repeats. */
export type EventRef = { eventId: string; occurrence: string | null };

/** References that are read from the server, unlike the vault's own documents. */
export type CellRef = RowRef | UserRef | EventRef;

export type CellValue =
  string | number | boolean | string[] | VaultRef[] | RowRef[] | UserRef[] | EventRef[] | null;

export type TableRow = {
  id: string;
  position: number;
  cells: Record<string, CellValue>;
  updatedAt: number;
  updatedBy: string;
};

/** Table form configuration and public-link availability. */
export type TableForm = {
  title: string;
  description: string;
  /** Ordered requested columns and required flags. */
  fields: { id: string; required: boolean }[];
  publicToken: string | null;
  enabled: boolean;
  /** Current link creation and expiry; null means no expiry. */
  openedAt?: number | null;
  expiresAt?: number | null;
  revokedAt?: number | null;
  /** Authenticated invitation link, unavailable to arbitrary visitors. */
  inviteToken: string | null;
  invites: FormInvite[];
};

/** Invitation to fill a form without granting table access. */
export type FormInvite = { kind: "user" | "org"; subjectId: string };

/** Form view excludes existing rows. */
export type FormFieldView = {
  id: string;
  name: string;
  type: FieldType;
  choices?: string[];
  required: boolean;
  multiple?: boolean;
  relatedTableId?: string | null;
  /** The related table's column a relation shows; without it, its first text column. */
  shownFieldId?: string | null;
};

export const MAX_TEXT = 10_000;
export const MAX_LINKS = 50;
export const MAX_FIELDS = 100;
export const MAX_ROWS = 20_000;
export const MAX_FORM_TEXT = 4_000;

/** The narrowest and the widest a column can be dragged to, in pixels. */
export const MIN_WIDTH = 60;
export const MAX_WIDTH = 1200;

/** A column width the server keeps: whole pixels between the least and the most. */
export function clampWidth(width: number): number {
  if (!Number.isFinite(width)) return MIN_WIDTH;
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));
}

export const VIEW_MODES = ["grid", "kanban", "gallery", "calendar", "dashboard"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/** Table layout: boards group by selection, calendars by date and dashboards hold widgets. */
export type TableLayout = {
  mode: ViewMode;
  kanbanFieldId: string | null;
  calendarFieldId: string | null;
  widgets: Widget[];
  /** Columns that stay in sight while the others are scrolled. */
  frozen: string[];
};

export const MAX_FROZEN = 20;

export function cleanLayout(value: unknown): TableLayout {
  const raw = value && typeof value === "object" ? (value as Partial<TableLayout>) : {};
  const mode = (VIEW_MODES as readonly string[]).includes(raw.mode ?? "")
    ? (raw.mode as ViewMode)
    : "grid";
  const id = (item: unknown) =>
    typeof item === "string" && item.length > 0 && item.length <= 80 ? item : null;
  return {
    mode,
    kanbanFieldId: id(raw.kanbanFieldId),
    calendarFieldId: id(raw.calendarFieldId),
    widgets: cleanWidgets(raw.widgets),
    frozen: [
      ...new Set((Array.isArray(raw.frozen) ? raw.frozen : []).flatMap((one) => id(one) ?? [])),
    ].slice(0, MAX_FROZEN),
  };
}

export function isVaultRef(value: unknown): value is VaultRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as VaultRef;
  return (
    typeof ref.id === "string" &&
    ref.id.length > 0 &&
    ref.id.length <= 80 &&
    (ref.kind === "document" || ref.kind === "portfolio")
  );
}

export function isRowRef(value: unknown): value is RowRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as RowRef;
  return (
    typeof ref.tableId === "string" &&
    typeof ref.rowId === "string" &&
    ref.tableId.length > 0 &&
    ref.rowId.length > 0 &&
    ref.tableId.length <= 80 &&
    ref.rowId.length <= 80
  );
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 80;

export function isUserRef(value: unknown): value is UserRef {
  return Boolean(value) && typeof value === "object" && isId((value as UserRef).userId);
}

export function isEventRef(value: unknown): value is EventRef {
  return Boolean(value) && typeof value === "object" && isId((value as EventRef).eventId);
}

/** The references of a cell to rows, people or events. */
export function cellRefs(value: CellValue | undefined): CellRef[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).filter(
    (ref): ref is CellRef => isRowRef(ref) || isUserRef(ref) || isEventRef(ref),
  );
}

/** Where the text of a reference is kept: two columns can show the same row differently. */
export function refKey(fieldId: string, ref: CellRef): string {
  if ("userId" in ref) return `user:${ref.userId}`;
  if ("eventId" in ref) return `event:${ref.eventId}:${ref.occurrence ?? ""}`;
  return `${fieldId}:${ref.tableId}:${ref.rowId}`;
}

export type RefType = "relation" | "user" | "event";

/** Column types whose cells are chosen from a list the server gives. */
export function isRefType(type: FieldType): type is RefType {
  return type === "relation" || type === "user" || type === "event";
}

/**
 * Normalize a cell for its type, returning null for empty/invalid values so the server never
 * stores mismatched types.
 */
export function cleanCell(type: FieldType, value: unknown): CellValue {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value)) value = storable(value);
  switch (type) {
    case "text":
    case "select":
      return typeof value === "string" || typeof value === "number"
        ? storableText(String(value).slice(0, MAX_TEXT)) || null
        : null;
    case "identifier": {
      if (typeof value !== "string" && typeof value !== "number") return null;
      const text = storableText(String(value).slice(0, MAX_TEXT)).trim();
      return text || null;
    }
    case "number": {
      const number = typeof value === "number" ? value : Number(ungrouped(String(value).trim()));
      return Number.isFinite(number) ? number : null;
    }
    case "date":
      return cleanDate(value);
    case "time":
      return cleanTime(value);
    case "checkbox":
      if (typeof value === "boolean") return value;
      return ["1", "true", "sí", "si", "x", "yes"].includes(String(value).trim().toLowerCase())
        ? true
        : null;
    case "link":
    case "file": {
      if (!Array.isArray(value)) return null;
      const refs = value
        .filter(isVaultRef)
        .filter((ref) => type === "link" || ref.kind === "document")
        .map((ref) => ({ id: ref.id, kind: ref.kind }));
      const unique = [...new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref])).values()].slice(
        0,
        MAX_LINKS,
      );
      return unique.length ? unique : null;
    }
    case "relation": {
      if (!Array.isArray(value)) return null;
      const refs = value
        .filter(isRowRef)
        .map((ref) => ({ tableId: ref.tableId, rowId: ref.rowId }));
      const unique = [
        ...new Map(refs.map((ref) => [`${ref.tableId}:${ref.rowId}`, ref])).values(),
      ].slice(0, MAX_LINKS);
      return unique.length ? unique : null;
    }
    case "user": {
      if (!Array.isArray(value)) return null;
      const ids = [...new Set(value.filter(isUserRef).map((ref) => ref.userId))];
      return ids.length ? ids.slice(0, MAX_LINKS).map((userId) => ({ userId })) : null;
    }
    case "event": {
      if (!Array.isArray(value)) return null;
      const refs = value.filter(isEventRef).map((ref) => ({
        eventId: ref.eventId,
        occurrence: cleanDate(ref.occurrence),
      }));
      const unique = [...new Map(refs.map((ref) => [refKey("", ref), ref])).values()];
      return unique.length ? unique.slice(0, MAX_LINKS) : null;
    }
    case "formula":
      return null;
  }
}

/** Column types whose cells may hold one value or several. */
export const MULTIPLE_TYPES = ["select", "user", "relation", "event"] as const;

export function allowsMultiple(type: FieldType): boolean {
  return (MULTIPLE_TYPES as readonly string[]).includes(type);
}

/** Whether a column's cells hold several values. */
export function isMultiple(field: Pick<TableField, "type" | "multiple">): boolean {
  if (!allowsMultiple(field.type)) return false;
  return field.multiple ?? field.type !== "select";
}

/** The options of a multiple selection, from a list or a text with commas. */
function choiceList(value: unknown): string[] {
  const parts = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,;\n]/)
      : typeof value === "number"
        ? [value]
        : [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of parts) {
    const text = cleanCell("select", part);
    if (typeof text !== "string") continue;
    const choice = text.trim();
    if (!choice || seen.has(choice.toLowerCase())) continue;
    seen.add(choice.toLowerCase());
    list.push(choice);
    if (list.length >= MAX_LINKS) break;
  }
  return list;
}

/**
 * Normalize a cell for its column: its type, and whether it holds one value or several. A single
 * value keeps the first of a list; several values take a single one as a list of one.
 */
export function cleanFieldCell(
  field: Pick<TableField, "type" | "multiple">,
  value: unknown,
): CellValue {
  if (field.type === "select") {
    if (isMultiple(field)) {
      const list = choiceList(value);
      return list.length ? list : null;
    }
    return cleanCell("select", Array.isArray(value) ? value.find((item) => item !== "") : value);
  }
  const cleaned = cleanCell(field.type, value);
  if (!allowsMultiple(field.type) || isMultiple(field) || !Array.isArray(cleaned)) return cleaned;
  return cleaned.length ? (cleaned.slice(0, 1) as CellValue) : null;
}

/** The options a selection cell holds, whatever it holds one or several. */
export function chosenOptions(value: CellValue | undefined): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).filter((item): item is string => typeof item === "string");
}

/** Normalize 24-hour HH:MM time, accepting values such as 14:30, 14:30:00 and 2:05. */
/**
 * ISO calendar day (YYYY-MM-DD) from an ISO date or datetime, or a day/month/year text. Days
 * that do not exist (31 April, 29 February outside leap years) are rejected: Date.parse rolls
 * them over to the next month, and a native date input cannot show them, so the cell editor
 * would open blank.
 */
export function cleanDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  // Optional time part: HH:MM, seconds and fraction, then Z or an offset; all in range.
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ]([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(
      text,
    );
  const dmy = iso ? null : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!iso && !dmy) return null;
  const [year, month, day] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : [Number(dmy![3]), Number(dmy![2]), Number(dmy![1])];
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1) return null;
  if (date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Value a native date or time cell editor should save. The input reports "" both when it is
 * cleared and while a date is only partly typed (validity.badInput): a partial entry keeps the
 * previous value (undefined) instead of erasing it.
 */
export function pickerValue(
  type: "date" | "time",
  raw: string,
  incomplete: boolean,
): CellValue | undefined {
  if (raw === "") return incomplete ? undefined : null;
  return cleanCell(type, raw) ?? undefined;
}

export function cleanTime(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] === undefined ? 0 : Number(match[3]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Trimmed case-insensitive identifier key; empty values do not count. */
export function identifierKey(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).trim().toLocaleLowerCase("es");
}

/** First duplicate identifier, excluding empty values, or null. */
export function duplicateIdentifier(values: unknown[]): string | null {
  const seen = new Set<string>();
  for (const value of values) {
    const cleaned = cleanCell("identifier", value);
    if (typeof cleaned !== "string") continue;
    const key = identifierKey(cleaned);
    if (!key) continue;
    if (seen.has(key)) return cleaned;
    seen.add(key);
  }
  return null;
}

/** Comparable text, number or date for filtering and sorting. */
export function sortKey(
  type: FieldType,
  value: CellValue,
  title: (ref: VaultRef) => string,
  refTitle: (ref: CellRef) => string = () => "",
): string | number {
  if (value === null || value === undefined) return "";
  if (type === "number" && typeof value === "number") return value;
  if (type === "checkbox") return value ? 1 : 0;
  if (type === "select") return chosenOptions(value).join(", ");
  if (type === "formula") {
    if (typeof value === "number") return value;
    if (typeof value === "boolean") return value ? 1 : 0;
    return value === null ? "" : String(value);
  }
  if ((type === "link" || type === "file") && Array.isArray(value))
    return value.filter(isVaultRef).map(title).join(", ");
  if (isRefType(type)) return cellRefs(value).map(refTitle).join(", ");
  return String(value);
}

export function compareKeys(a: string | number, b: string | number): number {
  // Empty cells sort last in either direction.
  if (a === "" && b !== "") return 1;
  if (b === "" && a !== "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "es", { numeric: true, sensitivity: "base" });
}

/** Plain cell text for search, excluding IDs. */
export function plainCell(
  type: FieldType,
  value: CellValue,
  label: (ref: VaultRef | CellRef) => string = () => "",
): string {
  if (value === null || value === undefined) return "";
  if (type === "checkbox") return value ? "sí" : "";
  if (type === "select") return chosenOptions(value).join(" ");
  if (type === "formula") {
    if (typeof value === "boolean") return value ? "sí" : "";
    return value === null || Array.isArray(value) ? "" : String(value);
  }
  if ((type === "link" || type === "file" || isRefType(type)) && Array.isArray(value)) {
    return value
      .map((ref) => label(ref as VaultRef | CellRef))
      .filter(Boolean)
      .join(" ");
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// CSV

/** UTF-8 BOM lets Excel decode accented characters correctly. */
const BOM = String.fromCharCode(0xfeff);

/** Parse comma/semicolon CSV with escaped quotes and multiline quoted fields. */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  // The heading, without what goes in quotes: a comma in a name separates nothing.
  const firstLine = source.replace(/"(?:[^"]|"")*"/g, "").split(/\r?\n/, 1)[0] ?? "";
  const separator =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
      continue;
    }
    if (char === '"' && cell === "") quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((line) => line.some((value) => value.trim() !== ""));
}

/** Generate comma-separated CSV with necessary quoting for Excel and LibreOffice. */
/**
 * Text a spreadsheet would run as a formula; a phone or a signed number is not. A line feed and
 * the full-width ＝＋－＠ count too: some spreadsheets read them as the plain ones (OWASP).
 */
const FORMULA_START = /^(?:[=@\t\r\n＝＋－＠]|[+-](?![\d\s().,-]*$))/;

/**
 * Anybody can fill a public form, so a cell that starts like a formula goes with an apostrophe in
 * front, which spreadsheets take as "this is text". `csvCell` takes it off when it comes back.
 */
export function toCsv(rows: string[][]): string {
  const plain = (value: string) => (FORMULA_START.test(value) ? `'${value}` : value);
  const quote = (value: string) =>
    /[",\n\r;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return `${BOM}${rows.map((row) => row.map((value) => quote(plain(value))).join(",")).join("\r\n")}\r\n`;
}

/** An imported value as it was before `toCsv` marked it as text. */
export function csvCell(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
}

/**
 * A written amount as JavaScript reads it. Points and commas are taken as separators of
 * thousands only where they cannot be anything else: 1.234,50 or 1,234.50 or 1.234.567.
 * 1.234 alone stays as it always was, one and a bit.
 */
function ungrouped(text: string): string {
  if (/^-?\d{1,3}(?:(?:\.\d{3})+,\d+|(?:\.\d{3}){2,})$/.test(text))
    return text.replaceAll(".", "").replace(",", ".");
  if (/^-?\d{1,3}(?:(?:,\d{3})+\.\d+|(?:,\d{3}){2,})$/.test(text)) return text.replaceAll(",", "");
  return text.replace(",", ".");
}

/** Infer an imported column's type from its values. */
export function guessType(values: string[]): FieldType {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  if (filled.length === 0) return "text";
  // A code or a phone is not an amount: as a number it would lose its zeros or its last digits.
  // 12.345.678 can be somebody's identity number.
  const code = (value: string) =>
    /^-?0\d/.test(value) ||
    value.replace(/\D/g, "").length > 15 ||
    /^\d+(?:\.\d{3}){2,}$/.test(value);
  // Beside 1.234,50 a 1.234 is a thousand and something, but it would be read as one and a bit.
  const mixed =
    filled.some((value) => /\d[.,]\d{3}[.,]\d/.test(value)) &&
    filled.some((value) => /^-?\d{1,3}[.,]\d{3}$/.test(value));
  if (
    !mixed &&
    !filled.some(code) &&
    filled.every((value) => cleanCell("number", value) !== null && /^-?[\d.,\s]+$/.test(value))
  )
    return "number";
  if (filled.every((value) => cleanCell("date", value) !== null)) return "date";
  if (filled.every((value) => cleanCell("time", value) !== null)) return "time";
  if (
    filled.every((value) =>
      ["sí", "si", "no", "true", "false", "x", "1", "0", "yes"].includes(value.toLowerCase()),
    )
  )
    return "checkbox";
  return "text";
}
