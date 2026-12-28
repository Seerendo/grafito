import { randomUUID } from "node:crypto";
import { dateOf, dayNumber } from "@/domain/calendar/time";
import { daysUntil, finishOf, type CompiledCalendar } from "@/domain/projects/calendar";
import { progressAmong } from "./progress.ts";
import { blockedIn } from "./query.ts";
import { formatRef } from "@/domain/projects/refs";
import {
  planChanges,
  planFingerprint,
  schedule,
  type Dependency,
  type DependencyType,
  type Plan,
  type PlanChange,
  type PlanWarning,
} from "@/domain/projects/schedule";
import type { Sql } from "@/lib/db";
import {
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import {
  applyChange,
  holdPackage,
  holdLinks,
  holdTree,
  missingPackage,
  packagesById,
  type ListedPackage,
  type PackagePatch,
} from "./packages.ts";
import {
  LINK,
  loadPlan,
  planOf,
  type Loaded,
  type PlanRow,
  edgeOf,
  requireNoCircle,
  requireParentLinks,
} from "./plan-input.ts";

/**
 * The plan of a project (docs/PROJECTS-SCHEDULING.md, sections 3 and 9): its packages and what
 * waits for what go to the engine whole, and only the dates that change are written. A change that
 * moves others is first shown, and written only if it still gives the same when it is accepted.
 */

/** How many changes a preview names; it always counts them all. */
const SHOWN = 500;

/** The last day of the plan as it is written, without what only holds others. */
const writtenFinish = (rows: Iterable<PlanRow>): string | null =>
  [...rows]
    .filter((row) => row.category !== "cancelled")
    .reduce<string | null>(
      (last, { end_date: end }) => (end && (!last || end > last) ? end : last),
      null,
    );

// ── Reading it ───────────────────────────────────────────────────────────────

export type PlannedRow = Named & {
  parentId: string | null;
  kind: "task" | "summary" | "milestone";
  mode: "auto" | "manual";
  assigneeId: string | null;
  /** As they are written. */
  start: string | null;
  finish: string | null;
  /** As the plan would leave them now, when it is not the same. */
  next: { start: string; finish: string; days: number | null } | null;
  notBefore: string | null;
  deadline: string | null;
  days: number | null;
  /** Working days it may slip; null: it is over, it has others inside or it has no dates. */
  float: number | null;
  critical: boolean;
  done: boolean;
  cancelled: boolean;
  version: number;
  /** Whether who asks may change its dates now, and how long it is by its end. */
  movable: boolean;
  resizable: boolean;
  /** Something open that they may see blocks it. */
  blocked: boolean;
  /** How far it is, 0 to 100; null in a simulation. */
  progress: number | null;
};
export type ReadPlan = {
  code: string;
  zone: string;
  today: string;
  /** Nobody said yet which days are worked: nothing can be worked out. */
  noCalendar: boolean;
  /** The calendar changed after the last time it was planned. */
  calendarChanged: boolean;
  /** 0: some of it, never whole. */
  plannedAt: number | null;
  /** The day what is left was last planned from. */
  plannedFrom: string | null;
  /** What stops it from being worked out. */
  problem: { message: string; path: string } | null;
  /** From a day on, one character for each: «1» is worked. Null: nobody said which are. */
  worked: { from: string; days: string } | null;
  rows: PlannedRow[];
  links: (Dependency & { critical: boolean })[];
  finish: string | null;
  /** How many packages would move if it were planned again. */
  pending: number;
  warnings: PlanPreview["warnings"];
  may: { change: boolean; manage: boolean };
};

/** The plan as it is written, with what the engine says of it. It writes nothing. */
export async function readPlan(sql: Sql, actor: Actor, projectId: string): Promise<ReadPlan> {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [project] = await sql<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
  `;
  const loaded = await loadPlan(sql, actor, projectId);
  let plan: Plan | null = null;
  let problem: ReadPlan["problem"] = null;
  try {
    if (loaded.input || loaded.tooFar) plan = planOf(loaded);
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    problem = { message: error.message, path: error.fields[0]?.message ?? "" };
  }
  const may = {
    change: level >= LEVEL.work && !project?.archived,
    manage: level >= LEVEL.manage && !project?.archived,
  };
  const blocked = await blockedIn({ sql, actor, today: loaded.today }, projectId);
  const progress = await progressAmong(sql, [...loaded.rows.keys()]);
  return shownPlan(loaded, plan, problem, may, blocked, progress);
}

function shownPlan(
  loaded: Loaded,
  plan: Plan | null,
  problem: ReadPlan["problem"],
  may: ReadPlan["may"],
  blocked: ReadonlySet<string>,
  progress?: Awaited<ReturnType<typeof progressAmong>>,
): ReadPlan {
  const changes = new Map(
    (plan ? planChanges(loaded.items, plan) : []).map((one) => [one.id, one.after]),
  );
  const parents = new Set([...loaded.rows.values()].map((row) => row.parent_id));
  const rows = [...loaded.rows.values()].filter((row) => row.seen);
  const seen = new Set(rows.map((row) => row.id));
  const hot = new Set(plan?.criticalDependencies);
  const long = (start: string, finish: string) =>
    loaded.days && workedBetween(loaded.days, start, finish);
  const free = (row: PlanRow) =>
    may.change &&
    !row.held &&
    row.closed_at === null &&
    !(plan?.items.get(row.id)?.parent ?? (parents.has(row.id) && row.planning === "summary"));
  return {
    code: loaded.code,
    zone: loaded.zone,
    today: loaded.today,
    noCalendar: !loaded.input && !loaded.tooFar,
    calendarChanged: loaded.plannedAt !== null && loaded.calendarChangedAt > loaded.plannedAt,
    plannedAt: loaded.plannedAt,
    plannedFrom: loaded.plannedFrom,
    problem,
    worked: loaded.days && workedDays(loaded.days, loaded, plan),
    rows: rows.map((row) => {
      const item = plan?.items.get(row.id);
      const after = changes.get(row.id);
      const summary = item?.parent ?? (parents.has(row.id) && row.planning === "summary");
      const [start, finish] = [row.start_date ?? row.end_date, row.end_date];
      return {
        id: row.id,
        ref: formatRef(loaded.code, Number(row.number)),
        title: row.title,
        parentId: row.parent_id && seen.has(row.parent_id) ? row.parent_id : null,
        kind: summary ? "summary" : row.planning === "milestone" ? "milestone" : "task",
        mode: row.schedule_mode,
        assigneeId: row.assignee_id,
        start,
        finish,
        next:
          after?.start && after.finish
            ? { start: after.start, finish: after.finish, days: long(after.start, after.finish) }
            : null,
        notBefore: row.not_before,
        deadline: row.deadline,
        days: start && finish ? long(start, finish) : null,
        float: item?.totalFloat ?? null,
        critical: item?.critical ?? false,
        done: row.category === "done",
        cancelled: row.category === "cancelled",
        version: row.version,
        movable: free(row),
        // By effort, its days are those its hours take.
        resizable:
          free(row) &&
          row.planning !== "milestone" &&
          !(row.schedule_mode === "auto" && row.duration_from === "effort"),
        blocked: blocked.has(row.id),
        progress: progress?.get(row.id)?.percent ?? null,
      };
    }),
    links: loaded.links
      .filter((link) => seen.has(link.from) && seen.has(link.to))
      .map((link) => ({ ...link, critical: hot.has(link.id) })),
    finish: plan?.finish ?? writtenFinish(loaded.rows.values()),
    pending: rows.filter((row) => changes.has(row.id)).length,
    warnings: plan ? warningsOf(loaded, plan) : [],
    may,
  };
}

/** As far as anything is drawn: the calendar itself goes twenty years further. */
function workedDays(days: CompiledCalendar, loaded: Loaded, plan: Plan | null) {
  const last = [loaded.today, plan?.finish, ...loaded.items.map((item) => item.finish)]
    .filter((day) => day != null)
    .reduce((most, day) => (day > most ? day : most));
  const until = dayNumber(last) - days.base + 2 * 366;
  const text = Array.from(days.minutes.subarray(0, until), (value) => (value ? "1" : "0")).join("");
  return { from: dateOf(days.base), days: text };
}

export type PackageLink = {
  id: string;
  type: DependencyType;
  lag: number;
  lagUnit: Dependency["lagUnit"];
  /** The other one waits for this one. */
  back: boolean;
  other: ListedPackage;
};
/** What a package waits for and what waits for it; one out of reach is not there. */
export async function linksOf(sql: Sql, actor: Actor, id: string): Promise<PackageLink[]> {
  const rows = await sql.query<Dependency>(
    `select ${LINK} from work_dependency d where d.from_id = $1 or d.to_id = $1
     order by d.created_at, d.id limit 500`,
    [id],
  );
  const others = await packagesById(
    sql,
    actor.id,
    rows.map((row) => (row.from === id ? row.to : row.from)),
  );
  return rows.flatMap(({ from, to, ...link }) => {
    const other = others.get(from === id ? to : from);
    return other && !other.deleted ? [{ ...link, back: from === id, other }] : [];
  });
}

// ── Changing it ──────────────────────────────────────────────────────────────

export type NewLink = Omit<Dependency, "id">;
/** Where it is left when it is dragged: what has to change for that depends on how it is planned. */
export type Place = {
  /** It starts here, as long as it was. */
  start?: string;
  /** It ends here, from where it started when it was pulled. */
  finish?: string;
  since?: string;
};
export type PlanItemAsk = {
  id: string;
  version: number;
  patch: Omit<PackagePatch, "fields">;
  place?: Place;
};
export type PlanAsk = {
  items: PlanItemAsk[];
  link: NewLink[];
  unlink: string[];
  /** What is left, planned from this day on. Null: the passing of time moves nothing. */
  from: string | null;
  /** Forget the day it was planned from. */
  free: boolean;
  /** Everything again: it is always shown first. */
  replan: boolean;
  /** The fingerprint of the preview that is accepted. */
  accept: string | null;
  /** Only to look: nothing is written, whatever it moves. */
  simulate: boolean;
};
/** What, changed in a package, may move it. */
const MOVES: ReadonlySet<string> = new Set([
  "startDate",
  "endDate",
  "scheduleMode",
  "durationDays",
  "durationFrom",
  "notBefore",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "allocationPercent",
]);
type Named = { id: string; ref: string; title: string };
export type PlanPreview = {
  fingerprint: string;
  /** Something changed since the preview that was accepted: this is how it is now. */
  stale: boolean;
  changes: (Named & PlanChange & { parent: boolean; asked: boolean })[];
  total: number;
  /** Something that who asks may not see moves too: not which, nor how many. */
  hidden: boolean;
  finish: { before: string | null; after: string | null };
  warnings: (Partial<Named> & { code: PlanWarning["code"] })[];
  becomeCritical: Named[];
  noLongerCritical: Named[];
  /** Moving others is for who manages the project. */
  may: boolean;
};
export type Planned =
  | { state: "done"; moved: string[]; changed: string[] }
  | {
      state: "preview";
      preview: PlanPreview;
      /** Of a simulation: the whole plan as it would be, and what was asked, to ask it for real. */
      simulated?: { plan: ReadPlan; items: PlanItemAsk[] };
    };

/** Leaves the transaction without writing, taking the preview out. */
class OnlyLooking extends Error {
  readonly answer: Extract<Planned, { state: "preview" }>;
  constructor(answer: Omit<OnlyLooking["answer"], "state">) {
    super("preview");
    this.answer = { state: "preview", ...answer };
  }
}

/**
 * Change the plan of a project. If only what was asked moves (and the parents it is in), it is
 * written; if others do, it comes back as a preview to be accepted with its fingerprint. The
 * preview is the change itself, made and undone: both can only say the same.
 */
export async function changePlan(
  sql: Sql,
  actor: Actor,
  projectId: string,
  ask: PlanAsk,
): Promise<Planned> {
  await requireLevel(sql, actor.id, projectId, LEVEL.work);
  try {
    return await sql.transaction((tx) => change(tx, actor, projectId, ask));
  } catch (error) {
    if (error instanceof OnlyLooking) return error.answer;
    throw error;
  }
}

async function change(tx: Sql, actor: Actor, projectId: string, ask: PlanAsk): Promise<Planned> {
  await holdForPlan(tx, projectId, ask);
  const level = await levelIn(tx, actor.id, projectId);
  await requireLevel(tx, actor.id, projectId, LEVEL.work);
  if ((ask.from || ask.free || ask.replan) && level < LEVEL.manage)
    throw new ProjectError("Solo quien dirige el proyecto lo planifica de nuevo.", "forbidden");
  const before = await loadPlan(tx, actor, projectId);
  // One that was already wrong has to be changed to be put right.
  const was = before.input ? schedule(before.input) : null;

  const asked = new Set<string>();
  const changed = new Set<string>();
  const items: PlanItemAsk[] = [];
  for (const { id, version, place, ...one } of ask.items) {
    const row = before.rows.get(id);
    if (!row) throw missingPackage();
    const held = await holdPackage(tx, actor, id);
    const patch = place ? placed(row, one.patch, place, before.days) : one.patch;
    items.push({ id, version, patch });
    const done = await applyChange(tx, actor, held, version, turned(row, patch, before.days));
    if (done.changes.length) changed.add(id);
    // Naming one is not changing it: what moves it has to be in what was asked.
    if (done.changes.some((one) => MOVES.has(one.field))) asked.add(id);
  }
  for (const id of ask.unlink)
    for (const end of await removeLink(tx, actor, projectId, id)) changed.add(end);
  for (const link of ask.link)
    for (const end of await saveLink(tx, actor, projectId, link)) changed.add(end);

  const after = await loadPlan(tx, actor, projectId, ask.free ? null : (ask.from ?? undefined));
  const plans =
    after.links.length > 0 || [...after.rows.values()].some((row) => row.schedule_mode === "auto");
  // Without a calendar dates are still written by hand, as long as nothing has to be worked out.
  if (!after.input && !plans && !ask.from && !ask.replan && !ask.simulate)
    return { state: "done", moved: [], changed: [...changed] };
  const plan = planOf(after);
  await requireNoCircle(tx, ask.link.map(edgeOf));
  const changes = planChanges(after.input!.items, plan).filter((one) => after.rows.has(one.id));
  const fingerprint = planFingerprint(changes, plan.finish);
  // Those it is in go with it; and what was waiting to be moved before is not a consequence of this.
  const own = new Set(asked);
  for (const id of asked)
    for (
      let up = after.rows.get(id)?.parent_id;
      up && !own.has(up);
      up = after.rows.get(up)?.parent_id
    )
      own.add(up);
  const waiting = new Map(
    (was?.ok ? planChanges(before.input!.items, was) : []).map((one) => [one.id, one.after]),
  );
  const others = changes.filter(({ id, after: to }) => {
    const old = waiting.get(id);
    return !own.has(id) && !(old && old.start === to.start && old.finish === to.finish);
  });
  const again = ask.from !== null || ask.free || ask.replan;
  const may = level >= LEVEL.manage || !others.length;
  if (ask.simulate || (ask.accept ? ask.accept !== fingerprint : others.length || again))
    throw new OnlyLooking({
      preview: {
        fingerprint,
        stale: ask.accept !== null,
        ...told(before, was?.ok ? was : null, after, plan, changes, asked),
        may,
      },
      ...(ask.simulate && {
        simulated: {
          items,
          plan: shownPlan(
            after,
            plan,
            null,
            { change: true, manage: level >= LEVEL.manage },
            await blockedIn({ sql: tx, actor, today: after.today }, projectId),
          ),
        },
      }),
    });
  if (!may)
    throw new ProjectError(
      "Esto mueve paquetes de otros: lo acepta quien dirige el proyecto.",
      "forbidden",
    );
  // What was seen and accepted, all of it; without a preview, only its own.
  const whole = again || others.length > 0 || changes.every(({ id }) => own.has(id));
  const written = whole ? changes : changes.filter(({ id }) => own.has(id));
  await writeDates(tx, actor, projectId, written);
  await tx`update project set
    planned_at = case when ${whole} then ${Date.now()}::bigint else coalesce(planned_at, 0) end,
    planned_from = case when ${ask.free} then null else coalesce(${ask.from}::date, planned_from) end
    where id = ${projectId}`;
  const moved = written.map((one) => one.id);
  return { state: "done", moved, changed: [...new Set([...changed, ...moved])] };
}

/** Its row before its tree, as whoever makes packages does; with other projects, all of them in order. */
async function holdForPlan(tx: Sql, projectId: string, ask: PlanAsk): Promise<void> {
  const ends = ask.link.flatMap((link) => [link.from, link.to]).join("\n");
  const held = await tx<{ id: string; archived: boolean }>`
    select id, archived_at is not null as archived from project where id = ${projectId}
      or id in (select project_id from work_package where id = any(string_to_array(${ends}, E'\\n')))
      or id in (select w.project_id from work_dependency d join work_package w on w.id = d.from_id
        where d.id = any(string_to_array(${ask.unlink.join("\n")}, E'\\n')))
    order by id for no key update
  `;
  if (!held.some((row) => row.id === projectId)) throw missing();
  const linked = new Set(ask.link.length ? held.map((row) => row.id) : [projectId]);
  if (held.some((row) => row.archived && linked.has(row.id)))
    throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
  // Two people could close a circle that neither of them sees.
  if (ask.link.length || ask.items.some((one) => one.patch.parentId !== undefined))
    await holdLinks(tx);
  await holdTree(tx, projectId);
}

/** Going to automatic, it stays where it was: as long as it is now, and not before its start. */
function turned(row: PlanRow, patch: PackagePatch, days: CompiledCalendar | null): PackagePatch {
  if (patch.scheduleMode !== "auto" || row.schedule_mode === "auto") return patch;
  const next = { ...patch };
  const [start, end] = [row.start_date ?? row.end_date, row.end_date];
  if (start && next.notBefore === undefined && !row.not_before) next.notBefore = start;
  if (start && end && days && next.durationDays === undefined && !row.duration_days)
    next.durationDays = workedBetween(days, start, end);
  return next;
}
/** What has to be written of it to be where it was left. */
function placed(
  row: PlanRow,
  patch: PlanItemAsk["patch"],
  { start, finish, since }: Place,
  days: CompiledCalendar | null,
): PlanItemAsk["patch"] {
  const next = { ...patch };
  if (row.planning === "milestone") {
    const day = start ?? finish!;
    if (row.schedule_mode === "auto") next.notBefore = day;
    else next.startDate = next.endDate = day;
    return next;
  }
  const from = (next.startDate ?? row.start_date ?? row.end_date) as string | null;
  const to = (next.endDate ?? row.end_date) as string | null;
  if (row.schedule_mode === "auto") {
    if (start) next.notBefore = start;
    if (!finish) return next;
    if (row.duration_from === "effort")
      throw new ProjectError("Su duración sale de su esfuerzo: cambia las horas, no el fin.");
    const first = since ?? start ?? from;
    if (!first || !days) throw new ProjectError("No se sabe desde cuándo contar su duración.");
    next.durationDays = workedBetween(days, first, finish);
    return next;
  }
  if (start) next.startDate = start;
  if (finish) next.endDate = finish;
  else if (start && from && to)
    // As many working days as it had; without a calendar, as many days.
    next.endDate = dateOf(
      days
        ? finishOf(days, dayNumber(start), { kind: "days", days: workedBetween(days, from, to) })
        : dayNumber(start) + dayNumber(to) - dayNumber(from),
    );
  return next;
}
const workedBetween = (days: CompiledCalendar, start: string, end: string) =>
  Math.min(
    3660,
    Math.max(1, daysUntil(days, dayNumber(end) + 1) - daysUntil(days, dayNumber(start))),
  );

function told(
  before: Loaded,
  was: Plan | null,
  after: Loaded,
  plan: Plan,
  changes: readonly PlanChange[],
  asked: ReadonlySet<string>,
): Omit<PlanPreview, "fingerprint" | "stale" | "may"> {
  const named = (id: string): Named[] => {
    const row = after.rows.get(id);
    if (!row?.seen) return [];
    return [{ id, ref: formatRef(after.code, Number(row.number)), title: row.title }];
  };
  const shown = changes.flatMap((one) =>
    named(one.id).map((name) => ({
      ...name,
      ...one,
      parent: plan.items.get(one.id)?.parent === true,
      asked: asked.has(one.id),
    })),
  );
  const critical = (these: Plan | null, those: Plan | null) =>
    [...(these?.items ?? [])]
      .filter(([id, item]) => item.critical && !item.parent && !those?.items.get(id)?.critical)
      .flatMap(([id]) => named(id))
      .slice(0, SHOWN);
  const old = new Set((was?.warnings ?? []).map((one) => `${one.code} ${one.id}`));
  return {
    changes: shown.slice(0, SHOWN),
    total: shown.length,
    hidden: shown.length < changes.length,
    finish: { before: writtenFinish(before.rows.values()), after: plan.finish },
    warnings: warningsOf(after, plan).filter((one) => !old.has(`${one.code} ${one.id ?? ""}`)),
    becomeCritical: was ? critical(plan, was) : [],
    noLongerCritical: was ? critical(was, plan) : [],
  };
}

/** Those of a package, once each; what a dependency says is said of the package that waits. */
function warningsOf(loaded: Loaded, plan: Plan): PlanPreview["warnings"] {
  const waits = new Map(loaded.links.map((link) => [link.id, link.to]));
  return plan.warnings
    .flatMap((one) => {
      const row = loaded.rows.get(waits.get(one.id) ?? one.id);
      if (!row?.seen) return [];
      const ref = formatRef(loaded.code, Number(row.number));
      return [{ code: one.code, id: row.id, ref, title: row.title }];
    })
    .slice(0, SHOWN);
}

/** All the dates in one go: each package with its version raised, its history and its approval void. */
async function writeDates(
  tx: Sql,
  actor: Actor,
  projectId: string,
  changes: readonly PlanChange[],
): Promise<void> {
  if (!changes.length) return;
  const list = JSON.stringify(
    changes.map(({ id, before, after }) => ({
      id,
      ...after,
      changes: [
        ...(before.start === after.start
          ? []
          : [{ field: "startDate", from: before.start, to: after.start }]),
        ...(before.finish === after.finish
          ? []
          : [{ field: "endDate", from: before.finish, to: after.finish }]),
      ],
    })),
  );
  const now = Date.now();
  // Always in the same order: somebody else may be holding two of them.
  await tx`
    select id from work_package where id in (select x->>'id' from jsonb_array_elements(${list}::jsonb) x)
    order by id for no key update
  `;
  await tx`
    update work_approval set state = 'void', ended_at = ${now}::bigint where state = 'waiting'
      and package_id in (select x->>'id' from jsonb_array_elements(${list}::jsonb) x)
  `;
  await tx`
    with given as (select x->>'id' as id, x->>'start' as start, x->>'finish' as finish, x->'changes' as changes
      from jsonb_array_elements(${list}::jsonb) x),
    done as (
      update work_package w set start_date = given.start::date, end_date = given.finish::date,
        version = w.version + 1, updated_at = ${now}::bigint
      from given where w.id = given.id returning w.id, w.version)
    insert into work_change (project_id, at, actor_id, actor_name, kind, changes, package_id, version, via)
    select ${projectId}, ${now}::bigint, ${actor.id}, ${actor.name}, 'planned', given.changes, done.id,
      done.version, ${actor.via ?? "web"} from done join given on given.id = done.id
  `;
}

// ── What waits for what ──────────────────────────────────────────────────────

const SAYS: Record<DependencyType, string> = {
  FS: "Empieza cuando la otra termina",
  SS: "Empieza cuando la otra empieza",
  FF: "Termina cuando la otra termina",
  SF: "Termina cuando la otra empieza",
};

async function tellLink(
  tx: Sql,
  actor: Actor,
  kind: string,
  link: NewLink,
  projects: { from: string; to: string },
): Promise<void> {
  for (const [projectId, packageId, other] of [
    [projects.to, link.to, link.from],
    [projects.from, link.from, link.to],
  ] as const)
    await writeChange(
      tx,
      projectId,
      actor,
      kind,
      [
        { field: "dependency", to: SAYS[link.type] },
        { field: "package", to: other },
        ...(link.lag ? [{ field: "lag", to: link.lag }] : []),
      ],
      { packageId },
    );
}

/** Make a dependency of a package of this project, or change the one the two have. */
async function saveLink(
  tx: Sql,
  actor: Actor,
  projectId: string,
  link: NewLink,
): Promise<string[]> {
  if (link.from === link.to) throw new ProjectError("Un paquete no depende de sí mismo.");
  const ends = await packagesById(tx, actor.id, [link.from, link.to]);
  const [from, to] = [ends.get(link.from), ends.get(link.to)];
  if (!from || !to || to.projectId !== projectId || from.deleted || to.deleted)
    throw missingPackage();
  // It is written in both, as a relation is.
  if (from.projectId !== projectId) await requireLevel(tx, actor.id, from.projectId, LEVEL.work);
  const [old] = await tx.query<Dependency>(
    `select ${LINK} from work_dependency d where d.from_id = $1 and d.to_id = $2`,
    [link.from, link.to],
  );
  if (old && old.type === link.type && old.lag === link.lag && old.lagUnit === link.lagUnit)
    return [];
  await tx`
    insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_by, created_at)
    values (${randomUUID()}, ${link.from}, ${link.to}, ${link.type}, ${link.lag}, ${link.lagUnit},
      ${actor.id}, ${Date.now()}::bigint)
    on conflict (from_id, to_id) do update set type = excluded.type, lag = excluded.lag,
      lag_unit = excluded.lag_unit
  `;
  await requireParentLinks(tx, projectId, [link.from, link.to]);
  const projects = { from: from.projectId, to: projectId };
  await tellLink(tx, actor, old ? "dependency-changed" : "dependency-added", link, projects);
  return [link.from, link.to];
}

/** One that comes from another tool. It moves nothing: planning is for the people of the project. */
export async function bringLink(
  tx: Sql,
  actor: Actor,
  projectId: string,
  link: NewLink,
): Promise<void> {
  const nothing = { items: [], unlink: [], from: null, free: false, replan: false };
  await holdForPlan(tx, projectId, { ...nothing, link: [link], accept: null, simulate: false });
  await requireLevel(tx, actor.id, projectId, LEVEL.manage);
  await saveLink(tx, actor, projectId, link);
  await requireNoCircle(tx, [edgeOf(link)]);
}

async function removeLink(tx: Sql, actor: Actor, projectId: string, id: string): Promise<string[]> {
  const [link] = await tx.query<Dependency & { project: string }>(
    `select ${LINK}, f.project_id as project from work_dependency d
     join work_package w on w.id = d.to_id join work_package f on f.id = d.from_id
     where d.id = $1 and w.project_id = $2`,
    [id, projectId],
  );
  const ends = link && (await packagesById(tx, actor.id, [link.to]));
  if (!link || !ends?.get(link.to)) throw missingPackage();
  await tx`delete from work_dependency where id = ${id}`;
  await tellLink(tx, actor, "dependency-removed", link, { from: link.project, to: projectId });
  return [link.from, link.to];
}
