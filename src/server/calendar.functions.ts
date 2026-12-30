import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { parseIcs, toIcs } from "@/domain/calendar/ics";
import { DAY_MS, MINUTE_MS } from "@/domain/calendar/time";
import { readOutsideId } from "@/domain/federation/calendars";
import { requireLease } from "@/server/lease";
import { recordAudit } from "@/server/audit";
import {
  CalendarError,
  calendarFor,
  calendarShares,
  createCalendar,
  deleteCalendar,
  leaveCalendar,
  listCalendars,
  preferences,
  renameCalendar,
  searchSubjects,
  setCalendarShare,
  setPreference,
  type CalendarView,
} from "@/server/calendar";
import { alertsBetween } from "@/server/calendar-alerts";
import {
  createEvent,
  createEvents,
  deleteEvent,
  exportEvents,
  markDone,
  readEvent,
  readEvents,
  searchEvents,
  updateEvent,
} from "@/server/calendar-events";
import { extensionActive } from "@/server/extensions";
import {
  invite,
  invitePlaces,
  shownInvitations,
  withdrawInvitation,
} from "@/server/federation/invitations";
import { listensTo } from "@/server/federation/listening";
import { maySharePast, outsideRefusal } from "@/server/share-access";
import { NO_OUTSIDE } from "@/server/share";
import { ringPeople } from "@/server/notify";
import * as mail from "@/server/mail/calendar";
import { scheduledBetween, takeFailures } from "@/server/mail/scheduled";
import { allows, readUserProfile, type UserProfile } from "@/server/profile";

/**
 * Server functions of the calendar. Using it needs calendar.use; each call looks up again what
 * the person may do in the calendar it names. The calendars of the mail accounts are shown here
 * only when the person turns them on, and are read apart: their server may be slow or down.
 */

const id = z.string().min(1).max(80);
const NO_ACCESS = "No tienes permiso para usar el calendario.";
/** The mail waiting to go out, shown as one more calendar. */
const SCHEDULED = "scheduled";

type Context = { sql: Sql; profile: UserProfile; actor: { id: string; name: string } };

async function open(userId: string): Promise<Context> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  if (!allows(profile, "calendar.use")) throw new CalendarError(NO_ACCESS);
  const name = profile.displayName || profile.loginName || "Alguien";
  return { sql, profile, actor: { id: userId, name } };
}

function failure(error: unknown): { ok: false; error: string } {
  if (error instanceof CalendarError) return { ok: false, error: error.message };
  console.error("[calendar]", error);
  return { ok: false, error: "No se pudo completar." };
}

const mailReady = async (sql: Sql, profile: UserProfile) =>
  allows(profile, "mailbox.use") && (await extensionActive(sql, "correo"));

/** What is done in an organization's calendar is written down; in one's own, it is not. */
async function note(
  { sql, profile, actor }: Context,
  calendar: CalendarView,
  detail: string,
): Promise<void> {
  if (calendar.kind !== "org") return;
  await recordAudit(sql, {
    actorId: actor.id,
    actorName: profile.loginName,
    action: "calendar",
    outcome: "ok",
    area: "Calendario",
    target: calendar.id,
    detail: `${detail} (${calendar.name})`,
  });
}

export type ShownCalendar = Omit<CalendarView, "kind"> & {
  kind: CalendarView["kind"] | "mail" | "scheduled";
};

/** Every calendar the person has, their mail accounts' too. */
async function everyCalendar({ sql, profile, actor }: Context): Promise<ShownCalendar[]> {
  const calendars: ShownCalendar[] = await listCalendars(sql, actor.id);
  if (!(await mailReady(sql, profile))) return calendars;
  const chosen = await preferences(sql, actor.id);
  for (const item of await mail.listCalendars(sql, actor.id))
    calendars.push({
      id: item.id,
      kind: "mail",
      name: item.name,
      ownerName: item.accountEmail,
      color: chosen.get(item.id)?.color || item.color,
      shown: chosen.get(item.id)?.shown ?? false,
      level: item.writable ? "edit" : "read",
    });
  calendars.push({
    id: SCHEDULED,
    kind: "scheduled",
    name: "Correos programados",
    ownerName: "",
    color: chosen.get(SCHEDULED)?.color ?? "",
    shown: chosen.get(SCHEDULED)?.shown ?? true,
    level: "read",
  });
  return calendars;
}

/** Mail accounts whose server was never asked for its calendars. */
const unreadAccounts = (sql: Sql, userId: string) => sql<{ id: string }>`
  select a.id from mail_account a
  where a.user_id = ${userId} and a.provider = 'imap' and a.secret <> ''
    and not exists (select 1 from mail_calendar c where c.account_id = a.id)
`;

export const calendarState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const at = await open(context.userId);
      const calendars = await everyCalendar(at);
      const unread =
        calendars.some((item) => item.kind === "scheduled") &&
        (await unreadAccounts(at.sql, context.userId)).length > 0;
      return { ok: true as const, calendars, unread };
    } catch (error) {
      return failure(error);
    }
  });

