import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  addDays,
  dateKey,
  daysBetween,
  fromKey,
  MODES,
  startOfDay,
  startOfWeek,
  time,
  type Mode,
} from "@/app/calendar/dates";
import type { MenuEvent } from "@/app/touch";
import { covers, daysOf, entryStyle, isLong, type Entry } from "@/app/calendar/entry";
import { intl, t } from "@/app/i18n";
import { placeBars, placeDay } from "@/domain/calendar/layout";

/**
 * The views of a calendar: hours of one or several days, the month and the list, with what they
 * share: opening an event, making one by dragging over the hours (or a double click, or a tap),
 * and moving or stretching one with the pointer. They know nothing of where the events come
 * from: the calendar and the mail's agenda both draw with them.
 */

export type Slot = { allDay: boolean; start: number; end: number; day: string };
/** What a right click falls on: an event, or an hour or a day where one could go. */
export type Spot = { entry: Entry; anchor: DOMRect } | { slot: Slot };
export type Moved = { start: number; end: number; startDate: string; endDate: string };

type ViewProps = {
  days: Date[];
  entries: Entry[];
  onOpen: (entry: Entry, anchor: DOMRect) => void;
  onCreate?: (slot: Slot) => void;
  onMove?: (entry: Entry, to: Moved) => void;
  /** A press on the number of a day. */
  onDay?: (day: Date) => void;
  onMenu?: (event: MenuEvent, spot: Spot) => void;
};

const HOUR = 52;
const SNAP = 15;
const DAY_MINUTES = 1440;
const TITLE_LESS = "(Sin asunto)";

const minuteOf = (ms: number) => {
  const date = new Date(ms);
  return date.getHours() * 60 + date.getMinutes();
};
const atMinute = (day: Date, minute: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute).getTime();
const wholeDay = (day: Date): Slot => ({
  allDay: true,
  start: day.getTime(),
  end: addDays(day, 1).getTime(),
  day: dateKey(day),
});
/** The right click of an event, for its element. */
const menuOf = (onMenu: ViewProps["onMenu"], entry: Entry) =>
  onMenu
    ? (event: ReactMouseEvent) =>
        onMenu(event, { entry, anchor: event.currentTarget.getBoundingClientRect() })
    : undefined;
const struck = (entry: Entry) =>
  entry.look === "declined" || entry.look === "done" ? "line-through" : "";

/** The time now, renewed each minute, for the line that crosses today. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** An event as a bar: what lasts all day, and everything in the month. */
function Bar({
  entry,
  onOpen,
  onGrab,
  onMenu,
  before = false,
  after = false,
  plain = false,
  style,
}: {
  entry: Entry;
  onOpen: ViewProps["onOpen"];
  onGrab?: (event: ReactPointerEvent, entry: Entry) => void;
  onMenu?: ViewProps["onMenu"];
  before?: boolean;
  after?: boolean;
  /** Timed, in the month: a dot and the hour instead of a filled bar. */
  plain?: boolean;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      data-event={entry.title}
      data-answer={entry.answer || undefined}
      title={entry.title}
      onPointerDown={entry.movable && onGrab ? (event) => onGrab(event, entry) : undefined}
      onClick={(event) => onOpen(entry, event.currentTarget.getBoundingClientRect())}
      onContextMenu={menuOf(onMenu, entry)}
      onDoubleClick={(event) => event.stopPropagation()}
      className={`flex h-[1.375rem] min-w-0 items-center gap-1 text-left text-xs leading-none outline-offset-1 hover:brightness-[1.08] ${
        plain ? "rounded-[5px] px-1 hover:bg-elevated" : "px-1.5"
      } ${before ? "" : "rounded-l-[5px]"} ${after ? "" : "rounded-r-[5px]"}`}
      style={{
        ...(plain ? { opacity: entry.look === "declined" ? 0.6 : 1 } : entryStyle(entry)),
        ...style,
      }}
    >
      {plain ? (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={
            entry.look === "unanswered" || entry.look === "tentative"
              ? { boxShadow: `inset 0 0 0 1.5px ${entry.color}` }
              : { background: entry.color }
          }
        />
      ) : null}
      {entry.mark}
      {plain || (!entry.allDay && !before) ? (
        <span className="shrink-0 text-muted tabular-nums">{time(entry.start)}</span>
      ) : null}
      <span className={`min-w-0 flex-1 truncate font-medium ${struck(entry)}`}>
        {entry.title || t(TITLE_LESS)}
      </span>
      {entry.icons}
    </button>
  );
}

