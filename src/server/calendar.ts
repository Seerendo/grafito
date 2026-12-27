import { randomUUID } from "node:crypto";
import type { Sql } from "../lib/db.ts";
import { GUEST_SOURCE } from "../domain/federation/guests.ts";
import { sightOf } from "./guests.ts";

/**
 * Calendars, who has them and who they are shared with (migration 0071). Every read and write
 * starts from the calendars the person has and what they may do in each: `manage` their own and
 * the one of a workspace they run, `edit` or `read` those shared with them or with an
 * organization of theirs. The organization's calendar is read by everyone in it. The events are
 * in calendar-events.ts.
 */

export type CalendarLevel = "manage" | "edit" | "read";
export type CalendarView = {
  id: string;
  kind: "own" | "org" | "shared";
  name: string;
  /** Whose it is, when it is not the person's. */
  ownerName: string;
  color: string;
  shown: boolean;
  level: CalendarLevel;
};

export class CalendarError extends Error {}

export const GONE = "Ese calendario no existe o ya no tienes acceso.";
const MAX_CALENDARS = 50;
/** Of the organizations a system administrator is not in, how many come in the list. */
const MAX_ADMIN_CALENDARS = 200;
export const flag = (value: unknown) => value === true || value === "t" || value === 1;

type CalendarRow = {
  id: string;
  owner_id: string | null;
  org_id: string | null;
  name: string;
  color: string;
  org_name: string | null;
  owner_name: string | null;
  shown: unknown;
  own_color: string | null;
  rank: unknown;
  member: unknown;
};

/** The calendars of a person, or only one of them; each found by an index, never by a scan. */
/**
 * What a system administrator reaches besides: any organization's calendar when it is asked for,
 * and in the list those they chose to see and the oldest.
 */
async function administered(sql: Sql, userId: string, only: string | null): Promise<string[]> {
  const admin = await sql`
    select 1 from app_admin where user_id = ${userId}
    union all select 1 from app_user_role where user_id = ${userId} and role_id = 'admin'
  `;
  if (!admin.length) return [];
  const rows = await sql<{ id: string }>`
    select c.id from calendar c
    left join calendar_pref p on p.user_id = ${userId} and p.calendar_id = c.id
    where c.org_id is not null and (${only}::text is null or c.id = ${only})
    order by p.shown desc nulls last, c.created_at, c.id limit ${MAX_ADMIN_CALENDARS}
  `;
  return rows.map((row) => row.id);
}

