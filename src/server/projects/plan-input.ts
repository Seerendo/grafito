import { dayNumber, local } from "@/domain/calendar/time";
import type { CompiledCalendar } from "@/domain/projects/calendar";
import { lockedIn, readFlow, type Category } from "@/domain/projects/flow";
import { formatRef } from "@/domain/projects/refs";
import {
  planRange,
  schedule,
  unsound,
  type Dependency,
  type Plan,
  type PlanFailure,
  type PlanInput,
  type PlanItem,
} from "@/domain/projects/schedule";
import type { Sql } from "@/lib/db";
import { missing, ProjectError, type Actor } from "./access.ts";
import type { PackageType } from "./packages.ts";
import { daysOfPeople, daysOfProject, personKey } from "./calendars.ts";

/** What the engine asks of a project: its packages, what waits for what, and the days worked. */

/** More than this in one project would stop the server while it is worked out. */
export const PLANNED_MOST = 10_000;
export type PlanRow = {
  id: string;
  number: number;
  version: number;
  title: string;
  parent_id: string | null;
  planning: PackageType["planning"];
  category: Category;
  schedule_mode: "manual" | "auto";
  duration_days: number | null;
  duration_from: "fixed" | "effort";
  not_before: string | null;
  actual_start: string | null;
  actual_end: string | null;
  estimated_minutes: number | null;
  allocation_percent: number;
  assignee_id: string | null;
  start_date: string | null;
  end_date: string | null;
  deadline: string | null;
  closed_at: number | null;
  /** The flow keeps its dates as they are in the state it is in. */
  held: boolean;
  /** Whether who asks may know of it. */
  seen: boolean;
};
export type Loaded = {
  code: string;
  rows: Map<string, PlanRow>;
  links: Dependency[];
  /** Its packages, and those of other projects that hold them. */
  items: PlanItem[];
  start: string;
  zone: string;
  today: string;
  /** Null: nobody said which days are worked. */
  /** Its dates are too far from each other to be worked out. */
  tooFar: boolean;
  days: CompiledCalendar | null;
  input: PlanInput | null;
  calendarChangedAt: number;
  plannedAt: number | null;
  plannedFrom: string | null;
};

const MOST_DAYS = 40_000;
export const LINK = `d.id, d.from_id as "from", d.to_id as "to", d.type, d.lag, d.lag_unit as "lagUnit"`;

export async function loadPlan(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  /** The day to plan what is left from; null, none; without it, the one it had. */
  from?: string | null,
): Promise<Loaded> {
  const [project] = await sql<{
    code: string;
    start: string | null;
    planned_at: number | null;
    planned_from: string | null;
  }>`
    select c.code, p.start_date as start, p.planned_at, p.planned_from from project p
    join project_code c on c.project_id = p.id and c.current where p.id = ${projectId}
  `;
  if (!project) throw missing();
  // The day it was planned from stays, or the next change would take everything back.
  const statusDate = from === undefined ? project.planned_from : from;
  const found = await sql<PlanRow & { type_id: string; status_id: string }>`
    select w.id, w.number, w.version, w.title, w.parent_id, w.type_id, w.status_id, t.planning, s.category,
      w.schedule_mode, w.duration_days, w.duration_from, w.not_before, w.actual_start, w.actual_end,
      w.estimated_minutes, w.allocation_percent, w.assignee_id, w.start_date, w.end_date,
      w.deadline, w.closed_at,
      ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${actor.id})))
        or work_reserved_for(w.id, ${actor.id})) as seen
    from work_package w join work_type t on t.id = w.type_id join work_choice s on s.id = w.status_id
    where w.project_id = ${projectId} and w.deleted_at is null order by w.position, w.number
  `;
  if (found.filter((row) => row.end_date || row.schedule_mode === "auto").length > PLANNED_MOST)
    throw new ProjectError("Un proyecto planifica como mucho 10.000 paquetes: divídelo.");
  const held = await heldStates(sql, projectId);
  const rows = new Map(
    found.map((row) => [row.id, { ...row, held: held.has(`${row.type_id}\n${row.status_id}`) }]),
  );
  const links = await sql.query<Dependency>(
    `select ${LINK} from work_dependency d
     join work_package w on w.id = d.to_id and w.project_id = $1 and w.deleted_at is null
     join work_package f on f.id = d.from_id and f.deleted_at is null order by d.id`,
    [projectId],
  );
  const far = links.map((link) => link.from).filter((id) => !rows.has(id));
  const outside = far.length
    ? (
        await sql<{ id: string; start: string | null; finish: string | null; point: boolean }>`
          select w.id, coalesce(w.actual_start, w.start_date, w.end_date) as start,
            coalesce(w.actual_end, w.end_date) as finish, t.planning = 'milestone' as point
          from work_package w join work_type t on t.id = w.type_id
          where w.id = any(string_to_array(${far.join("\n")}, E'\\n'))
        `
      ).map(({ id, start, finish, point }): PlanItem => ({
        ...NOTHING,
        id,
        amount: point ? { kind: "milestone" } : { kind: "days", days: 1 },
        start,
        finish,
        external: true,
      }))
    : [];

  const calendar = await daysOfProject(sql, projectId);
  const { zone, today } = calendar;
  const dates = found.flatMap((row) => row.start_date ?? row.end_date ?? []).sort();
  const start = project.start ?? dates[0] ?? today;
  const items = [...found.map((row) => itemOf(rows.get(row.id)!, zone)), ...outside];
  const base = {
    code: project.code,
    rows,
    links,
    items,
    start,
    zone,
    today,
    calendarChangedAt: calendar.changedAt,
    plannedFrom: project.planned_from,
    tooFar: false,
    plannedAt: project.planned_at === null ? null : Number(project.planned_at),
  };
  const range = planRange({ projectStart: start, statusDate, items });
  // A date of another century would ask for a calendar of millions of days.
  if (!(dayNumber(range.to) - dayNumber(range.from) <= MOST_DAYS))
    return { ...base, tooFar: true, days: null, input: null };
  const days = calendar.compile(range);
  if (!days) return { ...base, days, input: null };
  const people = await daysOfPeople(sql, found.flatMap(byEffort), range, days);
  for (const item of items) if (!people.has(item.calendar)) item.calendar = "project";
  const calendars = new Map([["project", days], ...people]);
  const input = { projectStart: start, statusDate, calendars, items, dependencies: links };
  return { ...base, days, input };
}

