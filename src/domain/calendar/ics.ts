import ICAL from "ical.js";
import { formatRule, nthOf, parseRule } from "./rule.ts";
import { addDays, DAY_MS, dayNumber, instant, isDate, isTimeZone, local, weekday } from "./time.ts";

/**
 * Calendars as iCalendar files (.ics), to take them to another program and to bring them from
 * one. A repetition the calendar does not know how to repeat comes in as its days one by one.
 */

export type IcsEvent = {
  uid: string;
  kind: "event" | "reminder";
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  start: number;
  end: number;
  startDate: string;
  endDate: string;
  timeZone: string;
  rule: string | null;
  /** Days taken out of the series, separated by commas. */
  excluded: string;
  alertMinutes: number | null;
};

export const MAX_ICS_EVENTS = 5000;
const MAX_LOOSE = 200;

const pad = (value: number, size = 2) => String(value).padStart(size, "0");

function localStamp(ms: number, zone: string): string {
  const { date, minute } = local(ms, zone);
  return `${date.replaceAll("-", "")}T${pad(Math.floor(minute / 60))}${pad(minute % 60)}00`;
}

function utcStamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function offsetText(minutes: number): string {
  const size = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}${pad(size % 60)}`;
}

/** The changes of clock of a zone in some years, as the VTIMEZONE a repeating event needs. */
function zoneLines(zone: string, from: number, to: number): string[] {
  const offset = (ms: number) => {
    const seen = local(ms, zone);
    return Math.round((dayNumber(seen.date) * DAY_MS + seen.minute * 60_000 - ms) / 60_000);
  };
  const lines = ["BEGIN:VTIMEZONE", `TZID:${zone}`];
  const add = (at: number, before: number, after: number) => {
    const part = after > before ? "DAYLIGHT" : "STANDARD";
    const wall = new Date(at + before * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "");
    lines.push(
      `BEGIN:${part}`,
      `DTSTART:${wall}`,
      `TZOFFSETFROM:${offsetText(before)}`,
      `TZOFFSETTO:${offsetText(after)}`,
      `END:${part}`,
    );
  };
  let last = offset(from);
  add(from, last, last);
  for (let at = from; at < to; at += 7 * DAY_MS) {
    const next = offset(at + 7 * DAY_MS);
    if (next === last) continue;
    let low = at;
    let high = at + 7 * DAY_MS;
    while (high - low > 60_000) {
      const middle = Math.floor((low + high) / 120_000) * 60_000;
      if (offset(middle) === last) low = middle;
      else high = middle;
    }
    add(high, last, next);
    last = next;
  }
  lines.push("END:VTIMEZONE");
  return lines;
}

function escape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Lines longer than 75 bytes continue in the next one, never in the middle of a character. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  let size = 0;
  for (const char of line) {
    const bytes = new TextEncoder().encode(char).length;
    if (size + bytes > 73) {
      out.push(part);
      part = "";
      size = 0;
    }
    part += char;
    size += bytes;
  }
  out.push(part);
  return out.join("\r\n ");
}

export function toIcs(name: string, events: readonly IcsEvent[], now = Date.now()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Grafito//Calendario//ES",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escape(name)}`,
  ];
  const zones = new Map<string, number>();
  for (const event of events)
    if (event.rule && !event.allDay && event.timeZone !== "UTC")
      zones.set(event.timeZone, Math.min(zones.get(event.timeZone) ?? Infinity, event.start));
  for (const [zone, first] of zones)
    lines.push(...zoneLines(zone, first - 370 * DAY_MS, Math.max(now, first) + 5 * 366 * DAY_MS));
  for (const event of events) {
    // A series keeps its zone, so its hour holds when the clocks change; the rest go in UTC.
    const zoned = event.rule !== null && event.timeZone !== "UTC";
    const time = (field: string, ms: number) =>
      zoned
        ? `${field};TZID=${event.timeZone}:${localStamp(ms, event.timeZone)}`
        : `${field}:${utcStamp(ms)}`;
    const day = (field: string, date: string) => `${field};VALUE=DATE:${date.replaceAll("-", "")}`;
    lines.push("BEGIN:VEVENT", `UID:${event.uid}`, `DTSTAMP:${utcStamp(now)}`);
    if (event.allDay) lines.push(day("DTSTART", event.startDate), day("DTEND", event.endDate));
    else lines.push(time("DTSTART", event.start), time("DTEND", event.end));
    lines.push(`SUMMARY:${escape(event.title)}`);
    if (event.location) lines.push(`LOCATION:${escape(event.location)}`);
    if (event.description) lines.push(`DESCRIPTION:${escape(event.description)}`);
    if (event.kind === "reminder") lines.push("CATEGORIES:REMINDER");
    if (event.rule) {
      const rule = parseRule(event.rule)!;
      // The end of a timed series is an instant: the last minute of its last day.
      const until = rule.until && !event.allDay ? instant(rule.until, 1439, event.timeZone) : null;
      lines.push(
        `RRULE:${until === null ? event.rule : event.rule.replace(/UNTIL=\d+/, `UNTIL=${utcStamp(until)}`)}`,
      );
      const { minute } = local(event.start, event.timeZone);
      for (const date of event.excluded.split(",").filter(Boolean))
        lines.push(
          event.allDay
            ? day("EXDATE", date)
            : time("EXDATE", instant(date, minute, event.timeZone)),
        );
    }
    if (event.alertMinutes !== null)
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `DESCRIPTION:${escape(event.title)}`,
        `TRIGGER:${event.alertMinutes < 0 ? "" : "-"}PT${Math.abs(event.alertMinutes)}M`,
        "END:VALARM",
      );
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

