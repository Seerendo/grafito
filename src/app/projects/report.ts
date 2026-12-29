import { intl, t } from "@/app/i18n";
import { cameBackFrom } from "@/app/projects/origin";
import { showDay } from "@/app/projects/look";
import { showMinutes } from "@/app/projects/work";
import {
  askedBy,
  dayPart,
  measures,
  ofHours,
  periodOf,
  tableOf,
  type Period,
} from "@/domain/projects/report";
import { reportSchema, type Report } from "@/domain/projects/report-shape";
import {
  groups,
  querySchema,
  type AskedQuery,
  type Condition,
  type WorkQuery,
} from "@/domain/projects/query";
import type { XlsxCell, XlsxRow } from "@/domain/projects/xlsx";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import { workExport, workFind, workReport } from "@/server/work-views.functions";
import { localDay } from "./work";
import {
  cellText,
  chipsOf,
  CLOSED,
  closedIn,
  COLUMNS_FIRST,
  groupFields,
  groupName,
  keyOf,
  knownOf,
  nameOfField,
  namesIn,
  ownOf,
  saveFile,
  sayCondition,
  workbookCell,
  type FileFormat,
} from "./views";

/** Reports: how what they add up is named, and the same table for the screen, a sheet and paper. */

export type Asking = { query: WorkQuery; report: Report };
type Fields = WorkOptions["fields"];
type Answer = Extract<Awaited<ReturnType<typeof workReport>>, { ok: true }>;

export const asking = (query: AskedQuery, report: Partial<Report>): Asking => ({
  query: querySchema.parse(query),
  report: reportSchema.parse(report),
});

const OPEN: AskedQuery = { where: [{ field: "closed", op: "is", value: false }] };
/** Those one begins with: each one is a whole report already. */
export const PRESETS: { id: string; name: string; asks: Asking }[] = [
  {
    id: "people",
    name: "Trabajo por persona y estado",
    asks: asking(OPEN, { rows: ["assigneeId"], columns: ["statusId"] }),
  },
  {
    id: "types",
    name: "Paquetes por tipo y prioridad",
    asks: asking({}, { rows: ["typeId", "priorityId"], columns: ["category"] }),
  },
  {
    id: "hours",
    name: "Horas por persona y mes",
    asks: asking({}, { rows: ["person"], columns: ["spentOn:month"], measures: ["loggedMinutes"] }),
  },
  {
    id: "effort",
    name: "Horas estimadas, apuntadas y restantes",
    asks: asking(
      {},
      {
        rows: ["assigneeId", "typeId"],
        measures: ["count", "estimatedMinutes", "loggedMinutes", "remainingMinutes"],
      },
    ),
  },
  {
    id: "due",
    name: "Qué vence cada mes",
    asks: asking(OPEN, { rows: ["due:month"], columns: ["statusId"] }),
  },
  {
    id: "list",
    name: "Lista de paquetes por estado",
    asks: asking({}, { form: "list", rows: ["statusId"], fields: COLUMNS_FIRST }),
  },
];

/** The report each place was left with: what is opened from a figure and closed finds it as it was. */
const left = new Map<string, { asks: Asking; templateId: string }>();
/** The packages of a figure that were open, to come back to them from the page of one. */
export type Behind = {
  ask: Condition[];
  count: string;
  said: string[];
  sort: WorkQuery["sort"];
  /** Which of the buttons of the table opened it, for the focus. */
  figure: number;
  /** The one whose page was opened. */
  ref?: string;
};
const opened = new Map<string, Behind>();
export const leaveBehind = (place: string, behind: Behind) => void opened.set(place, behind);
/** Only for who comes back from that package; whoever comes another way finds the report alone. */
export function behindOf(place: string): Behind | null {
  const was = opened.get(place);
  return was?.ref && was.ref === cameBackFrom() ? was : null;
}
export const forgetBehind = (place: string) => void opened.delete(place);
export const leftReport = (place: string) => left.get(place);
export const leaveReport = (place: string, asks: Asking, templateId = "") =>
  void left.set(place, { asks, templateId });

// ── Names ────────────────────────────────────────────────────────────────────

export const PERIOD_NAME: Record<Period, string> = {
  day: "Día",
  week: "Semana",
  month: "Mes",
  quarter: "Trimestre",
  year: "Año",
};
const DAY_NAME: Record<string, string> = { spentOn: "Día de las horas" };
export function nameOfPart(name: string, fields: Fields): string {
  if (name === "person") return t("Quién apuntó las horas");
  if (name === "activity") return t("Qué se hizo");
  const part = dayPart(name);
  if (!part) return nameOfField(name, fields);
  const said = DAY_NAME[part.field] ? t(DAY_NAME[part.field]!) : nameOfField(part.field, fields);
  return t("{0}, por {1}", { 0: said, 1: t(PERIOD_NAME[part.period]).toLocaleLowerCase(intl()) });
}
export const nameOfMeasure = (name: string, fields: Fields): string =>
  name === "count"
    ? t("Paquetes")
    : name === "loggedMinutes"
      ? t("Horas apuntadas")
      : nameOfField(name, fields);