/** Look for the calendars of those accounts on their servers, apart: they may be slow. */
export const calendarFindMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const at = await open(context.userId);
      if (await mailReady(at.sql, at.profile))
        await Promise.all(
          (await unreadAccounts(at.sql, context.userId)).map((account) =>
            // Many mail servers have no calendars: nothing to say.
            mail.discoverCalendars(at.sql, context.userId, account.id).catch(() => undefined),
          ),
        );
      return { ok: true as const, calendars: await everyCalendar(at) };
    } catch (error) {
      return failure(error);
    }
  });

/** Up to a year, which the list shows whole. */
const range = z
  .object({ from: z.number().int(), to: z.number().int() })
  .refine((value) => value.to > value.from && value.to - value.from <= 367 * DAY_MS);

export const calendarEvents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => range.parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, profile } = await open(context.userId);
      const shown = (await listCalendars(sql, context.userId)).filter((item) => item.shown);
      const [own, scheduled] = await Promise.all([
        readEvents(
          sql,
          shown.map((item) => item.id),
          data.from,
          data.to,
        ),
        (async () => {
          const chosen = await preferences(sql, context.userId);
          if (chosen.get(SCHEDULED)?.shown === false || !(await mailReady(sql, profile))) return [];
          return scheduledBetween(sql, context.userId, data.from, data.to);
        })(),
      ]);
      return { ok: true as const, ...own, scheduled };
    } catch (error) {
      return failure(error);
    }
  });

/** Events of the mail accounts' calendars the person turned on here. */
export const calendarMailEvents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => range.parse(input))
  .handler(async ({ context, data }) => {
    const none = { ok: true as const, events: [], problems: [] };
    try {
      const { sql, profile } = await open(context.userId);
      if (!(await mailReady(sql, profile))) return none;
      const chosen = await preferences(sql, context.userId);
      const on = new Set([...chosen].filter(([, item]) => item.shown).map(([key]) => key));
      on.delete(SCHEDULED);
      if (!on.size) return none;
      const { events, problems } = await mail.listEvents(
        sql,
        context.userId,
        data.from,
        data.to,
        on,
      );
      return { ok: true as const, events, problems };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarSearch = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const shown = (await listCalendars(sql, context.userId)).filter((item) => item.shown);
      const ids = shown.map((item) => item.id);
      return { ok: true as const, events: await searchEvents(sql, ids, data.query) };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarEvent = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id, occurrence: z.string().max(10).nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const event = await readEvent(sql, context.userId, data.id, data.occurrence);
      return { ok: true as const, event };
    } catch (error) {
      return failure(error);
    }
  });

const eventInput = z.object({
  calendarId: id,
  kind: z.enum(["event", "reminder"]),
  title: z.string().max(500),
  description: z.string().max(20_000),
  location: z.string().max(500),
  allDay: z.boolean(),
  start: z.number().int(),
  end: z.number().int(),
  startDate: z.string().max(10),
  endDate: z.string().max(10),
  timeZone: z.string().max(64),
  rule: z.string().max(300).nullable(),
  alertMinutes: z.number().int().nullable(),
  alertMail: z.boolean(),
});
const target = z.object({
  id,
  occurrence: z.string().max(10).nullable(),
  version: z.number().int(),
});
const scope = z.enum(["one", "following", "all"]);

export const calendarSaveEvent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ target: target.extend({ scope }).nullable(), event: eventInput }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const opened = await open(context.userId);
      const { sql, actor } = opened;
      const saved = data.target
        ? await updateEvent(sql, actor, data.target, data.event)
        : await createEvent(sql, actor, data.event);
      const calendar = await calendarFor(sql, actor.id, data.event.calendarId, "read");
      const what = `«${data.event.title.trim().slice(0, 120)}»`;
      await note(opened, calendar, data.target ? `Cambia ${what}` : `Agenda ${what}`);
      return { ok: true as const, id: saved };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarDeleteEvent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ scope }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const opened = await open(context.userId);
      const { sql, actor } = opened;
      const gone = await deleteEvent(sql, actor, data);
      const calendar = await calendarFor(sql, actor.id, gone.calendarId, "read");
      await note(opened, calendar, `Borra «${gone.title.slice(0, 120)}»`);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarMarkDone = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ done: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      return { ok: true as const, id: await markDone(sql, actor, data, data.done) };
    } catch (error) {
      return failure(error);
    }
  });

/** The alerts of the next minutes, and the scheduled mail that could not go out. */
export const calendarAlerts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ from: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const now = Date.now();
    // What went by while the computer slept is told too, but not that of another day.
    const from = Math.max(data.from, now - 30 * MINUTE_MS);
    const [alerts, failures] = await Promise.all([
      allows(profile, "calendar.use")
        ? alertsBetween(sql, context.userId, from, now + 16 * MINUTE_MS)
        : [],
      allows(profile, "mailbox.use") ? takeFailures(sql, context.userId) : [],
    ]);
    return { alerts, failures };
  });

// ── Calendars ────────────────────────────────────────────────────────────────────

const color = z.string().max(9);

