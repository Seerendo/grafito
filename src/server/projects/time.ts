import { randomUUID } from "node:crypto";
import { dayNumber, local } from "@/domain/calendar/time";
import { compileCalendar } from "@/domain/projects/calendar";
import { formatRef } from "@/domain/projects/refs";
import { storableText } from "@/domain/storable";
import type { Sql } from "@/lib/db";
import { LEVEL, levelIn, missing, ProjectError, requireLevel, type Actor } from "./access.ts";
import { daysOfPeople, daysOfProject, personKey } from "./calendars.ts";
import { holdPackage, missingPackage, reachOf, requireSeen, SEEN, type Held } from "./packages.ts";

/**
 * Logged hours (docs/PROJECTS-SCHEDULING.md, 5.4 and 6.3). They are personal data about work: each
 * one sees theirs, whoever manages the project sees those of the project with their names, and the
 * rest only the total of a package. Nothing here compares people, and nothing touches the
 * remaining effort: an answer proposes it, and the person confirms it with the package's change.
 */

/** Entries in a page. */
const PAGE = 50;
/** Of «my hours» at once. */
const MINE = 2000;
const DAY_MINUTES = 1440;

export type TimeState = "open" | "approved" | "rejected";

type EntryRow = {
  id: string;
  project_id: string;
  package_id: string;
  user_id: string | null;
  user_name: string;
  spent_on: string;
  minutes: number;
  kind: string;
  note: string;
  state: TimeState;
  version: number;
  created_at: number;
};

/** What an entry was before it was corrected, the last time. */
export type Corrected = { day: string; minutes: number; by: string; at: number };

export type TimeEntry = {
  id: string;
  day: string;
  minutes: number;
  kind: string;
  note: string;
  state: TimeState;
  version: number;
  mine: boolean;
  /** Only for whoever manages the project; of one's own, null. */
  name: string | null;
  corrected: Corrected | null;
  may: { change: boolean; remove: boolean; decide: boolean };
};

/** The remaining effort as it is, and as it would be with what was just logged. */
export type Remaining = { now: number | null; proposed: number | null };
/** More than the person's working hours that day: it is said, and it is kept. */
export type Warning = { day: string; total: number; workday: number } | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const gone = () => new ProjectError("Esa entrada de horas no existe o no puedes verla.", "missing");
const used = () =>
  new ProjectError("Ese id ya está usado.", "conflict", [
    { field: "id", message: "Ese id ya está usado." },
  ]);
const meanwhile = () =>
  new ProjectError("Alguien la cambió mientras tanto: mira cómo está ahora.", "conflict");
const wrong = (field: string, message: string) =>
  new ProjectError(message, "invalid", [{ field, message }]);

const line = (text: string, max: number) =>
  storableText(text).replace(/\s+/g, " ").trim().slice(0, max);
const noteOf = (text: string) => storableText(text).trim().slice(0, 2000);

function requireMinutes(minutes: number): void {
  if (!Number.isInteger(minutes) || minutes < 1)
    throw wrong("minutes", "Apunta al menos un minuto.");
  if (minutes > DAY_MINUTES) throw wrong("minutes", "En un día caben como mucho 24 h.");
}

/** One person's days, one change at a time: two sends at once cannot pass 24 h together. */
async function holdDays(tx: Sql, userId: string, days: readonly string[]): Promise<void> {
  for (const day of [...new Set(days)].sort())
    await tx`select pg_advisory_xact_lock(hashtext(${`grafito time ${userId} ${day}`}))`;
}

/** Not a day that has not come, by the project's calendar; on a cancelled one, not after it. */
async function requireDay(tx: Sql, row: Held, day: string): Promise<void> {
  const { today, zone } = await daysOfProject(tx, row.project_id);
  const at = dayNumber(day);
  if (at > dayNumber(today)) throw wrong("day", "No se apuntan horas de un día que no ha llegado.");
  if (at < dayNumber(today) - 50 * 366)
    throw wrong("day", "Esa fecha queda demasiado lejos: revisa el año.");
  // What was done on the day it was cancelled happened before it was.
  if (row.status_category === "cancelled" && row.closed_at !== null)
    if (day > local(Number(row.closed_at), zone).date)
      throw wrong("day", "Está cancelado: solo se apuntan días hasta que se canceló.");
}

