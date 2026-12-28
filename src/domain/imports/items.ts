import { isDate } from "../calendar/time.ts";
import type { Field } from "../projects/fields.ts";
import type { SheetValue } from "./sheet.ts";

/**
 * What comes from another tool, in the words of that tool: a row of a table or a work package of
 * OpenProject give the same item. What its words mean here is said by a person in the settings,
 * and `translate` applies it. Nothing is guessed in silence: what has no place here is told.
 * Relative imports permit Node tests.
 */

/** Where a column of a table goes. A custom field is `fields.<id>`. */
export const TARGETS = [
  "id",
  "title",
  "description",
  "type",
  "status",
  "priority",
  "severity",
  "assignee",
  "responsible",
  "author",
  "parent",
  "follows",
  "version",
  "labels",
  "startDate",
  "endDate",
  "deadline",
  "estimated",
  "progress",
  "createdAt",
  "closedAt",
] as const;
export type Target = (typeof TARGETS)[number];

/** The words of the other tool that a person gives a meaning here. */
export const WORDS = ["type", "status", "priority", "severity", "person"] as const;
export type Word = (typeof WORDS)[number];

export type Item = {
  id: string;
  title: string;
  description: string;
  type: string;
  status: string;
  priority: string;
  severity: string;
  assignee: string;
  responsible: string;
  author: string;
  parent: string;
  /** Those that have to end before it starts. */
  follows: string[];
  version: string;
  labels: string[];
  startDate: string | null;
  endDate: string | null;
  deadline: string | null;
  estimated: number | null;
  progress: number | null;
  createdAt: number | null;
  closedAt: number | null;
  /** Its own fields: in a table by the id of ours, in another tool by the name of theirs. */
  fields: Record<string, SheetValue>;
};

export type DayOrder = "dmy" | "mdy";
export type Settings = {
  /** Of a table: where each column goes; "" leaves it out. */
  columns: string[];
  order: DayOrder;
  /** The type of what brings none, or one without a meaning here. */
  typeId: string;
  /** What each word means: the id of ours. A missing one has none. */
  words: Record<Word, Record<string, string>>;
  /** Of another tool: the field of ours, by the name of theirs. */
  fields: Record<string, string>;
  /** Make the versions that the project does not have. */
  versions: boolean;
  /** What hangs from the packages of another server. */
  comments: boolean;
  files: boolean;
  times: boolean;
};

export const emptySettings = (): Settings => ({
  columns: [],
  order: "dmy",
  typeId: "",
  words: { type: {}, status: {}, priority: {}, severity: {}, person: {} },
  fields: {},
  versions: true,
  comments: true,
  files: true,
  times: true,
});

// ── Reading a cell ───────────────────────────────────────────────────────────

/** A cell that says nothing readable for where it goes. */
export class CellError extends Error {
  readonly vars: Record<string, string>;
  constructor(message: string, value: SheetValue) {
    super(message);
    this.vars = { value: String(value).slice(0, 80) };
  }
}

const textOf = (value: SheetValue | undefined): string =>
  value === null || value === undefined ? "" : String(value).trim();

const two = (text: string) => text.padStart(2, "0");

/** A day written as 2026-01-31, 31/1/2026 or 31-1-26; with the month first when it is said so. */
export function dayOf(value: SheetValue | undefined, order: DayOrder): string | null {
  const text = textOf(value);
  if (!text) return null;
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(text);
  const local = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[T ,].*)?$/.exec(text);
  let day = "";
  if (iso) day = `${iso[1]}-${two(iso[2]!)}-${two(iso[3]!)}`;
  else if (local) {
    const year = local[3]!.length === 2 ? `20${local[3]}` : local[3]!;
    const [date, month] = order === "dmy" ? [local[1]!, local[2]!] : [local[2]!, local[1]!];
    day = `${year}-${two(month)}-${two(date)}`;
  }
  if (!isDate(day)) throw new CellError("«{value}» no es una fecha que se entienda.", value!);
  return day;
}

/** Minutes of «8», «7,5», «1h 30m», «2 d» (of 8 hours) or PT8H. Without a unit, hours. */
export function minutesOf(value: SheetValue | undefined): number | null {
  const text = textOf(value).toLowerCase();
  if (!text) return null;
  const bad = () => new CellError("«{value}» no es una duración que se entienda.", value!);
  const plain = Number(text.replace(",", "."));
  if (Number.isFinite(plain)) {
    if (plain < 0) throw bad();
    return Math.round(plain * 60) || null;
  }
  const iso =
    /^p(?:(\d+(?:\.\d+)?)d)?(?:t(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m)?(?:\d+(?:\.\d+)?s)?)?$/.exec(text);
  // An ISO day is one of the clock: that is how OpenProject writes 24 hours of work.
  if (iso && text.length > 1)
    return (
      Math.round(Number(iso[1] ?? 0) * 1440 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0)) ||
      null
    );
  const parts = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(d|h|m(?:in)?)[a-zá-ú]*\.?/g)];
  if (!parts.length || text.replace(/(\d+(?:[.,]\d+)?)\s*(d|h|m(?:in)?)[a-zá-ú]*\.?|[\s,y]/g, ""))
    throw bad();
  const worth: Record<string, number> = { d: 480, h: 60, m: 1 };
  return Math.round(
    parts.reduce(
      (all, [, amount, unit]) => all + Number(amount!.replace(",", ".")) * worth[unit![0]!]!,
      0,
    ),
  );
}

