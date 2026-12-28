import { randomUUID } from "node:crypto";
import { isTimeZone, local } from "@/domain/calendar/time";
import type { Org } from "@/domain/orgs";
import {
  calendarsFor,
  compileCalendar,
  levelOf,
  validHours,
  zoneOf,
  type CompiledCalendar,
  type Interval,
  type WorkCalendar,
} from "@/domain/projects/calendar";
import type { Sql } from "@/lib/db";
import { administeredOrgs } from "../share-admin.ts";
import { holdOpenProject, LEVEL, ProjectError, requireLevel, type Actor } from "./access.ts";
import { requireConfigures } from "./catalog.ts";

/**
 * Working calendars (docs/PROJECTS-SCHEDULING.md, section 2): which days are worked, said by the
 * instance, an organization, a project or a person. Changing one moves nothing: the projects that
 * were planned before say so.
 */

export type CalendarScope = WorkCalendar["scope"];
export type Exception = {
  from: string;
  to: string;
  /** Null: not worked. */
  hours: Interval[] | null;
  label: string;
};
export type SavedCalendar = {
  week: Interval[][] | null;
  timeZone: string | null;
  exceptions: Exception[];
  /** Of a person: how much of each day goes to other things. */
  reservedPercent: number;
  version: number;
  updatedAt: number;
};
type Kept = WorkCalendar & SavedCalendar & { baseOrgId: string | null };

const KEY = { instance: "instance", org: "org_id", project: "project_id", person: "user_id" };

async function readWhere(sql: Sql, where: string, values: unknown[]): Promise<Kept[]> {
  const rows = await sql.query<{
    scope: CalendarScope;
    owner: string | null;
    base_org_id: string | null;
    week: Interval[][] | null;
    time_zone: string | null;
    reserved_percent: number;
    version: number;
    updated_at: number;
    exceptions: Exception[];
  }>(
    `select c.scope, coalesce(c.org_id, c.project_id, c.user_id) as owner, c.base_org_id, c.week,
       c.time_zone, c.reserved_percent, c.version, c.updated_at,
       coalesce((select jsonb_agg(jsonb_build_object('from', x.from_date::text, 'to', x.to_date::text,
         'hours', x.hours, 'label', x.label) order by x.from_date, x.id)
         from work_calendar_exception x where x.calendar_id = c.id), '[]'::jsonb) as exceptions
     from work_calendar c where ${where}`,
    values,
  );
  return rows.map((row) => ({
    scope: row.scope,
    ownerId: row.owner,
    baseOrgId: row.base_org_id,
    week: row.week,
    timeZone: row.time_zone,
    exceptions: row.exceptions,
    reservedPercent: Number(row.reserved_percent),
    version: row.version,
    updatedAt: Number(row.updated_at),
  }));
}

const keeps = async (sql: Sql, actor: Actor, userId: string) =>
  actor.keepsCalendars && (await peopleRun(sql, actor, [userId])).length > 0;

/** Of these people, or of all, those of the organizations that one runs and the ones below. */
export async function peopleRun(
  sql: Sql,
  actor: Actor,
  only: readonly string[] | null = null,
): Promise<string[]> {
  const ids = await administeredOrgs(sql, actor.id, actor.passes);
  if (!ids.length) return [];
  const rows = await sql<{ id: string }>`
    with recursive tree(id) as (
      select id from app_org where id = any(string_to_array(${ids.join("\n")}, E'\\n'))
      union select o.id from app_org o join tree on o.parent_id = tree.id
    )
    select distinct m.user_id as id from app_org_member m join tree on tree.id = m.org_id
    where ${only === null}::boolean or m.user_id = any(string_to_array(${(only ?? []).join("\n")}, E'\\n'))
  `;
  return rows.map((row) => row.id);
}

async function requireMay(sql: Sql, actor: Actor, scope: CalendarScope, ownerId: string | null) {
  if (scope === "project") await requireLevel(sql, actor.id, ownerId!, LEVEL.manage);
  else if (scope !== "person") requireConfigures(actor);
  // Hours and absences are about people: one's own, or of those of the organizations one runs.
  else if (ownerId !== actor.id && !(await keeps(sql, actor, ownerId!)))
    throw new ProjectError("Cada persona cambia su propio calendario.", "forbidden");
}

const EMPTY: SavedCalendar = {
  week: null,
  timeZone: null,
  exceptions: [],
  reservedPercent: 0,
  version: 0,
  updatedAt: 0,
};

/** One calendar as it was written, and what it gets from the ones above it. */
export async function readCalendar(
  sql: Sql,
  actor: Actor,
  scope: CalendarScope,
  ownerId: string | null,
) {
  if (scope === "project") await requireLevel(sql, actor.id, ownerId!, LEVEL.read);
  else await requireMay(sql, actor, scope, ownerId);
  const levels = await levelsFor(sql, scope, ownerId);
  const own = levels.find((item) => item.scope === scope && item.ownerId === ownerId) as
    Kept | undefined;
  const above = levels.filter((item) => item !== own);
  const { week, timeZone, exceptions, reservedPercent, version, updatedAt } = own ?? EMPTY;
  return {
    own: { week, timeZone, exceptions, reservedPercent, version, updatedAt },
    above: {
      week: (above.find((item) => item.week)?.week ?? null) as Interval[][] | null,
      timeZone: zoneOf(above),
      exceptions: above.flatMap((item) => item.exceptions as Exception[]),
    },
  };
}

