import { memo } from "react";
import { dateOf, dayNumber, weekday } from "@/domain/calendar/time";
import {
  arrow,
  boxOf,
  dayAt,
  linksBetween,
  ticks,
  xOf,
  type LinkIndex,
  type TimeScale,
  type TreeRow,
} from "@/domain/projects/gantt";
import { Marks } from "./Marks";
import { BAR_HEIGHT, ROW_HEIGHT, rowBox } from "./sizes";
import { spanOf, spanText, tickText } from "./text";
import type { GanttLink, GanttRow } from "./types";

/** The part of the drawing that exists: rows, and pixels across. */
export type Part = { first: number; last: number; left: number; right: number };

/** With more arrows than these in view, only the critical ones and those of the chosen row. */
export const MAX_ARROWS = 300;

const middle = (index: number) => index * ROW_HEIGHT + ROW_HEIGHT / 2;

export const TimeHeader = memo(function TimeHeader({
  scale,
  left,
  right,
  pane,
}: {
  scale: TimeScale;
  left: number;
  right: number;
  pane: number;
}) {
  const { top, low } = ticks(scale.zoom, dayAt(scale, left), dayAt(scale, right));
  return (
    <>
      {[top, low].map((line, at) =>
        line.map((tick) => (
          <div
            key={`${at} ${tick.day}`}
            style={{
              left: xOf(scale, tick.day),
              width: tick.days * scale.day,
              top: at * 24,
            }}
            className="absolute h-6 border-r border-b border-line text-xs leading-6 whitespace-nowrap text-muted"
          >
            {/* The name of a long unit stays in view while any of it is. */}
            <span className="sticky px-1.5" style={{ left: pane }}>
              {tickText(tick, at === 0)}
            </span>
          </div>
        )),
      )}
    </>
  );
});

function gridPaths(scale: TimeScale, part: Part, isWorking?: (date: string) => boolean) {
  const from = dayAt(scale, part.left);
  const to = dayAt(scale, part.right);
  const top = part.first * ROW_HEIGHT;
  const bottom = part.last * ROW_HEIGHT;
  let lines = "";
  for (const tick of ticks(scale.zoom, from, to).low)
    lines += `M${xOf(scale, tick.day)} ${top}V${bottom}`;
  for (let row = part.first + 1; row <= part.last; row++)
    lines += `M${part.left} ${row * ROW_HEIGHT - 0.5}H${part.right}`;
  let free = "";
  // Further away, a day off is too thin to say anything.
  if (scale.zoom === "day" || scale.zoom === "week")
    for (let day = from; day <= to; day++)
      if (!(isWorking ? isWorking(dateOf(day)) : weekday(day) < 5))
        free += `M${xOf(scale, day)} ${top}h${scale.day}V${bottom}h${-scale.day}Z`;
  return { lines, free };
}

/**
 * Grid and arrows, in one SVG the size of what is in view. All the arrows of a kind are one
 * path: a hundred arrows or one cost the page the same elements.
 */
export const Drawing = memo(function Drawing({
  list,
  links,
  index,
  scale,
  first,
  last,
  left,
  right,
  active,
  today,
  isWorking,
}: {
  list: readonly TreeRow<GanttRow>[];
  links: readonly GanttLink[];
  index: LinkIndex;
  scale: TimeScale;
  active: number;
  today: string;
  isWorking?: (date: string) => boolean;
} & Part) {
  const part = { first, last, left, right };
  const { lines, free } = gridPaths(scale, part, isWorking);
  const found = linksBetween(index, part.first, part.last);
  const many = found.length > MAX_ARROWS;
  const paths = { plain: ["", ""], critical: ["", ""], chosen: ["", ""] };
  for (const at of found) {
    const link = links[at]!;
    const from = index.from[at]!;
    const to = index.to[at]!;
    const chosen = from === active || to === active;
    if (many && !chosen && !link.critical) continue;
    const start = rowBox(scale, list[from]!.row);
    const end = rowBox(scale, list[to]!.row);
    if (!start || !end) continue;
    if (Math.max(start.left + start.width, end.left + end.width) < part.left - ROW_HEIGHT) continue;
    if (Math.min(start.left, end.left) > part.right + ROW_HEIGHT) continue;
    const drawn = arrow(
      link.type,
      { ...start, y: middle(from) },
      { ...end, y: middle(to) },
      ROW_HEIGHT,
    );
    const path = paths[chosen ? "chosen" : link.critical ? "critical" : "plain"];
    path[0] += drawn.line;
    path[1] += drawn.head;
  }
  const width = part.right - part.left;
  const height = (part.last - part.first) * ROW_HEIGHT;
  const now = xOf(scale, dayNumber(today)) + scale.day / 2;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`${part.left} ${part.first * ROW_HEIGHT} ${width} ${height}`}
      style={{ left: part.left, top: part.first * ROW_HEIGHT }}
      className="pointer-events-none absolute fill-none"
    >
      <path d={free} className="fill-inset" />
      <path d={lines} className="stroke-line" shapeRendering="crispEdges" />
      <path d={paths.plain[0]} className="stroke-faint" />
      <path d={paths.plain[1]} className="fill-faint" />
      <path d={paths.critical[0]} className="stroke-danger" strokeWidth={1.5} />
      <path d={paths.critical[1]} className="fill-danger" />
      <path d={paths.chosen[0]} className="stroke-accent" strokeWidth={2} />
      <path d={paths.chosen[1]} className="fill-accent" />
      <path
        d={`M${now} ${part.first * ROW_HEIGHT}V${part.last * ROW_HEIGHT}`}
        className="stroke-accent"
        strokeWidth={2}
        strokeDasharray="6 3"
      />
    </svg>
  );
});

