import { randomUUID } from "node:crypto";
import { addDays, dayNumber } from "@/domain/calendar/time";
import { capacityOf } from "@/domain/projects/load";
import { formatRef } from "@/domain/projects/refs";
import {
  LAST,
  MOST_DAYS,
  velocityOf,
  type DayFigures,
  type Figures,
  type Velocity,
} from "@/domain/projects/sprint";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  levelIn,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { daysOfEach, daysOfProject } from "./calendars.ts";
import { cleanName } from "./catalog.ts";
import { longText, reachOf, SEEN } from "./packages.ts";
import { daysKept, figuresOf, keepDay, lastEnded } from "./sprint-days.ts";

/**
 * The sprints of a project (docs/PROJECTS-SCHEDULING.md, section 10): a time with a goal, and what
 * goes in it. It has two dates and gives none: putting a package in one moves nothing of the plan.
 */

export type SprintState = "planned" | "active" | "done";
export type Sprint = {
  id: string;
  name: string;
  goal: string;
  startDate: string | null;
  endDate: string | null;
  state: SprintState;
  capacityPoints: number | null;
  startedAt: number | null;
  endedAt: number | null;
  version: number;
  /** Of one that ended, as it was left. */
  figures: Figures;
};
type Row = Omit<Sprint, "figures">;

const COLUMNS = `s.id, s.name, s.goal, s.start_date::text as "startDate", s.end_date::text as "endDate",
  s.state, s.capacity_points as "capacityPoints", s.started_at as "startedAt", s.ended_at as "endedAt",
  s.version`;
const time = (at: number | null) => (at === null ? null : Number(at));
const readRow = (row: Row): Row => ({
  ...row,
  startedAt: time(row.startedAt),
  endedAt: time(row.endedAt),
  version: Number(row.version),
});

export type Sprints = {
  sprints: Sprint[];
  /** What the team finishes in one, on average. */
  velocity: Velocity | null;
  /** Open packages in none, of those the reader sees, and how many of them have no points. */
  backlog: { packages: number; unpointed: number };
  may: { manage: boolean; work: boolean };
};

const withFigures = async (sql: Sql, rows: Row[]): Promise<Sprint[]> => {
  const now = await figuresOf(
    sql,
    rows.map((row) => row.id),
  );
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      figures:
        (row.state === "done" ? (await daysKept(sql, row.id)).at(-1) : null) ?? now.get(row.id)!,
    })),
  );
};