/** The calendars that count for one, the nearest first. */
async function levelsFor(sql: Sql, scope: CalendarScope, ownerId: string | null): Promise<Kept[]> {
  const [mine] =
    scope === "project"
      ? await sql<{ org: string | null }>`select org_id as org from project where id = ${ownerId}`
      : scope === "org"
        ? [{ org: ownerId }]
        : scope === "person"
          ? await baseOf(sql, [ownerId!])
          : [{ org: null }];
  const orgs = await sql<Org>`select id, name, parent_id as "parentId" from app_org`;
  const all = await readWhere(
    sql,
    "c.scope in ('instance', 'org') or c.project_id = $1 or c.user_id = $1",
    [ownerId ?? ""],
  );
  const owner = { scope: scope === "person" ? scope : "project", id: ownerId ?? "" } as const;
  return calendarsFor(all, { ...owner, orgId: mine?.org ?? null }, orgs) as Kept[];
}

/** The organization whose week a person follows: the one they chose, or theirs when it is only one. */
const baseOf = (sql: Sql, ids: readonly string[]) => sql<{ id: string; org: string | null }>`
  select u.id, coalesce((select c.base_org_id from work_calendar c where c.user_id = u.id),
    (select min(m.org_id) from app_org_member m where m.user_id = u.id having count(*) = 1)) as org
  from "user" u where u.id = any(string_to_array(${ids.join("\n")}, E'\\n'))
`;

export type CalendarInput = Pick<SavedCalendar, "week" | "timeZone" | "exceptions"> & {
  reservedPercent?: number;
};

function clean(input: CalendarInput, scope: CalendarScope): CalendarInput {
  const { week, timeZone } = input;
  if (week && (week.length !== 7 || !week.every(validHours)))
    throw new ProjectError("Revisa las horas: cada tramo acaba después de empezar y no se pisan.");
  if (week && !week.some((day) => day.length))
    throw new ProjectError("Tiene que haber al menos un día laborable.");
  if (timeZone !== null && !isTimeZone(timeZone))
    throw new ProjectError("Esa zona horaria no existe.");
  if (scope === "instance" && (!week || !timeZone))
    throw new ProjectError("El calendario de la instalación necesita sus horas y su zona horaria.");
  const exceptions = input.exceptions.map((item) => {
    if (item.to < item.from) throw new ProjectError("Una fecha de fin es anterior a su inicio.");
    if (Date.parse(item.to) - Date.parse(item.from) > 366 * 86_400_000)
      throw new ProjectError("Un periodo dura como mucho un año.");
    if (item.hours && (!item.hours.length || !validHours(item.hours)))
      throw new ProjectError(
        "Revisa las horas: cada tramo acaba después de empezar y no se pisan.",
      );
    // Of a person no reason is kept: what is not written cannot be told.
    const label = item.label.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 80);
    return { ...item, label: scope === "person" ? "" : label };
  });
  const reservedPercent = scope === "person" ? (input.reservedPercent ?? 0) : 0;
  return { week, timeZone, exceptions, reservedPercent };
}

/** Write one whole, over the version that was read. */
export async function saveCalendar(
  sql: Sql,
  actor: Actor,
  ask: { scope: CalendarScope; ownerId: string | null; version: number } & CalendarInput,
): Promise<{ version: number }> {
  const { scope } = ask;
  const ownerId = scope === "instance" ? null : ask.ownerId;
  if (scope !== "instance" && !ownerId) throw new ProjectError("Falta de quién es el calendario.");
  const next = clean(ask, scope);
  return sql.transaction(async (tx) => {
    if (scope === "project") await holdOpenProject(tx, ownerId!);
    await requireMay(tx, actor, scope, ownerId);
    if (scope === "org") {
      const [org] = await tx`select 1 from app_org where id = ${ownerId} for key share`;
      if (!org) throw new ProjectError("Esa organización no existe.", "missing");
    }
    await tx`select pg_advisory_xact_lock(hashtext(${`grafito calendar ${scope} ${ownerId ?? ""}`}))`;
    const [found] = await tx.query<{ id: string; version: number }>(
      scope === "instance"
        ? "select id, version from work_calendar where scope = 'instance'"
        : `select id, version from work_calendar where ${KEY[scope]} = $1`,
      scope === "instance" ? [] : [ownerId],
    );
    if ((found?.version ?? 0) !== ask.version)
      throw new ProjectError("Alguien cambió este calendario: mira cómo está ahora.", "conflict");
    const id = found?.id ?? randomUUID();
    const week = next.week && JSON.stringify(next.week);
    await tx`
      insert into work_calendar (id, scope, org_id, project_id, user_id, week, time_zone,
        reserved_percent, updated_at)
      values (${id}, ${scope}, ${scope === "org" ? ownerId : null},
        ${scope === "project" ? ownerId : null}, ${scope === "person" ? ownerId : null},
        ${week}::jsonb, ${next.timeZone}, ${next.reservedPercent}::integer, ${Date.now()}::bigint)
      on conflict (id) do update set week = excluded.week, time_zone = excluded.time_zone,
        reserved_percent = excluded.reserved_percent,
        updated_at = excluded.updated_at, version = work_calendar.version + 1
    `;
    await tx`delete from work_calendar_exception where calendar_id = ${id}`;
    await tx`
      insert into work_calendar_exception (id, calendar_id, from_date, to_date, hours, label)
      select ${id} || '-' || n, ${id}, (x->>'from')::date, (x->>'to')::date,
        nullif(x->'hours', 'null'::jsonb), x->>'label'
      from jsonb_array_elements(${JSON.stringify(next.exceptions)}::jsonb) with ordinality as e(x, n)
    `;
    return { version: ask.version + 1 };
  });
}

