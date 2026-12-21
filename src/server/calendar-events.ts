import { randomUUID } from "node:crypto";
import type { Sql } from "../lib/db.ts";
import {
  formatRule,
  isLastOfMonth,
  lastOccurrence,
  nthOf,
  occurrences,
  parseRule,
  type Rule,
} from "../domain/calendar/rule.ts";
import {
  addDays,
  DAY_MS,
  dayNumber,
  instant,
  isDate,
  isTimeZone,
  local,
  MINUTE_MS,
  weekday,
} from "../domain/calendar/time.ts";
import type { IcsEvent } from "../domain/calendar/ics.ts";
import { CalendarError, calendarFor, flag, GONE } from "./calendar.ts";

/**
 * Events and reminders of the calendars (calendar.ts says whose they are). A repeating event is
 * one row with its rule; a day changed on its own is a row of its own that takes that day's
 * place. Each change says which version it was made on, so two people never undo each other's
 * without knowing, and goes in one statement.
 */

const MOVED = "El evento cambió mientras tanto; vuelve a abrirlo.";
const EVENT_GONE = "Ese evento ya no existe.";
export const MAX_EVENTS = 5000;

export type EventRow = {
  id: string;
  calendar_id: string;
  kind: "event" | "reminder";
  title: string;
  description: string;
  location: string;
  all_day: unknown;
  start_at: unknown;
  end_at: unknown;
  start_date: string;
  end_date: string;
  time_zone: string;
  rule: string | null;
  excluded: string;
  series_id: string | null;
  occurrence: string | null;
  done_at: unknown;
  alert_minutes: number | null;
  alert_mail: unknown;
  next_alert_at: unknown;
  created_by: string | null;
  created_by_name: string;
  updated_by_name: string;
  updated_at: unknown;
  version: number;
};

export type CalendarEvent = {
  /** The event, and the day it falls on when it repeats. */
  id: string;
  occurrence: string | null;
  calendarId: string;
  kind: "event" | "reminder";
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  start: number;
  end: number;
  /** Its days as written, the end not included. */
  startDate: string;
  endDate: string;
  timeZone: string;
  rule: string | null;
  /** One day of a series, changed on its own. */
  changed: boolean;
  done: boolean;
  alertMinutes: number | null;
  alertMail: boolean;
  author: string;
  editor: string;
  updatedAt: number;
  version: number;
};

export const EVENT_COLUMNS = `e.id, e.calendar_id, e.kind, e.title, e.description, e.location, e.all_day,
  e.start_at, e.end_at, e.start_date, e.end_date, e.time_zone, e.rule, e.excluded, e.series_id,
  e.occurrence, e.done_at, e.alert_minutes, e.alert_mail, e.next_alert_at, e.created_by,
  coalesce(nullif(trim(u.name), ''), e.created_by_name) as created_by_name, e.updated_by_name,
  e.updated_at, e.version`;

/** A day of an event that repeats (`date`), or the event itself. */
export function occurrenceOf(row: EventRow, date: string | null): CalendarEvent {
  const shift = date ? dayNumber(date) - dayNumber(row.start_date) : 0;
  let start = Number(row.start_at);
  let end = Number(row.end_at);
  if (shift) {
    const from = local(start, row.time_zone);
    const to = local(end, row.time_zone);
    start = instant(addDays(from.date, shift), from.minute, row.time_zone);
    end = Math.max(start, instant(addDays(to.date, shift), to.minute, row.time_zone));
  }
  return {
    id: row.id,
    occurrence: date,
    calendarId: row.calendar_id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    location: row.location,
    allDay: flag(row.all_day),
    start,
    end,
    startDate: shift ? addDays(row.start_date, shift) : row.start_date,
    endDate: shift ? addDays(row.end_date, shift) : row.end_date,
    timeZone: row.time_zone,
    rule: row.rule,
    changed: row.series_id !== null,
    done: row.done_at !== null,
    alertMinutes: row.alert_minutes,
    alertMail: flag(row.alert_mail),
    author: row.created_by_name,
    editor: row.updated_by_name,
    updatedAt: Number(row.updated_at),
    version: Number(row.version),
  };
}

