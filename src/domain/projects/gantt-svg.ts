import { dayNumber } from "../calendar/time.ts";
import {
  arrow,
  boxOf,
  DAY_WIDTH,
  diamondOf,
  ticks,
  treeRows,
  xOf,
  type Box,
  type DaySpan,
  type GanttZoom,
  type LinkType,
  type Tick,
  type TimeScale,
  type TreeRow,
} from "./gantt.ts";

/**
 * A whole Gantt as the text of an SVG, for paper and for a file: the tree with its code, title
 * and dates, and beside it every bar. It knows no React and no language: the words come said.
 * Light colours, and what the colour says is said by a shape too.
 */

export type SvgRow = {
  id: string;
  parentId: string | null;
  code: string;
  title: string;
  kind: "task" | "summary" | "milestone";
  mode?: "auto" | "manual";
  start: string | null;
  finish: string | null;
  deadline: string | null;
  baseline: DaySpan | null;
  progress: number | null;
  critical: boolean;
  blocked: boolean;
  done: boolean;
};
export type SvgLink = { from: string; to: string; type: LinkType; critical: boolean };
export type SvgWords = {
  code: string;
  title: string;
  start: string;
  finish: string;
  today: string;
  critical: string;
  baseline: string;
  milestone: string;
  blocked: string;
  done: string;
  /** Under the title: when it was printed and by whom. */
  note?: string;
  tick: (tick: Tick, top: boolean) => string;
  date: (date: string) => string;
};
export type SvgInput = {
  rows: readonly SvgRow[];
  links: readonly SvgLink[];
  today: string;
  zoom: GanttZoom;
  title: string;
  words: SvgWords;
};

/** Smaller than on the screen: paper is read closer. */
export const SVG_ROW = 22;
const TITLE_HEIGHT = 52;
const HEAD_HEIGHT = 36;
const BAR = 12;
/** Columns of the tree, from the left. */
const CODE = 76;
const TITLE = 230;
const DATE = 84;
const PANE = CODE + TITLE + DATE * 2;
/** Room at both sides of the dates, and after the last bar for its title. */
const ROOM = 16;
const LABEL = 260;
/** A date typed wrong must not make a sheet no printer can take. */
const MOST_DAYS = 40_000;

const INK = "#1f2937";
const MUTED = "#6b7280";
const LINE = "#e5e7eb";
const BLUE = "#2563eb";
const PALE = "#dbeafe";
const RED = "#dc2626";
const ROSE = "#fee2e2";

/** Out of an SVG nothing can leave: no tag, no entity, and none of what XML refuses. */
export function xml(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- these are what XML 1.0 does not allow
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
      .replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  );
}

/** Cut before it is escaped, so an entity is never cut in two. */
function cut(text: string, most: number): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return xml(chars.length > most ? `${chars.slice(0, most - 1).join("")}…` : chars.join(""));
}

const n = (value: number) => Math.round(value * 10) / 10;

/** The days of every date, with a little room: what fits on paper, not what scrolls. */
function paperScale(input: SvgInput): TimeScale {
  let low = dayNumber(input.today);
  let high = low;
  const add = (date: string | null) => {
    if (date === null) return;
    const day = dayNumber(date);
    if (Number.isNaN(day)) return;
    if (day < low) low = day;
    if (day > high) high = day;
  };
  for (const row of input.rows) {
    add(row.start);
    add(row.finish);
    add(row.deadline);
    add(row.baseline?.start ?? null);
    add(row.baseline?.finish ?? null);
  }
  const day = DAY_WIDTH[input.zoom];
  const room = Math.ceil(ROOM / day);
  const label = Math.ceil(LABEL / day);
  const first = low - room;
  const days = Math.min(MOST_DAYS, high + label - first + 1);
  return { zoom: input.zoom, first, days, day, width: days * day };
}

const spanOf = (row: SvgRow): DaySpan | null =>
  row.start !== null && row.finish !== null ? { start: row.start, finish: row.finish } : null;