// ── For the plan ─────────────────────────────────────────────────────────────

export type ProjectDays = {
  /** Null: nobody said which days are worked. */
  compile: (range: { from: string; to: string }) => CompiledCalendar | null;
  zone: string;
  today: string;
  /** The last time any of those that count changed. */
  changedAt: number;
};

export async function daysOfProject(sql: Sql, projectId: string): Promise<ProjectDays> {
  const levels = await levelsFor(sql, "project", projectId);
  const zone = zoneOf(levels) ?? "UTC";
  return {
    zone,
    today: local(Date.now(), zone).date,
    compile: (range) => compileCalendar(levels.map(levelOf), range),
    changedAt: Math.max(0, ...levels.map((level) => level.updatedAt)),
  };
}

/** The business hours of a project: its calendars, the nearest first, and the time zone they are in. */
export async function hoursOfProject(
  sql: Sql,
  projectId: string,
): Promise<{ calendars: WorkCalendar[]; zone: string }> {
  const calendars = await levelsFor(sql, "project", projectId);
  return { calendars, zone: zoneOf(calendars) ?? "UTC" };
}

/** The hours of some people for the packages planned by effort, only on the days the project works. */
export async function daysOfPeople(
  sql: Sql,
  asked: readonly { userId: string; percent: number }[],
  range: { from: string; to: string },
  within: CompiledCalendar,
): Promise<Map<string, CompiledCalendar>> {
  const out = new Map<string, CompiledCalendar>();
  const ids = [...new Set(asked.map((item) => item.userId))];
  if (!ids.length) return out;
  const orgs = await sql<Org>`select id, name, parent_id as "parentId" from app_org`;
  const calendars = await readWhere(
    sql,
    `c.scope in ('instance', 'org') or c.user_id = any(string_to_array($1, E'\\n'))`,
    [ids.join("\n")],
  );
  const bases = new Map((await baseOf(sql, ids)).map((row) => [row.id, row.org]));
  for (const { userId, percent } of asked) {
    const key = personKey(userId, percent);
    if (out.has(key)) continue;
    const owner = { scope: "person", id: userId, orgId: bases.get(userId) ?? null } as const;
    const levels = calendarsFor(calendars, owner, orgs).map(levelOf);
    const compiled = compileCalendar(levels, range, { within, percent });
    if (compiled) out.set(key, compiled);
  }
  return out;
}
export const personKey = (userId: string, percent: number) => `${percent} ${userId}`;

/** The hours of some people whatever the project, and how much of them is kept for other things. */
export async function daysOfEach(
  sql: Sql,
  ids: readonly string[],
  range: { from: string; to: string },
): Promise<Map<string, { days: CompiledCalendar; reserved: number }>> {
  const always = compileCalendar([{ week: Array(7).fill(1440), exceptions: [] }], range)!;
  const asked = ids.map((userId) => ({ userId, percent: 100 }));
  const found = await daysOfPeople(sql, asked, range, always);
  const kept = await sql<{ id: string; reserved: number }>`
    select user_id as id, reserved_percent as reserved from work_calendar
    where user_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
  `;
  const reserved = new Map(kept.map((row) => [row.id, Number(row.reserved)]));
  return new Map(
    ids.flatMap((id) => {
      const days = found.get(personKey(id, 100));
      return days ? [[id, { days, reserved: reserved.get(id) ?? 0 }] as const] : [];
    }),
  );
}

/** Which day it is for the installation. */
export async function instanceToday(sql: Sql): Promise<string> {
  const [row] = await sql<{ zone: string | null }>`
    select time_zone as zone from work_calendar where scope = 'instance'
  `;
  return local(Date.now(), row?.zone ?? "UTC").date;
}