function nameOfKey(name: string, key: string, options: WorkOptions, names: Answer["names"]) {
  if (name === "person") return names[key] ?? "—";
  if (name === "activity") return key || t("Sin indicar");
  const part = dayPart(name);
  if (!part) {
    const user = options.fields.some((one) => `fields.${one.id}` === name && one.type === "user");
    // On paper there is no «me».
    return key && (user || name === "assigneeId" || name === "responsibleId")
      ? (names[key] ?? "—")
      : groupName(name, key, options, names);
  }
  if (!key) return t("Sin fecha");
  const date = (how: Intl.DateTimeFormatOptions) =>
    new Date(`${key}T00:00:00Z`).toLocaleDateString(intl(), { ...how, timeZone: "UTC" });
  if (part.period === "year") return key.slice(0, 4);
  if (part.period === "quarter")
    return t("Trimestre {0} de {1}", {
      0: Math.floor(Number(key.slice(5, 7)) / 3 + 0.7),
      1: key.slice(0, 4),
    });
  if (part.period === "month") return date({ month: "short", year: "numeric" });
  return part.period === "week" ? t("Semana del {0}", { 0: showDay(key) }) : showDay(key);
}

export const isMinutes = (measure: string) => measure.endsWith("Minutes");
const figure = (measure: string, value: number | null): Pick<GridCell, "text" | "raw"> => {
  if (value === null) return { text: "", raw: null };
  // In a sheet an effort is a number of hours, which can be added up.
  if (isMinutes(measure))
    return { text: showMinutes(value), raw: Math.round((value / 60) * 100) / 100 };
  const raw = Math.round(value * 100) / 100;
  return { text: raw.toLocaleString(intl()), raw };
};

// ── What is offered ──────────────────────────────────────────────────────────

const DAYS = ["due", "startDate", "endDate", "createdAt", "closedAt"];
/** Those of a list are of its packages, and one says when it was closed only to the server. */
export const partsFor = (options: WorkOptions, one: boolean, list: boolean) => ({
  own: groupFields(options, one),
  days: DAYS.filter((day) => !list || day !== "closedAt").map((day) => `${day}:month`),
  hours: list ? [] : ["person", "activity", "spentOn:month"],
});
export const measuresFor = (options: WorkOptions, report: Report): string[] => {
  const known = knownOf(options.fields);
  return [
    "count",
    "loggedMinutes",
    ...([...report.rows, ...report.columns].some(ofHours)
      ? []
      : [
          "estimatedMinutes",
          "remainingMinutes",
          "storyPoints",
          ...options.fields.filter((field) => !field.archived).map((field) => `fields.${field.id}`),
        ]),
  ].filter((name) => measures(name, known));
};
export const looksAtHours = (report: Report) =>
  [...report.rows, ...report.columns].some(ofHours) || report.measures.includes("loggedMinutes");

/** What is sent: a list adds up those of its own columns that can be. */
export function sentOf({ query, report }: Asking, options: WorkOptions): Asking {
  if (report.form !== "list") return { query, report };
  const known = knownOf(options.fields);
  const sums = report.fields.filter((name) => measures(name, known));
  return { query, report: { ...report, columns: [], measures: ["count", ...sums].slice(0, 6) } };
}

// ── The table ────────────────────────────────────────────────────────────────

export type GridCell = {
  text: string;
  raw: XlsxCell;
  number?: boolean;
  /** The packages behind a figure, as a question; without it, they cannot be told. */
  ask?: Condition[] | null;
  /** And what it crosses, in words: «Asignado: Ana». */
  said?: string[];
  /** The one a cell opens. */
  open?: string;
};
export type GridRow = {
  kind: "data" | "group" | "total";
  depth: number;
  cells: GridCell[];
};
export type Grid = {
  title: string;
  /** What was asked, and what is not in it. */
  about: string[];
  /** The last one names each column; those over it, what they are crossed by. */
  head: string[][];
  /** How many columns say what a row is. */
  labels: number;
  /** Which columns hold numbers. */
  numbers: boolean[];
  rows: GridRow[];
  packages: number;
};

const words = (text: string): GridCell => ({ text, raw: text });

/** How many did not go out, if any. */
export const leftOut = (left: number): string[] =>
  left === 0
    ? []
    : [
        left === 1
          ? t("1 no sale por su clasificación.")
          : t("{0} paquetes no salen por su clasificación.", { 0: left }),
      ];

