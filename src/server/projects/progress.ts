import {
  progressInside,
  progressOf,
  type ProgressItem,
  type ProgressMethod,
} from "@/domain/projects/progress";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { missingPackage, requireSeen } from "./packages.ts";

/**
 * How far a project is (docs/PROJECTS-SCHEDULING.md, 5.1 and 5.2). The figure is worked out by
 * `progressOf` each time it is read; here only what it counts is read, in one query.
 */

export const METHODS = ["packages", "weighted", "effort", "deliverables", "manual"] as const;
export type Method = (typeof METHODS)[number];

export type ProjectProgress = {
  method: Method;
  /** Null: nothing to count, or nothing written, which is neither 0% nor 100%. */
  percent: number | null;
  counted: number;
  /** Of those counted, how many are finished, or approved. */
  finished: number;
  /** All that is not closed, also what only holds others; none is said by the manual one. */
  open: number;
  /** Of those that could count, how many do not say what the method needs. */
  missing: number;
  /** A project inside it that whoever reads does not reach: something is missing, not what. */
  hidden: boolean;
  /** Of the manual one: who wrote it and when. */
  by: string;
  at: number | null;
  /** May write the manual one. */
  may: boolean;
};

export type Line = {
  reached: boolean;
  id: string | null;
  category: string | null;
  parent: boolean;
  milestone: boolean;
  archived: boolean;
  deliverable: boolean;
  approved: boolean;
  progress: number;
  weight: number;
  estimated: number | null;
  remaining: number | null;
};

/**
 * The project and all inside it, with the packages of those whoever reads reaches. A package with
 * live packages under it is a parent. A deliverable is a package of a type with the deliverable
 * icon. It is approved when it is finished and, if a step of its flow into that state asks for an
 * approval, the last change of its state was the one that approval made (version after the asked one).
 * `reach`: the projects counted, as a query of `project_id` that may use $1. $2: the project, or
 * several by lines, each a `root` with all that is inside.
 */
export const lines = (reach: string) => `
  with recursive tree(id, archived, n, root) as (
    select id, false, 0, id from project where id = any(string_to_array($2, E'\\n'))
    union all
    select p.id, tree.archived or p.archived_at is not null, tree.n + 1, tree.root
    from project p join tree on p.parent_id = tree.id where not p.template and tree.n < 50
  ),
  reach as materialized (${reach}),
  -- Project by project, by their index: the planner would take all the packages of the installation.
  own as materialized (
    select x.* from (select distinct id from tree where id in (select project_id from reach)) r
    cross join lateral (
      select w.id, w.project_id, w.parent_id, w.status_id, w.type_id, w.progress, w.weight,
        w.estimated_minutes, w.remaining_minutes
      from work_package w where w.project_id = r.id and w.deleted_at is null offset 0) x
  ),
  parents as materialized (
    select distinct c.parent_id as id from own c join work_choice x on x.id = c.status_id
    where c.parent_id is not null and x.category <> 'cancelled'
  )
  select r.root, r.id in (select project_id from reach) as reached, w.id, s.category,
    w.id is not null and w.id in (select id from parents) as parent,
    coalesce(t.planning = 'milestone', false) as milestone, r.archived,
    coalesce(t.icon = 'deliverable', false) as deliverable,
    case when t.icon = 'deliverable' and s.category = 'done' then
      not exists (select 1 from jsonb_array_elements(f.definition -> 'transitions') step
        where step.value ->> 'to' = w.status_id and jsonb_typeof(step.value -> 'approval') = 'object')
      or exists (select 1 from work_approval a where a.package_id = w.id and a.state = 'approved'
        and a.package_version + 1 = (select max(e.version) from work_change e,
          jsonb_array_elements(e.changes) c where e.package_id = w.id and c.value ->> 'field' = 'statusId'))
    else false end as approved,
    coalesce(w.progress, 0) as progress, coalesce(w.weight, 1) as weight,
    w.estimated_minutes as estimated, w.remaining_minutes as remaining
  from tree r
  left join own w on w.project_id = r.id
  left join work_choice s on s.id = w.status_id
  left join work_type t on t.id = w.type_id
  left join project_type u on u.project_id = w.project_id and u.type_id = w.type_id
  left join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number`;

const stateOf = (category: string | null): ProgressItem["state"] =>
  category === "done" ? "done" : category === "cancelled" ? "cancelled" : "open";

/**
 * How far some packages are, with what they have inside. Like the figure of the project, it counts
 * all there is inside: a figure says that there is something, not what.
 */
export async function progressAmong(
  sql: Sql,
  ids: readonly string[],
): Promise<Map<string, { percent: number; own: boolean }>> {
  if (!ids.length) return new Map();
  const rows = await sql<{
    id: string;
    parentId: string | null;
    category: string | null;
    progress: number;
    weight: number;
  }>`
    with recursive inside(id, project_id, n) as (
      select id, project_id, 0 from work_package where id = any(string_to_array(${ids.join("\n")}, E'\\n'))
      union
      select w.id, w.project_id, i.n + 1 from inside i
        join work_package w on w.project_id = i.project_id and w.parent_id = i.id
          and w.deleted_at is null
        where i.n < 100
    )
    select w.id, w.parent_id as "parentId", s.category, w.progress, w.weight
    from work_package w join work_choice s on s.id = w.status_id
    where w.id in (select id from inside)
  `;
  return progressInside(
    rows.map((row) => ({
      id: row.id,
      parentId: row.parentId,
      state: stateOf(row.category),
      progress: Number(row.progress),
      weight: Number(row.weight),
    })),
  );
}