function boxOfRow(scale: TimeScale, row: SvgRow): Box | null {
  const span = spanOf(row);
  if (!span) return null;
  return row.kind === "milestone" ? diamondOf(scale, span.finish) : boxOf(scale, span);
}

/** How big the whole drawing is, to know how many rows a sheet takes. */
export function svgSize(input: SvgInput): { width: number; rows: number; head: number } {
  return {
    width: PANE + paperScale(input).width,
    rows: treeRows(input.rows, new Set()).length,
    head: TITLE_HEIGHT + HEAD_HEIGHT,
  };
}

/**
 * The drawing, or the rows from `first` to `last` (not included) of it, each part with the title
 * and the header of time, for sheets. `id` keeps apart the parts in one page.
 */
export function ganttSvg(
  input: SvgInput,
  part: { first?: number; last?: number; id?: string } = {},
): string {
  const { words } = input;
  const list = treeRows(input.rows, new Set());
  const first = Math.max(0, Math.min(part.first ?? 0, list.length));
  const last = Math.max(first, Math.min(part.last ?? list.length, list.length));
  const id = (part.id ?? "g").replace(/[^\w-]/g, "");
  const scale = paperScale(input);
  const width = PANE + scale.width;
  const top = TITLE_HEIGHT + HEAD_HEIGHT;
  const height = top + (last - first) * SVG_ROW + 1;
  const x = (day: number) => n(PANE + xOf(scale, day));
  const yOf = (index: number) => top + (index - first) * SVG_ROW;
  const out: string[] = [];
  const push = (text: string) => out.push(text);

  push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${height}" viewBox="0 0 ${n(width)} ${height}" font-family="system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif" font-size="11" fill="${INK}">`,
  );
  push(`<title>${cut(input.title, 300)}</title>`);
  push(
    `<defs><pattern id="${id}-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="${ROSE}"/><path d="M0 0V6" stroke="${RED}" stroke-width="2"/></pattern>` +
      `<clipPath id="${id}-chart"><rect x="${PANE}" y="${TITLE_HEIGHT}" width="${n(scale.width)}" height="${height - TITLE_HEIGHT}"/></clipPath></defs>`,
  );
  push(`<rect width="${n(width)}" height="${height}" fill="#fff"/>`);

  // Title, note and what each mark means.
  push(`<text x="4" y="18" font-size="15" font-weight="600">${cut(input.title, 160)}</text>`);
  if (words.note) push(`<text x="4" y="34" fill="${MUTED}">${cut(words.note, 200)}</text>`);
  push(legend(words, PANE + 4, `url(#${id}-hatch)`));

  // The header of time, and its lines over the rows.
  const to = scale.first + scale.days - 1;
  const { top: upper, low } = ticks(scale.zoom, scale.first, to);
  push(`<g clip-path="url(#${id}-chart)">`);
  let grid = "";
  for (const [line, row] of [
    [upper, 0],
    [low, 1],
  ] as const)
    for (const tick of line) {
      const left = Math.max(x(tick.day), PANE);
      const right = x(tick.day + tick.days);
      const y = TITLE_HEIGHT + row * 18;
      grid += `M${right} ${y}V${y + 18}`;
      // Too narrow to say anything: only its line.
      if (right - left >= 18)
        push(
          `<text x="${n(left + 3)}" y="${y + 13}" font-size="10" fill="${MUTED}">${cut(words.tick(tick, row === 0), Math.floor((right - left - 4) / 5.5))}</text>`,
        );
    }
  for (const tick of low) grid += `M${x(tick.day)} ${top}V${height}`;
  push(`<path d="${grid}" stroke="${LINE}" fill="none"/>`);
  push(`</g>`);
  push(
    `<path d="M0 ${TITLE_HEIGHT}H${n(width)}M0 ${top}H${n(width)}M${PANE} ${TITLE_HEIGHT}V${height}" stroke="#9ca3af" fill="none"/>`,
  );
  push(
    `<g font-size="10" fill="${MUTED}" font-weight="600"><text x="4" y="${top - 8}">${xml(words.code)}</text><text x="${CODE + 4}" y="${top - 8}">${xml(words.title)}</text><text x="${CODE + TITLE + 4}" y="${top - 8}">${xml(words.start)}</text><text x="${CODE + TITLE + DATE + 4}" y="${top - 8}">${xml(words.finish)}</text></g>`,
  );

  // Rows: lines, then the tree, then the bars.
  let lines = "";
  for (let index = first + 1; index <= last; index++) lines += `M0 ${yOf(index) - 0.5}H${n(width)}`;
  push(`<path d="${lines}" stroke="${LINE}" fill="none"/>`);
  for (let index = first; index < last; index++) {
    const { row, level } = list[index]!;
    const y = yOf(index);
    const indent = Math.min(level - 1, 8) * 10;
    const strong = row.kind === "summary" ? ` font-weight="600"` : "";
    push(
      `<text y="${y + 15}"${strong}><tspan x="4" fill="${MUTED}" font-size="10">${cut(row.code, 12)}</tspan><tspan x="${CODE + 4 + indent}">${cut(row.title, Math.floor((TITLE - 8 - indent) / 6))}</tspan><tspan x="${CODE + TITLE + 4}" font-size="10">${row.start ? xml(words.date(row.start)) : ""}</tspan><tspan x="${CODE + TITLE + DATE + 4}" font-size="10">${row.finish ? xml(words.date(row.finish)) : ""}</tspan></text>`,
    );
  }

  push(`<g clip-path="url(#${id}-chart)">`);
  for (let index = first; index < last; index++) push(barOf(list[index]!.row, yOf(index)));
  push(arrowsOf(input, list, scale, first, last, yOf));
  const now = n(x(dayNumber(input.today)) + scale.day / 2);
  push(
    `<path d="M${now} ${TITLE_HEIGHT + 18}V${height}" stroke="${BLUE}" stroke-width="1.5" stroke-dasharray="5 3"/>`,
  );
  push(
    `<text x="${now + 3}" y="${top - 5}" font-size="9" fill="${BLUE}" font-weight="600">${xml(words.today)}</text>`,
  );
  push(`</g></svg>`);
  return out.join("");

  function barOf(row: SvgRow, y: number): string {
    let drawn = "";
    const box = boxOfRow(scale, row);
    const middle = y + SVG_ROW / 2;
    if (row.baseline) {
      const base = boxOf(scale, row.baseline);
      drawn += `<rect x="${n(PANE + base.left)}" y="${y + SVG_ROW - 5}" width="${n(base.width)}" height="3" fill="#9ca3af"/>`;
    }
    if (row.deadline) {
      const at = x(dayNumber(row.deadline) + 1);
      drawn += `<path d="M${at} ${y + 2}V${y + SVG_ROW - 2}M${at} ${y + 2}l5 3l-5 3" stroke="${RED}" stroke-width="1.5" fill="none"/>`;
    }
    if (!box) return drawn;
    const left = n(PANE + box.left);
    const right = n(left + box.width);
    const tone = row.critical ? RED : BLUE;
    if (row.kind === "milestone") {
      const centre = n(left + box.width / 2);
      const size = 6;
      drawn += `<path d="M${centre} ${middle - size}L${centre + size} ${middle}L${centre} ${middle + size}L${centre - size} ${middle}Z" fill="${row.done ? tone : "#fff"}" stroke="${tone}" stroke-width="${row.critical ? 2.5 : 1.5}"/>`;
    } else if (row.kind === "summary") {
      const bottom = middle + 4;
      drawn += `<path d="M${left} ${middle - 4}H${right}V${bottom + 3}L${n(right - 5)} ${bottom}H${n(left + 5)}L${left} ${bottom + 3}Z" fill="${row.critical ? RED : "#4b5563"}"/>`;
    } else {
      const barTop = middle - BAR / 2;
      const fill = row.critical ? `url(#${id}-hatch)` : PALE;
      const dash = row.mode === "manual" ? ` stroke-dasharray="3 2"` : "";
      drawn += `<rect x="${left}" y="${barTop}" width="${n(box.width)}" height="${BAR}" rx="2" fill="${fill}" stroke="${tone}" stroke-width="${row.critical ? 2 : 1}"${dash}/>`;
      const done = Math.max(0, Math.min(100, row.progress ?? 0));
      if (done > 0)
        drawn += `<rect x="${left}" y="${barTop + 3}" width="${n((box.width * done) / 100)}" height="${BAR - 6}" fill="${tone}"/>`;
    }
    const marks = [
      row.critical ? words.critical : "",
      row.kind === "milestone" ? words.milestone : "",
      row.blocked ? words.blocked : "",
      row.done ? words.done : "",
    ].filter(Boolean);
    const said = marks.length ? ` (${marks.join(", ")})` : "";
    drawn += `<text x="${n(right + 8)}" y="${middle + 4}" font-size="10">${cut(row.title, 48)}${xml(said)}</text>`;
    return drawn;
  }
}