const NOTHING = {
  parentId: null,
  mode: "manual",
  calendar: "project",
  notBefore: null,
  deadline: null,
  actualStart: null,
  actualFinish: null,
  cancelled: false,
} as const;

/** The states of each type where the flow does not let the dates be changed: nor does the plan. */
async function heldStates(sql: Sql, projectId: string): Promise<Set<string>> {
  const flows = await sql<{ type_id: string; flow: unknown }>`
    select u.type_id, f.definition as flow from project_type u
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where u.project_id = ${projectId}
  `;
  return new Set(
    flows.flatMap(({ type_id, flow: raw }) => {
      const flow = readFlow(raw);
      return (flow?.statuses ?? [])
        .filter((status) => lockedIn(flow!, status, ["start_date", "end_date"]).length)
        .map((status) => `${type_id}\n${status}`);
    }),
  );
}

function byEffort(row: PlanRow): { userId: string; percent: number }[] {
  if (row.schedule_mode !== "auto" || row.duration_from !== "effort" || !row.assignee_id) return [];
  return [{ userId: row.assignee_id, percent: row.allocation_percent }];
}

function itemOf(row: PlanRow, zone: string): PlanItem {
  const [person] = byEffort(row);
  return {
    id: row.id,
    parentId: row.parent_id,
    mode: row.held ? "manual" : row.schedule_mode,
    amount:
      row.planning === "milestone"
        ? { kind: "milestone" }
        : row.duration_from === "effort"
          ? { kind: "effort", minutes: row.estimated_minutes ?? 0 }
          : { kind: "days", days: row.duration_days ?? 1 },
    calendar: person ? personKey(person.userId, person.percent) : "project",
    start: row.start_date ?? row.end_date,
    finish: row.end_date,
    notBefore: row.not_before,
    deadline: row.deadline,
    actualStart: row.actual_start,
    actualFinish:
      row.actual_end ??
      (row.category === "done" && row.closed_at !== null
        ? local(Number(row.closed_at), zone).date
        : null),
    cancelled: row.category === "cancelled",
  };
}

const NO_CALENDAR =
  "Falta decir qué días se trabaja: quien configura los proyectos lo hace en Configuración → Calendario laboral.";

const PARENT_LINK =
  "Con un paquete que tiene otros dentro solo vale esperar a que termine, o empezar después.";
const TOO_FAR = "Con esos datos el plan pasa de veinte años: revisa duraciones y calendario.";

/** The engine's refusal, naming only what who asks may see. */
function refusal(failure: PlanFailure, loaded: Pick<Loaded, "rows" | "code">): ProjectError {
  const name = (id: string) => {
    const row = loaded.rows.get(id);
    return row?.seen ? formatRef(loaded.code, Number(row.number)) : "…";
  };
  const path = failure.path.map(name);
  if (failure.code === "cycle") path.push(path[0]!);
  const says = {
    cycle: "Esas dependencias cierran un círculo: nada podría empezar.",
    own_ancestor: "Un paquete no puede depender de aquello en lo que está.",
    parent_dependency: PARENT_LINK,
    horizon: TOO_FAR,
  }[failure.code];
  return new ProjectError(says, "conflict", [{ field: "path", message: path.join(" → ") }]);
}