async function readCalendars(
  sql: Sql,
  userId: string,
  only: string | null,
): Promise<CalendarView[]> {
  const more = await administered(sql, userId, only);
  // Every request to the calendar runs this one, so its text and the shape of its parameters
  // stay the same: Postgres then plans it once per connection. Planning costs more than running it.
  const rows = await sql<CalendarRow>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    ),
    sysadmin(yes) as (
      select exists (select 1 from app_admin where user_id = ${userId})
        or exists (select 1 from app_user_role where user_id = ${userId} and role_id = 'admin')
    ),
    found(id) as (
      select id from calendar where owner_id = ${userId}
      union select calendar_id from calendar_user_grant where user_id = ${userId}
      union select g.calendar_id from calendar_org_grant g join mine m on m.id = g.org_id
      union select c.id from calendar c join mine m on m.id = c.org_id
      union select unnest(string_to_array(${more.join("\n")}, E'\\n'))
    )
    select c.id, c.owner_id, c.org_id, c.name, c.color, o.name as org_name, u.name as owner_name,
      p.shown, p.color as own_color,
      c.org_id is not null and exists (select 1 from mine m where m.id = c.org_id) as member,
      case
        when c.owner_id = ${userId} then 3
        when c.org_id is not null and (
          (select s.yes from sysadmin s)
          or exists (
            select 1 from workspace w join share_grant g on g.share_id = w.share_id
            where w.org_id = c.org_id and g.user_id = ${userId} and g.access = 'admin'
              and (g.expires_at is null or g.expires_at > ${Date.now()})
          )
        ) then 3
        when exists (
          select 1 from calendar_user_grant g
          where g.calendar_id = c.id and g.user_id = ${userId} and g.access = 'edit'
        ) or exists (
          select 1 from calendar_org_grant g join mine m on m.id = g.org_id
          where g.calendar_id = c.id and g.access = 'edit'
        ) then 2
        else 1
      end as rank
    from calendar c
    left join app_org o on o.id = c.org_id
    left join "user" u on u.id = c.owner_id
    left join calendar_pref p on p.user_id = ${userId} and p.calendar_id = c.id
    where c.id = any(array(select id from found where ${only === null} or id = ${only ?? ""}))
    order by (c.owner_id = ${userId}) desc nulls last, c.org_id is null, c.created_at, c.id
  `;
  return rows.map((row) => {
    const kind = row.owner_id === userId ? "own" : row.org_id ? "org" : "shared";
    return {
      id: row.id,
      kind,
      name: row.name || row.org_name || "",
      ownerName: kind === "shared" ? (row.owner_name?.trim() ?? "") : "",
      color: row.own_color || row.color,
      // A system administrator reaches every organization's; those not theirs start hidden.
      shown:
        row.shown === null || row.shown === undefined
          ? kind !== "org" || flag(row.member)
          : flag(row.shown),
      level: Number(row.rank) === 3 ? "manage" : Number(row.rank) === 2 ? "edit" : "read",
    };
  });
}

/** Those there are, without making one for whoever has none. */
export const calendarsOf = (sql: Sql, userId: string): Promise<CalendarView[]> =>
  readCalendars(sql, userId, null);

export async function listCalendars(sql: Sql, userId: string): Promise<CalendarView[]> {
  const found = await calendarsOf(sql, userId);
  if (found.some((item) => item.kind === "own")) return found;
  // The first time: one of their own. The fixed id makes two windows at once make one.
  await sql`
    insert into calendar (id, owner_id, name, created_at)
    select ${`own-${userId}`}, ${userId}, 'Personal', ${Date.now()}
    where not exists (select 1 from calendar where owner_id = ${userId})
    on conflict (id) do nothing
  `;
  return readCalendars(sql, userId, null);
}

/** One calendar, if the person may do that much in it. */
export async function calendarFor(
  sql: Sql,
  userId: string,
  calendarId: string,
  need: CalendarLevel,
): Promise<CalendarView> {
  const found = (await readCalendars(sql, userId, calendarId))[0];
  if (!found) throw new CalendarError(GONE);
  if (need === "edit" && found.level === "read")
    throw new CalendarError("Solo puedes ver este calendario.");
  if (need === "manage" && found.level !== "manage")
    throw new CalendarError("Solo quien administra este calendario puede cambiarlo.");
  return found;
}

const COLOR = /^#[0-9a-f]{6}$/i;

export async function createCalendar(
  sql: Sql,
  userId: string,
  input: { name: string; color: string },
): Promise<string> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new CalendarError("Escribe un nombre.");
  const id = randomUUID();
  const rows = await sql`
    insert into calendar (id, owner_id, name, color, created_at)
    select ${id}, ${userId}, ${name}, ${COLOR.test(input.color) ? input.color : ""},
      ${Date.now()}::bigint
    where (select count(*) from calendar where owner_id = ${userId}) < ${MAX_CALENDARS}
    returning id
  `;
  if (!rows.length) throw new CalendarError(`Como mucho ${MAX_CALENDARS} calendarios.`);
  return id;
}

export async function renameCalendar(
  sql: Sql,
  userId: string,
  calendarId: string,
  name: string,
): Promise<void> {
  const found = await calendarFor(sql, userId, calendarId, "manage");
  // The organization's goes by its name when left empty.
  const clean = name.trim().slice(0, 120);
  if (!clean && found.kind !== "org") throw new CalendarError("Escribe un nombre.");
  await sql`update calendar set name = ${clean} where id = ${calendarId}`;
}

export async function deleteCalendar(sql: Sql, userId: string, calendarId: string): Promise<void> {
  const found = await calendarFor(sql, userId, calendarId, "manage");
  if (found.kind !== "own")
    throw new CalendarError("El calendario de una organización no se borra.");
  const rows = await sql`
    delete from calendar where id = ${calendarId} and owner_id = ${userId}
      and exists (select 1 from calendar o where o.owner_id = ${userId} and o.id <> ${calendarId})
    returning id
  `;
  if (!rows.length) throw new CalendarError("Es tu único calendario: no se puede borrar.");
}

/** Show or hide a calendar, or give it a color, only for this person. */
export async function setPreference(
  sql: Sql,
  userId: string,
  calendarId: string,
  change: { shown?: boolean; color?: string },
): Promise<void> {
  const color = change.color !== undefined && COLOR.test(change.color) ? change.color : null;
  await sql`
    insert into calendar_pref (user_id, calendar_id, shown, color)
    values (${userId}, ${calendarId}, ${change.shown ?? true}, ${color ?? ""})
    on conflict (user_id, calendar_id) do update set
      shown = coalesce(${change.shown ?? null}::boolean, calendar_pref.shown),
      color = coalesce(${color}::text, calendar_pref.color)
  `;
}

/** What the person chose for calendars that are not in `calendar` (mail accounts, mail to send). */
export async function preferences(
  sql: Sql,
  userId: string,
): Promise<Map<string, { shown: boolean; color: string }>> {
  const rows = await sql<{ calendar_id: string; shown: unknown; color: string }>`
    select calendar_id, shown, color from calendar_pref where user_id = ${userId}
  `;
  return new Map(
    rows.map((row) => [row.calendar_id, { shown: flag(row.shown), color: row.color }]),
  );
}

/** Leave a calendar somebody shared with the person themselves. */
export async function leaveCalendar(sql: Sql, userId: string, calendarId: string): Promise<void> {
  await sql`
    delete from calendar_user_grant g where g.calendar_id = ${calendarId} and g.user_id = ${userId}
      and exists (select 1 from calendar c where c.id = g.calendar_id and c.owner_id is not null)
  `;
  // Still there through an organization: hidden, as it is not this person's to take away.
  const still = (await readCalendars(sql, userId, calendarId))[0];
  if (still) await setPreference(sql, userId, calendarId, { shown: false });
}

export type CalendarShare = {
  kind: "user" | "org";
  id: string;
  name: string;
  detail: string;
  access: "read" | "edit";
  /** Of another instance. */
  outside: boolean;
};

export async function calendarShares(
  sql: Sql,
  userId: string,
  calendarId: string,
): Promise<CalendarShare[]> {
  await calendarFor(sql, userId, calendarId, "manage");
  const rows = await sql<CalendarShare>`
    select 'org' as kind, o.id, o.name, '' as detail, g.access, false as outside, 0 as place
    from calendar_org_grant g join app_org o on o.id = g.org_id where g.calendar_id = ${calendarId}
    union all
    select 'user', u.id, u.name, coalesce(r.login_name, a.login_name, ''), g.access,
      coalesce(r.source, '') = ${GUEST_SOURCE}, 1
    from calendar_user_grant g join "user" u on u.id = g.user_id
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where g.calendar_id = ${calendarId}
    order by place, name
  `;
  return rows.map(({ kind, id, name, detail, access, outside }) => ({
    kind,
    id,
    name,
    // The login of somebody of another instance is made up here.
    detail: outside ? "" : detail,
    access,
    outside,
  }));
}

export type CalendarSubject = Omit<CalendarShare, "access" | "outside">;

/** Who a calendar may be shared with, by name or login: never the whole list of people. */
export async function searchSubjects(
  sql: Sql,
  userId: string,
  query: string,
): Promise<CalendarSubject[]> {
  const term = query.trim().toLowerCase();
  if (term.length < 2) return [];
  const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  const found = await sql<CalendarSubject>`
    (select 'org' as kind, o.id, o.name, '' as detail from app_org o
      where lower(o.name) like ${like} order by o.name limit 8)
    union all
    (select 'user', u.id, u.name, coalesce(r.login_name, a.login_name, '') from "user" u
      left join app_user_role r on r.user_id = u.id
      left join app_admin a on a.user_id = u.id
      where u.id <> ${userId} and u.id = any(array(
        (select n.id from "user" n where lower(n.name) like ${like} and (
          exists (select 1 from app_user_role x where x.user_id = n.id)
          or exists (select 1 from app_admin x where x.user_id = n.id)) limit 13)
        union (select user_id from app_user_role where lower(login_name) like ${like} limit 13)
        union (select user_id from app_admin where lower(login_name) like ${like} limit 13)
      ))
      limit 12)
  `;
  const sight = await sightOf(sql, userId);
  return found.filter((one) => !sight || sight[one.kind === "org" ? "orgs" : "people"].has(one.id));
}

/** Give or take away access. Whether it is new, and to what, for the notice. */
export async function setCalendarShare(
  sql: Sql,
  userId: string,
  calendarId: string,
  input: { kind: "user" | "org"; id: string; access: "read" | "edit" | null },
): Promise<{ name: string; fresh: boolean }> {
  const found = await calendarFor(sql, userId, calendarId, "manage");
  const now = Date.now();
  const old = { name: found.name, fresh: false };
  const sight = input.access === null ? null : await sightOf(sql, userId);
  if (sight && !sight[input.kind === "org" ? "orgs" : "people"].has(input.id))
    throw new CalendarError(
      input.kind === "org" ? "Esa organización no existe." : "Esa persona no existe.",
    );
  if (input.kind === "user") {
    if (input.access === null) {
      await sql`delete from calendar_user_grant
        where calendar_id = ${calendarId} and user_id = ${input.id}`;
      return old;
    }
    if (found.kind === "own" && input.id === userId) return old;
    // Only people who can sign in, never the inner account of a workspace.
    const rows = await sql<{ fresh: boolean }>`
      insert into calendar_user_grant (calendar_id, user_id, access, granted_at)
      select ${calendarId}, u.id, ${input.access}, ${now}::bigint from "user" u
      where u.id = ${input.id}
        and (exists (select 1 from app_user_role r where r.user_id = u.id)
          or exists (select 1 from app_admin a where a.user_id = u.id))
      on conflict (calendar_id, user_id) do update set access = excluded.access
      returning (xmax = 0) as fresh
    `;
    if (!rows.length) throw new CalendarError("Esa persona no existe.");
    return { name: found.name, fresh: rows[0]!.fresh === true };
  }
  if (input.access === null) {
    await sql`delete from calendar_org_grant
      where calendar_id = ${calendarId} and org_id = ${input.id}`;
    return old;
  }
  const rows = await sql<{ fresh: boolean }>`
    insert into calendar_org_grant (calendar_id, org_id, access, granted_at)
    select ${calendarId}, o.id, ${input.access}, ${now}::bigint from app_org o
    where o.id = ${input.id}
    on conflict (calendar_id, org_id) do update set access = excluded.access
    returning (xmax = 0) as fresh
  `;
  if (!rows.length) throw new CalendarError("Esa organización no existe.");
  return { name: found.name, fresh: rows[0]!.fresh === true };
}

/** Give a calendar to somebody, who never gets less than they have. Its name. */
export async function giveCalendar(
  sql: Sql,
  userId: string,
  calendarId: string,
  to: { id: string; access: "read" | "edit" },
): Promise<string> {
  const { name } = await calendarFor(sql, userId, calendarId, "manage");
  const had = (await calendarShares(sql, userId, calendarId)).find(
    (one) => one.kind === "user" && one.id === to.id,
  )?.access;
  if (had !== "edit" && had !== to.access)
    await setCalendarShare(sql, userId, calendarId, { kind: "user", ...to });
  return name;
}