function aboutOf({ query, report }: Asking, answer: Answer, options: WorkOptions): string[] {
  const closed = closedIn(query);
  return [
    [
      showDay(localDay()),
      ...(closed === "all" ? [] : [t(CLOSED[closed])]),
      ...chipsOf(query).map((one) => sayCondition(one, options)),
      ...(query.text ? [`«${query.text}»`] : []),
    ].join(" · "),
    ...(report.from || report.to
      ? [
          report.from && report.to
            ? t("Horas del {0} al {1}", { 0: showDay(report.from), 1: showDay(report.to) })
            : report.from
              ? t("Horas desde el {0}", { 0: showDay(report.from) })
              : t("Horas hasta el {0}", { 0: showDay(report.to) }),
        ]
      : []),
    ...(answer.onlyMine
      ? [t("De los proyectos que no diriges solo cuentan las horas que apuntaste tú.")]
      : []),
    ...leftOut(answer.left),
  ];
}

export function gridOf(
  asks: Asking,
  answer: Answer,
  options: WorkOptions,
  title: string,
  found: { packages: FoundPackage[]; names: Record<string, string> },
): Grid {
  const { report } = asks;
  const { fields } = options;
  const names = { ...namesIn(found.packages), ...found.names, ...answer.names };
  const place = Object.fromEntries(
    Object.entries(answer.order).map(([name, keys]) => [
      name,
      new Map(keys.map((key, index) => [key, index])),
    ]),
  );
  const table = tableOf(
    report,
    answer.cells,
    (name, a, b) => (place[name]?.get(a) ?? 0) - (place[name]?.get(b) ?? 0),
  );
  const packages = table.total.at(-1)?.[report.measures.indexOf("count")] ?? 0;
  const common = { title, about: aboutOf(asks, answer, options), packages };
  const nameOf = (level: number, key: string) =>
    nameOfKey(report.rows[level]!, key, options, names);

  if (report.form === "list") {
    const columns = report.fields.length ? report.fields : COLUMNS_FIRST;
    const inside = new Map<string, FoundPackage[]>();
    for (const item of found.packages) {
      const path = JSON.stringify(report.rows.map((name) => keyOfItem(item, name)));
      inside.set(path, [...(inside.get(path) ?? []), item]);
    }
    const some = (path: string[]): GridRow[] =>
      (inside.get(JSON.stringify(path)) ?? []).map((item) => ({
        kind: "data",
        depth: report.rows.length,
        cells: columns.map((column, at) => {
          const raw = workbookCell(item, column, fields, names);
          return {
            text: cellText(item, column, fields, names),
            raw: isMinutes(column) ? figure(column, item[column as "estimatedMinutes"]).raw : raw,
            number: typeof raw === "number" || isMinutes(column),
            ...((column === "title" || (at === 0 && !columns.includes("title"))) && {
              open: item.ref,
            }),
          };
        }),
      }));
    const line = (label: string, values: (number | null)[]) =>
      columns.map((column, at): GridCell => {
        if (at === 0) return words(`${label} (${values[0] ?? 0})`);
        const measure = report.measures.indexOf(column);
        return measure < 0
          ? words("")
          : { ...figure(column, values[measure] ?? null), number: true };
      });
    const known = knownOf(fields);
    return {
      ...common,
      labels: 1,
      numbers: columns.map((column) => measures(column, known) || column === "progress"),
      head: [
        columns.map((column) =>
          isMinutes(column) ? nameOfField(column, fields) : nameOfField(column, fields),
        ),
      ],
      rows: [
        ...(report.rows.length ? [] : some([])),
        ...table.lines.flatMap(({ path, values }): GridRow[] => [
          {
            kind: "group",
            depth: path.length - 1,
            cells: line(nameOf(path.length - 1, path.at(-1)!), values[0]!),
          },
          ...(path.length === report.rows.length ? some(path) : []),
        ]),
        { kind: "total", depth: 0, cells: line(t("Total"), table.total[0] ?? []) },
      ],
    };
  }

  const labels = Math.max(1, report.rows.length);
  const several = report.measures.length > 1 || !report.columns.length;
  const flat = table.columns.flatMap((path) =>
    report.measures.map((measure, at) => ({ path, measure, first: at === 0 })),
  );
  const tops = report.columns.map((name, level) => [
    ...Array.from({ length: labels }, () => ""),
    ...flat.map(({ path, first }, index) => {
      if (level > path.length) return "";
      if (level === path.length) return first ? (level ? t("Subtotal") : t("Total")) : "";
      const before = flat[index - 1]?.path;
      const same = before && path.slice(0, level + 1).every((key, at) => before[at] === key);
      return same ? "" : nameOfKey(name, path[level]!, options, names);
    }),
  ]);
  const heads = report.rows.length ? report.rows.map((name) => nameOfPart(name, fields)) : [""];
  const last = several
    ? [...heads, ...flat.map(({ measure }) => nameOfMeasure(measure, fields))]
    : [...heads, ...tops.pop()!.slice(labels)];
  /** What a figure crosses, with the names the table shows. */
  const crossed = (row: string[], column: string[]) => [
    ...row.map((key, level) => `${nameOfPart(report.rows[level]!, fields)}: ${nameOf(level, key)}`),
    ...column.map(
      (key, level) =>
        `${nameOfPart(report.columns[level]!, fields)}: ${nameOfKey(report.columns[level]!, key, options, names)}`,
    ),
  ];
  const figures = (row: string[], values: (number | null)[][]) =>
    table.columns.flatMap((column, at) =>
      report.measures.map((measure, which): GridCell => {
        const value = values[at]?.[which] ?? null;
        return {
          ...figure(measure, value),
          number: true,
          said: crossed(row, column),
          ask:
            value && measure === "count"
              ? askedBy([...report.rows, ...report.columns], row, column, report.rows.length)
              : null,
        };
      }),
    );
  return {
    ...common,
    labels,
    numbers: [...heads.map(() => false), ...flat.map(() => true)],
    head: [...tops, last],
    rows: [
      ...table.lines.map(({ path, sums, values }): GridRow => ({
        kind: sums ? "group" : "data",
        depth: path.length - 1,
        cells: [
          ...heads.map((_, level) =>
            words(level === path.length - 1 ? nameOf(level, path[level]!) : ""),
          ),
          ...figures(path, values),
        ],
      })),
      {
        kind: "total",
        depth: 0,
        cells: [
          ...heads.map((_, level) => words(level ? "" : t("Total"))),
          ...figures([], table.total),
        ],
      },
    ],
  };
}

