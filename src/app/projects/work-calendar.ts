import { validHours, type Interval } from "../../domain/projects/calendar.ts";

/**
 * The working calendar as its screen writes it (docs/PROJECTS-SCHEDULING.md, section 2): hours as
 * the clock says them, and back to the minutes the server keeps.
 */

export const DAY_END = 1440;
/** As many intervals a day as the server takes. */
export const MOST_SPANS = 8;

export type Span = { from: string; to: string };
export type ExceptionDraft = {
  key: string;
  from: string;
  to: string;
  /** Null: not worked. */
  hours: Span[] | null;
  label: string;
};
export type CalendarDraft = {
  /** Monday to Sunday; null: the one above. */
  week: Span[][] | null;
  /** Null: the one above. */
  timeZone: string | null;
  exceptions: ExceptionDraft[];
  /** Of a person: how much of each day goes to other things, as it is written. */
  reserved: string;
};
type Saved = {
  week: readonly (readonly Interval[])[] | null;
  timeZone: string | null;
  exceptions: readonly {
    from: string;
    to: string;
    hours: readonly Interval[] | null;
    label: string;
  }[];
  reservedPercent?: number;
};
export type CalendarInput = {
  week: Interval[][] | null;
  timeZone: string | null;
  exceptions: { from: string; to: string; hours: Interval[] | null; label: string }[];
  reservedPercent: number;
};
/** What is wrong, as a text to translate and its values. */
export type Fault = { text: string; vars?: Record<string, string | number> };

const two = (n: number) => String(n).padStart(2, "0");

/** 480 is «08:00»; the end of the day, 1440, is written «00:00» as a time field cannot say 24:00. */
export const clockOf = (minutes: number) =>
  `${two(Math.floor((minutes % DAY_END) / 60))}:${two(minutes % 60)}`;

/** «08:00» is 480; as an end, «00:00» is midnight at the end of the day. Null: not a time. */
export function minutesOf(clock: string, end = false): number | null {
  const found = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(clock);
  if (!found) return null;
  const minutes = Number(found[1]) * 60 + Number(found[2]);
  if (Number(found[1]) > 23 || Number(found[2]) > 59) return null;
  return end && minutes === 0 ? DAY_END : minutes;
}

export const spansOf = (hours: readonly Interval[]): Span[] =>
  hours.map(([from, to]) => ({ from: clockOf(from), to: clockOf(to) }));

/** Minutes of a day as written, ignoring what is not a time yet. */
export function minutesOfDay(spans: readonly Span[]): number {
  return spans.reduce((sum, span) => {
    const from = minutesOf(span.from);
    const to = minutesOf(span.to, true);
    return from === null || to === null || to <= from ? sum : sum + to - from;
  }, 0);
}

/** «7 h 30 min», in the units of the screen. */
export const lengthOf = (minutes: number) => ({
  hours: Math.floor(minutes / 60),
  minutes: minutes % 60,
});

/** Monday to Friday, 08:00-12:00 and 13:00-17:00: a proposal, never a default of the engine. */
export const PROPOSED_WEEK: Interval[][] = [0, 1, 2, 3, 4, 5, 6].map((day) =>
  day < 5
    ? [
        [480, 720],
        [780, 1020],
      ]
    : [],
);

export const WORKDAYS = [0, 1, 2, 3, 4] as const;

/** One day's hours to Monday to Friday. */
export function copyToWorkdays(week: readonly Span[][], day: number): Span[][] {
  const source = week[day] ?? [];
  return week.map((spans, index) =>
    index !== day && (WORKDAYS as readonly number[]).includes(index)
      ? source.map((span) => ({ ...span }))
      : spans,
  );
}

let made = 0;
export const newKey = () => `x${(made += 1)}`;

export function draftOf(saved: Saved): CalendarDraft {
  return {
    week: saved.week?.map(spansOf) ?? null,
    timeZone: saved.timeZone,
    exceptions: saved.exceptions.map((item) => ({
      key: newKey(),
      from: item.from,
      to: item.to,
      hours: item.hours ? spansOf(item.hours) : null,
      label: item.label,
    })),
    reserved: String(saved.reservedPercent ?? 0),
  };
}