/** What the person has that day with this, among all their packages; more than 24 h is refused. */
async function requireRoom(
  tx: Sql,
  userId: string | null,
  day: string,
  minutes: number,
  without: string,
): Promise<number> {
  if (!userId) return minutes;
  const [done] = await tx<{ n: number }>`
    select coalesce(sum(minutes), 0)::int as n from work_time_entry
    where user_id = ${userId} and spent_on = ${day}::date and state <> 'rejected' and id <> ${without}
  `;
  const total = Number(done!.n) + minutes;
  if (total > DAY_MINUTES)
    throw wrong("minutes", "Con esto pasarías de 24 h ese día, sumando todos tus paquetes.");
  return total;
}

/** A person's working minutes on a day, by their calendar; null, if nobody says. */
async function workdayOf(tx: Sql, userId: string, day: string): Promise<number | null> {
  const range = { from: day, to: day };
  const always = compileCalendar([{ week: Array(7).fill(DAY_MINUTES), exceptions: [] }], range)!;
  const found = await daysOfPeople(tx, [{ userId, percent: 100 }], range, always);
  const calendar = found.get(personKey(userId, 100));
  return calendar ? calendar.minutes[0]! : null;
}

async function warningOf(tx: Sql, userId: string, day: string, total: number): Promise<Warning> {
  const workday = await workdayOf(tx, userId, day);
  return workday !== null && total > workday ? { day, total, workday } : null;
}

/** What could be left, once this is logged; never written here. */
async function proposal(tx: Sql, packageId: string, logged: number): Promise<Remaining> {
  const [row] = await tx<{
    remaining: number | null;
    estimated: number | null;
    closed: boolean;
    total: number;
  }>`
    select w.remaining_minutes as remaining, w.estimated_minutes as estimated,
      w.closed_at is not null as closed,
      (select coalesce(sum(minutes), 0)::int from work_time_entry
        where package_id = w.id and state <> 'rejected') as total
    from work_package w where w.id = ${packageId}
  `;
  if (!row) return { now: null, proposed: null };
  const now = row.remaining === null ? null : Number(row.remaining);
  // Finished or cancelled, nothing is left to propose.
  if (row.closed) return { now, proposed: null };
  if (now !== null) return { now, proposed: Math.max(0, now - logged) };
  return {
    now,
    proposed: row.estimated === null ? null : Math.max(0, Number(row.estimated) - row.total),
  };
}

/**
 * Whether somebody else runs the project: a member with a role of level 3, or a team or an
 * organization with such a role and someone in it. The administrators who pass do not count.
 */
async function othersManage(sql: Sql, projectId: string, personId: string): Promise<boolean> {
  const [row] = await sql<{ yes: boolean }>`
    select exists (
      select 1 from project_member m join project_role r on r.id = m.role_id and r.level = 3
      where m.project_id = ${projectId} and (
        (m.user_id is not null and m.user_id <> ${personId})
        or (m.user_id is null and exists (
          with recursive tree(id) as (
            select coalesce(m.org_id, t.org_id) from (select 1) one
              left join work_team t on t.id = m.team_id and t.archived_at is null
            union
            select o.id from app_org o join tree on o.parent_id = tree.id
          )
          select 1 from tree join app_org_member g on g.org_id = tree.id
          where g.user_id <> ${personId} and (m.team_id is null or exists (
            select 1 from work_team_member x where x.team_id = m.team_id and x.user_id = g.user_id))
        ))
      )
    ) as yes
  `;
  return row?.yes === true;
}

/**
 * Who may correct an entry: its author until it is approved; once it is, whoever manages the
 * project. Nobody passes their own approval, unless they are the only one who manages it.
 */
const mayChange = (entry: EntryRow, me: string, level: number, alone: boolean) =>
  entry.state === "approved"
    ? level >= LEVEL.manage && (entry.user_id !== me || alone)
    : entry.user_id === me;

/** An entry and its package, both held; of somebody else, only for whoever manages. */
async function holdEntry(tx: Sql, actor: Actor, id: string) {
  const [at] = await tx<{ package_id: string }>`
    select package_id from work_time_entry where id = ${id}
  `;
  if (!at) throw gone();
  const row = await holdPackage(tx, actor, at.package_id, LEVEL.work);
  const [entry] = await tx<EntryRow>`
    select * from work_time_entry where id = ${id} and package_id = ${row.id} for update
  `;
  if (!entry || (entry.user_id !== actor.id && row.mine < LEVEL.manage)) throw gone();
  return { row, entry: { ...entry, minutes: Number(entry.minutes) } };
}