const TOP = (ROW_HEIGHT - BAR_HEIGHT) / 2;

/** The bar of a row. The pointer is heard by the drawing, through `data-part`. */
export const Bar = memo(function Bar({
  row,
  index,
  scale,
  today,
  faded,
  editable,
  pointed,
}: {
  row: GanttRow;
  index: number;
  scale: TimeScale;
  today: string;
  /** Another one, dragged or waiting, says where it goes. */
  faded: boolean;
  editable: boolean;
  /** Under the pointer, it shows what can be pulled. */
  pointed: boolean;
}) {
  const span = spanOf(row);
  const box = rowBox(scale, row);
  const base = row.baseline ? boxOf(scale, row.baseline) : null;
  const top = index * ROW_HEIGHT;
  const tone = row.critical ? "border-danger bg-danger/25" : "border-accent bg-accent/25";
  return (
    <>
      {base ? (
        <div
          style={{ left: base.left, width: base.width, top: top + ROW_HEIGHT - 7 }}
          className="pointer-events-none absolute h-1 rounded-full bg-faint"
        />
      ) : null}
      {row.deadline ? (
        <div
          style={{ left: xOf(scale, dayNumber(row.deadline) + 1) - 1, top: top + 3 }}
          className="pointer-events-none absolute h-[30px] w-2 border-l-2 border-danger before:absolute before:top-0 before:left-0 before:border-y-4 before:border-l-6 before:border-y-transparent before:border-l-danger"
        />
      ) : null}
      {box && span ? (
        <div
          data-part="bar"
          data-index={index}
          title={`${row.code} ${row.title}\n${spanText(span)}`}
          style={{ left: box.left, width: box.width, top: top + TOP, height: BAR_HEIGHT }}
          className={`absolute ${faded ? "opacity-35" : ""} ${editable && row.movable ? "cursor-grab" : ""}`}
        >
          {row.kind === "milestone" ? (
            <div
              className={`absolute top-0.5 left-0 size-3.5 rotate-45 border-2 ${row.critical ? "border-danger" : "border-accent"} ${row.done ? "bg-accent" : "bg-surface"}`}
            />
          ) : row.kind === "summary" ? (
            <div
              className={`absolute inset-x-0 top-1 h-3 [clip-path:polygon(0_0,100%_0,100%_100%,calc(100%-6px)_50%,6px_50%,0_100%)] ${row.critical ? "bg-danger" : "bg-muted"}`}
            />
          ) : (
            <div
              className={`absolute inset-0 overflow-hidden ${tone} ${row.critical ? "border-2" : "rounded-md border"} ${row.mode === "manual" ? "border-dashed" : ""}`}
            >
              <div
                style={{ width: `${row.progress ?? 0}%` }}
                className={`h-full ${row.critical ? "bg-danger" : "bg-accent"}`}
              />
            </div>
          )}
          <div className="pointer-events-none absolute top-0 left-full ml-3 flex h-full items-center gap-1 text-xs whitespace-nowrap text-fg">
            <Marks row={row} today={today} />
            <span className="max-w-60 truncate">{row.title}</span>
          </div>
          {editable && pointed ? (
            <>
              {row.resizable ? (
                <span
                  data-part="stretch"
                  className="absolute inset-y-0 -right-1 w-2 cursor-ew-resize"
                />
              ) : null}
              <span
                data-part="from-start"
                className="absolute top-1 -left-3 size-2.5 cursor-crosshair rounded-full border border-accent bg-surface"
              />
              <span
                data-part="from-finish"
                className="absolute top-1 -right-3 size-2.5 cursor-crosshair rounded-full border border-accent bg-surface"
              />
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
});
