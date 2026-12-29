import { dayNumber } from "../calendar/time.ts";
import { DAY_WIDTH, type GanttZoom, type TimeScale } from "./gantt.ts";

/** A Gantt on sheets: the scale its dates need, and which days go on each one. */

type Dated = {
  id: string;
  parentId: string | null;
  start: string | null;
  finish: string | null;
  deadline: string | null;
  baseline: { start: string; finish: string } | null;
  done: boolean;
};

/** Sheets side by side, at most: from there on it is all drawn across one. */
export const MOST_ACROSS = 12;
/** The least a day takes for each header to be read. */
const READ: readonly [GanttZoom, number][] = [
  ["day", 14],
  ["week", 5],
  ["month", 0.9],
  ["quarter", 0.45],
];

export type PaperTime = {
  scale: TimeScale;
  /** The days of each sheet, both included. */
  parts: { from: number; to: number }[];
  /** The scale asked for took too many sheets. */
  fitted: boolean;
};

/** `width` is what the bars have of a sheet, in the units of the drawing. */
export function paperTime(
  rows: readonly Dated[],
  today: string,
  time: GanttZoom | "fit",
  width: number,
): PaperTime {
  let low = Infinity;
  let high = -Infinity;
  for (const row of rows)
    for (const date of [
      row.start,
      row.finish,
      row.deadline,
      row.baseline?.start,
      row.baseline?.finish,
    ]) {
      const day = date ? dayNumber(date) : Number.NaN;
      if (Number.isNaN(day)) continue;
      low = Math.min(low, day);
      high = Math.max(high, day);
    }
  if (low > high) low = high = dayNumber(today);
  const room = Math.max(1, Math.ceil((high - low) * 0.02));
  const first = low - room;
  const days = Math.max(7, high + room - first + 1);
  if (time !== "fit") {
    const day = DAY_WIDTH[time];
    const each = Math.max(1, Math.floor(width / day));
    const across = Math.ceil(days / each);
    if (across <= MOST_ACROSS)
      return {
        scale: { zoom: time, first, days, day, width: days * day },
        parts: Array.from({ length: across }, (_, at) => ({
          from: first + at * each,
          to: Math.min(first + days, first + (at + 1) * each) - 1,
        })),
        fitted: false,
      };
  }
  const day = width / days;
  const zoom = READ.find(([, least]) => day >= least)?.[0] ?? "year";
  return {
    scale: { zoom, first, days, day, width },
    parts: [{ from: first, to: first + days - 1 }],
    fitted: time !== "fit",
  };
}

/** Without what is finished, but with whatever holds something that is not. */
export function withoutDone<Row extends Dated>(rows: readonly Row[]): Row[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const kept = new Set<string>();
  for (const row of rows) {
    if (row.done) continue;
    for (let at: Row | undefined = row; at && !kept.has(at.id);) {
      kept.add(at.id);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
  }
  return rows.filter((row) => kept.has(row.id));
}

export type PathStep = { to: "M" | "L"; x: number; y: number } | { to: "Z" };
/** The pieces of a path of straight lines, as `arrow` writes them, for who does not read SVG. */
export function pathSteps(path: string): PathStep[] {
  const steps: PathStep[] = [];
  let [x, y] = [0, 0];
  for (const [, letter, rest] of path.matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
    if (letter === "Z") {
      steps.push({ to: "Z" });
      continue;
    }
    const [one = 0, two = 0] = rest!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (letter === "V") y = one;
    else x = one;
    if (letter === "M" || letter === "L") y = two;
    steps.push({ to: letter === "M" ? "M" : "L", x, y });
  }
  return steps;
}
