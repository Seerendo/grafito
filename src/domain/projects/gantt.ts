import { addDays, dateOf, dayNumber, weekday } from "../calendar/time.ts";

/**
 * Geometry of the Gantt: days to pixels, what is in view, the tree as a list and the way of each
 * arrow. It knows no plan rules: the dates come decided, a finish included in its bar.
 */

export type GanttZoom = "day" | "week" | "month" | "quarter" | "year";
export type LinkType = "FS" | "SS" | "FF" | "SF";
export type DaySpan = { start: string; finish: string };

/** From the nearest to the furthest. */
export const ZOOMS: readonly GanttZoom[] = ["day", "week", "month", "quarter", "year"];
/** Pixels of one day. */
export const DAY_WIDTH: Readonly<Record<GanttZoom, number>> = {
  day: 32,
  week: 12,
  month: 4,
  quarter: 1.5,
  year: 0.5,
};
/** A date typed wrong (year 2199) must not make a drawing no browser can scroll. */
const MAX_DAYS = 40_000;

export type TimeScale = {
  zoom: GanttZoom;
  /** Day number of the left edge. */
  first: number;
  days: number;
  /** Pixels of one day, and of all of them. */
  day: number;
  width: number;
};

/** The days that hold every date given, with room at both sides, and at least `width` pixels. */
export function timeScale(dates: Iterable<string>, zoom: GanttZoom, width: number): TimeScale {
  let low = Infinity;
  let high = -Infinity;
  for (const date of dates) {
    const day = dayNumber(date);
    if (day < low) low = day;
    if (day > high) high = day;
  }
  if (low > high) low = high = 0;
  const day = DAY_WIDTH[zoom];
  const room = Math.ceil(Math.max(240, width / 2) / day);
  const first = low - room;
  const days = Math.min(MAX_DAYS, Math.max(high + room - first + 1, Math.ceil(width / day)));
  return { zoom, first, days, day, width: days * day };
}

/** Left edge of a day; of the day after a finish, the right edge of its bar. */
export function xOf(scale: TimeScale, day: number): number {
  return (day - scale.first) * scale.day;
}

/** The day under a point of the drawing. */
export function dayAt(scale: TimeScale, x: number): number {
  return scale.first + Math.floor(x / scale.day);
}

export type Box = { left: number; width: number };

/** The bar of some dates, never too thin to be seen. */
export function boxOf(scale: TimeScale, span: DaySpan): Box {
  const start = dayNumber(span.start);
  const days = Math.max(1, dayNumber(span.finish) - start + 1);
  return { left: xOf(scale, start), width: Math.max(4, days * scale.day) };
}

/** Half the width of the mark of a milestone. */
export const DIAMOND = 7;

/** The mark of a milestone, in the middle of its day. */
export function diamondOf(scale: TimeScale, date: string): Box {
  const centre = xOf(scale, dayNumber(date)) + scale.day / 2;
  return { left: centre - DIAMOND, width: DIAMOND * 2 };
}

export type Tick = {
  day: number;
  days: number;
  unit: "day" | "week" | "month" | "quarter" | "year";
};

const UNITS: Readonly<Record<GanttZoom, readonly [Tick["unit"], Tick["unit"]]>> = {
  day: ["month", "day"],
  week: ["month", "week"],
  month: ["year", "month"],
  quarter: ["year", "month"],
  year: ["year", "quarter"],
};

/** The day a unit begins, for a day inside it. */
function beginning(unit: Tick["unit"], day: number): number {
  if (unit === "day") return day;
  if (unit === "week") return day - weekday(day);
  const date = dateOf(day);
  const year = date.slice(0, 4);
  if (unit === "year") return dayNumber(`${year}-01-01`);
  if (unit === "month") return dayNumber(`${date.slice(0, 7)}-01`);
  const month = Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1;
  return dayNumber(`${year}-${String(month).padStart(2, "0")}-01`);
}

/** Longer than each unit, and shorter than two: the day it leads to is in the next one. */
const PAST: Readonly<Record<Tick["unit"], number>> = {
  day: 1,
  week: 7,
  month: 31,
  quarter: 92,
  year: 366,
};

/** The two lines of the header, only for the days from `from` to `to`. */
export function ticks(zoom: GanttZoom, from: number, to: number): { top: Tick[]; low: Tick[] } {
  const line = (unit: Tick["unit"]) => {
    const found: Tick[] = [];
    let day = beginning(unit, from);
    while (day <= to) {
      const next = beginning(unit, day + PAST[unit]);
      found.push({ day, days: next - day, unit });
      day = next;
    }
    return found;
  };
  const [top, low] = UNITS[zoom];
  return { top: line(top), low: line(low) };
}

/**
 * The part to draw of something long: what is in view and a margin, in steps, so that most
 * movements of the scroll change nothing. `last` is not included.
 */
export function inView(
  at: number,
  size: number,
  total: number,
  margin: number,
  step: number,
): { first: number; last: number } {
  const first = Math.floor((at - margin) / step) * step;
  const last = Math.ceil((at + size + margin) / step) * step;
  return { first: Math.max(0, Math.min(first, total)), last: Math.max(0, Math.min(last, total)) };
}

export type TreeRow<Row> = {
  row: Row;
  /** From 1, as `aria-level`. */
  level: number;
  /** Its place among its siblings, from 1, and how many they are. */
  place: number;
  siblings: number;
  /** Whether it has a branch, here or still on the server; and whether it shows. */
  branch: boolean;
  open: boolean;
};

