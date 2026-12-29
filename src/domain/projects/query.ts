import { z } from "zod";
import { reportSchema } from "./report-shape.ts";
import type { FieldType, Problem } from "./fields.ts";
import { ZOOMS, type DaySpan } from "./gantt.ts";

/**
 * What a view of the work asks for: which packages, in which order and in which groups. Lists,
 * boards, counts, exports, REST and MCP use this one. A saved view keeps the question and never
 * its answer: each reader gets theirs.
 */

export const OPS = ["is", "not", "from", "to", "has", "empty", "filled"] as const;
export type Op = (typeof OPS)[number];
/** What kind of value a field takes, and so what can be asked of it. */
export type Kind = "choice" | "date" | "number" | "text" | "flag";

export const OPS_OF: Record<Kind, readonly Op[]> = {
  choice: ["is", "not", "empty", "filled"],
  date: ["is", "from", "to", "empty", "filled"],
  number: ["is", "from", "to", "empty", "filled"],
  text: ["has", "is", "empty", "filled"],
  flag: ["is"],
};

/** The fields there always are. Those of the forms are `fields.<id>`. */
export const QUERY_FIELDS = {
  projectId: "choice",
  orgId: "choice",
  typeId: "choice",
  statusId: "choice",
  /** Of the state: open, active, done, cancelled. */
  category: "choice",
  priorityId: "choice",
  severityId: "choice",
  resolutionId: "choice",
  parentId: "choice",
  /** Those inside one, at any depth. */
  under: "choice",
  classification: "choice",
  labels: "choice",
  foundVersionId: "choice",
  targetVersionId: "choice",
  sprintId: "choice",
  assigneeId: "choice",
  responsibleId: "choice",
  authorId: "choice",
  collaborator: "choice",
  reviewer: "choice",
  approver: "choice",
  watcher: "choice",
  teamId: "choice",
  /** Of a team, or assigned to somebody in it. */
  ofTeam: "choice",
  title: "text",
  startDate: "date",
  endDate: "date",
  deadline: "date",
  /** The day it has to be done: its deadline, or else its end. */
  due: "date",
  /** Whether the plan writes its dates (`auto`) or a person does (`manual`). */
  scheduleMode: "choice",
  durationDays: "number",
  notBefore: "date",
  actualStart: "date",
  actualEnd: "date",
  estimatedMinutes: "number",
  remainingMinutes: "number",
  storyPoints: "number",
  createdAt: "date",
  updatedAt: "date",
  closedAt: "date",
  closed: "flag",
  late: "flag",
  /** Open, and another one that is open stops it. */
  blocked: "flag",
  issue: "flag",
  milestone: "flag",
  /** Open, and nobody took it or it has no priority. */
  triage: "flag",
  reserved: "flag",
  /** Waits for an approval that the reader may give. */
  toApprove: "flag",
} as const satisfies Record<string, Kind>;
export type QueryField = keyof typeof QUERY_FIELDS;

const KIND_OF: Record<FieldType, Kind> = {
  text: "text",
  long: "text",
  url: "text",
  email: "text",
  integer: "number",
  decimal: "number",
  percent: "number",
  money: "number",
  minutes: "number",
  date: "date",
  datetime: "date",
  boolean: "flag",
  select: "choice",
  user: "choice",
  team: "choice",
  project: "choice",
  package: "choice",
  document: "choice",
};
export type Known = ReadonlyMap<string, { type: FieldType; multiple: boolean }>;
const own = (name: string) => (name.startsWith("fields.") ? name.slice(7) : null);

export function kindOf(name: string, known: Known): Kind | null {
  const id = own(name);
  if (id !== null) {
    const field = known.get(id);
    return field ? KIND_OF[field.type] : null;
  }
  return Object.hasOwn(QUERY_FIELDS, name) ? QUERY_FIELDS[name as QueryField] : null;
}

export const SORTS = [
  "position",
  "ref",
  "title",
  "type",
  "project",
  "status",
  "priority",
  "severity",
  "assignee",
  "responsible",
  "startDate",
  "endDate",
  "deadline",
  "due",
  "durationDays",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "remainingMinutes",
  "storyPoints",
  "createdAt",
  "updatedAt",
  "closedAt",
] as const;
export type Sort = (typeof SORTS)[number];

/** What a board can have as columns, and a table as groups; also a list field of the forms. */
export const GROUPS = [
  "statusId",
  "category",
  "assigneeId",
  "responsibleId",
  "teamId",
  "priorityId",
  "severityId",
  "typeId",
  "targetVersionId",
  "sprintId",
  "projectId",
] as const;
export type Group = (typeof GROUPS)[number];

export function groups(name: string, known: Known): boolean {
  const id = own(name);
  if (id === null) return (GROUPS as readonly string[]).includes(name);
  const field = known.get(id);
  return !!field && !field.multiple && (field.type === "select" || field.type === "user");
}
/** By a field of the forms only what has an order of its own. */
export function sorts(name: string, known: Known): boolean {
  const id = own(name);
  if (id === null) return (SORTS as readonly string[]).includes(name);
  const field = known.get(id);
  const kind = field && KIND_OF[field.type];
  return kind === "number" || kind === "date" || field?.type === "text";
}