function numberOf(value: SheetValue | undefined, what: string): number | null {
  const text = textOf(value).replace(/\s*%$/, "");
  if (!text) return null;
  const number = typeof value === "number" ? value : Number(text.replace(",", "."));
  if (!Number.isFinite(number)) throw new CellError(what, value!);
  return number;
}

const instantOf = (value: SheetValue | undefined, order: DayOrder): number | null => {
  const text = textOf(value);
  if (!text) return null;
  const whole = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : NaN;
  return Number.isFinite(whole) ? whole : Date.parse(`${dayOf(value, order)}T00:00:00Z`);
};

/** «#12» and «12» are the same one. */
const refOf = (text: string): string => text.replace(/^#\s*/, "");

const listOf = (value: SheetValue | undefined): string[] =>
  textOf(value)
    .split(/[,;\n]/)
    .map((one) => one.trim())
    .filter(Boolean);

/** A row of a table as an item. `CellError` when a cell cannot be read. */
export function itemOf(cells: readonly SheetValue[], settings: Settings): Item {
  const at = (target: string): SheetValue | undefined => {
    const index = settings.columns.indexOf(target);
    return index < 0 ? undefined : cells[index];
  };
  const { order } = settings;
  const fields: Record<string, SheetValue> = {};
  settings.columns.forEach((target, index) => {
    const value = cells[index];
    if (target.startsWith("fields.") && textOf(value)) fields[target.slice(7)] = value!;
  });
  const words = Object.fromEntries(
    (["id", "title", "type", "status", "priority", "severity"] as const).map((one) => [
      one,
      textOf(at(one)),
    ]),
  ) as Pick<Item, "id" | "title" | "type" | "status" | "priority" | "severity">;
  return {
    ...words,
    id: refOf(words.id),
    description: textOf(at("description")),
    assignee: textOf(at("assignee")),
    responsible: textOf(at("responsible")),
    author: textOf(at("author")),
    parent: refOf(textOf(at("parent"))),
    follows: listOf(at("follows")).map(refOf),
    version: textOf(at("version")),
    labels: listOf(at("labels")),
    startDate: dayOf(at("startDate"), order),
    endDate: dayOf(at("endDate"), order),
    deadline: dayOf(at("deadline"), order),
    estimated: minutesOf(at("estimated")),
    progress: numberOf(at("progress"), "«{value}» no es un avance que se entienda."),
    createdAt: instantOf(at("createdAt"), order),
    closedAt: instantOf(at("closedAt"), order),
    fields,
  };
}

// ── What it is here ──────────────────────────────────────────────────────────

/** The same word, however it was written. */
export const plainWord = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();

const HEADERS: Record<Target, string> = {
  id: "id|#|clave|key|codigo|identificador|numero|n|ref|referencia|issue key|ticket",
  title: "titulo|title|asunto|subject|summary|resumen|nombre|name|tarea|task|task name",
  description: "descripcion|description|detalle|detail",
  type: "tipo|type|issue type|tracker",
  status: "estado|status|state",
  priority: "prioridad|priority",
  severity: "gravedad|severity|severidad",
  assignee: "asignado|assignee|assigned to|asignado a|encargado",
  responsible: "responsable|responsible|accountable",
  author: "autor|author|creado por|created by|reporter|informador|logged by",
  parent: "padre|parent|dentro de|parent id|superior",
  follows: "predecesoras|predecessors|depende de|depends on|follows",
  version: "version|target version|fix version|version prevista|milestone",
  labels: "etiquetas|labels|tags",
  startDate: "inicio|empieza|start|start date|fecha de inicio",
  endDate: "fin|termina|end|end date|finish|finish date|fecha de fin|fecha de finalizacion",
  deadline: "limite|fecha limite|deadline|due|due date|vence|vencimiento",
  estimated: "estimado|esfuerzo estimado|estimate|estimated time|work|trabajo|estimated effort",
  progress: "avance|progreso|progress|% complete|percentage done|% completado",
  createdAt: "creado|created|created on|created at|fecha de creacion",
  closedAt: "cerrado|closed|closed on|resolved|resuelto|fecha de cierre",
};

/** Where each column seems to go, by its name, for the person to look at. Each place, once. */
export function guessColumns(headers: readonly string[], fields: readonly Field[]): string[] {
  const used = new Set<string>();
  return headers.map((header) => {
    const word = plainWord(header);
    const target =
      TARGETS.find((one) => HEADERS[one].split("|").includes(word)) ??
      fields
        .filter((one) => !one.archived && plainWord(one.name) === word)
        .map((one) => `fields.${one.id}`)[0] ??
      "";
    if (!word || used.has(target)) return "";
    used.add(target);
    return target;
  });
}

/** What each word seems to mean, when one of ours is called the same. */
export function guessWords(
  words: readonly string[],
  ours: readonly { id: string; name: string }[],
): Record<string, string> {
  const by = new Map(ours.map((one) => [plainWord(one.name), one.id]));
  return Object.fromEntries(
    words.flatMap((word) => {
      const id = by.get(plainWord(word));
      return id ? [[word, id]] : [];
    }),
  );
}

export type Note = { message: string; vars?: Record<string, string> };

/** What an item is here: what is written, and what had no place. */
export type Translated = {
  title: string;
  typeId: string;
  statusId: string | null;
  patch: {
    description: string;
    priorityId: string | null;
    severityId: string | null;
    assigneeId: string | null;
    responsibleId: string | null;
    labels: string[];
    startDate: string | null;
    endDate: string | null;
    deadline: string | null;
    estimatedMinutes: number | null;
    fields: Record<string, unknown>;
  };
  progress: number | null;
  notes: Note[];
};

/** A value of a table as a custom field keeps it, or why not. */
export function fieldValue(field: Field, value: SheetValue, settings: Settings): unknown {
  const text = textOf(value);
  const bad = () => new CellError("«{value}» no vale para el campo.", value);
  switch (field.type) {
    case "integer":
    case "decimal":
    case "percent":
    case "money": {
      const number = numberOf(value, "«{value}» no es un número.");
      return number;
    }
    case "minutes":
      return minutesOf(value);
    case "date":
      return dayOf(value, settings.order);
    case "datetime": {
      const at = instantOf(value, settings.order);
      return at === null ? null : new Date(at).toISOString();
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      if (/^(s[ií]|yes|true|verdadero|1|x)$/i.test(text)) return true;
      if (/^(no|false|falso|0)$/i.test(text)) return false;
      throw bad();
    }
    case "select": {
      const names = field.multiple ? listOf(value) : [text];
      const ids = names.map((name) => {
        const found = field.options.choices?.find(
          (one) => !one.archived && plainWord(one.name) === plainWord(name),
        );
        if (!found) throw bad();
        return found.id;
      });
      return field.multiple ? ids : ids[0];
    }
    case "user": {
      const ids = (field.multiple ? listOf(value) : [text]).map((name) => {
        const id = settings.words.person[name];
        if (!id) throw bad();
        return id;
      });
      return field.multiple ? ids : ids[0];
    }
    case "text":
    case "long":
    case "url":
    case "email":
      return text;
    default:
      throw bad();
  }
}

export function translate(item: Item, settings: Settings, fields: readonly Field[]): Translated {
  const notes: Note[] = [];
  /** What a word means; when it says something that means nothing here, it is told. */
  const meaning = (kind: Word, word: string, message: string): string | null => {
    if (!word) return null;
    const id = settings.words[kind][word];
    if (!id) notes.push({ message, vars: { value: word } });
    return id || null;
  };
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item.fields)) {
    // A column of a table names ours; another tool, its own.
    const id = settings.columns.includes(`fields.${key}`) ? key : settings.fields[key];
    const field = fields.find((one) => one.id === id && !one.archived);
    const vars = { field: field?.name ?? key, value: textOf(value).slice(0, 80) };
    if (!field) {
      notes.push({ message: "«{field}» no tiene campo aquí: {value}", vars });
      continue;
    }
    try {
      const made = fieldValue(field, value, settings);
      if (made !== null && made !== "") own[field.id] = made;
    } catch (error) {
      if (!(error instanceof CellError)) throw error;
      notes.push({ message: "«{field}» no admite este valor: {value}", vars });
    }
  }
  let { startDate, endDate } = item;
  if (startDate && endDate && endDate < startDate) {
    notes.push({
      message: "Terminaba antes de empezar, así que va sin fechas: {value}",
      vars: { value: `${startDate} – ${endDate}` },
    });
    startDate = endDate = null;
  }
  const progress =
    item.progress === null ? null : Math.min(100, Math.max(0, Math.round(item.progress)));
  return {
    title: item.title || item.id,
    typeId: meaning("type", item.type, "Su tipo no tiene equivalente: {value}") ?? settings.typeId,
    statusId: meaning("status", item.status, "Su estado no tiene equivalente: {value}"),
    patch: {
      description: item.description,
      priorityId: meaning("priority", item.priority, "Su prioridad no tiene equivalente: {value}"),
      severityId: meaning("severity", item.severity, "Su gravedad no tiene equivalente: {value}"),
      assigneeId: meaning("person", item.assignee, "Su asignado no está aquí: {value}"),
      responsibleId: meaning("person", item.responsible, "Su responsable no está aquí: {value}"),
      labels: item.labels,
      startDate,
      endDate,
      deadline: item.deadline,
      estimatedMinutes: item.estimated,
      fields: own,
    },
    progress,
    notes,
  };
}

/** The words an item uses, to ask a person what they mean. */
export function wordsOf(item: Item): Record<Word, string[]> {
  return {
    type: [item.type],
    status: [item.status],
    priority: [item.priority],
    severity: [item.severity],
    person: [item.assignee, item.responsible],
  };
}
