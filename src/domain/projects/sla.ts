import { DAY_MS, MINUTE_MS, dateOf, dayNumber, instant, local, weekday } from "../calendar/time.ts";
import { levelOf, type Interval, type WorkCalendar } from "./calendar.ts";

/**
 * Business time for the desk's clocks: the working minutes between two instants, and the instant
 * a number of them is reached, over the calendars the plan uses. The plan counts minutes of a day;
 * these are real minutes in the calendar's time zone, so the night the clocks change has an hour
 * more or less.
 */

/** About ten years. No clock runs that long, and a week that never works stops here. */
const HORIZON_MS = 3653 * DAY_MS;

type HoursOn = (day: number) => readonly Interval[];

/**
 * The hours of each day, by the precedence of compileCalendar: the nearest level with an exception
 * covering the day decides, within it the shortest range (then the one with fewest minutes, then
 * the later one); only without any, the nearest week. Null: no level says which days are worked.
 */
function hoursOf(calendars: readonly WorkCalendar[]): HoursOn | null {
  const week = calendars.find((item) => item.week)?.week;
  if (!week) return null;
  const levels = calendars.map((item) => {
    const { exceptions } = levelOf(item);
    return item.exceptions
      .map(({ from, to, hours }, index) => ({
        from: dayNumber(from),
        to: dayNumber(to),
        hours: hours ?? [],
        minutes: exceptions[index]!.minutes,
        index,
      }))
      .sort(
        (a, b) => a.to - a.from - (b.to - b.from) || a.minutes - b.minutes || b.index - a.index,
      );
  });
  return (day) => {
    for (const level of levels) {
      const found = level.find((item) => item.from <= day && day <= item.to);
      if (found) return found.hours;
    }
    return week[weekday(day)] ?? [];
  };
}

/**
 * The working hours between two instants, in order, as instants. An hour the clocks skip lasts
 * nothing, and one they repeat counts twice: an interval runs from the first time its start is
 * read to the time its end is.
 */
function* worked(hoursOn: HoursOn, zone: string, fromMs: number, toMs: number) {
  let day = dayNumber(local(fromMs, zone).date);
  for (let start = instant(dateOf(day), 0, zone); start < toMs; day += 1) {
    const date = dateOf(day);
    const end = instant(dateOf(day + 1), 0, zone);
    // Only a day the clocks change on needs each minute placed; any other is one offset.
    const plain = end - start === DAY_MS;
    const at = (minute: number) =>
      plain ? start + minute * MINUTE_MS : instant(date, minute, zone);
    for (const [from, to] of hoursOn(day)) {
      const span = [Math.max(at(from), fromMs), Math.min(at(to), toMs)] as const;
      if (span[1] > span[0]) yield span;
    }
    start = end;
  }
}

/** Working minutes, perhaps with a fraction, from one instant to another. Null: no calendar. */
export function workedBetween(
  calendars: readonly WorkCalendar[],
  zone: string,
  fromMs: number,
  toMs: number,
): number | null {
  const hoursOn = hoursOf(calendars);
  if (!hoursOn) return null;
  let total = 0;
  for (const [from, to] of worked(hoursOn, zone, fromMs, Math.min(toMs, fromMs + HORIZON_MS)))
    total += to - from;
  return total / MINUTE_MS;
}

/**
 * The first instant by which so many working minutes have passed since `fromMs`: the inverse of
 * workedBetween. Null: no calendar, or not within the horizon.
 */
export function dueAfter(
  calendars: readonly WorkCalendar[],
  zone: string,
  fromMs: number,
  minutes: number,
): number | null {
  const hoursOn = hoursOf(calendars);
  if (!hoursOn) return null;
  let left = Math.round(minutes * MINUTE_MS);
  if (left <= 0) return fromMs;
  for (const [from, to] of worked(hoursOn, zone, fromMs, fromMs + HORIZON_MS)) {
    if (to - from >= left) return from + left;
    left -= to - from;
  }
  return null;
}
