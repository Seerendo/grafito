import { dateOf, dayNumber, isDate, weekday } from "./time.ts";

/**
 * How an event repeats, kept as an iCalendar RRULE. Only what the calendar offers: every so many
 * days, weeks (on some days), months (the same day, or «the second Tuesday», «the last Friday»)
 * or years, for ever, until a day or a number of times. Repetitions are days; the hour is the
 * event's. A day the month does not have (31, or 29 February) is skipped, as iCalendar says.
 */

export type Rule = {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  /** Weekly: 0 Monday … 6 Sunday. */
  days: number[];
  /** Monthly on a weekday: which one of the month (1 to 4, or -1 the last); null: by date. */
  nth: number | null;
  /** The last day it may fall on, that day included. */
  until: string | null;
  count: number | null;
};

export const MAX_COUNT = 1000;
const CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const FREQS = ["daily", "weekly", "monthly", "yearly"] as const;

export function formatRule(rule: Rule, start: string): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === "weekly" && rule.days.length)
    parts.push(
      `BYDAY=${[...rule.days]
        .sort()
        .map((day) => CODES[day])
        .join(",")}`,
    );
  if (rule.freq === "monthly" && rule.nth !== null)
    parts.push(`BYDAY=${rule.nth}${CODES[weekday(dayNumber(start))]}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  else if (rule.until) parts.push(`UNTIL=${rule.until.replaceAll("-", "")}`);
  return parts.join(";");
}

/** The rule, or null when it asks for something the calendar does not do. */
export function parseRule(text: string): Rule | null {
  const rule: Rule = { freq: "daily", interval: 1, days: [], nth: null, until: null, count: null };
  let known = false;
  let days: string[] = [];
  for (const part of text.replace(/^RRULE:/i, "").split(";")) {
    if (!part) continue;
    const [key = "", value = ""] = part.toUpperCase().split("=");
    if (key === "FREQ") {
      const freq = FREQS.find((item) => item === value.toLowerCase());
      if (!freq) return null;
      rule.freq = freq;
      known = true;
    } else if (key === "INTERVAL") rule.interval = Number(value);
    else if (key === "COUNT") rule.count = Number(value);
    else if (key === "UNTIL") {
      rule.until = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
      if (!isDate(rule.until)) return null;
    } else if (key === "BYDAY") days = value.split(",");
    else if (key !== "WKST" || value !== "MO") return null;
  }
  if (!known || !Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > 999)
    return null;
  if (rule.count !== null && !(Number.isInteger(rule.count) && rule.count >= 1)) return null;
  if (rule.count !== null && rule.count > MAX_COUNT) return null;
  if (!days.length) return rule;
  if (rule.freq === "weekly") {
    rule.days = days.map((day) => CODES.indexOf(day));
    return rule.days.includes(-1) ? null : { ...rule, days: [...new Set(rule.days)].sort() };
  }
  const nth = /^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$/.exec(days[0]!);
  if (rule.freq !== "monthly" || days.length > 1 || !nth) return null;
  return { ...rule, nth: Number(nth[1]) };
}

/** Which one of its month a day is: the last counts as such only when there is no fifth. */
export function nthOf(start: string): number {
  return Math.min(4, Math.ceil(Number(start.slice(8)) / 7));
}

export function isLastOfMonth(start: string): boolean {
  return dateOf(dayNumber(start) + 7).slice(0, 7) !== start.slice(0, 7);
}

function daysIn(month: number): number {
  return new Date(Date.UTC(Math.floor(month / 12), (month % 12) + 1, 0)).getUTCDate();
}

function firstOf(month: number): number {
  return Date.UTC(Math.floor(month / 12), month % 12, 1) / 86_400_000;
}

/** The days of the repetition from step `from` on, in order, without its end. */
function* steps(rule: Rule, start: number, near: number): Generator<number> {
  if (rule.freq === "daily") {
    const skip = Math.max(0, Math.floor((near - start) / rule.interval));
    for (let day = start + skip * rule.interval; ; day += rule.interval) yield day;
  }
  if (rule.freq === "weekly") {
    const days = [...new Set([...rule.days, weekday(start)])].sort();
    const span = rule.interval * 7;
    const monday = start - weekday(start);
    const skip = Math.max(0, Math.floor((near - monday) / span));
    for (let week = monday + skip * span; ; week += span)
      for (const day of days) if (week + day >= start) yield week + day;
  }
  const date = new Date(start * 86_400_000);
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const every = rule.freq === "yearly" ? rule.interval * 12 : rule.interval;
  const target = new Date(near * 86_400_000);
  const ahead = target.getUTCFullYear() * 12 + target.getUTCMonth() - month;
  const skip = Math.max(0, Math.floor(ahead / every));
  const by = weekday(start);
  for (let at = month + skip * every; at < 12 * 2300; at += every) {
    const first = firstOf(at);
    const size = daysIn(at);
    if (rule.freq === "monthly" && rule.nth !== null) {
      const lead = (by - weekday(first) + 7) % 7;
      const day =
        rule.nth > 0 ? lead + (rule.nth - 1) * 7 : lead + Math.floor((size - 1 - lead) / 7) * 7;
      if (first + day >= start) yield first + day;
    } else if (date.getUTCDate() <= size) yield first + date.getUTCDate() - 1;
  }
}

/** The days an event falls on between `from` and `to` (both included). The first is always one. */
export function occurrences(rule: Rule, start: string, from: string, to: string): string[] {
  const first = dayNumber(start);
  const low = dayNumber(from);
  const high = Math.min(dayNumber(to), rule.until ? dayNumber(rule.until) : Infinity);
  const out: string[] = [];
  // A number of times is counted from the first; otherwise it starts near what is asked.
  let left = rule.count ?? Infinity;
  for (const day of steps(rule, first, rule.count ? first : low)) {
    if (day > high || left <= 0) break;
    left -= 1;
    if (day >= low) out.push(dateOf(day));
  }
  return out;
}

/** The last day it falls on; null: it has no end. */
export function lastOccurrence(rule: Rule, start: string): string | null {
  if (rule.count)
    return occurrences({ ...rule, until: null }, start, start, "2299-12-31").at(-1) ?? start;
  if (!rule.until) return null;
  // Back from its end, one stretch at a time, so a long series does not list every day.
  const first = dayNumber(start);
  const end = dayNumber(rule.until);
  for (let size = 400; ; size *= 4) {
    const from = Math.max(first, end - size);
    const found = occurrences(rule, start, dateOf(from), rule.until).at(-1);
    if (found) return found;
    if (from === first) return start;
  }
}