export async function progressOfProject(
  sql: Sql,
  actor: Actor,
  projectId: string,
): Promise<ProjectProgress> {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [project] = await sql<{
    method: Method;
    manual: number | null;
    by: string;
    at: number | null;
    archived: boolean;
  }>`
    select progress_method as method, progress_manual as manual, progress_by_name as by,
      progress_at as at, archived_at is not null as archived
    from project where id = ${projectId}
  `;
  if (!project) throw missing();
  const may = level >= LEVEL.manage && !project.archived;
  if (project.method === "manual")
    return {
      method: "manual",
      percent: project.manual === null ? null : Number(project.manual),
      counted: 0,
      finished: 0,
      open: 0,
      missing: 0,
      hidden: false,
      by: project.manual === null ? "" : project.by,
      at: project.at === null ? null : Number(project.at),
      may,
    };
  const found = await sql.query<Line>(lines("select project_id from project_access($1)"), [
    actor.id,
    projectId,
  ]);
  const items: ProgressItem[] = found.flatMap((line) =>
    line.id
      ? [
          {
            state: stateOf(line.category),
            parent: line.parent,
            milestone: line.milestone,
            archived: line.archived,
            deliverable: line.deliverable,
            approved: line.approved,
            progress: Number(line.progress),
            weight: Number(line.weight),
            estimated: line.estimated === null ? null : Number(line.estimated),
            remaining: line.remaining === null ? null : Number(line.remaining),
          },
        ]
      : [],
  );
  const figure = progressOf(items, project.method as ProgressMethod);
  return {
    ...figure,
    open: items.filter((item) => item.state === "open").length,
    method: project.method,
    hidden: found.some((line) => !line.reached),
    by: "",
    at: null,
    may,
  };
}

/** The figure of the manual method: by who runs it, with their name and the moment. */
export function setManualProgress(
  sql: Sql,
  actor: Actor,
  projectId: string,
  percent: number | null,
): Promise<void> {
  if (percent !== null && (!Number.isInteger(percent) || percent < 0 || percent > 100))
    throw new ProjectError("El avance va de 0 a 100.");
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const [now] = await tx<{ method: Method; manual: number | null }>`
      select progress_method as method, progress_manual as manual from project where id = ${projectId}
    `;
    if (!now) throw missing();
    if (now.method !== "manual")
      throw new ProjectError("El avance se escribe a mano solo con el método manual.", "conflict");
    const was = now.manual === null ? null : Number(now.manual);
    if (was === percent) return;
    // Not the project's version: it is no edit of its settings, and nobody editing them loses theirs.
    await tx`
      update project set progress_manual = ${percent}::smallint, progress_by = ${actor.id},
        progress_by_name = ${actor.name}, progress_at = ${Date.now()}::bigint
      where id = ${projectId}
    `;
    await writeChange(tx, projectId, actor, "updated", [
      { field: "progressManual", from: was, to: percent },
    ]);
  });
}

export type PackageProgressRead = {
  projectId: string;
  /** 0 to 100, as written; a finished one counts as 100 and keeps it. */
  value: number;
  weight: number;
  method: Method;
  closed: boolean;
  version: number;
  /** With others inside: the mean of theirs, which nobody writes. */
  inside: number | null;
  /** May write them: who may change the package. */
  may: boolean;
};

/** What `PackageProgress` shows of one package. */
export async function progressOfPackage(
  sql: Sql,
  actor: Actor,
  packageId: string,
): Promise<PackageProgressRead> {
  const [row] = await sql<{
    project_id: string;
    progress: number;
    weight: number;
    method: Method;
    closed: boolean;
    deleted: boolean;
    archived: boolean;
    reserved: boolean;
    version: number;
  }>`
    select w.project_id, w.progress, w.weight, p.progress_method as method,
      w.closed_at is not null as closed, w.deleted_at is not null as deleted,
      p.archived_at is not null as archived, w.reserved, w.version
    from work_package w join project p on p.id = w.project_id where w.id = ${packageId}
  `;
  if (!row) throw missingPackage();
  const level = await levelIn(sql, actor.id, row.project_id);
  if (!level) throw missingPackage();
  await requireSeen(sql, actor, { id: packageId, reserved: row.reserved });
  const figure = (await progressAmong(sql, [packageId])).get(packageId);
  return {
    inside: figure && !figure.own ? figure.percent : null,
    projectId: row.project_id,
    value: Number(row.progress),
    weight: Number(row.weight),
    method: row.method,
    closed: row.closed,
    version: Number(row.version),
    may: level >= LEVEL.work && !row.archived && !row.deleted && !row.closed,
  };
}