const name = z.string().min(1).max(90);
const single = z.string().max(200);
export const condition = z.strictObject({
  field: name,
  op: z.enum(OPS),
  value: z.union([single, z.number(), z.boolean(), z.array(single).max(100)]).default(""),
});
export type Condition = z.infer<typeof condition>;
export const querySchema = z.strictObject({
  /** None: every open project that was given to the reader. */
  projects: z.array(z.string().min(1).max(80)).max(100).default([]),
  /** Those inside these projects too. */
  inside: z.boolean().default(false),
  /** All of them have to be true. */
  where: z.array(condition).max(20).default([]),
  text: single.default(""),
  sort: z
    .array(z.strictObject({ field: name, down: z.boolean().default(false) }))
    .max(3)
    .default([]),
});
export type WorkQuery = z.infer<typeof querySchema>;
export type AskedQuery = z.input<typeof querySchema>;

export const MOST = 200;
export const PAGE = 50;

// ── Days ─────────────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** «today», «today+7», «week» (its Monday), «week+6», «month» (its first day). */
const RELATIVE = /^(today|week|month)(?:([+-])(\d{1,4}))?$/;
export const isDay = (text: string): boolean =>
  DAY.test(text) && new Date(`${text}T00:00:00Z`).toJSON()?.startsWith(text) === true;

/** The day a value says, for a reader whose day is `today`; null when it says none. */
export function dayOf(value: string, today: string): string | null {
  if (isDay(value)) return value;
  const found = RELATIVE.exec(value);
  if (!found) return null;
  const at = new Date(`${today}T00:00:00Z`);
  if (found[1] === "week") at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
  if (found[1] === "month") at.setUTCDate(1);
  at.setUTCDate(at.getUTCDate() + (found[2] === "-" ? -1 : 1) * Number(found[3] ?? 0));
  return at.toISOString().slice(0, 10);
}

// ── Checking ─────────────────────────────────────────────────────────────────

/** What is wrong in a question; it is answered only when there is nothing. */
export function checkQuery(query: WorkQuery, known: Known): Problem[] {
  const problems: Problem[] = [];
  const wrong = (field: string, message: string) => problems.push({ field, message });
  for (const { field, op, value } of query.where) {
    const kind = kindOf(field, known);
    if (!kind) wrong(field, "Ese campo no existe.");
    else if (!OPS_OF[kind].includes(op)) wrong(field, "Eso no se puede preguntar de ese campo.");
    else if (op === "empty" || op === "filled") continue;
    else if (
      (kind === "choice" && typeof value !== "string" && !Array.isArray(value)) ||
      (kind === "flag" && typeof value !== "boolean") ||
      (kind === "number" && typeof value !== "number") ||
      (kind === "text" && (typeof value !== "string" || !value.trim())) ||
      (kind === "date" && (typeof value !== "string" || !dayOf(value, "2000-01-01")))
    )
      wrong(field, "Ese valor no es de ese campo.");
  }
  for (const { field } of query.sort)
    if (!sorts(field, known)) wrong(field, "No se puede ordenar por ese campo.");
  return problems;
}

/** The values of a condition on a choice; «me» is whoever reads. */
export const valuesOf = (value: Condition["value"], me: string): string[] =>
  (Array.isArray(value) ? value : [String(value)]).map((one) => (one === "me" ? me : one));

// ── The lists that are always there ──────────────────────────────────────────

const open: Condition = { field: "closed", op: "is", value: false };
const mine = (field: string): Condition => ({ field, op: "is", value: "me" });

/** «Mis tareas»: each group is a question, and the count beside it is of that question. */
export const MY_LISTS = {
  assigned: [mine("assigneeId"), open],
  responsible: [mine("responsibleId"), open],
  created: [mine("authorId"), open],
  review: [mine("reviewer"), open],
  approve: [{ field: "toApprove", op: "is", value: true }],
  collaborating: [mine("collaborator"), open],
  watching: [mine("watcher"), open],
  done: [mine("assigneeId"), { field: "closed", op: "is", value: true }],
} satisfies Record<string, Condition[]>;
export type MyList = keyof typeof MY_LISTS;

/** Narrower, over any of them. */
export const MOMENTS = {
  today: [open, { field: "due", op: "to", value: "today" }],
  week: [open, { field: "due", op: "to", value: "week+6" }],
  next: [
    open,
    { field: "due", op: "from", value: "today" },
    { field: "due", op: "to", value: "today+14" },
  ],
  late: [{ field: "late", op: "is", value: true }],
  blocked: [{ field: "blocked", op: "is", value: true }],
} satisfies Record<string, Condition[]>;
export type Moment = keyof typeof MOMENTS;

// ── A timeline ───────────────────────────────────────────────────────────────