const factsOf = (entry: Pick<EntryRow, "spent_on" | "minutes" | "kind" | "note" | "state">) => ({
  day: entry.spent_on,
  minutes: entry.minutes,
  kind: entry.kind,
  note: entry.note,
  state: entry.state,
});

async function writeTimeChange(
  tx: Sql,
  actor: Pick<Actor, "id" | "name">,
  entryId: string,
  kind: "changed" | "approved" | "rejected",
  before: object,
  after: object,
): Promise<void> {
  await tx`
    insert into work_time_change (id, entry_id, at, actor_id, actor_name, kind, before, after)
    values (${randomUUID()}, ${entryId}, ${Date.now()}::bigint, ${actor.id}, ${actor.name}, ${kind},
      ${JSON.stringify(before)}::jsonb, ${JSON.stringify(after)}::jsonb)
  `;
}

// ── Writing ──────────────────────────────────────────────────────────────────

export type NewTime = {
  id: string;
  packageId: string;
  day: string;
  minutes: number;
  kind: string;
  note: string;
};
export type Logged = {
  id: string;
  version: number;
  /** It was there already: sent twice. */
  again: boolean;
  warning: Warning;
  remaining: Remaining;
};

/** Log one's own hours on a package. */
/** What `addTime` looks at, for hours that come from another tool: with the days held too. */
export async function requireTime(
  tx: Sql,
  row: Held,
  userId: string | null,
  day: string,
  minutes: number,
): Promise<void> {
  requireMinutes(minutes);
  if (userId) await holdDays(tx, userId, [day]);
  await requireDay(tx, row, day);
  await requireRoom(tx, userId, day, minutes, "");
}

export async function addTime(sql: Sql, actor: Actor, ask: NewTime): Promise<Logged> {
  const id = ask.id.toLowerCase();
  if (!UUID.test(id)) throw wrong("id", "El id debe ser un UUID.");
  requireMinutes(ask.minutes);
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, ask.packageId, LEVEL.work);
    await holdDays(tx, actor.id, [ask.day]);
    // Whose it is, or where, is not said.
    const [before] = await tx<{ user_id: string | null; package_id: string; version: number }>`
      select user_id, package_id, version from work_time_entry where id = ${id}
    `;
    if (before) {
      if (before.user_id !== actor.id || before.package_id !== row.id) throw used();
      return {
        id,
        version: before.version,
        again: true,
        warning: null,
        remaining: await proposal(tx, row.id, 0),
      };
    }
    await requireDay(tx, row, ask.day);
    const total = await requireRoom(tx, actor.id, ask.day, ask.minutes, id);
    const now = Date.now();
    const made = await tx`
      insert into work_time_entry (id, project_id, package_id, user_id, user_name, spent_on, minutes,
        kind, note, created_at, updated_at)
      values (${id}, ${row.project_id}, ${row.id}, ${actor.id}, ${actor.name}, ${ask.day}::date,
        ${ask.minutes}::integer, ${line(ask.kind, 80)}, ${noteOf(ask.note)}, ${now}::bigint,
        ${now}::bigint)
      on conflict (id) do nothing returning id
    `;
    // Another person's, made with the same id at the same time.
    if (!made[0]) throw used();
    return {
      id,
      version: 1,
      again: false,
      warning: await warningOf(tx, actor.id, ask.day, total),
      remaining: await proposal(tx, row.id, ask.minutes),
    };
  });
}

export type TimePatch = Partial<{ day: string; minutes: number; kind: string; note: string }>;

