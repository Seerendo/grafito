import type { Problem } from "./fields.ts";
import { groups, kindOf, type Condition, type Known } from "./query.ts";
import type { Report } from "./report-shape.ts";

/**
 * A report over the work: what goes in its rows and its columns, several levels deep, and what is
 * added up where they cross. The server adds each level by itself, so an average or a count of
 * packages is right in the subtotals too. A template keeps the question and never its answer.
 */

export const PERIODS = ["day", "week", "month", "quarter", "year"] as const;
export type Period = (typeof PERIODS)[number];
/** The days one can be told apart by, each by a period: `due:month`. */
export const REPORT_DAYS = [
  "due",
  "startDate",
  "endDate",
  "createdAt",
  "closedAt",
  "spentOn",
] as const;
/** What is said of the logged hours, and not of their packages. */
export const OF_HOURS = ["person", "activity"] as const;

export const MEASURES = [
  "count",
  "estimatedMinutes",
  "remainingMinutes",
  "loggedMinutes",
  "storyPoints",
] as const;
/** So many figures are not read by anybody, and no paper holds them. */
export const MOST_CELLS = 20_000;

/** `due:month` as its field and its period; null when it is not a day. */
export function dayPart(name: string): { field: string; period: Period } | null {
  const [field = "", period = "", ...rest] = name.split(":");
  return !rest.length &&
    (REPORT_DAYS as readonly string[]).includes(field) &&
    (PERIODS as readonly string[]).includes(period)
    ? { field, period: period as Period }
    : null;
}
export const ofHours = (name: string): boolean =>
  (OF_HOURS as readonly string[]).includes(name) || dayPart(name)?.field === "spentOn";
export const divides = (name: string, known: Known): boolean =>
  dayPart(name) !== null || ofHours(name) || groups(name, known);
/** What can be added up: neither days nor percentages. */
export function measures(name: string, known: Known): boolean {
  if ((MEASURES as readonly string[]).includes(name)) return true;
  const field = name.startsWith("fields.") ? known.get(name.slice(7)) : undefined;
  return !!field && kindOf(name, known) === "number" && field.type !== "percent";
}

export function checkReport(report: Report, known: Known): Problem[] {
  const problems: Problem[] = [];
  const wrong = (field: string, message: string) => problems.push({ field, message });
  const by = [...report.rows, ...report.columns];
  if (report.form === "list" && (report.columns.length || report.rows.some(ofHours)))
    wrong("rows", "Una lista se reparte por lo que dicen sus paquetes, y solo en filas.");
  if (new Set(by).size !== by.length) wrong("rows", "Lo mismo no puede ir en dos sitios.");
  for (const one of by) if (!divides(one, known)) wrong(one, "No se puede repartir por ese dato.");
  for (const one of report.measures)
    if (!measures(one, known)) wrong(one, "Ese dato no se puede sumar.");
  if (by.some(ofHours))
    for (const one of report.measures)
      // The estimate of a package is not of each of those who logged hours on it.
      if (one !== "loggedMinutes" && one !== "count")
        wrong(one, "Por quién o cuándo se apuntó solo se reparten las horas y los paquetes.");
  if (report.from && report.to && report.to < report.from)
    wrong("to", "La fecha de fin es anterior a la de inicio.");
  return problems;
}

/** One figure for each measure, at a place of the rows and of the columns; a shorter one adds up. */
export type ReportCell = { row: string[]; column: string[]; values: (number | null)[] };

const at = (path: readonly string[]) => JSON.stringify(path);

export type ReportLine = {
  path: string[];
  /** One that has others under it, or the last one of all. */
  sums: boolean;
  /** For each column of figures, those of each measure. */
  values: (number | null)[][];
};
export type ReportTable = {
  /** The paths of the columns, each with its subtotal after those it adds; the last one, empty, is the total. */
  columns: string[][];
  lines: ReportLine[];
  /** The figures of all of it. */
  total: (number | null)[][];
};

/**
 * The cells as a table is read: each group with its figures and, under it, what it holds. `place`
 * says which of two keys of a level goes first.
 */
export function tableOf(
  report: Pick<Report, "rows" | "columns">,
  cells: readonly ReportCell[],
  place: (field: string, a: string, b: string) => number,
): ReportTable {
  const values = new Map(cells.map((cell) => [at(cell.row) + at(cell.column), cell.values]));
  const pathsOf = (which: "row" | "column", fields: readonly string[], after: boolean) => {
    const kept = new Map<string, string[]>();
    for (const cell of cells) kept.set(at(cell[which]), cell[which]);
    return [...kept.values()].sort((a, b) => {
      for (let level = 0; level < Math.max(a.length, b.length); level += 1) {
        // What holds others goes before them in the rows, and after them in the columns.
        if (level >= a.length) return after ? 1 : -1;
        if (level >= b.length) return after ? -1 : 1;
        if (a[level] !== b[level]) {
          const order = place(fields[level]!, a[level]!, b[level]!);
          return order || (a[level]! < b[level]! ? -1 : 1);
        }
      }
      return 0;
    });
  };
  const columns = pathsOf("column", report.columns, true);
  const line = (row: string[]) => columns.map((column) => values.get(at(row) + at(column)) ?? []);
  const rows = pathsOf("row", report.rows, false);
  return {
    columns,
    lines: rows
      .filter((path) => path.length)
      .map((path) => ({ path, sums: path.length < report.rows.length, values: line(path) })),
    total: line([]),
  };
}

/** The first and the last day of the period a day starts. */
export function daysOfPeriod(start: string, period: Period): { from: string; to: string } {
  const last = new Date(`${start}T00:00:00Z`);
  if (period === "week") last.setUTCDate(last.getUTCDate() + 7);
  if (period === "day") last.setUTCDate(last.getUTCDate() + 1);
  if (period === "month") last.setUTCMonth(last.getUTCMonth() + 1);
  if (period === "quarter") last.setUTCMonth(last.getUTCMonth() + 3);
  if (period === "year") last.setUTCFullYear(last.getUTCFullYear() + 1);
  last.setUTCDate(last.getUTCDate() - 1);
  return { from: start, to: last.toISOString().slice(0, 10) };
}

/** The first day of the period a day is in. */
export function periodOf(day: string, period: Period): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (period === "week") date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  if (period === "month") date.setUTCDate(1);
  if (period === "quarter") date.setUTCMonth(Math.floor(date.getUTCMonth() / 3) * 3, 1);
  if (period === "year") date.setUTCMonth(0, 1);
  return date.toISOString().slice(0, 10);
}

/** What a figure is made of, as a question; null when the packages alone cannot say it. */
export function askedBy(
  fields: readonly string[],
  row: readonly string[],
  column: readonly string[],
  rows: number,
): Condition[] | null {
  const asked: Condition[] = [];
  const path = [
    ...row.map((key, at) => [fields[at]!, key] as const),
    ...column.map((key, at) => [fields[rows + at]!, key] as const),
  ];
  if (fields.some(ofHours)) return null;
  for (const [field, key] of path) {
    const part = dayPart(field);
    if (!key) asked.push({ field: part?.field ?? field, op: "empty", value: "" });
    else if (part) {
      const { from, to } = daysOfPeriod(key, part.period);
      asked.push({ field: part.field, op: "from", value: from });
      asked.push({ field: part.field, op: "to", value: to });
    } else asked.push({ field, op: "is", value: key });
  }
  return asked;
}