export async function readSprints(sql: Sql, actor: Actor, projectId: string): Promise<Sprints> {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  // The last ones that ended: the rest are in the filters of the work.
  const rows = await sql.query<Row>(
    `select ${COLUMNS} from project_sprint s where s.project_id = $1
     order by s.state = 'done', s.state = 'planned', case when s.state = 'done' then -s.ended_at end,
       s.start_date nulls last, s.created_at, s.id limit 60`,
    [projectId],
  );
  const [backlog] = await sql.query<{ packages: number; unpointed: number }>(
    `${reachOf("select project_id, level from project_access($1) where project_id = $2")}
     select count(*)::int as packages, count(*) filter (where w.story_points is null)::int as unpointed
     from work_package w where w.project_id = $2 and w.sprint_id is null and w.deleted_at is null
       and w.closed_at is null and ${SEEN}`,
    [actor.id, projectId],
  );
  const [project] = await sql<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
  `;
  return {
    sprints: await withFigures(sql, rows.map(readRow)),
    velocity: velocityOf(await lastEnded(sql, projectId, LAST)),
    backlog: {
      packages: Number(backlog?.packages ?? 0),
      unpointed: Number(backlog?.unpointed ?? 0),
    },
    may: {
      manage: level >= LEVEL.manage && !project?.archived,
      work: level >= LEVEL.work && !project?.archived,
    },
  };
}

export type ScopeChange = {
  at: number;
  by: string;
  packageId: string;
  ref: string;
  title: string;
  into: boolean;
};
export type SprintRead = {
  projectId: string;
  sprint: Sprint;
  retro: string;
  today: string;
  /** From its first day to its last, or to today if it goes on after it. */
  range: { from: string; to: string } | null;
  /** Whether each of those days is worked; empty, nobody said. */
  worked: boolean[];
  days: DayFigures[];
  /** What came in and went out since it started, of what the reader sees. */
  changes: ScopeChange[];
  moreChanges: boolean;
  /** Open packages whose planned end is after the sprint, of those the reader sees. */
  after: { id: string; ref: string; title: string; endDate: string }[];
  /** Open, and without an estimate. */
  unestimated: number;
  /** Hours of its people from today to its end, only for who manages: it is about people. */
  capacity: { people: number; minutes: number; without: number } | null;
};

const gone = () => new ProjectError("Ese sprint no existe o no tienes acceso.", "missing");
const CHANGES = 200;

async function sprintAt(sql: Sql, actor: Pick<Actor, "id">, id: string) {
  const [row] = await sql.query<Row & { projectId: string; retro: string }>(
    `select ${COLUMNS}, s.project_id as "projectId", s.retro from project_sprint s where s.id = $1`,
    [id],
  );
  const level = row ? await levelIn(sql, actor.id, row.projectId) : 0;
  if (!row || !level) throw gone();
  const { projectId, retro, ...rest } = row;
  return { projectId, retro, row: readRow(rest), level };
}

export async function readSprint(sql: Sql, actor: Actor, id: string): Promise<SprintRead> {
  const { projectId, retro, row, level } = await sprintAt(sql, actor, id);
  const [sprint] = await withFigures(sql, [row]);
  const calendar = await daysOfProject(sql, projectId);
  const { today } = calendar;
  const kept = await daysKept(sql, id);
  // Today is what there is now, not what there was some minutes ago.
  const days =
    row.state === "active"
      ? [...kept.filter((one) => one.day !== today), { day: today, ...sprint!.figures }]
      : kept;
  const from = [row.startDate, days[0]?.day].filter((day) => day != null).sort()[0];
  const last = [row.endDate, days.at(-1)?.day]
    .filter((day) => day != null)
    .sort()
    .at(-1);
  const range =
    from && last
      ? {
          from,
          to: dayNumber(last) - dayNumber(from) < MOST_DAYS ? last : addDays(from, MOST_DAYS),
        }
      : null;
  const compiled = range && calendar.compile(range);
  const reach = reachOf("select project_id, level from project_access($1) where project_id = $2");
  const changes = row.startedAt
    ? await sql.query<{
        at: number;
        by: string;
        package_id: string;
        code: string;
        number: number;
        title: string;
        into: boolean;
      }>(
        `${reach}
         select h.at, h.actor_name as by, h.package_id, c.code, w.number, w.title,
           x.value ->> 'to' is not distinct from $3 as into
         from work_change h cross join jsonb_array_elements(h.changes) x
         join work_package w on w.id = h.package_id and w.deleted_at is null
         join project_code c on c.project_id = w.project_id and c.current
         where h.project_id = $2 and h.at > $4::bigint and h.at < $5::bigint
           and x.value ->> 'field' = 'sprintId' and $3 in (x.value ->> 'to', x.value ->> 'from')
           and ${SEEN}
         order by h.id desc limit ${CHANGES + 1}`,
        [actor.id, projectId, id, row.startedAt, row.endedAt ?? Date.now() + 60_000],
      )
    : [];
  const open = await sql.query<{
    id: string;
    code: string;
    number: number;
    title: string;
    end_date: string | null;
    unestimated: boolean;
  }>(
    `${reach}
     select w.id, c.code, w.number, w.title, w.end_date::text as end_date,
       w.estimated_minutes is null and w.remaining_minutes is null as unestimated
     from work_package w join project_code c on c.project_id = w.project_id and c.current
     where w.project_id = $2 and w.sprint_id = $3 and w.deleted_at is null and w.closed_at is null
       and ${SEEN} order by w.end_date, w.number`,
    [actor.id, projectId, id],
  );
  return {
    projectId,
    sprint: sprint!,
    retro,
    today,
    range,
    worked: compiled
      ? Array.from(compiled.minutes, (minutes) => minutes > 0).slice(
          0,
          dayNumber(range!.to) - dayNumber(range!.from) + 1,
        )
      : [],
    days,
    changes: changes.slice(0, CHANGES).map((one) => ({
      at: Number(one.at),
      by: one.by,
      packageId: one.package_id,
      ref: formatRef(one.code, Number(one.number)),
      title: one.title,
      into: one.into,
    })),
    moreChanges: changes.length > CHANGES,
    after: open.flatMap((one) =>
      row.endDate && one.end_date && one.end_date > row.endDate
        ? [
            {
              id: one.id,
              ref: formatRef(one.code, Number(one.number)),
              title: one.title,
              endDate: one.end_date,
            },
          ]
        : [],
    ),
    unestimated: open.filter((one) => one.unestimated).length,
    capacity:
      level >= LEVEL.manage && row.state !== "done" ? await capacityFor(sql, row, today) : null,
  };
}

/** The hours that those with something open in it have, from today to its end. */
async function capacityFor(sql: Sql, sprint: Row, today: string) {
  if (!sprint.startDate || !sprint.endDate || sprint.endDate < today) return null;
  const people = await sql<{ id: string }>`
    select distinct assignee_id as id from work_package
    where sprint_id = ${sprint.id} and assignee_id is not null and deleted_at is null
      and closed_at is null
  `;
  const range = { from: sprint.startDate > today ? sprint.startDate : today, to: sprint.endDate };
  const each = await daysOfEach(
    sql,
    people.map((one) => one.id),
    range,
  );
  const length = dayNumber(range.to) - dayNumber(range.from) + 1;
  let minutes = 0;
  for (const { days, reserved } of each.values())
    for (let day = 0; day < length; day += 1) minutes += capacityOf(days.minutes[day]!, reserved);
  return { people: people.length, minutes, without: people.length - each.size };
}

// ── Changing them ────────────────────────────────────────────────────────────

const changedMeanwhile = () =>
  new ProjectError(
    "Alguien lo cambió mientras lo editabas. Mira cómo está ahora y repite tu cambio.",
    "conflict",
  );

/** A sprint of a project that is held: nobody changes its packages meanwhile. */
async function holdSprint(tx: Sql, actor: Actor, id: string, level: 2 | 3 = LEVEL.manage) {
  const [at] = await tx<{ project_id: string }>`
    select project_id from project_sprint where id = ${id}
  `;
  if (!at || !(await levelIn(tx, actor.id, at.project_id))) throw gone();
  await holdOpenProject(tx, at.project_id);
  await requireLevel(tx, actor.id, at.project_id, level);
  const [row] = await tx.query<Row>(`select ${COLUMNS} from project_sprint s where s.id = $1`, [
    id,
  ]);
  if (!row) throw gone();
  return { projectId: at.project_id, row: readRow(row) };
}

export type SprintInput = {
  name: string;
  goal: string;
  startDate: string | null;
  endDate: string | null;
  capacityPoints: number | null;
};

const checkDates = ({ startDate, endDate }: Pick<SprintInput, "startDate" | "endDate">) => {
  if (!startDate || !endDate) return;
  if (endDate < startDate) throw new ProjectError("La fecha de fin es anterior a la de inicio.");
  if (dayNumber(endDate) - dayNumber(startDate) >= MOST_DAYS)
    throw new ProjectError("Un sprint dura como mucho un año.");
};

export function saveSprint(
  sql: Sql,
  actor: Actor,
  input: SprintInput & { projectId: string; id?: string; version?: number },
): Promise<string> {
  const name = cleanName(input.name);
  const goal = longText(input.goal).slice(0, 2000);
  checkDates(input);
  return sql.transaction(async (tx) => {
    if (!input.id) {
      await holdOpenProject(tx, input.projectId);
      await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
      const id = randomUUID();
      await tx`
        insert into project_sprint (id, project_id, name, goal, start_date, end_date,
          capacity_points, created_at)
        values (${id}, ${input.projectId}, ${name}, ${goal}, ${input.startDate}::date,
          ${input.endDate}::date, ${input.capacityPoints}::integer, ${Date.now()}::bigint)
      `;
      await writeChange(tx, input.projectId, actor, "sprint-saved", [{ field: "name", to: name }]);
      return id;
    }
    const { projectId, row } = await holdSprint(tx, actor, input.id);
    if (projectId !== input.projectId) throw gone();
    if (row.version !== input.version) throw changedMeanwhile();
    if (row.state === "done") throw new ProjectError("Ese sprint ya terminó: no se cambia.");
    if (row.state === "active" && (!input.startDate || !input.endDate))
      throw new ProjectError("Un sprint en marcha tiene sus dos fechas.");
    await tx`
      update project_sprint set name = ${name}, goal = ${goal}, start_date = ${input.startDate}::date,
        end_date = ${input.endDate}::date, capacity_points = ${input.capacityPoints}::integer,
        version = version + 1
      where id = ${row.id}
    `;
    // What changes while it is under way is part of what happened in it.
    await writeChange(tx, projectId, actor, "sprint-saved", [
      { field: "name", to: name },
      ...(row.startDate !== input.startDate
        ? [{ field: "startDate", from: row.startDate, to: input.startDate }]
        : []),
      ...(row.endDate !== input.endDate
        ? [{ field: "endDate", from: row.endDate, to: input.endDate }]
        : []),
    ]);
    return row.id;
  });
}

export function startSprint(sql: Sql, actor: Actor, id: string, version: number): Promise<string> {
  return sql.transaction(async (tx) => {
    const { projectId, row } = await holdSprint(tx, actor, id);
    if (row.version !== version) throw changedMeanwhile();
    if (row.state !== "planned") throw new ProjectError("Ese sprint ya empezó.", "conflict");
    if (!row.startDate || !row.endDate)
      throw new ProjectError("Pon primero cuándo empieza y cuándo termina.");
    const { today } = await daysOfProject(tx, projectId);
    if (row.endDate < today)
      throw new ProjectError("Ya pasó la fecha en que termina: cámbiala antes de empezarlo.");
    const [other] = await tx<{ name: string }>`
      select name from project_sprint where project_id = ${projectId} and state = 'active'
    `;
    if (other) throw new ProjectError("Ya hay un sprint en marcha: termínalo antes.", "conflict");
    await tx`
      update project_sprint set state = 'active', started_at = ${Date.now()}::bigint,
        version = version + 1 where id = ${id}
    `;
    await keepDay(tx, [id], today);
    await writeChange(tx, projectId, actor, "sprint-started", [{ field: "name", to: row.name }]);
    return projectId;
  });
}

/** What is open in one goes to another or to the backlog, each with its history. */
async function moveOpen(tx: Sql, actor: Actor, projectId: string, from: string, to: string | null) {
  const now = Date.now();
  const change = JSON.stringify([{ field: "sprintId", from, to }]);
  const [moved] = await tx<{ n: number }>`
    with gone as (
      update work_package set sprint_id = ${to}, version = version + 1, updated_at = ${now}::bigint
      where sprint_id = ${from} and closed_at is null and deleted_at is null
      returning id, version
    ), void as (
      update work_approval set state = 'void', ended_at = ${now}::bigint
      where state = 'waiting' and package_id in (select id from gone)
    ), told as (
      insert into work_change (project_id, at, actor_id, actor_name, kind, changes, package_id, version)
      select ${projectId}, ${now}::bigint, ${actor.id}, ${actor.name}, 'updated', ${change}::jsonb,
        id, version from gone
    )
    select count(*)::int as n from gone
  `;
  // In the trash nobody reads it: it comes back to the backlog.
  await tx`update work_package set sprint_id = null
    where sprint_id = ${from} and closed_at is null and deleted_at is not null`;
  return Number(moved!.n);
}

/** End it: its last figures are kept before what is open leaves it. */
export function endSprint(
  sql: Sql,
  actor: Actor,
  ask: { id: string; version: number; to: string | null },
): Promise<{ projectId: string; moved: number }> {
  return sql.transaction(async (tx) => {
    const { projectId, row } = await holdSprint(tx, actor, ask.id);
    if (row.version !== ask.version) throw changedMeanwhile();
    if (row.state !== "active") throw new ProjectError("Ese sprint no está en marcha.", "conflict");
    if (ask.to) {
      const [other] = await tx`
        select 1 from project_sprint where id = ${ask.to} and project_id = ${projectId}
          and state = 'planned'
      `;
      if (!other) throw new ProjectError("Ese sprint no existe en el proyecto o ya terminó.");
    }
    await keepDay(tx, [row.id], (await daysOfProject(tx, projectId)).today);
    // Ended before they leave: that they go is not a change of what it had to do.
    await tx`
      update project_sprint set state = 'done', ended_at = ${Date.now()}::bigint,
        version = version + 1 where id = ${row.id}
    `;
    const moved = await moveOpen(tx, actor, projectId, row.id, ask.to);
    await writeChange(tx, projectId, actor, "sprint-ended", [{ field: "name", to: row.name }]);
    return { projectId, moved };
  });
}

/** Take out one that did not start; what was in it goes back to the backlog. */
export function removeSprint(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<{ projectId: string; moved: number }> {
  return sql.transaction(async (tx) => {
    const { projectId, row } = await holdSprint(tx, actor, id);
    if (row.state !== "planned")
      throw new ProjectError("Solo se quita un sprint que no ha empezado.", "conflict");
    const moved = await moveOpen(tx, actor, projectId, id, null);
    await tx`delete from project_sprint where id = ${id}`;
    await writeChange(tx, projectId, actor, "sprint-removed", [
      { field: "name", from: row.name, to: null },
    ]);
    return { projectId, moved };
  });
}

/** What the team learnt: whoever works in the project writes it, also once it ended. */
export function writeRetro(
  sql: Sql,
  actor: Actor,
  ask: { id: string; version: number; text: string },
): Promise<string> {
  return sql.transaction(async (tx) => {
    const { projectId, row } = await holdSprint(tx, actor, ask.id, LEVEL.work);
    if (row.version !== ask.version) throw changedMeanwhile();
    if (row.state === "planned") throw new ProjectError("Ese sprint todavía no ha empezado.");
    await tx`
      update project_sprint set retro = ${longText(ask.text)}, version = version + 1
      where id = ${row.id}
    `;
    await writeChange(tx, projectId, actor, "sprint-retro", [{ field: "name", to: row.name }]);
    return projectId;
  });
}