/** How many packages a timeline reads at most: a wider question is narrowed, not drawn. */
export const TIMELINE_MOST = 2000;

/** Those a timeline cannot draw, as a question a table can ask. */
export const UNDATED: Condition[] = [
  { field: "startDate", op: "empty", value: "" },
  { field: "endDate", op: "empty", value: "" },
];

type Dated = { startDate: string | null; endDate: string | null };

/** The days a package is drawn on; with one date alone, that day. Null: it has none. */
export function daysOf(item: Dated): DaySpan | null {
  const start = item.startDate ?? item.endDate;
  const finish = item.endDate ?? item.startDate;
  if (start === null || finish === null) return null;
  return start <= finish ? { start, finish } : { start: finish, finish: start };
}

export type TimelineGroup<Item> = { key: string; items: Item[]; span: DaySpan | null };

/**
 * The rows of a timeline: each group in the order its first package came, which is the order
 * of the groups, with its packages that have a day. Those without any are only counted.
 */
export function timelineOf<Item extends Dated>(
  items: readonly Item[],
  keyOf: (item: Item) => string,
): { groups: TimelineGroup<Item>[]; undated: number } {
  const byKey = new Map<string, TimelineGroup<Item>>();
  let undated = 0;
  for (const item of items) {
    const days = daysOf(item);
    if (!days) {
      undated += 1;
      continue;
    }
    const key = keyOf(item);
    let group = byKey.get(key);
    if (!group) byKey.set(key, (group = { key, items: [], span: null }));
    group.items.push(item);
    group.span = group.span
      ? {
          start: days.start < group.span.start ? days.start : group.span.start,
          finish: days.finish > group.span.finish ? days.finish : group.span.finish,
        }
      : days;
  }
  return { groups: [...byKey.values()], undated };
}

// ── Saved views ──────────────────────────────────────────────────────────────

export const VIEW_KINDS = ["list", "table", "board", "timeline", "report", "paper"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
/** How many fit in a column of a board; `hard`, one more is refused and not only marked. */
const limit = z.strictObject({ most: z.number().int().min(1).max(9999), hard: z.boolean() });
export type Limit = z.infer<typeof limit>;

/** Sheets a report is written on, and which way they are. */
export const SHEETS = ["a4", "a3", "letter"] as const;
export const GANTT_FACTS = ["start", "finish", "days", "progress"] as const;
export const MOST_BLOCKS = 20;
const inEach = {
  /** Which one it is, while it is moved from one place to another. */
  id: z.string().min(1).max(40),
  /** Over it; empty, the one it has of its own. */
  title: z.string().max(200).default(""),
  /** It begins a sheet. */
  fresh: z.boolean().default(false),
  /** Its sheets: as the rest of the report, or the other way for something wide. */
  turn: z.enum(["same", "portrait", "landscape"]).default("same"),
};
const blockSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...inEach, kind: z.literal("cover") }),
  z.strictObject({ ...inEach, kind: z.literal("text"), text: z.string().max(4000).default("") }),
  z.strictObject({ ...inEach, kind: z.literal("facts") }),
  z.strictObject({ ...inEach, kind: z.literal("progress"), states: z.boolean().default(true) }),
  z.strictObject({
    ...inEach,
    kind: z.literal("gantt"),
    /** All of it across one sheet, or a scale and the sheets it takes. */
    time: z.enum(["fit", ...ZOOMS]).default("fit"),
    facts: z.array(z.enum(GANTT_FACTS)).max(GANTT_FACTS.length).default(["start", "finish"]),
    done: z.boolean().default(true),
    links: z.boolean().default(true),
    /** The baseline drawn under it. */
    baseline: z.string().max(80).default(""),
  }),
  z.strictObject({
    ...inEach,
    kind: z.literal("table"),
    query: querySchema,
    report: reportSchema,
  }),
]);
export type PaperBlock = z.infer<typeof blockSchema>;
/** A report as it goes to paper: what it has, in its order, and on which sheets. */
export const paperSchema = z.strictObject({
  size: z.enum(SHEETS).default("a4"),
  landscape: z.boolean().default(false),
  blocks: z
    .array(blockSchema)
    .min(1)
    .max(MOST_BLOCKS)
    .refine((all) => new Set(all.map((one) => one.id)).size === all.length),
});
export type Paper = z.infer<typeof paperSchema>;

export const layoutSchema = z.strictObject({
  columns: z.array(name).max(40).default([]),
  group: name.nullable().default(null),
  tree: z.boolean().default(false),
  limits: z.record(z.string().max(80), limit).default({}),
  /** The scale of a timeline. */
  zoom: z.enum(ZOOMS).default("week"),
  /** Of a template of a report, what it adds up. */
  report: reportSchema.optional(),
  /** Of the design of a report on paper. */
  paper: paperSchema.optional(),
});
export type Layout = z.infer<typeof layoutSchema>;
export const viewSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(VIEW_KINDS),
  query: querySchema,
  layout: layoutSchema,
});
export type ViewInput = z.infer<typeof viewSchema>;