export const calendarCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ name: z.string().max(120), color }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, id: await createCalendar(sql, context.userId, data) };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarRename = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id, name: z.string().max(120) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await renameCalendar(sql, context.userId, data.id, data.name);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarDelete = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await deleteCalendar(sql, context.userId, data.id);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarPreference = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        // Also that of a calendar of another instance (outsideId).
        id: z.string().min(1).max(200),
        shown: z.boolean().optional(),
        color: color.optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, profile } = await open(context.userId);
      const outside = readOutsideId(data.id);
      const known =
        (outside && (await listensTo(sql, context.userId, outside.instanceId, "calendar"))) ||
        data.id === SCHEDULED ||
        (await listCalendars(sql, context.userId)).some((item) => item.id === data.id) ||
        ((await mailReady(sql, profile)) &&
          (await mail.listCalendars(sql, context.userId)).some((item) => item.id === data.id));
      if (!known) throw new CalendarError("Ese calendario no existe o ya no tienes acceso.");
      await setPreference(sql, context.userId, data.id, data);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarLeave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await leaveCalendar(sql, context.userId, data.id);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, people: await calendarShares(sql, context.userId, data.id) };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarFindPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(100) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, found: await searchSubjects(sql, context.userId, data.query) };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarShare = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id,
        kind: z.enum(["user", "org"]),
        subject: id,
        access: z.enum(["read", "edit"]).nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, profile } = await open(context.userId);
      if (data.kind === "user" && data.access) {
        const had = (await calendarShares(sql, context.userId, data.id)).find(
          (one) => one.kind === "user" && one.id === data.subject,
        );
        const no = await outsideRefusal(
          sql,
          context.userId,
          data.subject,
          had?.access ?? null,
          data.access,
        );
        if (no) throw new CalendarError(no);
      }
      const given = await setCalendarShare(sql, context.userId, data.id, {
        kind: data.kind,
        id: data.subject,
        access: data.access,
      });
      if (given.fresh)
        await ringPeople(sql, {
          kind: "calendar",
          actorId: context.userId,
          actor: profile.displayName || profile.loginName,
          title: given.name,
          userIds: data.kind === "user" ? [data.subject] : [],
          orgIds: data.kind === "org" ? [data.subject] : [],
          target: { view: { kind: "calendar" } },
        });
      await recordAudit(sql, {
        actorId: context.userId,
        actorName: profile.loginName,
        action: "share",
        outcome: "ok",
        area: "Calendario",
        target: data.id,
        detail: `${
          data.access === null
            ? "Quita el acceso"
            : data.access === "edit"
              ? "Da permiso para agendar"
              : "Da permiso para ver"
        } a ${data.kind === "org" ? "la organización" : "la persona"} ${data.subject}`,
      });
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

/** With whom of other instances it may be shared, and who was invited and did not come yet. */
export const calendarOutside = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await calendarFor(sql, context.userId, data.id, "manage");
      const [may, invitations] = await Promise.all([
        maySharePast(sql, context.userId),
        shownInvitations(sql, { calendarId: data.id }),
      ]);
      return { places: may ? await invitePlaces(sql, "calendar") : [], invitations };
    } catch (error) {
      failure(error);
      return { places: [], invitations: [] };
    }
  });

export const calendarInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id,
        instanceId: z.uuid(),
        login: z.string().max(200),
        access: z.enum(["read", "edit"]),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      await calendarFor(sql, actor.id, data.id, "manage");
      if (!(await maySharePast(sql, actor.id))) throw new CalendarError(NO_OUTSIDE);
      return await invite(sql, actor, {
        instanceId: data.instanceId,
        login: data.login,
        calendar: { id: data.id, access: data.access },
      });
    } catch (error) {
      return failure(error);
    }
  });

/** Taking one back asks only for managing the calendar. */
export const calendarUninvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id, invitation: z.uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      await calendarFor(sql, actor.id, data.id, "manage");
      return await withdrawInvitation(sql, actor, data.invitation, data.id);
    } catch (error) {
      return failure(error);
    }
  });

// ── .ics files ───────────────────────────────────────────────────────────────────

export const calendarExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const calendar = await calendarFor(sql, context.userId, data.id, "read");
      const ics = toIcs(calendar.name, await exportEvents(sql, data.id));
      return { ok: true as const, name: `${calendar.name || "Calendario"}.ics`, ics };
    } catch (error) {
      return failure(error);
    }
  });

export const calendarImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ id, ics: z.string().max(5_000_000), timeZone: z.string().min(1).max(64) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const opened = await open(context.userId);
      const { sql, actor } = opened;
      const calendar = await calendarFor(sql, context.userId, data.id, "edit");
      const file = parseIcs(data.ics, data.timeZone);
      if (!file) throw new CalendarError("Ese archivo no es un calendario (.ics).");
      const { added, skipped } = await createEvents(
        sql,
        actor,
        file.events.map(({ uid: _uid, excluded, ...event }) => ({
          input: { ...event, calendarId: data.id, alertMail: false },
          excluded,
        })),
      );
      await note(opened, calendar, `Trae ${added} eventos de un archivo`);
      return { ok: true as const, added, skipped: file.skipped + skipped };
    } catch (error) {
      return failure(error);
    }
  });
