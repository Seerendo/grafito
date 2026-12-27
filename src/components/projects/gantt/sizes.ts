import { dayNumber } from "@/domain/calendar/time";
import { boxOf, diamondOf, xOf, type Box, type TimeScale } from "@/domain/projects/gantt";
import { spanOf } from "./text";
import type { GanttRow } from "./types";

/** Every row has the same height, so what is in view is a division and not a search. */
export const ROW_HEIGHT = 36;
export const HEADER_HEIGHT = 48;
export const BAR_HEIGHT = 18;
/** Below this width, of the component and not of the window, a list takes the place of the bars. */
export const NARROW = 640;

export type Column =
  | "title"
  | "start"
  | "finish"
  | "days"
  | "progress"
  | "float"
  | "critical"
  | "state"
  | "before"
  | "deadline"
  | "baseline";

/** All that the drawing says is here too: a screen reader only gets this. */
export const COLUMNS: readonly { column: Column; width: number }[] = [
  { column: "title", width: 280 },
  { column: "start", width: 96 },
  { column: "finish", width: 96 },
  { column: "days", width: 72 },
  { column: "progress", width: 64 },
  { column: "float", width: 68 },
  { column: "critical", width: 60 },
  { column: "state", width: 120 },
  { column: "before", width: 180 },
  { column: "deadline", width: 100 },
  { column: "baseline", width: 190 },
];
export const TITLE_WIDTH = COLUMNS[0]!.width;
/** How many columns show, whole or in part, in a pane of that width. */
export function columnsIn(pane: number): number {
  let left = 0;
  return COLUMNS.filter(({ width }) => (left += width) - width < pane).length;
}
export const COLUMNS_WIDTH = COLUMNS.reduce((sum, { width }) => sum + width, 0);

/** Where the bar of a row is, or its mark if it is a milestone. */
export function rowBox(scale: TimeScale, row: GanttRow): Box | null {
  const span = spanOf(row);
  if (!span) return null;
  return row.kind === "milestone" ? diamondOf(scale, span.finish) : boxOf(scale, span);
}

/** Marks and title, after the bar. */
const LABEL = 320;

/** From where to where a row draws anything: bar, title, baseline and deadline. */
export function reachOf(scale: TimeScale, row: GanttRow): { left: number; right: number } | null {
  const drawn: { left: number; right: number }[] = [];
  const bar = rowBox(scale, row);
  if (bar) drawn.push({ left: bar.left, right: bar.left + bar.width + LABEL });
  const base = row.baseline ? boxOf(scale, row.baseline) : null;
  if (base) drawn.push({ left: base.left, right: base.left + base.width });
  if (row.deadline) {
    const at = xOf(scale, dayNumber(row.deadline) + 1);
    drawn.push({ left: at, right: at + 8 });
  }
  if (drawn.length === 0) return null;
  return {
    left: Math.min(...drawn.map((one) => one.left)),
    right: Math.max(...drawn.map((one) => one.right)),
  };
}