/** The same calendar, whatever the keys of its rows: to know whether something changed. */
export const sameDraft = (a: CalendarDraft, b: CalendarDraft) => {
  const plain = (draft: CalendarDraft) =>
    JSON.stringify({ ...draft, exceptions: draft.exceptions.map(({ key: _, ...rest }) => rest) });
  return plain(a) === plain(b);
};

/** Hours as minutes, in order; or what is wrong with them, checked as the server does. */
export function hoursOf(spans: readonly Span[]): Interval[] | Fault {
  const hours: [number, number][] = [];
  for (const span of spans) {
    const from = minutesOf(span.from);
    const to = minutesOf(span.to, true);
    if (from === null || to === null) return { text: "Falta alguna hora por escribir." };
    hours.push([from, to]);
  }
  if (hours.length > MOST_SPANS)
    return { text: "Como mucho {0} tramos al día.", vars: { 0: MOST_SPANS } };
  hours.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return validHours(hours)
    ? hours
    : { text: "Revisa las horas: cada tramo acaba después de empezar y no se pisan." };
}

const isFault = (value: unknown): value is Fault =>
  typeof value === "object" && value !== null && "text" in value;

const DAY_MS = 86_400_000;
const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day));

export type Checked =
  | { ok: true; input: CalendarInput }
  | {
      ok: false;
      fault: Fault;
      /** Where: a weekday (0 is Monday), an exception by its key, or the time zone. */
      at: { day: number } | { exception: string } | { zone: true } | { reserved: true };
    };

/** What is sent to the server, or the first thing it would refuse. */
export function check(draft: CalendarDraft, scope: string): Checked {
  const person = scope === "person";
  let week: Interval[][] | null = null;
  if (draft.week) {
    week = [];
    for (const [day, spans] of draft.week.entries()) {
      const hours = hoursOf(spans);
      if (isFault(hours)) return { ok: false, fault: hours, at: { day } };
      week.push(hours);
    }
    if (!week.some((day) => day.length))
      return {
        ok: false,
        fault: { text: "Tiene que haber al menos un día laborable." },
        at: { day: 0 },
      };
  }
  if (scope === "instance" && !week)
    return { ok: false, fault: { text: "La instalación necesita su semana." }, at: { day: 0 } };
  if (scope === "instance" && !draft.timeZone)
    return {
      ok: false,
      fault: { text: "La instalación necesita su zona horaria." },
      at: { zone: true },
    };
  const exceptions: CalendarInput["exceptions"] = [];
  for (const item of draft.exceptions) {
    const at = { exception: item.key };
    if (!isDay(item.from) || !isDay(item.to))
      return { ok: false, fault: { text: "Falta alguna fecha por escribir." }, at };
    if (item.to < item.from)
      return { ok: false, fault: { text: "Una fecha de fin es anterior a su inicio." }, at };
    if (Date.parse(item.to) - Date.parse(item.from) > 366 * DAY_MS)
      return { ok: false, fault: { text: "Un periodo dura como mucho un año." }, at };
    let hours: Interval[] | null = null;
    if (item.hours) {
      if (!item.hours.length)
        return { ok: false, fault: { text: "Di sus horas, o que no se trabaja." }, at };
      const read = hoursOf(item.hours);
      if (isFault(read)) return { ok: false, fault: read, at };
      hours = read;
    }
    const label = person ? "" : item.label.replace(/\s+/g, " ").trim().slice(0, 80);
    exceptions.push({ from: item.from, to: item.to, hours, label });
  }
  const reservedPercent = person ? Number(draft.reserved.trim() || "0") : 0;
  if (!Number.isInteger(reservedPercent) || reservedPercent < 0 || reservedPercent > 90)
    return {
      ok: false,
      fault: { text: "Lo reservado va de 0 a 90 %, sin decimales." },
      at: { reserved: true },
    };
  return { ok: true, input: { week, timeZone: draft.timeZone, exceptions, reservedPercent } };
}

/** The zones to choose from, with those already chosen even if this browser does not list them. */
export function zonesWith(known: readonly string[], ...chosen: (string | null)[]): string[] {
  const all = new Set(known);
  for (const zone of chosen) if (zone) all.add(zone);
  return [...all].sort();
}
