import { dayNumber, weekday } from "../calendar/time.ts";
import type { Org } from "../orgs.ts";

/**
 * Working calendars (docs/PROJECTS-SCHEDULING.md, section 2): what the instance, an organization,
 * a project or a person says about which days are worked and for how long, joined into one and
 * laid out day by day so that the engine (schedule.ts) counts without walking.
 */

/** Minutes of the day: [480, 720] is from 08:00 to 12:00. */
export type Interval = readonly [from: number, to: number];

export type WorkCalendar = {
  scope: "instance" | "org" | "project" | "person";
  /** Of the organization, the project or the person; null: the instance. */
  ownerId: string | null;
  /** Monday to Sunday; null: whoever is above decides. */
  week: readonly (readonly Interval[])[] | null;
  /** Null: whoever is above decides. */
  timeZone: string | null;
  /** Both days included. Hours null: not worked. */
  exceptions: readonly { from: string; to: string; hours: readonly Interval[] | null }[];
};

export type CalendarLevel = {
  /** Monday to Sunday, minutes of each; null: this level does not say. */
  week: readonly number[] | null;
  exceptions: readonly { from: string; to: string; minutes: number }[];
};

/** Hours in order, that neither overlap nor cross midnight. */
export function validHours(hours: readonly Interval[]): boolean {
  let last = 0;
  return hours.every(([from, to]) => {
    const ok = Number.isInteger(from) && Number.isInteger(to) && from >= last && to > from;
    last = to;
    return ok && to <= 1440;
  });
}

const total = (hours: readonly Interval[] | null) =>
  (hours ?? []).reduce((sum, [from, to]) => sum + to - from, 0);

export function levelOf(calendar: WorkCalendar): CalendarLevel {
  return {
    week: calendar.week?.map(total) ?? null,
    exceptions: calendar.exceptions.map(({ from, to, hours }) => ({
      from,
      to,
      minutes: total(hours),
    })),
  };
}

/**
 * The calendars that count for a project or a person, from the nearest to the furthest: its own,
 * those of its organization and the ones above it, and the instance's.
 */
export function calendarsFor(
  calendars: readonly WorkCalendar[],
  owner: { scope: "project" | "person"; id: string; orgId: string | null },
  orgs: readonly Org[],
): WorkCalendar[] {
  const at = (scope: WorkCalendar["scope"], id: string | null) =>
    calendars.filter((item) => item.scope === scope && item.ownerId === id);
  const parents = new Map(orgs.map((org) => [org.id, org.parentId]));
  const out = at(owner.scope, owner.id);
  const seen = new Set<string>();
  for (let id = owner.orgId; id && !seen.has(id); id = parents.get(id) ?? null) {
    seen.add(id);
    out.push(...at("org", id));
  }
  return [...out, ...at("instance", null)];
}

/** The nearest time zone. It only says which day is today: dates of a plan have none. */
export function zoneOf(calendars: readonly WorkCalendar[]): string | null {
  return calendars.find((item) => item.timeZone)?.timeZone ?? null;
}

/** Minutes of work of each day from `base` (a day number of calendar/time.ts), with their sums. */
export type CompiledCalendar = {
  base: number;
  minutes: Uint16Array;
  /** Working days, and minutes, before each day; and the day number of each working day. */
  daysBefore: Int32Array;
  minutesBefore: Float64Array;
  nth: Int32Array;
};

function sums(base: number, minutes: Uint16Array): CompiledCalendar {
  const daysBefore = new Int32Array(minutes.length + 1);
  const minutesBefore = new Float64Array(minutes.length + 1);
  const nth: number[] = [];
  minutes.forEach((value, index) => {
    if (value) nth.push(base + index);
    daysBefore[index + 1] = nth.length;
    minutesBefore[index + 1] = minutesBefore[index] + value;
  });
  return { base, minutes, daysBefore, minutesBefore, nth: Int32Array.from(nth) };
}

/**
 * One calendar out of several levels, from the nearest to the furthest. The nearest exception
 * that covers a day decides, and only without one the nearest week: a project with its own week
 * still has its organization's holidays. Null: nobody says which days are worked.
 */
