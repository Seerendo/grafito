import { t } from "@/app/i18n";
import { showDay, showTime } from "@/app/projects/look";
import { PLAN_CHOICES } from "@/app/projects/package-form";
import { FIELD_LABEL, fieldText, localDay, showMinutes } from "@/app/projects/work";
import { LEVEL_LABEL, LEVELS } from "@/domain/classification";
import {
  groups,
  kindOf,
  layoutSchema,
  OPS_OF,
  querySchema,
  sorts,
  type AskedQuery,
  type Condition,
  type Kind,
  type Known,
  type Layout,
  type Op,
  type QueryField,
  type ViewKind,
  type WorkQuery,
} from "@/domain/projects/query";
import { toXlsx, type XlsxCell, type XlsxRow } from "@/domain/projects/xlsx";
import { toCsv } from "@/domain/vault/table";
import type { Column, FoundPackage, WorkOptions } from "@/server/projects/query";
import { workExport } from "@/server/work-views.functions";

/** How the views of the work are named, and what each column of a table shows. */

export type View = {
  kind: Exclude<ViewKind, "list" | "report" | "paper">;
  query: WorkQuery;
  layout: Layout;
};
export const viewOf = (kind: View["kind"], query: AskedQuery = {}, layout = {}): View => ({
  kind,
  query: querySchema.parse(query),
  layout: layoutSchema.parse({ columns: COLUMNS_FIRST, ...layout }),
});

/** The view each place was left with: opening a package and coming back finds it as it was. */
const left = new Map<string, { view: View; savedId: string }>();
export const leftView = (place: string) => left.get(place);
export const leaveView = (place: string, view: View, savedId = "") =>
  void left.set(place, { view, savedId });

/** The columns chosen in each place, for the next day: what is asked starts again, what is seen does not. */
const COLUMNS_KEY = "grafito.projects.columns:";
export function keptColumns(place: string): string[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY + place) ?? "null");
    const read = layoutSchema.shape.columns.safeParse(kept);
    return kept && read.success && read.data.includes("title") ? read.data : null;
  } catch {
    return null;
  }
}
export function keepColumns(place: string, columns: readonly string[]): void {
  try {
    localStorage.setItem(COLUMNS_KEY + place, JSON.stringify(columns));
  } catch {
    // Without storage they last as long as the page.
  }
}