/** The days of an event between two instants. An all-day one is of its date in any zone. */
export function expand(row: EventRow, from: number, to: number): CalendarEvent[] {
  const inside = (event: CalendarEvent) =>
    event.allDay
      ? dayNumber(event.startDate) * DAY_MS < to + DAY_MS / 2 &&
        dayNumber(event.endDate) * DAY_MS > from - DAY_MS / 2
      : event.start < to &&
        (event.end > from || (event.end === event.start && event.start >= from));
  const rule = row.rule ? parseRule(row.rule) : null;
  if (!rule) return [occurrenceOf(row, null)].filter(inside);
  const length = dayNumber(row.end_date) - dayNumber(row.start_date) + 1;
  const low = new Date(from - (length + 1) * DAY_MS).toISOString().slice(0, 10);
  const high = new Date(to + DAY_MS).toISOString().slice(0, 10);
  const out = new Set(row.excluded.split(","));
  return occurrences(rule, row.start_date, low, high)
    .filter((date) => !out.has(date))
    .map((date) => occurrenceOf(row, date))
    .filter(inside);
}

/** Events of some calendars between two instants, in order. The caller checked the calendars. */
export async function readEvents(
  sql: Sql,
  calendarIds: readonly string[],
  from: number,
  to: number,
  onlyAlerts = false,
): Promise<{ events: CalendarEvent[]; more: boolean }> {
  if (!calendarIds.length) return { events: [], more: false };
  const alerts = onlyAlerts ? "and e.alert_minutes is not null and e.done_at is null" : "";
  const rows = await sql.query<EventRow>(
    `select ${EVENT_COLUMNS} from (
       (select * from calendar_event e
        where e.calendar_id = any(string_to_array($1, E'\\n')) and not e.spans
          and e.start_at >= $2 and e.start_at < $3 and e.end_at >= $4 ${alerts}
        order by e.start_at limit ${MAX_EVENTS + 1})
       union all
       (select * from calendar_event e
        where e.calendar_id = any(string_to_array($1, E'\\n')) and e.spans
          and (e.last_at is null or e.last_at > $4) and e.start_at < $3 ${alerts}
        limit ${MAX_EVENTS + 1})
     ) e
     left join "user" u on u.id = e.created_by`,
    [calendarIds.join("\n"), from - 32 * DAY_MS, to + DAY_MS, from - DAY_MS],
  );
  const events = rows
    .flatMap((row) => expand(row, from, to))
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  return { events: events.slice(0, MAX_EVENTS), more: events.length > MAX_EVENTS };
}

export async function searchEvents(
  sql: Sql,
  calendarIds: readonly string[],
  query: string,
  limit = 50,
): Promise<CalendarEvent[]> {
  const term = query.trim();
  if (term.length < 2 || !calendarIds.length) return [];
  const now = Date.now();
  const rows = await sql.query<EventRow>(
    `select ${EVENT_COLUMNS} from calendar_event e left join "user" u on u.id = e.created_by
     where e.calendar_id = any(string_to_array($1, E'\\n'))
       and (e.title ilike $2 or e.description ilike $2 or e.location ilike $2)
     order by abs(e.start_at - $3) limit $4`,
    [calendarIds.join("\n"), `%${term.replace(/[\\%_]/g, "\\$&")}%`, now, limit],
  );
  return rows
    .map((row) =>
      row.rule
        ? // Of a series, the next day it falls on, or its first when it is over.
          (expand(row, now, now + 400 * DAY_MS)[0] ?? occurrenceOf(row, row.start_date))
        : occurrenceOf(row, null),
    )
    .sort((a, b) => a.start - b.start);
}

