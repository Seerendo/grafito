import { CalendarDays, ChevronDown, ChevronRight } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { dayNumber } from "@/domain/calendar/time";
import { inView, treeRows, type TreeRow } from "@/domain/projects/gantt";
import { Marks } from "./Marks";
import { dateText, daysText, progressText, spanOf, spanText, stateText } from "./text";
import type { GanttRow } from "./types";

const LINE_HEIGHT = 86;
/** With what it is inside of, in a line of its own. */
const INSIDE_HEIGHT = 104;

type Props = {
  label: string;
  rows: readonly GanttRow[];
  today: string;
  height: number;
  closed: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  onOpen: (id: string) => void;
  onDates?: (id: string) => void;
};

/**
 * Without room for bars: the packages by date, or one inside another, each with a small bar and
 * a form to change it.
 */
export function GanttList(props: Props) {
  const { rows, closed } = props;
  const [asTree, setAsTree] = useState(false);
  const byDate = useMemo(() => {
    // A parent says nothing its children do not; one whose children did not come stays.
    const parents = new Set(rows.map((row) => row.parentId));
    const list = rows.filter((row) => !parents.has(row.id));
    return list.sort((a, b) => (a.start ?? "9999").localeCompare(b.start ?? "9999"));
  }, [rows]);
  const left = rows.length - byDate.length;
  const tree = asTree && left > 0;
  const lines = useMemo(
    () =>
      tree
        ? treeRows(rows, closed)
        : byDate.map((row) => ({ row, level: 1, branch: false, open: false })),
    [tree, rows, closed, byDate],
  );
  return (
    <>
      {left > 0 ? (
        <div
          data-ui="gantt-scope"
          className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-1.5"
        >
          <span
            role="group"
            aria-label={t("Cómo se ven")}
            className="flex shrink-0 rounded-md border border-line p-0.5"
          >
            {[false, true].map((one) => (
              <button
                key={String(one)}
                type="button"
                aria-pressed={tree === one}
                onClick={() => setAsTree(one)}
                className={`h-9 rounded px-2.5 text-sm ${tree === one ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}
              >
                {one ? t("Jerarquía") : t("Por fecha")}
              </button>
            ))}
          </span>
          <p className="min-w-0 text-xs text-muted">
            {tree
              ? t("Los {0} paquetes, unos dentro de otros.", { 0: rows.length })
              : t("{0} de {1} paquetes: los que contienen a otros están en «Jerarquía».", {
                  0: byDate.length,
                  1: rows.length,
                })}
          </p>
        </div>
      ) : null}
      {/* Each way of seeing it has its own place in the scroll. */}
      <Lines key={String(tree)} {...props} lines={lines} tree={tree} inside={!tree && left > 0} />
    </>
  );
}

function Lines({
  label,
  rows,
  today,
  height,
  lines,
  tree,
  inside,
  onToggle,
  onOpen,
  onDates,
}: Props & {
  lines: readonly Pick<TreeRow<GanttRow>, "row" | "level" | "branch" | "open">[];
  tree: boolean;
  /** Each one says what it is inside of. */
  inside: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ first: 0, last: 24 });
  const tall = inside ? INSIDE_HEIGHT : LINE_HEIGHT;
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const { from, days } = useMemo(() => {
    let low = Infinity;
    let high = -Infinity;
    for (const row of rows) {
      if (row.start) low = Math.min(low, dayNumber(row.start));
      if (row.finish) high = Math.max(high, dayNumber(row.finish));
    }
    return { from: low, days: Math.max(1, high - low + 1) };
  }, [rows]);
  const place = (date: string) => ((dayNumber(date) - from) / days) * 100;
  const look = () => {
    const top = scroller.current?.scrollTop ?? 0;
    const next = inView(top / tall, height / tall, Infinity, 6, 6);
    setSeen((was) => (was.first === next.first && was.last === next.last ? was : next));
  };
  // By date it opens at what goes on now, not at the first day of the project. Only once: a change
  // of the plan does not take anyone away from where they are.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (tree || opened.current || !scroller.current || lines.length === 0) return;
    opened.current = true;
    const now = lines.findIndex(({ row }) => !row.done && (row.finish ?? today) >= today);
    scroller.current.scrollTop = Math.max(0, now) * tall;
  }, [lines, today, tall, tree]);
  const first = Math.min(seen.first, lines.length);
  // Also right after the component grew, before any scroll.
  const last = Math.min(Math.max(seen.last, first + Math.ceil(height / tall) + 6), lines.length);
  return (
    <div ref={scroller} onScroll={look} className="min-h-0 flex-1 overflow-y-auto">
      <ul aria-label={label} className="relative" style={{ height: lines.length * tall }}>
        {lines.slice(first, last).map(({ row, level, branch, open }, at) => {
          const parent = inside && row.parentId !== null ? byId.get(row.parentId) : undefined;
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <li
              key={row.id}
              data-level={level}
              aria-posinset={first + at + 1}
              aria-setsize={lines.length}
              style={{
                top: (first + at) * tall,
                height: tall,
                paddingLeft: Math.min(level - 1, 6) * 14,
              }}
              className="absolute inset-x-0 flex items-center border-b border-line"
            >
              {tree ? (
                branch ? (
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={t("Lo que hay dentro de {0}", { 0: row.title })}
                    onClick={() => onToggle(row.id, !open)}
                    className="grid h-full w-9 shrink-0 place-items-center text-muted hover:text-fg"
                  >
                    <Chevron aria-hidden="true" className="size-4" />
                  </button>
                ) : (
                  <span className="w-9 shrink-0" />
                )
              ) : null}
              <button
                type="button"
                onClick={() => onOpen(row.id)}
                className={`flex h-full min-w-0 flex-1 flex-col justify-center gap-1 pr-3 text-left ${tree ? "" : "pl-3"}`}
              >
                <span className="flex w-full items-center gap-1.5 text-sm">
                  <span className="shrink-0 text-xs text-muted">{row.code}</span>
                  <span className={`truncate ${row.kind === "summary" ? "font-medium" : ""}`}>
                    {row.title}
                  </span>
                  <Marks row={row} today={today} />
                  <span className="sr-only">
                    {[row.critical ? t("Crítico") : "", stateText(row, today)]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </span>
                {parent ? (
                  <span data-inside className="w-full truncate text-xs leading-3.5 text-muted">
                    {t("Dentro de {0}", { 0: `${parent.code} ${parent.title}` })}
                  </span>
                ) : null}
                <Length row={row} place={place} day={100 / days} />
              </button>
              {onDates ? (
                <button
                  type="button"
                  onClick={() => onDates(row.id)}
                  aria-label={t("Cambiar fechas de {0}", { 0: row.title })}
                  className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
                >
                  <CalendarDays aria-hidden="true" className="size-5" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * How long it is and how far it goes, each by its name. As in the drawing, the bar is its days
 * among those of the project and what is filled of it is its progress; without dates there is none.
 */
function Length({
  row,
  place,
  day,
}: {
  row: GanttRow;
  place: (date: string) => number;
  day: number;
}) {
  const span = spanOf(row);
  const progress = progressText(row);
  if (!span)
    return (
      <span className="flex w-full gap-3 text-xs text-muted">
        <span>{t("Sin fechas")}</span>
        {progress ? <span>{progress}</span> : null}
      </span>
    );
  const milestone = row.kind === "milestone";
  const [line, full] = row.critical
    ? ["border-danger bg-danger/25", "bg-danger"]
    : ["border-accent bg-accent/25", "bg-accent"];
  return (
    <>
      <span className="w-full truncate text-xs text-muted">
        {milestone ? dateText(span.finish) : spanText(span)}
      </span>
      <span className="w-full truncate text-xs text-muted">
        {[progress, milestone ? t("Hito") : daysText(row)].filter(Boolean).join(" · ")}
      </span>
      <span aria-hidden="true" className="relative h-2 w-full rounded-full bg-inset">
        {milestone ? (
          <span
            style={{ left: `min(${place(span.finish)}%, 100% - 8px)` }}
            className={`absolute top-0 size-2 rotate-45 border-2 ${row.critical ? "border-danger" : "border-accent"} ${row.done ? "bg-accent" : "bg-surface"}`}
          />
        ) : (
          <span
            data-part="length"
            style={{
              left: `min(${place(span.start)}%, 100% - 8px)`,
              width: `max(8px, ${place(span.finish) - place(span.start) + day}%)`,
            }}
            className={`absolute inset-y-0 overflow-hidden rounded-full border ${line}`}
          >
            <span
              data-part="progress"
              style={{ width: `${row.progress ?? 0}%` }}
              className={`block h-full ${full}`}
            />
          </span>
        )}
      </span>
    </>
  );
}