export function planOf(loaded: Loaded): Plan {
  if (loaded.tooFar) throw new ProjectError(TOO_FAR, "conflict");
  if (!loaded.input) throw new ProjectError(NO_CALENDAR, "conflict");
  const plan = schedule(loaded.input);
  if (!plan.ok) throw refusal(plan, loaded);
  return plan;
}

/**
 * Something that comes after another: out of a package (when it finishes) or into it (when it
 * starts), as the dependencies and the packages that are inside others say.
 */
export type Edge = { from: string; out: boolean; to: string; toOut: boolean };
export const edgeOf = (link: Pick<Dependency, "from" | "to" | "type">): Edge => ({
  from: link.from,
  out: link.type === "FS" || link.type === "FF",
  to: link.to,
  toOut: link.type === "FF" || link.type === "SF",
});

/**
 * Whether any of these edges closes a circle. The engine does not see those that go through another
 * project, as it only takes its dates, nor through packages that have none yet. Each package has an
 * entry and an exit, which are the same in one with nothing inside.
 */
export async function requireNoCircle(tx: Sql, edges: readonly Edge[]): Promise<void> {
  if (!edges.length) return;
  const [found] = await tx<{ yes: boolean }>`
    with recursive edge as (
      select n, x->>'from' as from_id, (x->>'out')::boolean as from_out, x->>'to' as to_id,
        (x->>'toOut')::boolean as to_out
      from jsonb_array_elements(${JSON.stringify(edges)}::jsonb) with ordinality as e(x, n)
    ), ahead(n, id, out) as (
      select n, to_id, to_out from edge
      union
      select a.n, x.id, x.out from ahead a join lateral (
        select w.parent_id as id, true as out from work_package w
          where a.out and w.id = a.id and w.parent_id is not null
        union all select c.id, false from work_package own
          join work_package c on c.project_id = own.project_id and c.parent_id = own.id
          where not a.out and own.id = a.id and c.deleted_at is null
        union all select a.id, true where not a.out
        union all select a.id, false where a.out and not exists (select 1 from work_package own
          join work_package c on c.project_id = own.project_id and c.parent_id = own.id
          where own.id = a.id and c.deleted_at is null)
        union all select d.to_id, d.type in ('FF', 'SF') from work_dependency d
          join work_package t on t.id = d.to_id and t.deleted_at is null
          where d.from_id = a.id and a.out = (d.type in ('FS', 'FF'))
      ) x on true
    )
    select exists (select 1 from edge join ahead a on a.n = edge.n and a.id = edge.from_id
      and a.out = edge.from_out) as yes
  `;
  if (found?.yes)
    throw new ProjectError(
      "Esas dependencias cierran un círculo que pasa por otro proyecto o por paquetes sin fechas.",
      "conflict",
    );
}

/**
 * With one that has others inside, only waiting for its finish or for its start make sense. By what
 * it has inside, dated or not: dating one later must not stop the plan of everybody.
 */
export async function requireParentLinks(
  tx: Sql,
  projectId: string,
  only: readonly string[] = [],
): Promise<void> {
  const [wrong] = await tx`
    select 1 from work_dependency d
    join work_package f on f.id = d.from_id and f.deleted_at is null
    join work_package t on t.id = d.to_id and t.deleted_at is null
    where (f.project_id = ${projectId} or t.project_id = ${projectId})
      and (${only.length === 0} or d.from_id = any(string_to_array(${only.join("\n")}, E'\\n'))
        or d.to_id = any(string_to_array(${only.join("\n")}, E'\\n')))
      and ((d.type in ('FF', 'SF') and exists (select 1 from work_package c
          where c.project_id = t.project_id and c.parent_id = t.id and c.deleted_at is null))
        or (d.type in ('SS', 'SF') and exists (select 1 from work_package c
          where c.project_id = f.project_id and c.parent_id = f.id and c.deleted_at is null)))
    limit 1
  `;
  if (wrong) throw new ProjectError(PARENT_LINK, "conflict");
}

/**
 * Refuse what leaves packages waiting for themselves. For what changes which one is inside which,
 * with the edges that are new: a dependency goes through the plan, that asks it too.
 */
export async function requireSound(
  tx: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  edges: readonly Edge[],
): Promise<void> {
  const [some] = await tx`
    select 1 from work_dependency d join work_package w on w.id in (d.from_id, d.to_id)
    where w.project_id = ${projectId} limit 1
  `;
  if (!some) return;
  const loaded = await loadPlan(tx, actor, projectId);
  const failure = unsound({ items: loaded.items, dependencies: loaded.links });
  if (failure) throw refusal(failure, loaded);
  await requireParentLinks(tx, projectId);
  await requireNoCircle(tx, edges);
}
