import { randomUUID } from "node:crypto";
import { dayNumber } from "@/domain/calendar/time";
import { daysUntil, type CompiledCalendar } from "@/domain/projects/calendar";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { LEVEL, missing, ProjectError, requireLevel, writeChange, type Actor } from "./access.ts";
import { daysOfProject } from "./calendars.ts";
import { cleanName } from "./catalog.ts";
import { holdTree } from "./packages.ts";

/**
 * The baselines of a project (docs/PROJECTS-SCHEDULING.md, 5.3): the figures of its plan at one
 * moment, to compare with those of now. Never changed; deleted whole, with a reason.
 */

export const BASELINES_MOST = 20;
/** How many of each group a comparison names; it always counts those that may be seen. */
const SHOWN = 500;
/** More than this between the first and the last day is not a calendar to compile. */
const MOST_DAYS = 40_000;

export type Kind = "task" | "summary" | "milestone";
export type Baseline = {
  id: string;
  name: string;
  reason: string;
  /** The last day of the plan then. */
  finish: string | null;
  zone: string;
  by: string;
  at: number;
};

const BASELINE = `b.id, b.name, b.reason, b.end_date as finish, b.time_zone as zone,
  b.created_by_name as by, b.created_at as at`;
const shown = (row: Baseline): Baseline => ({ ...row, at: Number(row.at) });

/** The baselines of a project, the latest first. */
export async function listBaselines(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
): Promise<Baseline[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const rows = await sql.query<Baseline>(
    `select ${BASELINE} from project_baseline b where b.project_id = $1
     order by b.created_at desc, b.id`,
    [projectId],
  );
  return rows.map(shown);
}

const cleanReason = (reason: string) => {
  const clean = reason.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (!clean) throw new ProjectError("Escribe el motivo.");
  return clean;
};