/** Correct an entry made on `version`: one's own until it is approved; after, whoever manages. */
export async function changeTime(
  sql: Sql,
  actor: Actor,
  ask: { id: string; version: number; patch: TimePatch },
): Promise<{ version: number; warning: Warning; remaining: Remaining }> {
  if (ask.patch.minutes !== undefined) requireMinutes(ask.patch.minutes);
  return sql.transaction(async (tx) => {
    const { row, entry } = await holdEntry(tx, actor, ask.id);
    if (entry.version !== ask.version) throw meanwhile();
    const alone =
      entry.state === "approved" && row.mine >= LEVEL.manage
        ? !(await othersManage(tx, row.project_id, actor.id))
        : false;
    if (!mayChange(entry, actor.id, row.mine, alone))
      throw new ProjectError(
        entry.state !== "approved"
          ? "Esa entrada no es tuya."
          : entry.user_id === actor.id && row.mine >= LEVEL.manage
            ? "Tus propias horas aprobadas las corrige otra persona que dirija el proyecto."
            : "Ya está aprobada: solo la corrige quien dirige el proyecto.",
        "forbidden",
      );
    const next = {
      spent_on: ask.patch.day ?? entry.spent_on,
      minutes: ask.patch.minutes ?? entry.minutes,
      kind: ask.patch.kind === undefined ? entry.kind : line(ask.patch.kind, 80),
      note: ask.patch.note === undefined ? entry.note : noteOf(ask.patch.note),
      // Corrected by its author, a rejected one is asked again.
      state: entry.state === "rejected" ? ("open" as const) : entry.state,
    };
    const counted = entry.state === "rejected" ? 0 : entry.minutes;
    if (JSON.stringify(factsOf(next)) === JSON.stringify(factsOf(entry)))
      return { version: entry.version, warning: null, remaining: await proposal(tx, row.id, 0) };
    let total = 0;
    const timed = next.spent_on !== entry.spent_on || next.minutes !== counted;
    if (timed) {
      await holdDays(tx, entry.user_id ?? "", [entry.spent_on, next.spent_on]);
      if (next.spent_on !== entry.spent_on) await requireDay(tx, row, next.spent_on);
      total = await requireRoom(tx, entry.user_id, next.spent_on, next.minutes, entry.id);
    }
    await tx`
      update work_time_entry set spent_on = ${next.spent_on}::date, minutes = ${next.minutes}::integer,
        kind = ${next.kind}, note = ${next.note}, state = ${next.state}, version = version + 1,
        updated_at = ${Date.now()}::bigint
      where id = ${entry.id}
    `;
    await writeTimeChange(tx, actor, entry.id, "changed", factsOf(entry), factsOf(next));
    const own = entry.user_id === actor.id;
    return {
      version: entry.version + 1,
      // Whose working hours they are is not for others.
      warning: own && timed ? await warningOf(tx, actor.id, next.spent_on, total) : null,
      remaining: await proposal(tx, row.id, next.minutes - counted),
    };
  });
}

/** Take one's own out, while it is not approved. */
export async function removeTime(
  sql: Sql,
  actor: Actor,
  ask: { id: string; version: number },
): Promise<{ remaining: Remaining }> {
  return sql.transaction(async (tx) => {
    const { row, entry } = await holdEntry(tx, actor, ask.id);
    if (entry.version !== ask.version) throw meanwhile();
    if (entry.user_id !== actor.id) throw new ProjectError("Esa entrada no es tuya.", "forbidden");
    if (entry.state === "approved")
      throw new ProjectError("Ya está aprobada: no se puede quitar.", "forbidden");
    await tx`delete from work_time_entry where id = ${entry.id}`;
    const counted = entry.state === "rejected" ? 0 : entry.minutes;
    return { remaining: await proposal(tx, row.id, -counted) };
  });
}