/** The group of a level a package is in: of a day, that of its period. */
function keyOfItem(item: FoundPackage, name: string): string {
  const part = dayPart(name);
  if (!part) return keyOf(item, name);
  const day =
    part.field === "due"
      ? (item.deadline ?? item.endDate)
      : part.field === "createdAt"
        ? new Date(item.createdAt).toISOString().slice(0, 10)
        : item[part.field as "startDate"];
  return day ? periodOf(day, part.period) : "";
}

/** How many packages a list shows before it goes to a file. */
const PREVIEW = 200;
/** The report made: on the screen, or whole and without what may not leave, for a file. */
export async function makeReport(
  asks: Asking,
  options: WorkOptions,
  title: string,
  file = false,
  /** As it will go out, only to look at it. */
  draft = false,
): Promise<{ grid: Grid } | { error: string }> {
  const sent = sentOf(asks, options);
  const { query, report } = sent;
  const today = localDay();
  const packages: FoundPackage[] = [];
  const names: Record<string, string> = {};
  const wrong = "No se pudo completar.";
  if (report.form === "list") {
    const first = report.rows[0];
    const ask = {
      query,
      today,
      group: first && groups(first, knownOf(options.fields)) ? first : null,
      fields: ownOf([...report.fields, ...report.rows]),
    };
    let after: string | null = null;
    do {
      const page:
        Awaited<ReturnType<typeof workExport>> | Awaited<ReturnType<typeof workFind>> | null =
        await (
          file
            ? workExport({ data: { ...ask, after, draft } })
            : workFind({ data: { ...ask, limit: PREVIEW } })
        ).catch(() => null);
      if (!page?.ok) return { error: page?.error ?? wrong };
      packages.push(...page.packages);
      Object.assign(names, page.names);
      after = file ? page.next : null;
    } while (after);
  }
  const answer = await workReport({ data: { query, today, report, file, draft } }).catch(
    () => null,
  );
  if (!answer?.ok) return { error: (answer?.fields?.[0]?.message || answer?.error) ?? wrong };
  return { grid: gridOf(sent, answer, options, title, { packages, names }) };
}

/** To a workbook, as the screen has it; a CSV is only its head and its rows. */
export function reportFile(grid: Grid, format: FileFormat): void {
  const over: XlsxCell[][] =
    format === "csv" ? [] : [[grid.title], ...grid.about.map((line) => [line]), []];
  const kinds = new Map<number, XlsxRow>(format === "csv" ? [] : [[0, "title"]]);
  grid.head.forEach((_, at) => kinds.set(over.length + at, "head"));
  grid.rows.forEach(({ kind }, at) => {
    if (kind !== "data") kinds.set(over.length + grid.head.length + at, kind);
  });
  saveFile(
    [
      ...over,
      ...grid.head,
      ...grid.rows.map((row) =>
        row.cells.map(({ text, raw }) =>
          format === "csv" && typeof raw === "string" ? text : raw,
        ),
      ),
    ],
    grid.title,
    format,
    kinds,
  );
}