/** What each mark means, in a line beside the title. */
function legend(words: SvgWords, left: number, hatch: string): string {
  const y = 22;
  let x = left;
  let drawn = `<g font-size="10" fill="${MUTED}">`;
  const said = (text: string) => {
    drawn += `<text x="${x}" y="${y + 4}">${xml(text)}</text>`;
    x += Math.max(40, Array.from(text).length * 6) + 16;
  };
  drawn += `<rect x="${x}" y="${y - 6}" width="22" height="10" rx="2" fill="${hatch}" stroke="${RED}" stroke-width="2"/>`;
  x += 28;
  said(words.critical);
  drawn += `<rect x="${x}" y="${y - 1}" width="22" height="3" fill="#9ca3af"/>`;
  x += 28;
  said(words.baseline);
  drawn += `<path d="M${x + 6} ${y - 6}l6 6l-6 6l-6 -6Z" fill="#fff" stroke="${BLUE}" stroke-width="1.5"/>`;
  x += 18;
  said(words.milestone);
  drawn += `<path d="M${x} ${y}h22" stroke="${BLUE}" stroke-width="1.5" stroke-dasharray="5 3"/>`;
  x += 28;
  said(words.today);
  return `${drawn}</g>`;
}

function arrowsOf(
  input: SvgInput,
  list: readonly TreeRow<SvgRow>[],
  scale: TimeScale,
  first: number,
  last: number,
  yOf: (index: number) => number,
): string {
  const rowOf = new Map(list.map((item, at) => [item.row.id, at]));
  const paths = { plain: ["", ""], critical: ["", ""] };
  for (const link of input.links) {
    const from = rowOf.get(link.from);
    const to = rowOf.get(link.to);
    if (from === undefined || to === undefined || from === to) continue;
    // On another sheet both ends: that one draws it.
    if ((from < first || from >= last) && (to < first || to >= last)) continue;
    const start = boxOfRow(scale, list[from]!.row);
    const end = boxOfRow(scale, list[to]!.row);
    if (!start || !end) continue;
    const drawn = arrow(
      link.type,
      { left: PANE + start.left, width: start.width, y: yOf(from) + SVG_ROW / 2 },
      { left: PANE + end.left, width: end.width, y: yOf(to) + SVG_ROW / 2 },
      SVG_ROW,
    );
    const path = paths[link.critical ? "critical" : "plain"];
    path[0] += drawn.line;
    path[1] += drawn.head;
  }
  return (
    `<path d="${paths.plain[0]}" stroke="${MUTED}" fill="none"/><path d="${paths.plain[1]}" fill="${MUTED}"/>` +
    `<path d="${paths.critical[0]}" stroke="${RED}" stroke-width="2" fill="none"/><path d="${paths.critical[1]}" fill="${RED}"/>`
  );
}
