import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { t } from "@/app/i18n";
import {
  momentIn,
  weekday,
  type Appointment,
  type CatalogItem,
  type Slot,
} from "@/domain/clinic-agenda";
import { APPOINTMENT_NAMES } from "@/domain/clinic-agenda";
import { APPOINTMENT_LOOKS, nameOf } from "./text";
import { ZONE } from "./use-catalog";
import { dayAt, hourOf, minuteAt, spanOf } from "./when";

export type AgendaColumn = {
  key: string;
  title: string;
  day: string;
  /** Whose it is; without it, everybody's. */
  professional?: CatalogItem;
};

/** Of each minute, in rem: half an hour fits two lines. */
const REM = 0.1;
const LEAST = 1.5;
type Placed = { one: Appointment; from: number; to: number; lane: number; lanes: number };

/** Those that are at the same time go side by side. */
function placed(list: readonly Appointment[]): Placed[] {
  const done: Placed[] = [];
  let group: Placed[] = [];
  let end = -1;
  const shut = () => {
    const lanes = Math.max(0, ...group.map((one) => one.lane)) + 1;
    for (const one of group) one.lanes = lanes;
    done.push(...group);
    group = [];
  };
  for (const one of [...list].sort((a, b) => a.start - b.start)) {
    const from = minuteAt(one.start);
    const to = from + Math.max(one.minutes, LEAST / REM);
    if (from >= end) shut();
    let lane = 0;
    while (group.some((other) => other.lane === lane && other.to > from)) lane++;
    group.push({ one, from, to, lane, lanes: 1 });
    end = Math.max(end, to);
  }
  shut();
  return done;
}

/** When somebody works a day, in minutes of the day here. */
const working = (professional: CatalogItem | undefined, day: string) =>
  (professional?.details.hours ?? [])
    .filter((one) => one.day === weekday(day))
    .map((one) => {
      const start = momentIn(day, one.from, professional!.details.zone ?? "UTC");
      const from = dayAt(start) < day ? 0 : dayAt(start) > day ? 1440 : minuteAt(start);
      return { from, to: Math.min(1440, from + one.to - one.from) };
    });

