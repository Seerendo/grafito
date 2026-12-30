import type { Sql } from "../lib/db.ts";
import type { Locale } from "../domain/i18n.ts";
import { MINUTE_MS } from "../domain/calendar/time.ts";
import { calendarFor, CalendarError, listCalendars } from "./calendar.ts";
import {
  EVENT_COLUMNS,
  expand,
  nextAlert,
  readEvents,
  type CalendarEvent,
  type EventRow,
} from "./calendar-events.ts";
import { moduleOnFor } from "./switches.ts";

/**
 * Alerts of events and reminders. On screen they reach everyone who shows the calendar: an open
 * window asks now and then for those of the next minutes and tells them on time by itself. By
 * mail they go only to whoever wrote the event, sent by a background pass of one replica.
 */

/** Longest time ahead an alert can be, in minutes (four weeks). */
const LONGEST = 40_320;
const LATE_MS = 6 * 60 * MINUTE_MS;
const BATCH = 200;
/** A pass ends before the next one starts, a minute later. */
const PASS_MS = 45_000;

export type Alert = { at: number; event: CalendarEvent };

/** Alerts of the calendars the person shows, between two times close to each other. */
export async function alertsBetween(
  sql: Sql,
  userId: string,
  from: number,
  to: number,
): Promise<Alert[]> {
  const shown = (await listCalendars(sql, userId)).filter((item) => item.shown);
  const { events } = await readEvents(
    sql,
    shown.map((item) => item.id),
    from - 1441 * MINUTE_MS,
    to + LONGEST * MINUTE_MS,
    true,
  );
  return events
    .map((event) => ({ at: event.start - event.alertMinutes! * MINUTE_MS, event }))
    .filter((alert) => alert.at >= from && alert.at < to)
    .sort((a, b) => a.at - b.at)
    .slice(0, BATCH);
}

export type AlertMail = {
  to: string;
  name: string;
  locale: Locale;
  event: CalendarEvent;
  calendar: string;
};

/**
 * Send the alerts by mail that are due. Each one is moved to its next day before it is sent, so
 * it goes out once at most, whatever fails.
 */
export async function flushAlerts(
  sql: Sql,
  send: (mail: AlertMail) => Promise<void>,
  now = Date.now(),
): Promise<number> {
  let sent = 0;
  for (const end = Date.now() + PASS_MS; Date.now() < end;) {
    const due = await sql.query<EventRow & { email: string | null; locale: string | null }>(
      `select ${EVENT_COLUMNS}, p.contact_email as email, p.locale from calendar_event e
       left join "user" u on u.id = e.created_by
       left join app_profile p on p.user_id = e.created_by
       where e.next_alert_at <= $1 order by e.next_alert_at limit ${BATCH}`,
      [now],
    );
    if (!due.length) return sent;
    const jobs = due.map((row) => async () => {
      const at = Number(row.next_alert_at);
      const taken = await sql`
        update calendar_event set next_alert_at = ${nextAlert(row, now)}::bigint
        where id = ${row.id} and next_alert_at = ${at}::bigint returning id
      `;
      const email = row.email?.trim();
      if (!taken.length || !email || !row.created_by || now - at > LATE_MS) return;
      const start = at + row.alert_minutes! * MINUTE_MS;
      const event = expand(row, start, start + 1).find((one) => one.start === start);
      if (!event) return;
      try {
        if (!(await moduleOnFor(sql, "calendario", row.created_by))) return;
        // They may no longer see the calendar they wrote it in.
        const calendar = await calendarFor(sql, row.created_by, row.calendar_id, "read");
        const locale: Locale = row.locale === "en" ? "en" : "es";
        const name = row.created_by_name;
        await send({ to: email, name, locale, event, calendar: calendar.name });
        sent += 1;
      } catch (error) {
        if (!(error instanceof CalendarError))
          console.error("[calendar]", error instanceof Error ? error.message : error);
      }
    });
    // A few at a time: many people have their first meeting at nine.
    for (let at = 0; at < jobs.length; at += 8)
      await Promise.all(jobs.slice(at, at + 8).map((job) => job()));
    if (due.length < BATCH) return sent;
  }
  return sent;
}