/** Its row before its tree, as the plan holds them: nothing moves while it is copied. */
async function holdForBaseline(tx: Sql, actor: Pick<Actor, "id">, projectId: string) {
  const [project] = await tx<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
    for no key update
  `;
  if (!project) throw missing();
  await holdTree(tx, projectId);
  await requireLevel(tx, actor.id, projectId, LEVEL.manage);
  if (project.archived)
    throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
}

/** Working days from the first to the last, both in; a milestone has none. */
function workedDays(
  days: CompiledCalendar | null,
  kind: Kind,
  start: string | null,
  finish: string | null,
): number | null {
  if (kind === "milestone") return 0;
  if (!days || !start || !finish) return null;
  return Math.max(0, daysUntil(days, dayNumber(finish) + 1) - daysUntil(days, dayNumber(start)));
}

/** The calendar of the project now, over these days; null if there is none or they are too far. */
async function calendarFor(
  sql: Sql,
  projectId: string,
  dates: Iterable<string | null>,
): Promise<{ days: CompiledCalendar | null; zone: string }> {
  const calendar = await daysOfProject(sql, projectId);
  const known = [...dates].filter((day): day is string => day !== null).sort();
  const [from, to] = [known[0], known.at(-1)];
  if (!from || !to || dayNumber(to) - dayNumber(from) > MOST_DAYS)
    return { days: null, zone: calendar.zone };
  return { days: calendar.compile({ from, to }), zone: calendar.zone };
}

/** What a package is planned as: one with others inside is a summary, whatever its type. */
const KIND = `case when exists (select 1 from work_package c where c.project_id = w.project_id
    and c.parent_id = w.id and c.deleted_at is null)
  then 'summary' when t.planning = 'milestone' then 'milestone' else 'task' end`;
/** The last day of the plan as it is written, without what is cancelled. */
const FINISH = `select max(w.end_date) as finish from work_package w join work_choice s on s.id = w.status_id
  where w.project_id = $1 and w.deleted_at is null and s.category <> 'cancelled'`;

/** Copy the plan as it is now, out of the trash. Neither documents nor descriptions. */
export async function makeBaseline(
  sql: Sql,
  actor: Actor,
  projectId: string,
  input: { name: string; reason: string },
): Promise<{ id: string; name: string }> {
  const name = cleanName(input.name);
  const reason = cleanReason(input.reason);
  return sql.transaction(async (tx) => {
    await holdForBaseline(tx, actor, projectId);
    const [made] = await tx<{ count: number }>`
      select count(*)::int as count from project_baseline where project_id = ${projectId}
    `;
    if (Number(made?.count ?? 0) >= BASELINES_MOST)
      throw new ProjectError(
        "Un proyecto guarda como mucho 20 líneas base: elimina alguna antes.",
        "conflict",
      );
    // Held until it is copied: the days worked out are those of the dates written.
    const rows = await tx.query<{
      id: string;
      kind: Kind;
      start: string | null;
      finish: string | null;
    }>(
      `select w.id, ${KIND} as kind, coalesce(w.start_date, w.end_date) as start, w.end_date as finish
       from work_package w join work_type t on t.id = w.type_id
       where w.project_id = $1 and w.deleted_at is null order by w.id for share of w`,
      [projectId],
    );
    const { days, zone } = await calendarFor(
      tx,
      projectId,
      rows.flatMap((row) => [row.start, row.finish]),
    );
    const worked = JSON.stringify(
      Object.fromEntries(
        rows.map((row) => [row.id, workedDays(days, row.kind, row.start, row.finish)]),
      ),
    );
    const id = randomUUID();
    await tx.query(
      `insert into project_baseline (id, project_id, name, reason, end_date, time_zone, created_by,
         created_by_name, created_at)
       select $2, $1, $3, $4, (${FINISH}), $5, $6, $7, $8::bigint`,
      [projectId, id, name, reason, zone, actor.id, actor.name, Date.now()],
    );
    await tx.query(
      `insert into project_baseline_item (baseline_id, package_id, number, title, parent_id, kind,
         start_date, end_date, duration_days, estimated_minutes, reserved)
       select $2, w.id, w.number, w.title, w.parent_id, ${KIND}, coalesce(w.start_date, w.end_date),
         w.end_date, coalesce((($3::jsonb)->>w.id)::integer, w.duration_days), w.estimated_minutes,
         w.reserved
       from work_package w join work_type t on t.id = w.type_id
       where w.project_id = $1 and w.deleted_at is null`,
      [projectId, id, worked],
    );
    await tx.query(
      `insert into project_baseline_dependency (baseline_id, from_id, to_id, type, lag, lag_unit)
       select $2, d.from_id, d.to_id, d.type, d.lag, d.lag_unit from work_dependency d
       join work_package w on w.id = d.to_id and w.project_id = $1 and w.deleted_at is null
       join work_package f on f.id = d.from_id and f.deleted_at is null`,
      [projectId, id],
    );
    await writeChange(tx, projectId, actor, "baseline-made", [{ field: "name", to: name }]);
    return { id, name };
  });
}

/** Deleted whole, by who manages the project; the reason goes to the audit. */
export async function removeBaseline(
  sql: Sql,
  actor: Actor,
  projectId: string,
  input: { id: string; reason: string },
): Promise<{ name: string; reason: string }> {
  const reason = cleanReason(input.reason);
  return sql.transaction(async (tx) => {
    await holdForBaseline(tx, actor, projectId);
    const [gone] = await tx<{ name: string }>`
      delete from project_baseline where id = ${input.id} and project_id = ${projectId}
      returning name
    `;
    if (!gone) throw missingBaseline();
    await writeChange(tx, projectId, actor, "baseline-removed", [{ field: "name", to: gone.name }]);
    return { name: gone.name, reason };
  });
}

const missingBaseline = () => new ProjectError("Esa línea base no existe.", "missing");

// ── Comparing it ─────────────────────────────────────────────────────────────

/** The figures of a package, then or now. */
export type Figures = {
  start: string | null;
  finish: string | null;
  /** Working days. */
  days: number | null;
  minutes: number | null;
};
/** Now − then: start and finish in calendar days, duration in working days, effort in minutes. */
export type Variance = {
  start: number | null;
  finish: number | null;
  days: number | null;
  minutes: number | null;
};
type Named = { id: string; ref: string; title: string; kind: Kind };
export type ComparedRow = Named & { then: Figures; now: Figures; variance: Variance };
export type GoneRow = Named & {
  then: Figures;
  /** Moved to another project, in the trash, or deleted for good. */
  why: "moved" | "trash" | "deleted";
};
export type AddedRow = Named & { now: Figures };
export type Comparison = {
  baseline: Baseline;
  finish: { then: string | null; now: string | null; variance: number | null };
  changed: ComparedRow[];
  /** Of what may be seen; the lists name at most 500 of each. */
  counts: { changed: number; same: number; added: number; gone: number };
  added: AddedRow[];
  gone: GoneRow[];
  /** There is something who asks may not see: not what, nor how much. */
  hidden: boolean;
};

type ItemRow = {
  package_id: string;
  number: number;
  title: string;
  kind: Kind;
  start: string | null;
  finish: string | null;
  days: number | null;
  minutes: number | null;
  reserved: boolean;
};
type NowRow = {
  id: string;
  project_id: string;
  code: string;
  number: number;
  title: string;
  kind: Kind;
  start: string | null;
  finish: string | null;
  minutes: number | null;
  trashed: boolean;
  seen: boolean;
};

/** Each one as it was and as it is, and only what who asks may see now. */
type Read = {
  baseline: Baseline;
  code: string;
  both: { then: ItemRow; now: NowRow }[];
  added: NowRow[];
  gone: { then: ItemRow; now: NowRow | null }[];
  hidden: boolean;
};

async function readBaseline(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  baselineId: string,
): Promise<Read> {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [baseline] = await sql.query<Baseline>(
    `select ${BASELINE} from project_baseline b where b.id = $1 and b.project_id = $2`,
    [baselineId, projectId],
  );
  if (!baseline) throw missingBaseline();
  const [project] = await sql<{ code: string }>`
    select code from project_code where project_id = ${projectId} and current
  `;
  if (!project) throw missing();
  const items = await sql<ItemRow>`
    select package_id, number, title, kind, start_date as start, end_date as finish,
      duration_days as days, estimated_minutes as minutes, reserved
    from project_baseline_item where baseline_id = ${baselineId} order by number, package_id
  `;
  // Those of then wherever they are now, and those of the project now; each by its access of now.
  const now = await sql.query<NowRow>(
    `with reach as materialized (select project_id from project_access($1))
     select w.id, w.project_id, c.code, w.number, w.title, ${KIND} as kind,
       coalesce(w.start_date, w.end_date) as start, w.end_date as finish,
       w.estimated_minutes as minutes, w.deleted_at is not null as trashed,
       (w.project_id in (select project_id from reach)
         and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut($1)))
        or work_reserved_for(w.id, $1))) as seen
     from work_package w join work_type t on t.id = w.type_id
     join project_code c on c.project_id = w.project_id and c.current
     where (w.project_id = $2 and w.deleted_at is null)
       or w.id in (select package_id from project_baseline_item where baseline_id = $3)`,
    [actor.id, projectId, baselineId],
  );
  const byId = new Map(now.map((row) => [row.id, row]));
  const read: Read = {
    baseline: shown(baseline),
    code: project.code,
    both: [],
    added: [],
    gone: [],
    hidden: false,
  };
  const was = new Set<string>();
  for (const then of items) {
    was.add(then.package_id);
    const found = byId.get(then.package_id);
    const here = found && found.project_id === projectId && !found.trashed;
    // Deleted for good: who manages it sees what it was, unless it was reserved.
    const seen = found ? found.seen : level >= LEVEL.manage && !then.reserved;
    if (!seen) read.hidden = true;
    else if (here) read.both.push({ then, now: found });
    else read.gone.push({ then, now: found ?? null });
  }
  for (const row of now)
    if (row.project_id === projectId && !row.trashed && !was.has(row.id)) {
      if (row.seen) read.added.push(row);
      else read.hidden = true;
    }
  read.added.sort((a, b) => Number(a.number) - Number(b.number));
  return read;
}

const between = (from: string | null, to: string | null) =>
  from && to ? dayNumber(to) - dayNumber(from) : null;
const minus = (now: number | null, then: number | null) =>
  now !== null && then !== null ? now - then : null;
const thenOf = (row: ItemRow): Figures => ({
  start: row.start,
  finish: row.finish,
  days: row.days === null ? null : Number(row.days),
  minutes: row.minutes === null ? null : Number(row.minutes),
});
const nowOf = (row: NowRow, days: CompiledCalendar | null): Figures => ({
  start: row.start,
  finish: row.finish,
  days: workedDays(days, row.kind, row.start, row.finish),
  minutes: row.minutes === null ? null : Number(row.minutes),
});
const same = (a: Figures, b: Figures) =>
  a.start === b.start && a.finish === b.finish && a.days === b.days && a.minutes === b.minutes;

/** The baseline against the plan as it is now, by package. It writes nothing. */
export async function compareBaseline(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  baselineId: string,
): Promise<Comparison> {
  const read = await readBaseline(sql, actor, projectId, baselineId);
  const nows = [...read.both.map((one) => one.now), ...read.added];
  const { days } = await calendarFor(
    sql,
    projectId,
    nows.flatMap((row) => [row.start, row.finish]),
  );
  const changed: ComparedRow[] = [];
  let kept = 0;
  for (const { then, now } of read.both) {
    const [before, after] = [thenOf(then), nowOf(now, days)];
    if (same(before, after)) kept += 1;
    else
      changed.push({
        id: now.id,
        ref: formatRef(now.code, Number(now.number)),
        title: now.title,
        kind: now.kind,
        then: before,
        now: after,
        variance: {
          start: between(before.start, after.start),
          finish: between(before.finish, after.finish),
          days: minus(after.days, before.days),
          minutes: minus(after.minutes, before.minutes),
        },
      });
  }
  const gone = read.gone.map(({ then, now }): GoneRow => {
    // Moved, it is named as it is called there; deleted, as it was called here.
    const [code, number, title] =
      now?.project_id !== projectId && now
        ? [now.code, now.number, now.title]
        : [read.code, then.number, now?.title ?? then.title];
    return {
      id: then.package_id,
      ref: formatRef(code, Number(number)),
      title,
      kind: then.kind,
      then: thenOf(then),
      why: !now ? "deleted" : now.project_id !== projectId ? "moved" : "trash",
    };
  });
  const [current] = await sql.query<{ finish: string | null }>(FINISH, [projectId]);
  const finishNow = current?.finish ?? null;
  return {
    baseline: read.baseline,
    finish: {
      then: read.baseline.finish,
      now: finishNow,
      variance: between(read.baseline.finish, finishNow),
    },
    changed: changed.slice(0, SHOWN),
    counts: {
      changed: changed.length,
      same: kept,
      added: read.added.length,
      gone: gone.length,
    },
    added: read.added.slice(0, SHOWN).map((row) => ({
      id: row.id,
      ref: formatRef(row.code, Number(row.number)),
      title: row.title,
      kind: row.kind,
      now: nowOf(row, days),
    })),
    gone: gone.slice(0, SHOWN),
    hidden: read.hidden,
  };
}

/** The dates of then of what who asks may see now, by package: for the Gantt. */
export async function baselineDates(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  baselineId: string,
): Promise<Map<string, { start: string; finish: string }>> {
  const read = await readBaseline(sql, actor, projectId, baselineId);
  const dates = new Map<string, { start: string; finish: string }>();
  for (const { then } of [...read.both, ...read.gone])
    if (then.start && then.finish)
      dates.set(then.package_id, { start: then.start, finish: then.finish });
  return dates;
}