/** In one order, whatever the one its keys came in. */
const inOrder = (_: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;
const said = (view: { kind: ViewKind; query: AskedQuery; layout: Partial<Layout> }) =>
  JSON.stringify(
    [view.kind, querySchema.parse(view.query), layoutSchema.parse(view.layout)],
    inOrder,
  );
/** Whether a view asks for and shows the same as a saved one. */
export const sameView = (view: View, saved: Parameters<typeof said>[0]) =>
  said(view) === said(saved);

const LABEL: Partial<Record<string, string>> = {
  projectId: "Proyecto",
  category: "Clase de estado",
  under: "Dentro de, a cualquier nivel",
  authorId: "Quién lo creó",
  collaborator: "Colaborador",
  reviewer: "Revisor",
  approver: "Aprobador",
  watcher: "Le sigue",
  ofTeam: "Equipo o su gente",
  due: "Para cuándo",
  createdAt: "Creado",
  updatedAt: "Cambiado",
  closedAt: "Cerrado el día",
  closed: "Cerrado",
  late: "Atrasado",
  blocked: "Bloqueado",
  issue: "Del tracker",
  milestone: "Es un hito",
  triage: "Por clasificar",
  toApprove: "Espera mi aprobación",
  position: "Orden manual",
  ref: "Referencia",
  title: "Título",
  type: "Tipo",
  project: "Proyecto",
  status: "Estado",
  priority: "Prioridad",
  severity: "Gravedad",
  assignee: "Asignado",
  responsible: "Responsable",
};
type Fields = WorkOptions["fields"];
export function nameOfField(name: string, fields: Fields): string {
  if (name.startsWith("fields."))
    return t(fields.find((field) => `fields.${field.id}` === name)?.name ?? "Un campo propio");
  return t(LABEL[name] ?? FIELD_LABEL[name as keyof typeof FIELD_LABEL] ?? name);
}
export const knownOf = (fields: Fields): Known =>
  new Map(fields.map((field) => [field.id, { type: field.type, multiple: field.multiple }]));

// ── Filters ──────────────────────────────────────────────────────────────────

/** Those that are offered; the organization and the parents by id come from other places. */
const FILTERS: QueryField[] = [
  "statusId",
  "category",
  "typeId",
  "priorityId",
  "severityId",
  "assigneeId",
  "responsibleId",
  "authorId",
  "teamId",
  "ofTeam",
  "collaborator",
  "reviewer",
  "watcher",
  "labels",
  "title",
  "due",
  "startDate",
  "endDate",
  "deadline",
  "scheduleMode",
  "durationDays",
  "notBefore",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "remainingMinutes",
  "createdAt",
  "updatedAt",
  "closedAt",
  "late",
  "blocked",
  "triage",
  "issue",
  "milestone",
  "sprintId",
  "storyPoints",
  "targetVersionId",
  "foundVersionId",
  "resolutionId",
  "classification",
  "reserved",
];
export const filterFields = (options: WorkOptions, one: boolean): string[] => [
  ...(one ? [] : ["projectId"]),
  ...FILTERS,
  ...options.fields
    .filter((field) => !field.archived && !["project", "package", "document"].includes(field.type))
    .map((field) => `fields.${field.id}`),
];

export const OP_SAYS: Record<Op, string> = {
  is: "es",
  not: "no es",
  from: "desde",
  to: "hasta",
  has: "contiene",
  empty: "está vacío",
  filled: "tiene algo",
};
export const opsOf = (kind: Kind): readonly Op[] => OPS_OF[kind];

export type Choice = { id: string; name: string };
export const CATEGORY: Record<string, string> = {
  open: "Sin empezar",
  active: "Empezado",
  done: "Terminado",
  cancelled: "Cancelado",
};
/** What a field can be; null when it is written by hand. */
export function choicesOf(name: string, options: WorkOptions): Choice[] | null {
  const named = (list: readonly Choice[]) => list.map((one) => ({ id: one.id, name: t(one.name) }));
  const people = [
    // Where there is no reader, as in a rule, there is no «me».
    ...(options.me ? [{ id: "me", name: t("Yo") }] : []),
    ...options.people.filter((one) => one.id !== options.me),
  ];
  if (name.startsWith("fields.")) {
    const field = options.fields.find((one) => `fields.${one.id}` === name);
    if (field?.type === "select") return field.options.choices ?? [];
    if (field?.type === "user") return people;
    return field?.type === "team" ? options.teams : null;
  }
  const kinds: Record<string, string> = {
    statusId: "status",
    priorityId: "priority",
    severityId: "severity",
    resolutionId: "resolution",
  };
  if (kinds[name]) return named(options.choices.filter((one) => one.kind === kinds[name]));
  switch (name) {
    case "scheduleMode":
      return named(Object.entries(PLAN_CHOICES.scheduleMode!).map(([id, name]) => ({ id, name })));
    case "projectId":
      return options.projects;
    case "typeId":
      return named(options.types);
    case "category":
      return named(Object.entries(CATEGORY).map(([id, label]) => ({ id, name: label })));
    case "classification":
      return LEVELS.map((id) => ({ id, name: t(LEVEL_LABEL[id]) }));
    case "teamId":
    case "ofTeam":
      return options.teams;
    case "targetVersionId":
    case "foundVersionId":
      return options.versions;
    case "sprintId":
      return options.sprints;
    case "assigneeId":
    case "responsibleId":
    case "authorId":
    case "collaborator":
    case "reviewer":
    case "approver":
    case "watcher":
      return people;
    default:
      return null;
  }
}

/** Whether a condition that is being written says something already. */
export const says = ({ op, value }: Condition) =>
  op === "empty" || op === "filled" || (Array.isArray(value) ? value.length > 0 : value !== "");

export const DAYS_SAID: Record<string, string> = {
  today: "Hoy",
  "today+7": "En 7 días",
  "today+30": "En 30 días",
  "today-7": "Hace 7 días",
  "today-30": "Hace 30 días",
  week: "El lunes de esta semana",
  "week+6": "El domingo de esta semana",
  month: "El primer día del mes",
};

/** A condition in words, for its chip. */
export function sayCondition({ field, op, value }: Condition, options: WorkOptions): string {
  const name = nameOfField(field, options.fields);
  if (op === "empty" || op === "filled") return `${name}: ${t(OP_SAYS[op])}`;
  if (typeof value === "boolean") return `${name}: ${value ? t("Sí") : t("No")}`;
  const kind = kindOf(field, knownOf(options.fields));
  const list = choicesOf(field, options);
  const said = (Array.isArray(value) ? value : [String(value)]).map((one) =>
    field.endsWith("Minutes")
      ? showMinutes(Number(one))
      : kind === "date"
        ? DAYS_SAID[one]
          ? t(DAYS_SAID[one])
          : showDay(one)
        : one === ""
          ? t("Ninguno")
          : (list?.find((choice) => choice.id === one)?.name ?? one),
  );
  return op === "is"
    ? `${name}: ${said.join(", ")}`
    : `${name} ${t(OP_SAYS[op])} ${said.join(", ")}`;
}

// ── Open or closed, which has its own control ────────────────────────────────

export const CLOSED = { open: "Abiertos", all: "Todos", closed: "Cerrados" } as const;
export type Closed = keyof typeof CLOSED;
const isClosedCondition = (one: Condition) => one.field === "closed" && one.op === "is";
export function closedIn(query: WorkQuery): Closed {
  const one = query.where.find(isClosedCondition);
  return !one ? "all" : one.value === true ? "closed" : "open";
}
export const withClosed = (query: WorkQuery, closed: Closed): WorkQuery => ({
  ...query,
  where: [
    ...(closed === "all"
      ? []
      : [{ field: "closed", op: "is" as const, value: closed === "closed" }]),
    ...query.where.filter((one) => !isClosedCondition(one)),
  ],
});
/** The rest of them, those with a chip. */
export const chipsOf = (query: WorkQuery) => query.where.filter((one) => !isClosedCondition(one));

// ── Groups and columns ───────────────────────────────────────────────────────

export const groupFields = (options: WorkOptions, one: boolean): string[] => {
  const known = knownOf(options.fields);
  return [
    "statusId",
    "category",
    "assigneeId",
    "responsibleId",
    "teamId",
    "priorityId",
    "severityId",
    "typeId",
    ...(one ? ["targetVersionId", "sprintId"] : ["projectId"]),
    ...options.fields.map((field) => `fields.${field.id}`),
  ].filter((name) => groups(name, known));
};
const NOBODY: Record<string, string> = {
  assigneeId: "Sin asignar",
  responsibleId: "Sin responsable",
  teamId: "Sin equipo",
  priorityId: "Sin prioridad",
  severityId: "Sin gravedad",
  targetVersionId: "Sin versión",
  sprintId: "Sin sprint",
};
/** What a group is called; a person who is no longer offered is named by their packages. */
export function groupName(
  group: string,
  key: string,
  options: WorkOptions,
  names: Record<string, string>,
): string {
  if (!key) return t(NOBODY[group] ?? "Sin valor");
  const id = key === options.me ? "me" : key;
  return choicesOf(group, options)?.find((one) => one.id === id)?.name ?? names[key] ?? "—";
}
/** The names that come with some packages, for the groups they are in. */
export function namesIn(packages: readonly FoundPackage[]): Record<string, string> {
  const names: Record<string, string> = {};
  for (const item of packages) {
    if (item.assigneeId) names[item.assigneeId] = item.assigneeName;
    if (item.responsibleId) names[item.responsibleId] = item.responsibleName;
    if (item.teamId) names[item.teamId] = item.teamName;
    if (item.targetVersion) names[item.targetVersion.id] = item.targetVersion.name;
    if (item.sprint) names[item.sprint.id] = item.sprint.name;
    names[item.projectId] = item.projectName;
    for (const tag of [item.status, item.type, item.priority, item.severity])
      if (tag) names[tag.id] = t(tag.name);
  }
  return names;
}
/** The group a package is in. */
export function keyOf(item: FoundPackage, group: string): string {
  if (group.startsWith("fields.")) return String(item.fields[group.slice(7)] ?? "");
  const keys: Record<string, string | null | undefined> = {
    statusId: item.status.id,
    category: item.status.category,
    assigneeId: item.assigneeId,
    responsibleId: item.responsibleId,
    teamId: item.teamId,
    priorityId: item.priority?.id,
    severityId: item.severity?.id,
    typeId: item.type.id,
    targetVersionId: item.targetVersion?.id,
    sprintId: item.sprint?.id,
    projectId: item.projectId,
  };
  return keys[group] ?? "";
}

export const COLUMNS_FIRST = ["ref", "title", "statusId", "priorityId", "assigneeId", "due"];
export const COLUMN_SORT: Record<string, string> = {
  ref: "ref",
  title: "title",
  projectId: "project",
  typeId: "type",
  statusId: "status",
  priorityId: "priority",
  severityId: "severity",
  assigneeId: "assignee",
  responsibleId: "responsible",
  due: "due",
  startDate: "startDate",
  endDate: "endDate",
  deadline: "deadline",
  durationDays: "durationDays",
  actualStart: "actualStart",
  actualEnd: "actualEnd",
  estimatedMinutes: "estimatedMinutes",
  remainingMinutes: "remainingMinutes",
  storyPoints: "storyPoints",
  createdAt: "createdAt",
  updatedAt: "updatedAt",
};
export const columnFields = (options: WorkOptions, one: boolean): string[] => [
  "ref",
  "title",
  ...(one ? [] : ["projectId"]),
  "typeId",
  "statusId",
  "progress",
  "priorityId",
  "severityId",
  "assigneeId",
  "responsibleId",
  "teamId",
  "due",
  "startDate",
  "endDate",
  "deadline",
  "scheduleMode",
  "durationDays",
  "notBefore",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "remainingMinutes",
  "labels",
  "sprintId",
  "storyPoints",
  "targetVersionId",
  "classification",
  "createdAt",
  "updatedAt",
  ...options.fields.filter((field) => !field.archived).map((field) => `fields.${field.id}`),
];
/** The name a column is sorted by; null when it has no order. */
export function sortOf(column: string, fields: Fields): string | null {
  const name = COLUMN_SORT[column] ?? column;
  return sorts(name, knownOf(fields)) ? name : null;
}
/** Those that can be changed in their own cell. */
export const EDITS = new Set([
  "title",
  "typeId",
  "statusId",
  "priorityId",
  "severityId",
  "assigneeId",
  "responsibleId",
  "teamId",
  "due",
  "startDate",
  "endDate",
  "deadline",
  "durationDays",
  "notBefore",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "remainingMinutes",
  "labels",
  "targetVersionId",
  "sprintId",
  "storyPoints",
  "progress",
]);

/** What is written when a cell is: «Para cuándo» shows its deadline or, without one, its end. */
export const writtenIn = (item: FoundPackage, column: string) =>
  column !== "due" ? column : item.deadline ? "deadline" : "endDate";

const effort = (minutes: number | null) => (minutes === null ? "" : showMinutes(minutes));

/** A cell as text: what the screen reads and what goes to a file. */
export function cellText(
  item: FoundPackage,
  column: string,
  fields: Fields,
  names: Record<string, string>,
): string {
  if (column.startsWith("fields.")) {
    const field = fields.find((one) => `fields.${one.id}` === column);
    const value = field && item.fields[field.id];
    return field && value !== undefined ? fieldText(field, value, names) : "";
  }
  const cells: Record<string, () => string> = {
    ref: () => item.ref,
    title: () => item.title,
    projectId: () => item.projectName,
    typeId: () => t(item.type.name),
    statusId: () => t(item.status.name),
    priorityId: () => (item.priority ? t(item.priority.name) : ""),
    severityId: () => (item.severity ? t(item.severity.name) : ""),
    assigneeId: () => item.assigneeName,
    responsibleId: () => item.responsibleName,
    teamId: () => item.teamName,
    due: () => showDay(item.deadline ?? item.endDate),
    startDate: () => showDay(item.startDate),
    endDate: () => showDay(item.endDate),
    deadline: () => showDay(item.deadline),
    scheduleMode: () => t(PLAN_CHOICES.scheduleMode![item.scheduleMode]!),
    durationDays: () => (item.durationDays === null ? "" : String(item.durationDays)),
    notBefore: () => showDay(item.notBefore),
    actualStart: () => showDay(item.actualStart),
    actualEnd: () => showDay(item.actualEnd),
    estimatedMinutes: () => effort(item.estimatedMinutes),
    remainingMinutes: () => effort(item.remainingMinutes),
    labels: () => item.labels.join(", "),
    targetVersionId: () => item.targetVersion?.name ?? "",
    sprintId: () => item.sprint?.name ?? "",
    progress: () => `${item.progress.percent} %`,
    storyPoints: () => (item.storyPoints === null ? "" : String(item.storyPoints)),
    classification: () => t(LEVEL_LABEL[item.classification]),
    createdAt: () => showTime(item.createdAt),
    updatedAt: () => showTime(item.updatedAt),
  };
  return cells[column]?.() ?? "";
}
/** The custom fields whose values have to come with the packages. */
export const ownOf = (names: readonly (string | null)[]): string[] =>
  names.flatMap((name) => (name?.startsWith("fields.") ? [name.slice(7)] : []));

export const isLate = (item: FoundPackage): boolean => {
  const day = item.deadline ?? item.endDate;
  return !item.closed && day !== null && day < localDay();
};

// ── To a file ────────────────────────────────────────────────────────────────

const DAY_COLUMNS = new Set([
  "due",
  "startDate",
  "endDate",
  "deadline",
  "notBefore",
  "actualStart",
  "actualEnd",
]);
const NUMBER_COLUMNS = new Set(["durationDays", "storyPoints"]);
const NUMBER_FIELDS = new Set(["integer", "decimal", "percent", "money"]);

/** A cell as it goes to a workbook: days and amounts as such, the rest as the screen reads it. */
export function workbookCell(
  item: FoundPackage,
  column: string,
  fields: Fields,
  names: Record<string, string>,
): XlsxCell {
  if (DAY_COLUMNS.has(column)) {
    const day = column === "due" ? (item.deadline ?? item.endDate) : item[column as "startDate"];
    return day ? { day } : null;
  }
  if (column === "progress") return item.progress.percent;
  if (NUMBER_COLUMNS.has(column)) return item[column as "storyPoints"];
  const field = column.startsWith("fields.")
    ? fields.find((one) => `fields.${one.id}` === column)
    : undefined;
  const value = field && item.fields[field.id];
  if (field && NUMBER_FIELDS.has(field.type) && typeof value === "number") return value;
  if (field?.type === "date" && typeof value === "string") return { day: value.slice(0, 10) };
  return cellText(item, column, fields, names).replace(/^—$/, "");
}

const hoursOf = (minutes: number | null) =>
  minutes === null ? null : Math.round((minutes / 60) * 100) / 100;

export type FileFormat = "csv" | "xlsx";

/** In a workbook an effort is a number of hours, which can be added up. */
const HOUR_COLUMNS = new Set(["estimatedMinutes", "remainingMinutes"]);
/** What makes sense added up: neither days nor percentages. */
const SUMMED = new Set([...HOUR_COLUMNS, "storyPoints"]);
const isSummed = (column: string, fields: Fields) =>
  SUMMED.has(column) ||
  fields.some(
    (one) => `fields.${one.id}` === column && NUMBER_FIELDS.has(one.type) && one.type !== "percent",
  );

type Going = { key: string; cells: XlsxCell[] };

/** The same list to be read: its groups with how many and how much, and the total. */
function reportOf(
  going: readonly Going[],
  head: XlsxCell[],
  sums: readonly boolean[],
  name: ((key: string) => string) | null,
  title: string,
): { rows: XlsxCell[][]; kinds: Map<number, XlsxRow> } {
  const line = (label: string, some: readonly Going[]) =>
    head.map((_, at): XlsxCell => {
      // The first one says what it is.
      if (at === 0) return `${label} (${some.length})`;
      if (!sums[at]) return null;
      const all = some.map(({ cells }) => cells[at]).filter((one) => typeof one === "number");
      return all.length ? Math.round(all.reduce((sum, one) => sum + one, 0) * 100) / 100 : null;
    });
  const rows: XlsxCell[][] = [[title], [showDay(localDay())], [], head];
  const kinds = new Map<number, XlsxRow>([
    [0, "title"],
    [3, "head"],
  ]);
  const groups = new Map<string, Going[]>();
  for (const one of going) groups.set(one.key, [...(groups.get(one.key) ?? []), one]);
  for (const [key, some] of groups) {
    if (name) {
      kinds.set(rows.length, "group");
      rows.push(line(name(key), some));
    }
    rows.push(...some.map(({ cells }) => cells));
  }
  kinds.set(rows.length, "total");
  rows.push(line(t("Total"), going));
  return { rows, kinds };
}

/** Everything the question finds, page by page; how many went, and how many could not go out. */
export async function toFile(
  view: View,
  options: WorkOptions,
  title: string,
  format: FileFormat,
  /** With its groups and what they add up to, instead of a row for each package and no more. */
  report = false,
): Promise<{ total: number; left: number } | { error: string }> {
  const { columns, group } = view.layout;
  const inHours = (column: string) => format === "xlsx" && HOUR_COLUMNS.has(column);
  const head = columns.map((column) =>
    inHours(column)
      ? t("{0} (h)", { 0: nameOfField(column, options.fields) })
      : nameOfField(column, options.fields),
  );
  const going: Going[] = [];
  const names: Record<string, string> = {};
  // What it is grouped by is data too, if no column says it.
  const extra = group && !columns.includes(group) && !report ? group : null;
  let after: string | null = null;
  let counts = { total: 0, left: 0 };
  do {
    const page: Awaited<ReturnType<typeof workExport>> | null = await workExport({
      data: {
        query: view.query,
        today: localDay(),
        group,
        fields: ownOf(group ? [...columns, group] : columns),
        after,
      },
    }).catch(() => null);
    if (!page?.ok) return { error: page?.error ?? "No se pudo completar." };
    if (!after) counts = { total: page.total, left: page.left };
    Object.assign(names, namesIn(page.packages), page.names);
    for (const item of page.packages)
      going.push({
        key: group ? keyOf(item, group) : "",
        cells: columns.map((column) =>
          inHours(column)
            ? hoursOf(item[column as "estimatedMinutes"])
            : workbookCell(item, column, options.fields, page.names),
        ),
      });
    after = page.next;
  } while (after);
  const nameOf = group ? (key: string) => groupName(group, key, options, names) : null;
  if (report) {
    const sums = columns.map((column) => isSummed(column, options.fields));
    const { rows, kinds } = reportOf(going, head, sums, nameOf, title);
    saveFile(rows, t("Informe de {0}", { 0: title }), format, kinds);
  } else {
    const rows = going.map(({ key, cells }) => (extra ? [nameOf!(key), ...cells] : cells));
    saveFile(
      [extra ? [nameOfField(extra, options.fields), ...head] : head, ...rows],
      title,
      format,
    );
  }
  return { total: going.length, left: counts.left };
}

/** Rows to the person's computer; nothing is kept on the server. */
export function saveFile(
  rows: XlsxCell[][],
  title: string,
  format: FileFormat,
  /** Which rows are not data: the first one says what each column is. */
  kinds: ReadonlyMap<number, XlsxRow> = new Map([[0, "head"]]),
): void {
  // A day goes in a CSV as every program reads it.
  const text = (value: XlsxCell) =>
    value === null ? "" : typeof value === "object" ? value.day : String(value);
  const blob =
    format === "xlsx"
      ? new Blob([toXlsx(rows, title, kinds)], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        })
      : new Blob([toCsv(rows.map((row) => row.map(text)))], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ── A board ──────────────────────────────────────────────────────────────────

export type BoardColumn = {
  key: string;
  name: string;
  color?: string;
  count: number;
  packages: FoundPackage[];
};
/** Where dragging changes something: the class of a state is not chosen, nor the project. */
export const mayDrop = (group: string): boolean => group !== "category" && group !== "projectId";
const ALWAYS: Record<string, true> = { statusId: true, category: true, priorityId: true };
/** How many people may have a column with nothing in it. */
const FEW = 12;

/** The columns of a board: those with something, and the empty ones something can be taken to. */
export function boardColumns(
  group: string,
  found: Column[],
  options: WorkOptions,
  names: Record<string, string>,
  one: boolean,
  closed: Closed,
): BoardColumn[] {
  const all = { ...namesIn(found.flatMap((column) => column.packages)), ...names };
  const has = new Map(found.map((column) => [column.key, column]));
  const offered = (choicesOf(group, options) ?? []).map((choice) =>
    choice.id === "me" ? options.me : choice.id,
  );
  const colors = new Map(options.choices.map((choice) => [choice.id, choice]));
  // Those that what is asked leaves out would always be empty.
  const fits = (key: string) => {
    if (group === "sprintId")
      return closed !== "open" || !options.sprints.some((one) => one.id === key && one.done);
    if (group !== "statusId" && group !== "category") return true;
    const category = group === "category" ? key : colors.get(key)?.category;
    const isClosed = category === "done" || category === "cancelled";
    return closed === "all" || isClosed === (closed === "closed");
  };
  const empty =
    ALWAYS[group] || (one && (group.startsWith("fields.") || offered.length <= FEW))
      ? offered.filter(fits)
      : [];
  const order = new Map(offered.map((key, index) => [key, index]));
  const place = (key: string) => (key ? (order.get(key) ?? offered.length) : offered.length + 1);
  const keys = [...new Set([...empty, ...has.keys()])];
  // Whatever can be nothing has where to take it off.
  if (mayDrop(group) && group !== "statusId" && group !== "typeId" && !has.has("")) keys.push("");
  return keys
    .sort((a, b) => place(a) - place(b))
    .map((key) => ({
      key,
      name: groupName(group, key, options, all),
      color: colors.get(key)?.color,
      count: has.get(key)?.count ?? 0,
      packages: has.get(key)?.packages ?? [],
    }));
}