export function compileCalendar(
  levels: readonly CalendarLevel[],
  range: { from: string; to: string },
  options: {
    /** Only the days this other calendar works: a person's, within the project's. */
    within?: CompiledCalendar;
    /** How much of each day goes to the package, 1 to 100. */
    percent?: number;
  } = {},
): CompiledCalendar | null {
  const week = levels.find((level) => level.week)?.week;
  if (!week) return null;
  const base = dayNumber(range.from);
  const minutes = new Uint16Array(Math.max(0, dayNumber(range.to) - base + 1));
  for (let index = 0; index < minutes.length; index += 1)
    minutes[index] = week[weekday(base + index)] ?? 0;
  for (const level of [...levels].reverse()) {
    // Within a level the shortest range is the most precise: a half day inside a week away.
    const ranges = level.exceptions
      .map((item) => ({ from: dayNumber(item.from), to: dayNumber(item.to), value: item.minutes }))
      .sort((a, b) => b.to - b.from - (a.to - a.from) || b.value - a.value);
    for (const { from, to, value } of ranges)
      if (to >= base) minutes.fill(value, Math.max(0, from - base), to - base + 1);
  }
  const { within, percent = 100 } = options;
  for (let index = 0; index < minutes.length; index += 1) {
    if (within && !within.minutes[base + index - within.base]) minutes[index] = 0;
    // A working day stays one, however little of it is left.
    if (minutes[index] && percent < 100)
      minutes[index] = Math.max(1, Math.floor((minutes[index] * percent) / 100));
  }
  return sums(base, minutes);
}

/** How long something takes: working days, or minutes of whoever does it. */
export type Amount = { kind: "days"; days: number } | { kind: "effort"; minutes: number };

/*
 * Steps over a calendar, in day numbers. Past its end the answer is Infinity; before its start,
 * its first day, as only late dates look back.
 */

const within = (calendar: CompiledCalendar, day: number) =>
  Math.min(Math.max(day - calendar.base, 0), calendar.minutes.length);

const nthDay = (calendar: CompiledCalendar, index: number) =>
  index < 0 ? calendar.base : (calendar.nth[index] ?? Infinity);

/** Working days before this one. */
export function daysUntil(calendar: CompiledCalendar, day: number): number {
  return calendar.daysBefore[within(calendar, day)];
}

/** The first working day from this one on. */
export function nextDay(calendar: CompiledCalendar, day: number): number {
  return nthDay(calendar, daysUntil(calendar, day));
}

/** The last working day up to this one. */
export function previousDay(calendar: CompiledCalendar, day: number): number {
  return nthDay(calendar, daysUntil(calendar, day + 1) - 1);
}

/** The first of `sums` from `low` on that reaches `wanted`. */
function firstWith(sums: Float64Array, wanted: number, low: number): number {
  let high = sums.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sums[middle] >= wanted) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The last day of something that starts on `start`. */
export function finishOf(calendar: CompiledCalendar, start: number, amount: Amount): number {
  if (amount.kind === "days")
    return nthDay(calendar, daysUntil(calendar, start) + Math.max(1, amount.days) - 1);
  const { minutesBefore, base } = calendar;
  const from = within(calendar, start);
  const found = firstWith(minutesBefore, minutesBefore[from] + amount.minutes, from + 1);
  return found < minutesBefore.length ? base + found - 1 : Infinity;
}

/** The latest start that finishes by the end of `finish`. */
export function startOf(calendar: CompiledCalendar, finish: number, amount: Amount): number {
  if (amount.kind === "days")
    return nthDay(calendar, daysUntil(calendar, finish + 1) - Math.max(1, amount.days));
  const { minutesBefore, base } = calendar;
  const most = minutesBefore[within(calendar, finish + 1)] - amount.minutes;
  return most < 0 ? base : base + firstWith(minutesBefore, most + 1, 0) - 1;
}

/**
 * The first start whose finish reaches `finish`. It is not `startOf`: by effort, a start may
 * finish days before the next one does, and `finish` fall in between.
 */
export function startReaching(calendar: CompiledCalendar, finish: number, amount: Amount): number {
  const day = nextDay(calendar, finish);
  return day === Infinity ? day : nextDay(calendar, startOf(calendar, day - 1, amount) + 1);
}

/** So many working days after a boundary (the start of a day), or before it when negative. */
export function addLag(calendar: CompiledCalendar, boundary: number, lag: number): number {
  if (!lag) return boundary;
  const index = daysUntil(calendar, boundary) + lag;
  return lag > 0 ? nthDay(calendar, index - 1) + 1 : nthDay(calendar, index);
}

/** The exact inverse: the latest boundary from which `addLag` does not go past this one. */
export function takeLag(calendar: CompiledCalendar, boundary: number, lag: number): number {
  if (!lag) return boundary;
  const index = daysUntil(calendar, lag > 0 ? boundary : boundary + 1) - lag;
  return nthDay(calendar, lag > 0 ? index : index - 1);
}