/** The agenda by its hours: a click chooses one, a double click opens it or gives a free time. */
export function AgendaGrid({
  columns,
  appointments,
  chosen,
  onChoose,
  onOpen,
  onNew,
}: {
  columns: readonly AgendaColumn[];
  appointments: readonly Appointment[];
  chosen: string;
  onChoose: (id: string) => void;
  onOpen: (id: string) => void;
  onNew: (slot: Slot) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const inColumn = columns.map((column) => ({
    ...column,
    hours: working(column.professional, column.day),
    placed: placed(
      appointments.filter(
        (one) =>
          dayAt(one.start) === column.day &&
          (!column.professional || one.professionalId === column.professional.id),
      ),
    ),
  }));
  const spans = inColumn.flatMap((one) => [...one.hours, ...one.placed]);
  const from = Math.floor(Math.min(8 * 60, ...spans.map((one) => one.from)) / 60);
  const to = Math.min(24, Math.ceil(Math.max(18 * 60, ...spans.map((one) => one.to)) / 60));
  const hours = Array.from({ length: to - from }, (_, count) => from + count);
  const at = (minute: number) => `${(minute - from * 60) * REM}rem`;
  const keys = (event: KeyboardEvent<HTMLElement>, id: string) => {
    if (event.key === "Enter") onOpen(id);
    else if (event.key === " ") onChoose(id);
    else if (event.key === "Escape" && chosen) onChoose("");
    else if (event.key.startsWith("Arrow")) {
      const all = [...box.current!.querySelectorAll<HTMLElement>("[data-appointment]")];
      const by = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
      all[all.indexOf(event.currentTarget) + by]?.focus();
    } else return;
    event.preventDefault();
  };
  const press = (event: MouseEvent<HTMLElement>, column: AgendaColumn) => {
    if ((event.target as HTMLElement).closest("[data-appointment]")) return;
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const minute = from * 60 + ((event.clientY - top) / height) * (to - from) * 60;
    onNew({
      start: momentIn(column.day, Math.floor(minute / 5) * 5, ZONE),
      professionalId: column.professional?.id ?? "",
    });
  };
  const today = dayAt(now);
  return (
    <div ref={box} data-ui="clinic-agenda" className="h-full overflow-auto">
      <div className="flex min-w-max">
        <div className="sticky left-0 z-20 w-14 shrink-0 border-r border-line bg-surface">
          <div className="sticky top-0 z-10 h-11 border-b border-line bg-surface" />
          <div className="relative" style={{ height: `${hours.length * 60 * REM}rem` }}>
            {hours.map((hour) => (
              <span
                key={hour}
                style={{ top: at(hour * 60) }}
                className="absolute right-2 text-xs text-muted tabular-nums"
              >
                {`${String(hour).padStart(2, "0")}:00`}
              </span>
            ))}
          </div>
        </div>
        {inColumn.map(({ hours: works, placed: mine, ...column }) => (
          <section
            key={column.key}
            aria-label={column.title}
            className="min-w-40 flex-1 border-r border-line"
          >
            <h3
              title={column.title}
              className={`sticky top-0 z-10 flex h-11 items-center justify-center border-b border-line bg-surface px-2 text-sm ${column.day === today ? "font-medium text-accent" : ""}`}
            >
              <span className="max-w-60 truncate">{column.title}</span>
            </h3>
            <div
              onClick={(event) => {
                if (event.target === event.currentTarget) onChoose("");
              }}
              onDoubleClick={(event) => press(event, column)}
              className={`relative ${column.professional ? "bg-inset" : "bg-bg"}`}
              style={{ height: `${hours.length * 60 * REM}rem` }}
            >
              {works.map((one) => (
                <div
                  key={one.from}
                  style={{ top: at(one.from), height: `${(one.to - one.from) * REM}rem` }}
                  className="pointer-events-none absolute inset-x-0 bg-bg"
                />
              ))}
              {hours.map((hour) => (
                <div
                  key={hour}
                  style={{ top: at(hour * 60) }}
                  className="pointer-events-none absolute inset-x-0 border-t border-line"
                />
              ))}
              {column.day === today && minuteAt(now) >= from * 60 && minuteAt(now) < to * 60 ? (
                <div
                  style={{ top: at(minuteAt(now)) }}
                  className="pointer-events-none absolute inset-x-0 z-[1] border-t-2 border-danger"
                />
              ) : null}
              {mine.map(({ one, from: start, to: end, lane, lanes }) => (
                <div
                  key={one.id}
                  role="button"
                  tabIndex={0}
                  data-appointment={one.id}
                  aria-pressed={one.id === chosen}
                  aria-label={[
                    spanOf(one),
                    nameOf(one.patient),
                    one.professional,
                    one.service,
                    t(APPOINTMENT_NAMES[one.status]),
                  ].join(", ")}
                  title={`${spanOf(one)} · ${nameOf(one.patient)} · ${one.professional} · ${one.service}`}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(":focus-visible")) onChoose(one.id);
                  }}
                  onClick={() => onChoose(one.id)}
                  onDoubleClick={() => onOpen(one.id)}
                  onKeyDown={(event) => keys(event, one.id)}
                  style={{
                    top: at(start),
                    height: `calc(${(end - start) * REM}rem - 2px)`,
                    left: `calc(${(lane / lanes) * 100}% + 2px)`,
                    width: `calc(${100 / lanes}% - 4px)`,
                  }}
                  className={`absolute cursor-default overflow-hidden rounded-md border px-2 py-0.5 text-xs outline-none ${APPOINTMENT_LOOKS[one.status]} ${one.id === chosen ? "z-[2] ring-2 ring-accent" : ""} focus-visible:ring-2 focus-visible:ring-accent`}
                >
                  <span className="block truncate font-medium">
                    <span className="tabular-nums">{hourOf(one.start)}</span> {nameOf(one.patient)}
                  </span>
                  <span className="block truncate opacity-80">
                    {column.professional ? one.service : `${one.professional} · ${one.service}`}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
