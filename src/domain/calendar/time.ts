/**
 * Dates of the calendar. A day is its date as written (YYYY-MM-DD) or its number since 1970, so
 * adding days never depends on a time zone; an instant is only made at the end, in the time
 * zone the event was written in, so a repeating event keeps its hour when the clocks change.
 */

export const DAY_MS = 86_400_000;
export const MINUTE_MS = 60_000;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function dayNumber(date: string): number {
  const [, year, month, day] = DATE.exec(date) ?? [];
  return Math.round(Date.UTC(Number(year), Number(month) - 1, Number(day)) / DAY_MS);
}

/** The same few days are asked for again and again when a month of events is laid out. */
const written = new Map<number, string>();

export function dateOf(day: number): string {
  let found = written.get(day);
  if (found === undefined) {
    found = new Date(day * DAY_MS).toISOString().slice(0, 10);
    if (written.size > 5000) written.clear();
    written.set(day, found);
  }
  return found;
}

export function addDays(date: string, days: number): string {
  return dateOf(dayNumber(date) + days);
}

/** A real date between 1900 and 2200 (not 2026-02-30). */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const day = dayNumber(value);
  return year >= 1900 && year <= 2200 && Number.isFinite(day) && dateOf(day) === value;
}

/** 0 Monday … 6 Sunday. */
export function weekday(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(zone: string): Intl.DateTimeFormat {
  let found = formats.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(zone, found);
  }
  return found;
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try {
    format(value);
    return true;
  } catch {
    return false;
  }
}

/** What the clock of `zone` says at an instant, as if it were UTC. */
function clock(ms: number, zone: string): number {
  if (zone === "UTC") return ms;
  const parts: Record<string, number> = {};
  for (const part of format(zone).formatToParts(ms))
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  return (
    Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) +
    (((ms % 1000) + 1000) % 1000)
  );
}

/** The day and the minute of the day an instant has in `zone`. */
export function local(ms: number, zone: string): { date: string; minute: number } {
  const seen = clock(ms, zone);
  const day = Math.floor(seen / DAY_MS);
  return { date: dateOf(day), minute: Math.floor((seen - day * DAY_MS) / MINUTE_MS) };
}

/**
 * The instant a day and minute are in `zone`. An hour the clocks skip moves forward with them;
 * one they repeat is the first.
 */
export function instant(date: string, minute: number, zone: string): number {
  const wanted = dayNumber(date) * DAY_MS + minute * MINUTE_MS;
  if (zone === "UTC") return wanted;
  const before = clock(wanted - DAY_MS, zone) - (wanted - DAY_MS);
  const after = clock(wanted + DAY_MS, zone) - (wanted + DAY_MS);
  // Tried with the offset before a change first: the first of a repeated hour, and past a gap.
  const first = wanted - before;
  if (before === after || clock(first, zone) === wanted) return first;
  const second = wanted - after;
  return clock(second, zone) === wanted ? second : first;
}