/** Approve or reject several of a project at once: all of them, or none. */
export async function decideTime(
  sql: Sql,
  actor: Actor,
  ask: { projectId: string; approve: boolean; items: { id: string; version: number }[] },
): Promise<{ decided: number }> {
  const ids = [...new Set(ask.items.map((item) => item.id))];
  if (!ids.length) return { decided: 0 };
  return sql.transaction(async (tx) => {
    const [project] = await tx<{ archived_at: number | null; approves_time: boolean }>`
      select archived_at, approves_time from project where id = ${ask.projectId} for key share
    `;
    if (!project) throw missing();
    await requireLevel(tx, actor.id, ask.projectId, LEVEL.manage);
    if (project.archived_at !== null)
      throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
    if (!project.approves_time) throw new ProjectError("Este proyecto no aprueba horas.");
    const rows = await tx<EntryRow>`
      select * from work_time_entry
      where id = any(string_to_array(${ids.join("\n")}, E'\\n')) and project_id = ${ask.projectId}
      order by id for update
    `;
    if (rows.length !== ids.length) throw gone();
    const asked = new Map(ask.items.map((item) => [item.id, item.version]));
    if (rows.some((entry) => entry.version !== asked.get(entry.id)))
      throw new ProjectError(
        "Alguien cambió alguna de estas entradas: mira cómo están ahora.",
        "conflict",
      );
    if (
      rows.some((entry) => entry.user_id === actor.id) &&
      (await othersManage(tx, ask.projectId, actor.id))
    )
      throw new ProjectError(
        "Tus propias horas las aprueba otra persona que dirija el proyecto.",
        "forbidden",
      );
    const to: TimeState = ask.approve ? "approved" : "rejected";
    const moving = rows.filter((entry) => entry.state !== to);
    if (!moving.length) return { decided: 0 };
    const now = Date.now();
    const list = moving.map((entry) => entry.id).join("\n");
    await tx`
      update work_time_entry set state = ${to}, decided_by = ${actor.id}, decided_name = ${actor.name},
        decided_at = ${now}::bigint, version = version + 1, updated_at = ${now}::bigint
      where id = any(string_to_array(${list}, E'\\n'))
    `;
    const changes = moving.map((entry) => ({
      id: randomUUID(),
      entry: entry.id,
      before: factsOf(entry),
      after: { ...factsOf(entry), state: to },
    }));
    await tx`
      insert into work_time_change (id, entry_id, at, actor_id, actor_name, kind, before, after)
      select x->>'id', x->>'entry', ${now}::bigint, ${actor.id}, ${actor.name}, ${to}, x->'before',
        x->'after'
      from jsonb_array_elements(${JSON.stringify(changes)}::jsonb) as x
    `;
    return { decided: moving.length };
  });
}

// ── Reading ──────────────────────────────────────────────────────────────────

export type PackageTime = {
  projectId: string;
  /** Of everybody, but rejected ones; the only figure the rest of the project sees. */
  total: number;
  /** One's own in this package. */
  own: number;
  estimatedMinutes: number | null;
  remainingMinutes: number | null;
  approves: boolean;
  /** The entries are of everybody, with their names: only for who manages. */
  everyone: boolean;
  entries: TimeEntry[];
  more: boolean;
  may: { log: boolean; decide: boolean };
};

/** The hours of a package: its total; one's own; and all with names for who manages it. */
export async function timeOf(
  sql: Sql,
  actor: Actor,
  packageId: string,
  page = 0,
): Promise<PackageTime> {
  const [at] = await sql<{
    project_id: string;
    reserved: boolean;
    deleted: boolean;
    estimated: number | null;
    remaining: number | null;
    archived: boolean;
    approves: boolean;
  }>`
    select w.project_id, w.reserved, w.deleted_at is not null as deleted,
      w.estimated_minutes as estimated, w.remaining_minutes as remaining,
      p.archived_at is not null as archived, p.approves_time as approves
    from work_package w join project p on p.id = w.project_id where w.id = ${packageId}
  `;
  const mine = at ? await levelIn(sql, actor.id, at.project_id) : 0;
  // In the trash, as the package: only for who could bring it back.
  if (!at || !mine || (at.deleted && mine < LEVEL.work)) throw missingPackage();
  await requireSeen(sql, actor, { id: packageId, reserved: at.reserved });
  const everyone = mine >= LEVEL.manage;
  const [sums] = await sql<{ total: number; own: number }>`
    select coalesce(sum(minutes) filter (where state <> 'rejected'), 0)::int as total,
      coalesce(sum(minutes) filter (where state <> 'rejected' and user_id = ${actor.id}), 0)::int
        as own
    from work_time_entry where package_id = ${packageId}
  `;
  const rows = await sql<EntryRow & { corrected: Corrected | null }>`
    select e.*, (select jsonb_build_object('day', c.before->>'day',
        'minutes', (c.before->>'minutes')::int, 'by', c.actor_name, 'at', c.at)
      from work_time_change c where c.entry_id = e.id and c.kind = 'changed'
      order by c.at desc, c.id desc limit 1) as corrected
    from work_time_entry e
    where e.package_id = ${packageId} and (${everyone}::boolean or e.user_id = ${actor.id})
    order by e.spent_on desc, e.created_at desc, e.id
    limit ${PAGE + 1} offset ${Math.max(0, page) * PAGE}
  `;
  const open = !at.archived && !at.deleted;
  const decide = everyone && at.approves && open;
  const alone = everyone ? !(await othersManage(sql, at.project_id, actor.id)) : false;
  return {
    projectId: at.project_id,
    total: Number(sums!.total),
    own: Number(sums!.own),
    estimatedMinutes: at.estimated === null ? null : Number(at.estimated),
    remainingMinutes: at.remaining === null ? null : Number(at.remaining),
    approves: at.approves,
    everyone,
    entries: rows.slice(0, PAGE).map((row) => {
      const entry = { ...row, minutes: Number(row.minutes) };
      const own = entry.user_id === actor.id;
      return {
        id: entry.id,
        day: entry.spent_on,
        minutes: entry.minutes,
        kind: entry.kind,
        note: entry.note,
        state: entry.state,
        version: entry.version,
        mine: own,
        name: everyone && !own ? entry.user_name : null,
        corrected: row.corrected
          ? { ...row.corrected, at: Number(row.corrected.at), minutes: row.corrected.minutes }
          : null,
        may: {
          change: open && mine >= LEVEL.work && mayChange(entry, actor.id, mine, alone),
          remove: open && mine >= LEVEL.work && own && entry.state !== "approved",
          decide: decide && (!own || alone),
        },
      };
    }),
    more: rows.length > PAGE,
    may: { log: open && mine >= LEVEL.work, decide },
  };
}