type Drag =
  | { kind: "create"; day: number; from: number; to: number }
  | { kind: "move" | "stretch"; entry: Entry; day: number; from: number; to: number };

/** The hours of one or several days, with what lasts all day in a strip on top. */
export function TimeGrid({ days, entries, onOpen, onCreate, onMove, onDay, onMenu }: ViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const now = useNow();
  const today = dateKey(new Date(now));
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragged = useRef(false);
  const columns = `3.25rem repeat(${days.length}, minmax(0, 1fr))`;

  // The working day in view first, or the hour it is when it is late.
  useLayoutEffect(() => {
    const hour = Math.min(7, Math.max(0, new Date().getHours() - 1));
    scroller.current?.scrollTo({ top: Math.max(0, hour * HOUR - 12) });
  }, []);

  const spot = (event: { clientX: number; clientY: number }) => {
    const box = grid.current!.getBoundingClientRect();
    const side = 3.25 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    const width = (box.width - side) / days.length;
    const day = Math.floor((event.clientX - box.left - side) / width);
    return {
      day: Math.max(0, Math.min(days.length - 1, day)),
      minute: Math.max(0, Math.min(DAY_MINUTES, ((event.clientY - box.top) / HOUR) * 60)),
    };
  };
  const snap = (minute: number) => Math.round(minute / SNAP) * SNAP;

  /** Follow the pointer until it lets go; Escape leaves everything as it was. */
  const follow = (
    start: ReactPointerEvent,
    next: (at: { day: number; minute: number }) => Drag,
    done: (drag: Drag) => void,
  ) => {
    let current: Drag | null = null;
    dragged.current = false;
    const move = (event: PointerEvent) => {
      if (!current && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5)
        return;
      dragged.current = true;
      // Near the edge, the hours scroll along.
      const box = scroller.current?.getBoundingClientRect();
      if (box && event.clientY > box.bottom - 28) scroller.current?.scrollBy({ top: 14 });
      if (box && event.clientY < box.top + 90) scroller.current?.scrollBy({ top: -14 });
      current = next(spot(event));
      setDrag(current);
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      setDrag(null);
      if (keep && current) done(current);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
  };

  const slotAt = (day: number, from: number, to: number): Slot => {
    const date = days[day]!;
    return {
      allDay: false,
      start: atMinute(date, from),
      end: atMinute(date, to),
      day: dateKey(date),
    };
  };
  const slot = (day: number, from: number, to: number) => onCreate?.(slotAt(day, from, to));
  /** An hour from the half hour under the pointer. */
  const hourAt = (day: number, event: { clientX: number; clientY: number }) => {
    const first = Math.min(Math.floor(spot(event).minute / 30) * 30, DAY_MINUTES - 60);
    return slotAt(day, first, first + 60);
  };

  const select = (event: ReactPointerEvent) => {
    if (!onCreate || event.button !== 0 || event.pointerType === "touch") return;
    const origin = spot(event);
    const first = Math.floor(origin.minute / SNAP) * SNAP;
    follow(
      event,
      ({ minute }) => ({
        kind: "create",
        day: origin.day,
        from: Math.min(first, snap(minute)),
        to: Math.max(first + SNAP, snap(minute)),
      }),
      (drag) => slot(drag.day, drag.from, drag.to),
    );
  };

  const grab = (event: ReactPointerEvent, entry: Entry, stretch: boolean) => {
    event.stopPropagation();
    dragged.current = false;
    if (!onMove || !entry.movable || event.button !== 0 || event.pointerType === "touch") return;
    const origin = spot(event);
    const from = minuteOf(entry.start);
    const length = Math.max(0, (entry.end - entry.start) / 60_000);
    const startDay = daysBetween(days[0]!, new Date(entry.start));
    follow(
      event,
      ({ day, minute }) => {
        if (stretch) {
          const to = Math.max(from + SNAP, snap(minute) + (day - startDay) * DAY_MINUTES);
          return { kind: "stretch", entry, day: startDay, from, to };
        }
        const begin = snap(from + minute - origin.minute);
        const kept = Math.max(0, Math.min(DAY_MINUTES - SNAP, begin));
        return {
          kind: "move",
          entry,
          day: startDay + day - origin.day,
          from: kept,
          to: kept + length,
        };
      },
      (drag) => {
        const date = addDays(days[0]!, drag.day);
        const start = drag.kind === "stretch" ? entry.start : atMinute(date, drag.from);
        const end = drag.kind === "stretch" ? atMinute(date, drag.to) : start + length * 60_000;
        if (start === entry.start && end === entry.end) return;
        onMove(entry, {
          start,
          end,
          startDate: dateKey(new Date(start)),
          endDate: dateKey(addDays(new Date(Math.max(start, end - 1)), 1)),
        });
      },
    );
  };

  const bars = placeBars(
    entries.filter(isLong).map((entry) => {
      const { first, last } = daysOf(entry);
      return {
        item: entry,
        first: daysBetween(days[0]!, fromKey(first)),
        last: daysBetween(days[0]!, fromKey(last)),
      };
    }),
    days.length,
  );
  const rows = Math.max(1, ...bars.map((bar) => bar.row + 1));
  const timed = entries.filter((entry) => !isLong(entry));

  return (
    <div
      ref={scroller}
      data-mode={days.length === 1 ? "day" : "week"}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface"
    >
      <div className="sticky top-0 z-20 border-b border-line bg-surface">
        <div className="grid" style={{ gridTemplateColumns: columns }}>
          <span />
          {days.map((day) => {
            const now = dateKey(day) === today;
            return (
              <button
                key={dateKey(day)}
                type="button"
                onClick={() => onDay?.(day)}
                onContextMenu={(event) => onMenu?.(event, { slot: wholeDay(day) })}
                aria-current={now ? "date" : undefined}
                className="group flex min-w-0 flex-col items-center gap-0.5 pt-2 pb-1.5"
              >
                <span
                  className={`text-[0.68rem] font-medium tracking-wide uppercase ${now ? "text-accent" : "text-faint"}`}
                >
                  {day.toLocaleDateString(intl(), { weekday: "short" }).replace(".", "")}
                </span>
                <span
                  className={`grid size-8 place-items-center rounded-full text-lg leading-none tabular-nums ${now ? "bg-accent font-semibold text-accent-fg" : "group-hover:bg-elevated"}`}
                >
                  {day.getDate()}
                </span>
              </button>
            );
          })}
        </div>
        <div className="relative grid" style={{ gridTemplateColumns: columns }}>
          <span />
          {days.map((day) => (
            <div
              key={dateKey(day)}
              data-all-day={dateKey(day)}
              onDoubleClick={() => onCreate?.(wholeDay(day))}
              onContextMenu={(event) => onMenu?.(event, { slot: wholeDay(day) })}
              className="border-l border-line/60"
              style={{ height: `${rows * 1.5 + 0.375}rem` }}
            />
          ))}
          <div
            className="pointer-events-none absolute inset-y-0 right-0 left-[3.25rem] grid auto-rows-[1.5rem] gap-x-0 [&>*]:pointer-events-auto"
            style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
          >
            {bars.map((bar) => (
              <Bar
                key={bar.item.key}
                entry={bar.item}
                onOpen={onOpen}
                onMenu={onMenu}
                before={bar.before}
                after={bar.after}
                style={{
                  gridColumn: `${bar.from + 1} / ${bar.to + 2}`,
                  gridRow: bar.row + 1,
                  margin: "1px 3px",
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <div ref={grid} className="relative grid" style={{ gridTemplateColumns: columns }}>
        <div aria-hidden="true">
          {Array.from({ length: 24 }, (_, hour) => (
            <div key={hour} style={{ height: HOUR }} className="relative">
              {hour ? (
                <span className="absolute -top-2 right-2 text-[0.68rem] text-faint tabular-nums">
                  {String(hour).padStart(2, "0")}:00
                </span>
              ) : null}
            </div>
          ))}
        </div>
        {days.map((day, index) => {
          const name = dateKey(day);
          const from = day.getTime();
          const to = addDays(day, 1).getTime();
          const placed = placeDay(
            timed
              .filter((entry) => covers(entry, name))
              .map((entry) => ({
                item: entry,
                from: entry.start < from ? 0 : minuteOf(entry.start),
                to: entry.end >= to ? DAY_MINUTES : minuteOf(entry.end),
              })),
          );
          const minute = minuteOf(now);
          return (
            <div
              key={name}
              data-day={name}
              onPointerDown={select}
              onClick={(event) => {
                // On a touch screen a tap is enough; with a mouse, a double click.
                if ((event.nativeEvent as PointerEvent).pointerType !== "touch" || dragged.current)
                  return;
                onCreate?.(hourAt(index, event));
              }}
              onDoubleClick={(event) => onCreate?.(hourAt(index, event))}
              onContextMenu={(event) => onMenu?.(event, { slot: hourAt(index, event) })}
              className="relative border-l border-line/60"
              style={{
                height: HOUR * 24,
                // The hours and their halves.
                backgroundImage: `linear-gradient(to bottom, var(--cal-line) 1px, transparent 1px), linear-gradient(to bottom, var(--cal-half) 1px, transparent 1px)`,
                backgroundSize: `100% ${HOUR}px`,
                backgroundPosition: `0 0, 0 ${HOUR / 2}px`,
                ["--cal-line" as string]: "color-mix(in oklab, var(--color-line) 70%, transparent)",
                ["--cal-half" as string]: "color-mix(in oklab, var(--color-line) 30%, transparent)",
              }}
            >
              {placed.map((item) => {
                const { item: entry, column, columns: many, span } = item;
                const height = ((item.to - item.from) / 60) * HOUR - 2;
                const lines = height >= 38;
                const share = 100 / many;
                return (
                  <button
                    key={`${entry.key}:${name}`}
                    type="button"
                    data-event={entry.title}
                    data-answer={entry.answer || undefined}
                    title={entry.title}
                    onPointerDown={(event) => grab(event, entry, false)}
                    onContextMenu={menuOf(onMenu, entry)}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (dragged.current) return;
                      onOpen(entry, event.currentTarget.getBoundingClientRect());
                    }}
                    className={`absolute flex overflow-hidden rounded-md px-2 text-left text-xs leading-tight transition-[filter] hover:z-10 hover:brightness-[1.08] ${lines ? "flex-col py-1" : "items-center gap-1.5"} ${drag && drag.kind !== "create" && drag.entry.key === entry.key ? "opacity-40" : ""}`}
                    style={{
                      top: (item.from / 60) * HOUR + 1,
                      height: Math.max(19, height),
                      left: `calc(${column * share}% + 2px)`,
                      width: `calc(${span * share}% - 5px)`,
                      ...entryStyle(entry),
                    }}
                  >
                    <span className="flex max-w-full min-w-0 items-center gap-1">
                      {entry.mark}
                      <span className={`min-w-0 truncate font-semibold ${struck(entry)}`}>
                        {entry.title || t(TITLE_LESS)}
                      </span>
                      {entry.icons}
                    </span>
                    <span className="min-w-0 shrink-[2] truncate text-muted tabular-nums">
                      {time(entry.start)}
                      {entry.point ? "" : ` – ${time(entry.end)}`}
                      {lines || !entry.detail ? "" : ` · ${entry.detail}`}
                    </span>
                    {lines && height >= 54 && entry.detail ? (
                      <span className="truncate text-muted">{entry.detail}</span>
                    ) : null}
                    {entry.movable && onMove && !entry.point && entry.end <= to ? (
                      <span
                        data-stretch=""
                        aria-hidden="true"
                        onPointerDown={(event) => grab(event, entry, true)}
                        className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                      />
                    ) : null}
                  </button>
                );
              })}
              {name === today ? (
                <span
                  data-now=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 z-10 h-px bg-danger before:absolute before:-top-[3.5px] before:-left-1 before:size-2 before:rounded-full before:bg-danger"
                  style={{ top: (minute / 60) * HOUR }}
                />
              ) : null}
            </div>
          );
        })}
        {drag ? (
          <div
            data-ghost=""
            className="pointer-events-none absolute z-20 rounded-md border border-accent bg-accent/20 px-2 py-1 text-xs font-semibold shadow-lg tabular-nums"
            style={{
              top: (drag.from / 60) * HOUR + 1,
              height: Math.max(18, ((Math.min(drag.to, DAY_MINUTES) - drag.from) / 60) * HOUR - 2),
              left: `calc(3.25rem + (100% - 3.25rem) * ${Math.max(0, Math.min(days.length - 1, drag.day)) / days.length} + 2px)`,
              width: `calc((100% - 3.25rem) / ${days.length} - 5px)`,
            }}
          >
            {time(atMinute(days[0]!, drag.from))}
            {drag.to > drag.from ? ` – ${time(atMinute(days[0]!, drag.to))}` : ""}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const BAR_ROW = 24;
const DAY_HEAD = 34;

/** The month: weeks in rows, what lasts several days across them. */
export function MonthGrid({
  days,
  entries,
  month,
  selected,
  compact = false,
  onOpen,
  onCreate,
  onMove,
  onDay,
  onMenu,
  onMore,
}: ViewProps & {
  /** The month shown (0 to 11): the days of others are dimmed. */
  month: number;
  /** A phone: only dots, and the day chosen is listed below. */
  compact?: boolean;
  selected?: string;
  /** «3 más». */
  onMore?: (day: Date) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(3);
  const [over, setOver] = useState<string | null>(null);
  const dragged = useRef(false);
  const today = dateKey(new Date());
  const weeks = days.length / 7;
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || compact) return;
    const measure = () =>
      setLimit(Math.max(2, Math.floor((element.clientHeight / weeks - DAY_HEAD) / BAR_ROW)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [weeks, compact]);

  /** Take an event to another day. */
  const grab = (start: ReactPointerEvent, entry: Entry) => {
    dragged.current = false;
    if (!onMove || start.button !== 0 || start.pointerType === "touch") return;
    const dayAt = (event: { clientX: number; clientY: number }) =>
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .map((element) => element.closest<HTMLElement>("[data-day]")?.dataset.day)
        .find(Boolean) ?? null;
    const origin = dayAt(start);
    const move = (event: PointerEvent) => {
      if (
        !dragged.current &&
        Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5
      )
        return;
      dragged.current = true;
      setOver(dayAt(event));
    };
    const stop = (event: PointerEvent | null) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      setOver(null);
      const target = event && dragged.current ? dayAt(event) : null;
      if (!target || !origin || target === origin) return;
      const shift = daysBetween(fromKey(origin), fromKey(target));
      const from = new Date(entry.start);
      const begin = new Date(
        from.getFullYear(),
        from.getMonth(),
        from.getDate() + shift,
        from.getHours(),
        from.getMinutes(),
      ).getTime();
      const { first, last } = daysOf(entry);
      onMove(entry, {
        start: begin,
        end: begin + entry.end - entry.start,
        startDate: dateKey(addDays(fromKey(first), shift)),
        endDate: dateKey(addDays(fromKey(last), shift + 1)),
      });
    };
    const cancel = () => stop(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
  };

  return (
    <div
      data-mode="month"
      className={`flex min-h-0 flex-col bg-surface ${compact ? "shrink-0" : "flex-1 overflow-y-auto"}`}
    >
      <div className="sticky top-0 z-10 grid shrink-0 grid-cols-7 border-b border-line bg-surface">
        {days.slice(0, 7).map((day) => (
          <span
            key={day.getDay()}
            className="py-1.5 text-center text-[0.68rem] font-medium tracking-wide text-faint uppercase"
          >
            {day.toLocaleDateString(intl(), { weekday: "short" }).replace(".", "")}
          </span>
        ))}
      </div>
      <div
        ref={body}
        className="grid min-h-0 flex-1"
        style={{
          gridTemplateRows: `repeat(${weeks}, minmax(${compact ? "3.25rem" : "5.5rem"}, 1fr))`,
        }}
      >
        {Array.from({ length: weeks }, (_, week) => {
          const row = days.slice(week * 7, week * 7 + 7);
          const first = row[0]!;
          const bars = placeBars(
            entries
              .map((entry) => {
                const span = daysOf(entry);
                return {
                  item: entry,
                  first: daysBetween(first, fromKey(span.first)),
                  last: daysBetween(first, fromKey(span.last)),
                };
              })
              .sort((a, b) => Number(isLong(b.item)) - Number(isLong(a.item))),
            7,
          );
          const count = row.map(
            (_, index) => bars.filter((bar) => bar.from <= index && bar.to >= index).length,
          );
          // The last row says how many more there are, in the days that have them.
          const full = row.map((_, index) =>
            bars.some((bar) => bar.from <= index && bar.to >= index && bar.row >= limit),
          );
          const shown = bars.filter(
            (bar) =>
              bar.row < limit - 1 ||
              (bar.row < limit && !full.slice(bar.from, bar.to + 1).some(Boolean)),
          );
          return (
            <div key={dateKey(first)} className="relative grid grid-cols-7">
              {row.map((day, index) => {
                const key = dateKey(day);
                const outside = day.getMonth() !== month;
                const hidden =
                  count[index]! -
                  shown.filter((bar) => bar.from <= index && bar.to >= index).length;
                const own = compact ? entries.filter((entry) => covers(entry, key)) : [];
                return (
                  <div
                    key={key}
                    data-day={key}
                    onClick={compact ? () => onDay?.(day) : undefined}
                    onDoubleClick={() => onCreate?.(wholeDay(day))}
                    onContextMenu={(event) => onMenu?.(event, { slot: wholeDay(day) })}
                    className={`relative min-w-0 border-line/60 ${index ? "border-l" : ""} ${week < weeks - 1 ? "border-b" : ""} ${outside ? "bg-inset/45" : ""} ${over === key ? "outline-2 -outline-offset-2 outline-accent" : ""} ${selected === key && compact ? "bg-elevated" : ""}`}
                  >
                    <button
                      type="button"
                      aria-current={key === today ? "date" : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDay?.(day);
                      }}
                      onDoubleClick={(event) => event.stopPropagation()}
                      className={`mt-1 grid size-6.5 place-items-center rounded-full text-xs tabular-nums ${compact ? "mx-auto" : "ml-1"} ${key === today ? "bg-accent font-semibold text-accent-fg" : `${outside ? "text-faint" : ""} hover:bg-elevated`}`}
                    >
                      {day.getDate()}
                    </button>
                    {compact ? (
                      <span className="mt-1 flex justify-center gap-0.5">
                        {own.slice(0, 4).map((entry) => (
                          <span
                            key={entry.key}
                            data-event={entry.title}
                            className="size-1.5 rounded-full"
                            style={{ background: entry.color }}
                          />
                        ))}
                      </span>
                    ) : hidden > 0 ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          (onMore ?? onDay)?.(day);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                        className="absolute inset-x-1 h-5 truncate rounded px-1.5 text-left text-xs text-muted hover:bg-elevated hover:text-fg"
                        style={{ top: DAY_HEAD + (limit - 1) * BAR_ROW }}
                      >
                        {t("{0} más", { 0: hidden })}
                      </button>
                    ) : null}
                  </div>
                );
              })}
              {compact ? null : (
                <div
                  className="pointer-events-none absolute inset-x-0 grid grid-cols-7 [&>*]:pointer-events-auto"
                  style={{ top: DAY_HEAD, gridAutoRows: BAR_ROW }}
                >
                  {shown.map((bar) => (
                    <Bar
                      key={bar.item.key}
                      entry={bar.item}
                      plain={!isLong(bar.item) && bar.from === bar.to}
                      before={bar.before}
                      after={bar.after}
                      onGrab={onMove ? grab : undefined}
                      onMenu={onMenu}
                      onOpen={(entry, anchor) => {
                        if (!dragged.current) onOpen(entry, anchor);
                      }}
                      style={{
                        gridColumn: `${bar.from + 1} / ${bar.to + 2}`,
                        gridRow: bar.row + 1,
                        margin: `0 ${bar.after ? 0 : 5}px 0 ${bar.before ? 0 : 4}px`,
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Day after day, only those with something. */
export function ListView({
  days,
  entries,
  onOpen,
  onDay,
  onMenu,
  empty,
  compact = false,
}: ViewProps & { empty: string; compact?: boolean }) {
  const today = dateKey(new Date());
  const groups = days
    .map((day) => {
      const key = dateKey(day);
      const items = entries
        .filter((entry) => covers(entry, key))
        .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
      return { day, key, items };
    })
    .filter((group) => group.items.length);
  return (
    <div data-mode="list" className="min-h-0 flex-1 overflow-y-auto bg-surface">
      {groups.map(({ day, key, items }) => (
        <section
          key={key}
          onContextMenu={(event) => onMenu?.(event, { slot: wholeDay(day) })}
          className="flex gap-3 border-b border-line/60 px-3 py-2.5 @3xl:px-5"
        >
          <h3 className="w-14 shrink-0">
            <button
              type="button"
              onClick={() => onDay?.(day)}
              aria-label={day.toLocaleDateString(intl(), { dateStyle: "full" })}
              className={`sticky top-2 flex w-full flex-col items-center rounded-lg py-1 hover:bg-elevated ${key === today ? "text-accent" : ""}`}
            >
              <span className="text-xl leading-tight font-medium tabular-nums">
                {day.getDate()}
              </span>
              <span
                className={`text-[0.65rem] tracking-wide uppercase ${key === today ? "" : "text-faint"}`}
              >
                {(["weekday", "month"] as const)
                  .map((part) => day.toLocaleDateString(intl(), { [part]: "short" }))
                  .join(" · ")
                  .replaceAll(".", "")}
              </span>
            </button>
          </h3>
          <ul className="flex min-w-0 flex-1 flex-col gap-1">
            {items.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  data-event={entry.title}
                  data-answer={entry.answer || undefined}
                  onClick={(event) => onOpen(entry, event.currentTarget.getBoundingClientRect())}
                  onContextMenu={menuOf(onMenu, entry)}
                  className={`flex min-h-11 w-full min-w-0 items-center rounded-lg px-3 py-1.5 text-left text-sm hover:brightness-[1.08] ${compact ? "flex-wrap gap-x-1 gap-y-0.5" : "gap-3"}`}
                  style={entryStyle(entry)}
                >
                  <span
                    className={`shrink-0 text-xs text-muted tabular-nums ${compact ? "w-full" : "w-24"}`}
                  >
                    {entry.allDay
                      ? t("Todo el día")
                      : entry.point
                        ? time(entry.start)
                        : `${time(entry.start)} – ${time(entry.end)}`}
                  </span>
                  {entry.mark}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-medium ${struck(entry)}`}>
                      {entry.title || t(TITLE_LESS)}
                    </span>
                    {entry.detail ? (
                      <span className="block truncate text-xs text-muted">{entry.detail}</span>
                    ) : null}
                  </span>
                  {entry.icons}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.length ? null : <p className="p-10 text-center text-sm text-faint">{empty}</p>}
    </div>
  );
}

/** A small month to go anywhere, with the days shown marked. */
export function MiniMonth({
  date,
  range,
  busy,
  onPick,
}: {
  date: Date;
  range: { from: Date; to: Date };
  /** Days with something, when known. */
  busy?: ReadonlySet<string>;
  onPick: (day: Date) => void;
}) {
  const [shown, setShown] = useState(() => new Date(date.getFullYear(), date.getMonth(), 1));
  const month = `${date.getFullYear()}-${date.getMonth()}`;
  useEffect(() => {
    const [year, index] = month.split("-").map(Number);
    setShown(new Date(year!, index!, 1));
  }, [month]);
  const first = startOfWeek(shown);
  const today = dateKey(new Date());
  const from = dateKey(startOfDay(range.from));
  const to = dateKey(range.to);
  const turn = (by: number) =>
    setShown((current) => new Date(current.getFullYear(), current.getMonth() + by, 1));
  return (
    <div data-ui="calendar-mini">
      <div className="flex items-center gap-1 pl-1.5">
        <span className="min-w-0 flex-1 truncate text-sm font-medium first-letter:uppercase">
          {shown.toLocaleDateString(intl(), { month: "long", year: "numeric" })}
        </span>
        {(
          [
            [-1, "Mes anterior", ChevronLeft],
            [1, "Mes siguiente", ChevronRight],
          ] as const
        ).map(([by, label, Icon]) => (
          <button
            key={by}
            type="button"
            aria-label={t(label)}
            onClick={() => turn(by)}
            className="grid size-7 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <Icon className="size-4" />
          </button>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7 text-center text-[0.65rem] text-faint">
        {Array.from({ length: 7 }, (_, index) => (
          <span key={index} aria-hidden="true" className="py-1 uppercase">
            {addDays(first, index).toLocaleDateString(intl(), { weekday: "narrow" })}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-0.5 text-xs">
        {Array.from({ length: 42 }, (_, index) => {
          const day = addDays(first, index);
          const key = dateKey(day);
          const inside = key >= from && key < to;
          return (
            <span
              key={key}
              className={`${inside ? "bg-elevated" : ""} ${key === from || day.getDay() === 1 ? "rounded-l-full" : ""} ${key === dateKey(addDays(range.to, -1)) || day.getDay() === 0 ? "rounded-r-full" : ""}`}
            >
              <button
                type="button"
                data-pick={key}
                aria-label={day.toLocaleDateString(intl(), { dateStyle: "long" })}
                aria-current={key === today ? "date" : undefined}
                onClick={() => onPick(day)}
                className={`relative mx-auto grid size-7 place-items-center rounded-full tabular-nums ${key === today ? "bg-accent font-semibold text-accent-fg" : key === dateKey(date) ? "outline outline-1 -outline-offset-1 outline-accent" : "hover:bg-inset"} ${day.getMonth() === shown.getMonth() || key === today ? "" : "text-faint"}`}
              >
                {day.getDate()}
                {busy?.has(key) && key !== today ? (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0.5 size-1 rounded-full bg-accent"
                  />
                ) : null}
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Día, Semana, Mes, Lista. The week is called by its days where there is room only for some. */
export function ModeSwitch({
  mode,
  short = false,
  onChange,
}: {
  mode: Mode;
  /** The week has three days. */
  short?: boolean;
  onChange: (mode: Mode) => void;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 rounded-lg bg-inset p-0.5 text-sm">
      {MODES.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={mode === item.id}
          onClick={() => onChange(item.id)}
          className={`h-8 rounded-md px-2.5 @3xl:px-3 ${mode === item.id ? "bg-surface font-medium text-fg shadow-sm" : "text-muted hover:text-fg"}`}
        >
          {short && item.id === "week" ? t("3 días") : t(item.label)}
        </button>
      ))}
    </div>
  );
}