/**
 * The open branches of the tree, in order. A package whose parent did not come shows at the top;
 * one that is its own ancestor does not show, instead of going round for ever.
 */
export function treeRows<
  Row extends { id: string; parentId: string | null; hasChildren?: boolean },
>(rows: readonly Row[], closed: ReadonlySet<string>): TreeRow<Row>[] {
  const known = new Set(rows.map((row) => row.id));
  const children = new Map<string | null, Row[]>();
  for (const row of rows) {
    const parent = row.parentId !== null && known.has(row.parentId) ? row.parentId : null;
    const found = children.get(parent);
    if (found) found.push(row);
    else children.set(parent, [row]);
  }
  const list: TreeRow<Row>[] = [];
  // A pile, not a recursion: how deep a tree goes is not ours to decide.
  const pile: TreeRow<Row>[] = [];
  const add = (parent: string | null, level: number) => {
    const found = children.get(parent) ?? [];
    for (let at = found.length - 1; at >= 0; at--) {
      const row = found[at]!;
      const branch = row.hasChildren === true || children.has(row.id);
      const open = branch && !closed.has(row.id);
      pile.push({ row, level, place: at + 1, siblings: found.length, branch, open });
    }
  };
  add(null, 1);
  while (pile.length > 0) {
    const next = pile.pop()!;
    list.push(next);
    if (next.open) add(next.row.id, next.level + 1);
  }
  return list;
}

/** Links by the row of their ends, so that drawing some rows never walks all the links. */
export type LinkIndex = {
  /** Row of each end of each link; -1: that package does not show. */
  from: Int32Array;
  to: Int32Array;
  /** Links of row r: `links[offsets[r]]` to `links[offsets[r + 1] - 1]`. */
  offsets: Int32Array;
  links: Int32Array;
};

export function linkIndex(
  links: readonly { from: string; to: string }[],
  rowOf: ReadonlyMap<string, number>,
  rows: number,
): LinkIndex {
  const from = new Int32Array(links.length).fill(-1);
  const to = new Int32Array(links.length).fill(-1);
  const offsets = new Int32Array(rows + 1);
  links.forEach((link, at) => {
    const first = rowOf.get(link.from);
    const second = rowOf.get(link.to);
    if (first === undefined || second === undefined || first === second) return;
    from[at] = first;
    to[at] = second;
    offsets[first + 1]!++;
    offsets[second + 1]!++;
  });
  for (let row = 0; row < rows; row++) offsets[row + 1]! += offsets[row]!;
  const free = offsets.slice();
  const placed = new Int32Array(offsets[rows]!);
  for (let at = 0; at < links.length; at++) {
    if (from[at]! < 0) continue;
    placed[free[from[at]!]!++] = at;
    placed[free[to[at]!]!++] = at;
  }
  return { from, to, offsets, links: placed };
}

/** The links with an end in those rows (`last` not included), each one once. */
export function linksBetween(index: LinkIndex, first: number, last: number): number[] {
  const found: number[] = [];
  for (let row = first; row < last; row++)
    for (let at = index.offsets[row]!; at < index.offsets[row + 1]!; at++) {
      const link = index.links[at]!;
      const other = index.from[link] === row ? index.to[link]! : index.from[link]!;
      // With both ends here, the upper one counts it.
      if (other < first || other >= last || other > row) found.push(link);
    }
  return found;
}

const STUB = 8;
const HEAD = 5;

/**
 * An arrow in right angles between two bars. `from` and `to` are the bars, `y` the middle of
 * their rows. `line` and `head` are pieces of an SVG path, to be joined with those of others.
 */
export function arrow(
  type: LinkType,
  from: Box & { y: number },
  to: Box & { y: number },
  rowHeight: number,
): { line: string; head: string } {
  // Out of a finish it goes to the right; into a start, too. The other two, to the left.
  const out = type[0] === "F" ? 1 : -1;
  const into = type[1] === "S" ? 1 : -1;
  const x1 = out > 0 ? from.left + from.width : from.left;
  const x2 = into > 0 ? to.left : to.left + to.width;
  const leave = x1 + out * STUB;
  const arrive = x2 - into * STUB;
  let line = `M${x1} ${from.y}`;
  if (out !== into) {
    // Both ends on the same side: one vertical, beyond the two bars.
    line += `H${out > 0 ? Math.max(leave, arrive) : Math.min(leave, arrive)}V${to.y}`;
  } else if ((arrive - leave) * out >= 0) {
    line += `H${leave}V${to.y}`;
  } else {
    // It has to go back: along the edge between two rows, where there are no bars.
    const edge = from.y + (Math.sign(to.y - from.y) * rowHeight) / 2;
    line += `H${leave}V${edge}H${arrive}V${to.y}`;
  }
  const back = x2 - into * HEAD;
  return {
    line: `${line}H${back}`,
    head: `M${x2} ${to.y}L${back} ${to.y - 4}V${to.y + 4}Z`,
  };
}

/** Dates of a bar moved, or stretched by its finish, some days. Its start stays before. */
export function dragged(span: DaySpan, how: "move" | "stretch", days: number): DaySpan {
  if (how === "move")
    return { start: addDays(span.start, days), finish: addDays(span.finish, days) };
  const finish = addDays(span.finish, days);
  return { start: span.start, finish: finish < span.start ? span.start : finish };
}

/** What link a line drawn from one end of a bar to one end of another makes. */
export function linkType(from: "start" | "finish", to: "start" | "finish"): LinkType {
  if (from === "finish") return to === "start" ? "FS" : "FF";
  return to === "start" ? "SS" : "SF";
}