export type MyEntry = {
  id: string;
  day: string;
  minutes: number;
  kind: string;
  note: string;
  state: TimeState;
  version: number;
  projectId: string;
  projectName: string;
  packageId: string;
  ref: string;
  title: string;
};

/**
 * One's own hours between two days, with their project and package while the person still reaches
 * them. What they no longer reach is «other work»: its minutes by day, and nothing else.
 */
export async function myTime(
  sql: Sql,
  actor: Actor,
  range: { from: string; to: string },
): Promise<{ entries: MyEntry[]; other: { day: string; minutes: number }[]; more: boolean }> {
  if (range.to < range.from) throw new ProjectError("El último día es anterior al primero.");
  if (dayNumber(range.to) - dayNumber(range.from) > 366)
    throw new ProjectError("Pide como mucho un año.");
  const rows = await sql.query<{
    id: string;
    spent_on: string;
    minutes: number;
    kind: string;
    note: string;
    state: TimeState;
    version: number;
    package_id: string | null;
    title: string | null;
    code: string | null;
    number: number | null;
    project_id: string | null;
    project_name: string | null;
  }>(
    `${reachOf("select project_id, level from project_access($1)")}
     select e.id, e.spent_on, e.minutes, e.kind, e.note, e.state, e.version, w.id as package_id,
       w.title, c.code, w.number, p.id as project_id, p.name as project_name
     from work_time_entry e
     left join work_package w on w.id = e.package_id and w.deleted_at is null
       and w.project_id in (select project_id from reach) and ${SEEN}
     left join project p on p.id = w.project_id
     left join project_code c on c.project_id = w.project_id and c.current
     where e.user_id = $1 and e.spent_on between $2::date and $3::date
     order by e.spent_on, e.created_at, e.id limit ${MINE + 1}`,
    [actor.id, range.from, range.to],
  );
  const entries: MyEntry[] = [];
  const other = new Map<string, number>();
  for (const row of rows.slice(0, MINE)) {
    if (row.package_id === null || row.code === null) {
      other.set(row.spent_on, (other.get(row.spent_on) ?? 0) + Number(row.minutes));
      continue;
    }
    entries.push({
      id: row.id,
      day: row.spent_on,
      minutes: Number(row.minutes),
      kind: row.kind,
      note: row.note,
      state: row.state,
      version: row.version,
      projectId: row.project_id!,
      projectName: row.project_name ?? "",
      packageId: row.package_id,
      ref: formatRef(row.code, Number(row.number)),
      title: row.title ?? "",
    });
  }
  return {
    entries,
    other: [...other].map(([day, minutes]) => ({ day, minutes })),
    more: rows.length > MINE,
  };
}