/** An event the person may see, or change. One they may not see does not exist for them. */
export async function eventFor(
  sql: Sql,
  userId: string,
  id: string,
  need: "read" | "edit",
): Promise<EventRow> {
  const rows = await sql.query<EventRow>(
    `select ${EVENT_COLUMNS} from calendar_event e left join "user" u on u.id = e.created_by
     where e.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new CalendarError(EVENT_GONE);
  try {
    await calendarFor(sql, userId, row.calendar_id, need);
  } catch (error) {
    if (error instanceof CalendarError && error.message === GONE)
      throw new CalendarError(EVENT_GONE);
    throw error;
  }
  return row;
}

function fallsOn(row: EventRow, date: string | null): date is string {
  if (!date || !isDate(date) || row.excluded.split(",").includes(date)) return false;
  const rule = row.rule ? parseRule(row.rule) : null;
  return rule !== null && occurrences(rule, row.start_date, date, date).length > 0;
}

export async function readEvent(
  sql: Sql,
  userId: string,
  id: string,
  occurrence: string | null,
): Promise<CalendarEvent> {
  const row = await eventFor(sql, userId, id, "read");
  if (!row.rule) return occurrenceOf(row, null);
  return occurrenceOf(row, fallsOn(row, occurrence) ? occurrence : row.start_date);
}

/**
 * The events that references kept elsewhere point to, without looking at who asks: the calendar
 * of each says whether they may see it. A day of a series that was changed is that changed day;
 * one it no longer falls on is missing.
 */
export async function referencedEvents(
  sql: Sql,
  refs: readonly { eventId: string; occurrence: string | null }[],
): Promise<(CalendarEvent | null)[]> {
  const ids = [...new Set(refs.map((ref) => ref.eventId))].join("\n");
  const rows = await sql.query<EventRow>(
    `select ${EVENT_COLUMNS} from calendar_event e left join "user" u on u.id = e.created_by
     where e.id = any(string_to_array($1, E'\\n')) or e.series_id = any(string_to_array($1, E'\\n'))`,
    [ids],
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const changed = new Map(
    rows.filter((row) => row.series_id).map((row) => [`${row.series_id} ${row.occurrence}`, row]),
  );
  return refs.map((ref) => {
    const row = byId.get(ref.eventId);
    if (!row) return null;
    if (!row.rule) return occurrenceOf(row, null);
    const day = ref.occurrence ?? row.start_date;
    const moved = changed.get(`${row.id} ${day}`);
    if (moved) return occurrenceOf(moved, null);
    return fallsOn(row, day) ? occurrenceOf(row, day) : null;
  });
}

export type EventInput = {
  calendarId: string;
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
  alertMinutes: number | null;
  alertMail: boolean;
};

/** Of a series: only that day, that one and those after, or all of them. */
export type Scope = "one" | "following" | "all";
export type Actor = { id: string; name: string };
export type Target = { id: string; occurrence: string | null; scope: Scope; version: number };

/** Columns of an event that come from what was asked, checked and with its ends worked out. */
type Facts = {
  calendar_id: string;
  kind: "event" | "reminder";
  title: string;
  description: string;
  location: string;
  all_day: boolean;
  start_at: number;
  end_at: number;
  start_date: string;
  end_date: string;
  time_zone: string;
  rule: string | null;
  excluded: string;
  last_at: number | null;
  spans: boolean;
  alert_minutes: number | null;
  alert_mail: boolean;
  next_alert_at: number | null;
};

const BAD_DATES = "Revisa las fechas del evento.";

function checkedRule(text: string, start: string): Rule {
  const rule = parseRule(text);
  if (!rule) throw new CalendarError("Esa repetición no se puede usar.");
  if (rule.until && rule.until < start)
    throw new CalendarError("La repetición termina antes de empezar.");
  // The day it starts on is always one of the days it falls on.
  if (rule.freq === "weekly")
    rule.days = [...new Set([...rule.days, weekday(dayNumber(start))])].sort();
  if (rule.nth !== null) {
    if (Number(start.slice(8)) > 28) rule.nth = -1;
    else if (rule.nth !== -1 || !isLastOfMonth(start)) rule.nth = nthOf(start);
  }
  return rule;
}

function facts(input: EventInput, excluded = ""): Facts {
  const title = input.title.trim().slice(0, 500);
  if (!title) throw new CalendarError("Escribe un asunto.");
  if (!isTimeZone(input.timeZone)) throw new CalendarError("Esa zona horaria no existe.");
  let { startDate, endDate, start, end } = input;
  if (input.allDay) {
    if (!isDate(startDate) || !isDate(endDate) || endDate <= startDate)
      throw new CalendarError(BAD_DATES);
    start = instant(startDate, 0, input.timeZone);
    end = instant(endDate, 0, input.timeZone);
  } else {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || Math.abs(start) > 7.2e12)
      throw new CalendarError(BAD_DATES);
    if (input.kind === "reminder") end = start;
    if (end < start) throw new CalendarError("El evento termina antes de empezar.");
    startDate = local(start, input.timeZone).date;
    if (!isDate(startDate)) throw new CalendarError(BAD_DATES);
  }
  if (end - start > 3 * 366 * DAY_MS)
    throw new CalendarError("Un evento dura como mucho tres años.");
  if (!input.allDay) endDate = addDays(local(Math.max(start, end - 1), input.timeZone).date, 1);
  const rule = input.rule ? checkedRule(input.rule, startDate) : null;
  const alert =
    input.alertMinutes === null || !Number.isFinite(input.alertMinutes)
      ? null
      : Math.max(-1440, Math.min(40_320, Math.round(input.alertMinutes)));
  const last = rule ? lastOccurrence(rule, startDate) : null;
  const made: Facts = {
    calendar_id: input.calendarId,
    kind: input.kind,
    title,
    description: input.description.slice(0, 20_000),
    location: input.location.trim().slice(0, 500),
    all_day: input.allDay,
    start_at: start,
    end_at: end,
    start_date: startDate,
    end_date: endDate,
    time_zone: input.timeZone,
    rule: rule ? formatRule(rule, startDate) : null,
    excluded,
    last_at: !rule
      ? end
      : last === null
        ? null
        : end + (dayNumber(last) - dayNumber(startDate) + 1) * DAY_MS,
    spans: rule !== null || end - start > 31 * DAY_MS,
    alert_minutes: alert,
    alert_mail: input.alertMail && alert !== null,
    next_alert_at: null,
  };
  // Only alerts by mail wait on the server; the rest are the open windows' own.
  if (made.alert_mail) made.next_alert_at = nextAlert(asRow(made), Date.now());
  return made;
}

/** The stored row those columns would make, to work out its days before it exists. */
function asRow(made: Facts): EventRow {
  return {
    ...made,
    id: "",
    series_id: null,
    occurrence: null,
    done_at: null,
    created_by: null,
    created_by_name: "",
    updated_by_name: "",
    updated_at: 0,
    version: 1,
  };
}

/** The first alert by mail of an event after `now`. */
export function nextAlert(row: EventRow, now: number): number | null {
  if (row.alert_minutes === null || !flag(row.alert_mail) || row.done_at !== null) return null;
  const lead = row.alert_minutes * MINUTE_MS;
  const from = now + lead;
  if (!row.rule) return Number(row.start_at) > from ? Number(row.start_at) - lead : null;
  // From now, or from its first day when that is yet to come; the rarest are looked for further.
  const base = Math.max(from, Number(row.start_at) - DAY_MS);
  for (const days of [40, 400, 3700, 37_000]) {
    const next = expand(row, base, base + days * DAY_MS).find((event) => event.start > from);
    if (next) return next.start - lead;
  }
  return null;
}

/** Types of the columns that are not text, for values that arrive through a select. */
const CASTS: Record<string, string> = {
  all_day: "boolean",
  spans: "boolean",
  alert_mail: "boolean",
  alert_minutes: "integer",
  start_at: "bigint",
  end_at: "bigint",
  last_at: "bigint",
  next_alert_at: "bigint",
  done_at: "bigint",
  created_at: "bigint",
  updated_at: "bigint",
};
const holders = (columns: string[], at: number) =>
  columns.map((name, index) => `$${at + index}::${CASTS[name] ?? "text"}`).join(", ");

function insertion(made: Facts, actor: Actor, more: Record<string, unknown> = {}) {
  const now = Date.now();
  const name = actor.name.slice(0, 200);
  const row: Record<string, unknown> = {
    id: randomUUID(),
    ...made,
    created_by: actor.id,
    created_by_name: name,
    updated_by_name: name,
    created_at: now,
    updated_at: now,
    ...more,
  };
  return { id: String(row.id), columns: Object.keys(row), values: Object.values(row) };
}

export async function createEvent(sql: Sql, actor: Actor, input: EventInput): Promise<string> {
  await calendarFor(sql, actor.id, input.calendarId, "edit");
  const [id] = await insertEvents(sql, actor, [{ input, excluded: "" }]);
  return id!;
}

/** Many at once (an .ics file), a few hundred per statement; those that cannot be, left out. */
export async function createEvents(
  sql: Sql,
  actor: Actor,
  inputs: { input: EventInput; excluded: string }[],
): Promise<{ added: number; skipped: number }> {
  for (const calendarId of new Set(inputs.map((one) => one.input.calendarId)))
    await calendarFor(sql, actor.id, calendarId, "edit");
  const good = inputs.filter(({ input, excluded }) => {
    try {
      return Boolean(facts(input, excluded));
    } catch {
      return false;
    }
  });
  await insertEvents(sql, actor, good);
  return { added: good.length, skipped: inputs.length - good.length };
}

/** Everything in a calendar, for a file. The caller checked it may be read. */
export async function exportEvents(sql: Sql, calendarId: string): Promise<IcsEvent[]> {
  const rows = await sql.query<EventRow>(
    `select ${EVENT_COLUMNS} from calendar_event e left join "user" u on u.id = e.created_by
     where e.calendar_id = $1 order by e.start_at limit 50000`,
    [calendarId],
  );
  return rows.map((row) => ({
    uid: `${row.id}@grafito`,
    ...inputOf(row),
    excluded: row.excluded,
  }));
}

async function insertEvents(
  sql: Sql,
  actor: Actor,
  inputs: { input: EventInput; excluded: string }[],
): Promise<string[]> {
  const ids: string[] = [];
  for (let at = 0; at < inputs.length; at += 200) {
    const values: unknown[] = [];
    let columns: string[] = [];
    const rows = inputs.slice(at, at + 200).map(({ input, excluded }) => {
      const row = insertion(facts(input, excluded), actor);
      ids.push(row.id);
      columns = row.columns;
      const text = `(${holders(columns, values.length + 1)})`;
      values.push(...row.values);
      return text;
    });
    await sql.query(
      `insert into calendar_event (${columns.join(", ")}) values ${rows.join(", ")}`,
      values,
    );
  }
  return ids;
}

function inputOf(row: EventRow): EventInput {
  return {
    calendarId: row.calendar_id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    location: row.location,
    allDay: flag(row.all_day),
    start: Number(row.start_at),
    end: Number(row.end_at),
    startDate: row.start_date,
    endDate: row.end_date,
    timeZone: row.time_zone,
    rule: row.rule,
    alertMinutes: row.alert_minutes,
    alertMail: flag(row.alert_mail),
  };
}

/** The series, over the day before `date`. */
function endedBefore(row: EventRow, date: string): Facts {
  const rule = parseRule(row.rule!)!;
  const until = addDays(date, -1);
  return facts(
    { ...inputOf(row), rule: formatRule({ ...rule, count: null, until }, row.start_date) },
    row.excluded,
  );
}

const without = (row: EventRow, date: string) =>
  [...row.excluded.split(",").filter(Boolean), date].sort().join(",");

/** Change an event, one day of a series, or the rest of it. */
export async function updateEvent(
  sql: Sql,
  actor: Actor,
  target: Target,
  asked: EventInput,
  done?: boolean,
): Promise<string> {
  const row = await eventFor(sql, actor.id, target.id, "edit");
  if (asked.calendarId !== row.calendar_id)
    await calendarFor(sql, actor.id, asked.calendarId, "edit");
  if (Number(row.version) !== target.version) throw new CalendarError(MOVED);
  const date = row.rule ? target.occurrence : null;
  if (row.rule && !fallsOn(row, date)) throw new CalendarError(EVENT_GONE);
  // A day already changed on its own does not repeat.
  const input = row.series_id ? { ...asked, rule: null } : asked;
  if (date && target.scope === "one") return changeOne(sql, actor, row, date, input, done);
  if (date && target.scope === "following" && date !== row.start_date)
    return changeFollowing(sql, actor, row, date, input);
  return changeAll(sql, actor, row, date, input, done);
}

async function changeOne(
  sql: Sql,
  actor: Actor,
  row: EventRow,
  date: string,
  input: EventInput,
  done?: boolean,
): Promise<string> {
  const now = Date.now();
  const excluded = without(row, date);
  const next = insertion(facts({ ...input, rule: null }), actor, {
    series_id: row.id,
    occurrence: date,
    done_at: done ? now : null,
    ...(done ? { next_alert_at: null } : {}),
    created_by: row.created_by,
    created_by_name: row.created_by_name,
  });
  const rows = await sql.query(
    `with series as (
       update calendar_event set excluded = $1, next_alert_at = $2::bigint, version = version + 1
       where id = $3 and version = $4 returning id
     )
     insert into calendar_event (${next.columns.join(", ")})
     select ${holders(next.columns, 5)} from series returning id`,
    [excluded, nextAlert({ ...row, excluded }, now), row.id, row.version, ...next.values],
  );
  if (!rows.length) throw new CalendarError(MOVED);
  return next.id;
}

async function changeFollowing(
  sql: Sql,
  actor: Actor,
  row: EventRow,
  date: string,
  input: EventInput,
): Promise<string> {
  const before = endedBefore(row, date);
  const old = parseRule(row.rule!)!;
  const asked = input.rule ? parseRule(input.rule) : null;
  let rule = input.rule;
  // «Ten times», cut in the middle: the rest has those that were left.
  if (asked?.count && old.count === asked.count) {
    const gone = occurrences(old, row.start_date, row.start_date, addDays(date, -1)).length;
    rule = formatRule({ ...asked, count: Math.max(1, old.count - gone) }, date);
  }
  const next = insertion(facts({ ...input, rule }), actor, {
    created_by: row.created_by,
    created_by_name: row.created_by_name,
  });
  const rows = await sql.query(
    `with series as (
       update calendar_event set rule = $1, last_at = $2::bigint, next_alert_at = $3::bigint,
         version = version + 1, updated_at = $4::bigint
       where id = $5 and version = $6 returning id
     ),
     gone as (
       delete from calendar_event e using series s where e.series_id = s.id and e.occurrence >= $7
     )
     insert into calendar_event (${next.columns.join(", ")})
     select ${holders(next.columns, 8)} from series returning id`,
    [
      before.rule,
      before.last_at,
      before.next_alert_at,
      Date.now(),
      row.id,
      row.version,
      date,
      ...next.values,
    ],
  );
  if (!rows.length) throw new CalendarError(MOVED);
  return next.id;
}

async function changeAll(
  sql: Sql,
  actor: Actor,
  row: EventRow,
  date: string | null,
  input: EventInput,
  done?: boolean,
): Promise<string> {
  let whole = input;
  let keep = true;
  if (date) {
    // Made on one day of the series: the same change, on its first day.
    const moved = facts({ ...input, rule: null });
    const shift = dayNumber(moved.start_date) - dayNumber(date);
    const back = dayNumber(row.start_date) - dayNumber(date);
    const from = local(moved.start_at, input.timeZone);
    const to = local(moved.end_at, input.timeZone);
    whole = {
      ...input,
      start: instant(addDays(from.date, back), from.minute, input.timeZone),
      end: instant(addDays(to.date, back), to.minute, input.timeZone),
      startDate: addDays(moved.start_date, back),
      endDate: addDays(moved.end_date, back),
    };
    // Moved to another day of the week, the series goes to that day instead of adding it.
    const rule = whole.rule ? parseRule(whole.rule) : null;
    if (shift && rule?.freq === "weekly" && whole.rule === row.rule)
      whole.rule = formatRule(
        { ...rule, days: rule.days.map((day) => (((day + shift) % 7) + 7) % 7) },
        whole.startDate,
      );
    // On other days, those changed or taken out on their own no longer mean anything.
    keep = shift === 0 && facts(whole).rule === row.rule;
  }
  const next = facts(whole, keep ? row.excluded : "");
  const now = Date.now();
  const isDone = done ?? row.done_at !== null;
  const rows = await sql`
    with changed as (
      update calendar_event set calendar_id = ${next.calendar_id}, kind = ${next.kind},
        title = ${next.title}, description = ${next.description}, location = ${next.location},
        all_day = ${next.all_day}, start_at = ${next.start_at}, end_at = ${next.end_at},
        start_date = ${next.start_date}, end_date = ${next.end_date}, time_zone = ${next.time_zone},
        rule = ${next.rule}, excluded = ${next.excluded}, last_at = ${next.last_at},
        spans = ${next.spans}, alert_minutes = ${next.alert_minutes},
        alert_mail = ${next.alert_mail}, next_alert_at = ${isDone ? null : next.next_alert_at},
        done_at = ${isDone ? Number(row.done_at) || now : null},
        updated_by_name = ${actor.name.slice(0, 200)}, updated_at = ${now}, version = version + 1
      where id = ${row.id} and version = ${row.version}
      returning id
    ),
    gone as (
      delete from calendar_event e using changed c where e.series_id = c.id and not ${keep}::boolean
    ),
    moved as (
      update calendar_event e set calendar_id = ${next.calendar_id} from changed c
      where e.series_id = c.id and ${keep}::boolean and e.calendar_id <> ${next.calendar_id}
    )
    select id from changed
  `;
  if (!rows.length) throw new CalendarError(MOVED);
  return row.id;
}

/** A reminder done, or not; of one that repeats, that day's. */
export async function markDone(
  sql: Sql,
  actor: Actor,
  target: Omit<Target, "scope">,
  done: boolean,
): Promise<string> {
  const row = await eventFor(sql, actor.id, target.id, "edit");
  if (row.kind !== "reminder")
    throw new CalendarError("Solo los recordatorios se marcan como hechos.");
  const date = row.rule ? target.occurrence : null;
  if (row.rule && !fallsOn(row, date)) throw new CalendarError(EVENT_GONE);
  const seen = occurrenceOf(row, date);
  return updateEvent(
    sql,
    actor,
    { ...target, scope: "one" },
    {
      ...inputOf(row),
      start: seen.start,
      end: seen.end,
      startDate: seen.startDate,
      endDate: seen.endDate,
    },
    done,
  );
}

/** Delete an event, one day of a series or the rest of it; what it was, for the record. */
export async function deleteEvent(
  sql: Sql,
  actor: Actor,
  target: Target,
): Promise<{ calendarId: string; title: string }> {
  const row = await eventFor(sql, actor.id, target.id, "edit");
  if (Number(row.version) !== target.version) throw new CalendarError(MOVED);
  const date = row.rule ? target.occurrence : null;
  const part = date !== null && target.scope !== "all";
  if (part && !fallsOn(row, date)) throw new CalendarError(EVENT_GONE);
  const now = Date.now();
  let rows: unknown[];
  if (part && target.scope === "one") {
    const excluded = without(row, date);
    rows = await sql`
      update calendar_event set excluded = ${excluded}, version = version + 1, updated_at = ${now},
        next_alert_at = ${nextAlert({ ...row, excluded }, now)}
      where id = ${row.id} and version = ${row.version} returning id
    `;
  } else if (part && date !== row.start_date) {
    const before = endedBefore(row, date);
    rows = await sql`
      with series as (
        update calendar_event set rule = ${before.rule}, last_at = ${before.last_at},
          next_alert_at = ${before.next_alert_at}, version = version + 1, updated_at = ${now}
        where id = ${row.id} and version = ${row.version} returning id
      ),
      gone as (
        delete from calendar_event e using series s
        where e.series_id = s.id and e.occurrence >= ${date}
      )
      select id from series
    `;
  } else
    rows = await sql`delete from calendar_event
      where id = ${row.id} and version = ${row.version} returning id`;
  if (!rows.length) throw new CalendarError(MOVED);
  return { calendarId: row.calendar_id, title: row.title };
}
