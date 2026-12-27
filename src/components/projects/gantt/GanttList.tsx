import { CalendarDays } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { dayNumber } from "@/domain/calendar/time";
import { inView } from "@/domain/projects/gantt";
import { Marks } from "./Marks";
import { dateText, spanOf, spanText, stateText } from "./text";
import type { GanttRow } from "./types";

const LINE_HEIGHT = 76;

/** Without room for bars: the packages by date, each with a small one, and a form to change it. */
export function GanttList({
  label,
  rows,
  today,
  height,
  onOpen,
  onDates,
}: {
  label: string;
  rows: readonly GanttRow[];
  today: string;
  height: number;
  onOpen: (id: string) => void;
  onDates?: (id: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ first: 0, last: 24 });
  const { sorted, from, days } = useMemo(() => {
    // A parent says nothing its children do not; one whose children did not come stays.
    const parents = new Set(rows.map((row) => row.parentId));
    const list = rows.filter((row) => !parents.has(row.id));
    list.sort((a, b) => (a.start ?? "9999").localeCompare(b.start ?? "9999"));
    let low = Infinity;
    let high = -Infinity;
    for (const row of list) {
      if (row.start) low = Math.min(low, dayNumber(row.start));
      if (row.finish) high = Math.max(high, dayNumber(row.finish));
    }
    return { sorted: list, from: low, days: Math.max(1, high - low + 1) };
  }, [rows]);
  const place = (date: string) => ((dayNumber(date) - from) / days) * 100;
  const look = () => {
    const top = scroller.current?.scrollTop ?? 0;
    const next = inView(top / LINE_HEIGHT, height / LINE_HEIGHT, Infinity, 6, 6);
    setSeen((was) => (was.first === next.first && was.last === next.last ? was : next));
  };
  // It opens at what goes on now, not at the first day of the project. Only once: a change of the
  // plan does not take anyone away from where they are.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current || !scroller.current || sorted.length === 0) return;
    opened.current = true;
    const now = sorted.findIndex((row) => !row.done && (row.finish ?? today) >= today);
    scroller.current.scrollTop = Math.max(0, now) * LINE_HEIGHT;
  }, [sorted, today]);
  const first = Math.min(seen.first, sorted.length);
  // Also right after the component grew, before any scroll.
  const last = Math.min(
    Math.max(seen.last, first + Math.ceil(height / LINE_HEIGHT) + 6),
    sorted.length,
  );
  return (
    <div ref={scroller} onScroll={look} className="min-h-0 flex-1 overflow-y-auto">
      <ul aria-label={label} className="relative" style={{ height: sorted.length * LINE_HEIGHT }}>
        {sorted.slice(first, last).map((row, at) => {
          const span = spanOf(row);
          const state = stateText(row, today);
          return (
            <li
              key={row.id}
              aria-posinset={first + at + 1}
              aria-setsize={sorted.length}
              style={{ top: (first + at) * LINE_HEIGHT, height: LINE_HEIGHT }}
              className="absolute inset-x-0 flex items-center border-b border-line"
            >
              <button
                type="button"
                onClick={() => onOpen(row.id)}
                className="flex h-full min-w-0 flex-1 flex-col justify-center gap-1 px-3 text-left"
              >
                <span className="flex w-full items-center gap-1.5 text-sm">
                  <span className="shrink-0 text-xs text-muted">{row.code}</span>
                  <span className="truncate">{row.title}</span>
                  <Marks row={row} today={today} />
                  <span className="sr-only">
                    {[row.critical ? t("Crítico") : "", state].filter(Boolean).join(", ")}
                  </span>
                </span>
                <span className="flex w-full gap-2 text-xs text-muted">
                  <span className="truncate">
                    {span
                      ? row.kind === "milestone"
                        ? dateText(span.finish)
                        : spanText(span)
                      : t("Sin fechas")}
                  </span>
                  {row.progress !== null ? <span>{row.progress} %</span> : null}
                </span>
                <span aria-hidden="true" className="relative h-1.5 w-full rounded-full bg-inset">
                  {span ? (
                    <span
                      style={{
                        left: `min(${place(span.start)}%, 100% - 6px)`,
                        width: `max(6px, ${place(span.finish) - place(span.start) + 100 / days}%)`,
                      }}
                      className={`absolute inset-y-0 rounded-full ${row.critical ? "bg-danger" : "bg-accent"}`}
                    />
                  ) : null}
                </span>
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