const dateText = (time: ICAL.Time) => `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;

/** The rule in the calendar's own words, or null when it does not know how to repeat it. */
function ownRule(recur: ICAL.Recur, startDate: string, allDay: boolean, zone: string) {
  const parts = new Map(
    recur
      .toString()
      .split(";")
      .map((part) => part.split("=") as [string, string]),
  );
  const start = dayNumber(startDate);
  // What only says again what the first day already says.
  if (parts.get("INTERVAL") === "1" || !parts.has("INTERVAL") || parts.get("FREQ") !== "WEEKLY")
    parts.delete("WKST");
  if (parts.get("BYMONTHDAY") === String(Number(startDate.slice(8)))) parts.delete("BYMONTHDAY");
  if (
    parts.get("FREQ") === "YEARLY" &&
    parts.get("BYMONTH") === String(Number(startDate.slice(5, 7)))
  )
    parts.delete("BYMONTH");
  if (recur.until) {
    const until =
      allDay || recur.until.isDate
        ? dateText(recur.until)
        : local(recur.until.toJSDate().getTime(), zone).date;
    parts.set("UNTIL", until.replaceAll("-", ""));
  }
  const rule = parseRule([...parts].map(([key, value]) => `${key}=${value}`).join(";"));
  if (!rule) return null;
  const by = parts.get("BYDAY");
  if (rule.freq === "weekly" && rule.days.length && !rule.days.includes(weekday(start)))
    return null;
  if (rule.nth !== null) {
    const code = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"][weekday(start)]!;
    if (!by?.endsWith(code) || (rule.nth > 0 && nthOf(startDate) !== rule.nth)) return null;
    if (rule.nth > 0 && Number(startDate.slice(8)) > 28) return null;
  }
  return formatRule(rule, startDate);
}

/** The events of a file; `zone` is the person's, for hours that name none. */
export function parseIcs(
  text: string,
  zone: string,
): { name: string; events: IcsEvent[]; skipped: number } | null {
  let roots: ICAL.Component[];
  try {
    const parsed = ICAL.parse(text) as unknown[];
    roots = (Array.isArray(parsed[0]) ? parsed : [parsed]).map(
      (item) => new ICAL.Component(item as ConstructorParameters<typeof ICAL.Component>[0]),
    );
  } catch {
    return null;
  }
  roots = roots.filter((root) => root.name === "vcalendar");
  if (!roots.length) return null;
  const events: IcsEvent[] = [];
  let skipped = 0;
  for (const root of roots) {
    const zones = new Map<string, ICAL.Timezone>();
    for (const item of root.getAllSubcomponents("vtimezone")) {
      const found = new ICAL.Timezone(item);
      if (found.tzid) zones.set(found.tzid, found);
    }
    /** The instant of a time of the file, in its zone, and the zone to keep it in. */
    const at = (time: ICAL.Time, tzid: string) => {
      const minute = time.hour * 60 + time.minute;
      if (time.zone === ICAL.Timezone.utcTimezone) return time.toJSDate().getTime();
      if (isTimeZone(tzid)) return instant(dateText(time), minute, tzid);
      const known = zones.get(tzid);
      if (known) {
        const copy = time.clone();
        copy.zone = known;
        return copy.toUnixTime() * 1000;
      }
      return instant(dateText(time), minute, zone);
    };
    const components = root.getAllSubcomponents("vevent");
    const changed = new Map<string, ICAL.Component[]>();
    for (const item of components)
      if (item.hasProperty("recurrence-id")) {
        const uid = String(item.getFirstPropertyValue("uid") ?? "");
        changed.set(uid, [...(changed.get(uid) ?? []), item]);
      }
    for (const item of components) {
      if (events.length >= MAX_ICS_EVENTS) {
        skipped += 1;
        continue;
      }
      try {
        const event = new ICAL.Event(item);
        const first = event.startDate;
        const property = item.getFirstProperty("dtstart");
        const tzid = String(property?.getParameter("tzid") ?? "");
        if (!first || !isDate(dateText(first))) throw new Error("no date");
        const allDay = first.isDate;
        const last = event.endDate ?? first;
        const start = allDay ? instant(dateText(first), 0, zone) : at(first, tzid);
        const endZone = String(item.getFirstProperty("dtend")?.getParameter("tzid") ?? tzid);
        const end = allDay ? start : Math.max(start, at(last, endZone));
        const kept = isTimeZone(tzid) ? tzid : zone;
        const startDate = allDay ? dateText(first) : local(start, kept).date;
        const endDate = allDay
          ? dateText(last) > startDate
            ? dateText(last)
            : addDays(startDate, 1)
          : addDays(local(Math.max(start, end - 1), kept).date, 1);
        const alarm = item.getFirstSubcomponent("valarm")?.getFirstPropertyValue("trigger");
        const uid = String(event.uid ?? "");
        const one: IcsEvent = {
          uid,
          kind: /\bREMINDER\b/.test(String(item.getFirstPropertyValue("categories") ?? ""))
            ? "reminder"
            : "event",
          title: (event.summary ?? "").trim().slice(0, 500) || "(Sin asunto)",
          description: (event.description ?? "").slice(0, 20_000),
          location: (event.location ?? "").slice(0, 500),
          allDay,
          start,
          end,
          startDate,
          endDate,
          timeZone: kept,
          rule: null,
          excluded: "",
          alertMinutes: alarm instanceof ICAL.Duration ? Math.round(-alarm.toSeconds() / 60) : null,
        };
        const recur = item.getFirstPropertyValue("rrule");
        if (!(recur instanceof ICAL.Recur) || item.hasProperty("recurrence-id")) {
          events.push(one);
          continue;
        }
        const out = new Set<string>();
        for (const taken of item.getAllProperties("exdate"))
          for (const value of taken.getValues())
            if (value instanceof ICAL.Time)
              out.add(
                value.isDate
                  ? dateText(value)
                  : local(at(value, String(taken.getParameter("tzid") ?? tzid)), kept).date,
              );
        for (const other of changed.get(uid) ?? []) {
          const property = other.getFirstProperty("recurrence-id");
          const value = property?.getFirstValue();
          if (value instanceof ICAL.Time)
            out.add(
              value.isDate
                ? dateText(value)
                : local(at(value, String(property!.getParameter("tzid") ?? tzid)), kept).date,
            );
        }
        const rule = item.hasProperty("rdate") ? null : ownRule(recur, startDate, allDay, kept);
        if (rule) {
          events.push({ ...one, rule, excluded: [...out].filter(isDate).sort().join(",") });
          continue;
        }
        // Day by day, as many as make sense.
        const iterator = event.iterator();
        const length = dayNumber(endDate) - dayNumber(startDate);
        const minute = local(start, kept).minute;
        const lasts = end - start;
        const limit = dayNumber(startDate) + 3 * 366;
        for (let count = 0, next = iterator.next(); next; next = iterator.next(), count += 1) {
          const date = dateText(next);
          if (count >= MAX_LOOSE || dayNumber(date) > limit) break;
          if (out.has(date)) continue;
          const begins = allDay ? instant(date, 0, kept) : instant(date, minute, kept);
          events.push({
            ...one,
            uid: `${uid}-${date}`,
            start: begins,
            end: begins + lasts,
            startDate: date,
            endDate: addDays(date, length),
          });
        }
      } catch {
        skipped += 1;
      }
    }
  }
  const name = String(roots[0]!.getFirstPropertyValue("x-wr-calname") ?? "").slice(0, 120);
  return { name, events: events.slice(0, MAX_ICS_EVENTS), skipped };
}
