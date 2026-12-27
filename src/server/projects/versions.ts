import { randomUUID } from "node:crypto";
import type { ItemView } from "@/domain/chat";
import { stricter, type Level as ClassLevel } from "@/domain/classification";
import { progressOf, type Progress, type ProgressItem } from "@/domain/projects/progress";
import {
  draftNotes,
  groupOf,
  isLate,
  RELEASE_GROUPS,
  versionMethod,
  type NoteGroup,
  type ReleaseGroup,
} from "@/domain/projects/releases";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { viewItems } from "../chat-items.ts";
import {
  holdOpenProject,
  LEVEL,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
  type Change,
} from "./access.ts";
import { cleanName } from "./catalog.ts";
import {
  COLUMNS,
  FROM,
  listed,
  longText,
  reachOf,
  requirePerson,
  SEEN,
  type ListedPackage,
  type Row,
} from "./packages.ts";
import type { Method } from "./progress.ts";

/**
 * The versions of a project: in which one something was found, in which one it will be, and the
 * roadmap they make (docs/PROJECTS-SCHEDULING.md, 10). A target date warns and moves nothing.
 * What is counted of them is only what whoever asks may see, by the same pieces as every list.
 */

export const VERSION_STATES = ["open", "released", "closed"] as const;
export type VersionState = (typeof VERSION_STATES)[number];
export type ProjectVersion = {
  id: string;
  name: string;
  state: VersionState;
  description: string;
  startDate: string | null;
  dueDate: string | null;
  releasedAt: number | null;
  ownerId: string | null;
  ownerName: string;
  /** Of the row: it is sent back to save it. */
  version: number;
  /** Packages for it that whoever asks sees, how many are closed and how many are still open. */
  packages: number;
  closed: number;
  open: number;
  /** Of what it holds, by the project's method; a manual project counts packages here. */
  progress: Progress;
  /** Open, and its target date is gone. */
  late: boolean;
  /** Open packages in it planned to finish after its target date. */
  finishesAfter: number;
};

/** How many packages one version lists; more, and it says so. */
export const VERSION_PACKAGES = 500;
const VERSIONS = 500;

const REACH = reachOf("select project_id, level from project_access($1)");

/** Today in universal time, for who does not say theirs. */
const utcToday = () => new Date().toISOString().slice(0, 10);

/**
 * The packages of the versions of a project ($2), or of one ($3), that the person ($1) sees. A
 * package with live packages under it in the same version is a parent, so it does not count
 * twice. A deliverable is approved as `progress.ts` says.
 */
const LINES = `${REACH}
  select w.target_version_id as "versionId", s.category, t.planning, t.icon, t.issue,
    w.end_date as "endDate", w.closed_at is not null as closed, p.archived_at is not null as archived,
    exists (select 1 from work_package c join work_choice x on x.id = c.status_id
      where c.project_id = w.project_id and c.parent_id = w.id and c.deleted_at is null
        and c.target_version_id = w.target_version_id and x.category <> 'cancelled') as parent,
    case when t.icon = 'deliverable' and s.category = 'done' then
      not exists (select 1 from jsonb_array_elements(f.definition -> 'transitions') step
        where step.value ->> 'to' = w.status_id and jsonb_typeof(step.value -> 'approval') = 'object')
      or exists (select 1 from work_approval o where o.package_id = w.id and o.state = 'approved'
        and o.package_version + 1 = (select max(e.version) from work_change e,
          jsonb_array_elements(e.changes) c where e.package_id = w.id and c.value ->> 'field' = 'statusId'))
    else false end as approved,
    w.progress, w.weight, w.estimated_minutes as estimated, w.remaining_minutes as remaining
  from work_package w join reach a on a.project_id = w.project_id join project p on p.id = w.project_id
  join project_version v on v.id = w.target_version_id
  join work_choice s on s.id = w.status_id join work_type t on t.id = w.type_id
  left join project_type u on u.project_id = w.project_id and u.type_id = w.type_id
  left join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
  where v.project_id = $2 and ($3::text is null or v.id = $3) and w.deleted_at is null and ${SEEN}`;

type Line = {
  versionId: string;
  category: string;
  planning: string;
  icon: string;
  issue: boolean;
  endDate: string | null;
  closed: boolean;
  archived: boolean;
  parent: boolean;
  approved: boolean;
  progress: number;
  weight: number;
  estimated: number | null;
  remaining: number | null;
};

type VersionRow = {
  id: string;
  name: string;
  state: VersionState;
  description: string;
  startDate: string | null;
  dueDate: string | null;
  releasedAt: number | null;
  ownerId: string | null;
  ownerName: string | null;
  version: number;
  notes: string;
};

const stateOf = (category: string | null): ProgressItem["state"] =>
  category === "done" ? "done" : category === "cancelled" ? "cancelled" : "open";
const numberOr = (value: number | null) => (value === null ? null : Number(value));

async function versionRows(sql: Sql, projectId: string, id: string | null): Promise<VersionRow[]> {
  return sql<VersionRow>`
    select v.id, v.name, v.state, v.description, v.start_date as "startDate", v.due_date as "dueDate",
      v.released_at as "releasedAt", v.owner_id as "ownerId", u.name as "ownerName", v.version, v.notes
    from project_version v left join "user" u on u.id = v.owner_id
    where v.project_id = ${projectId} and (${id}::text is null or v.id = ${id})
    order by v.state <> 'open', v.due_date nulls last, v.created_at, v.id limit ${VERSIONS}
  `;
}

/** Each version with what it holds, as whoever asks sees it. */
async function counted(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  rows: readonly VersionRow[],
  today: string,
  one: string | null,
): Promise<{ versions: ProjectVersion[]; method: Method }> {
  const [project] = await sql<{ method: Method }>`
    select progress_method as method from project where id = ${projectId}
  `;
  if (!project) throw missing();
  const lines = await sql.query<Line>(LINES, [actor.id, projectId, one]);
  const byVersion = new Map<string, Line[]>();
  for (const line of lines) {
    const same = byVersion.get(line.versionId);
    if (same) same.push(line);
    else byVersion.set(line.versionId, [line]);
  }
  const method = versionMethod(project.method);
  const versions = rows.map((row): ProjectVersion => {
    const its = byVersion.get(row.id) ?? [];
    const open = its.filter((line) => stateOf(line.category) === "open");
    const items: ProgressItem[] = its.map((line) => ({
      state: stateOf(line.category),
      parent: line.parent,
      milestone: line.planning === "milestone",
      archived: line.archived,
      deliverable: line.icon === "deliverable",
      approved: line.approved,
      progress: Number(line.progress),
      weight: Number(line.weight),
      estimated: numberOr(line.estimated),
      remaining: numberOr(line.remaining),
    }));
    return {
      id: row.id,
      name: row.name,
      state: row.state,
      description: row.description,
      startDate: row.startDate,
      dueDate: row.dueDate,
      releasedAt: numberOr(row.releasedAt),
      ownerId: row.ownerId,
      ownerName: row.ownerName ?? "",
      version: Number(row.version),
      packages: its.length,
      closed: its.filter((line) => line.closed).length,
      open: open.length,
      progress: progressOf(items, method),
      late: isLate(row, today),
      finishesAfter: row.dueDate
        ? open.filter((line) => line.endDate !== null && line.endDate > row.dueDate!).length
        : 0,
    };
  });
  return { versions, method: project.method };
}

export async function readVersions(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  today = utcToday(),
): Promise<ProjectVersion[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const rows = await versionRows(sql, projectId, null);
  return (await counted(sql, actor, projectId, rows, today, null)).versions;
}

/** The roadmap: all of them, the project's method and whether whoever asks may change them. */
export async function readRoadmap(sql: Sql, actor: Actor, projectId: string, today: string) {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [project] = await sql<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
  `;
  const rows = await versionRows(sql, projectId, null);
  const { versions, method } = await counted(sql, actor, projectId, rows, today, null);
  return { versions, method, may: level >= LEVEL.manage && !project?.archived };
}

export type VersionDocument = {
  id: string;
  packageRef: string;
  /** Only those whoever asks may open: the others are not named, nor counted. */
  view: ItemView;
};

/** One version whole: its packages by group, the documents cited in them and its notes. */
export async function readVersion(
  sql: Sql,
  actor: Actor,
  projectId: string,
  id: string,
  today: string,
) {
  const level = await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const rows = await versionRows(sql, projectId, id);
  const row = rows[0];
  if (!row) throw new ProjectError("Esa versión ya no existe.", "missing");
  const [project] = await sql<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
  `;
  const [{ versions, method }, found] = await Promise.all([
    counted(sql, actor, projectId, rows, today, id),
    sql.query<Row>(
      `${REACH} select ${COLUMNS}${FROM}
       where w.target_version_id = $2 and w.project_id = $3 and w.deleted_at is null and ${SEEN}
       order by w.position, w.number limit ${VERSION_PACKAGES + 1}`,
      [actor.id, id, projectId],
    ),
  ]);
  const packages = found.slice(0, VERSION_PACKAGES).map(listed);
  const groups = Object.fromEntries(
    RELEASE_GROUPS.map((group) => [group, []]),
  ) as unknown as Record<ReleaseGroup, ListedPackage[]>;
  let cancelled = 0;
  for (const item of packages) {
    const group = groupOf({
      state: stateOf(item.status.category),
      issue: item.type.issue,
      planning: item.type.planning,
      icon: item.type.icon,
    });
    if (group) groups[group].push(item);
    else cancelled += 1;
  }
  return {
    version: { ...versions[0]!, notes: row.notes },
    method,
    groups,
    cancelled,
    more: found.length > VERSION_PACKAGES,
    documents: await documentsOf(sql, actor, packages),
    may: level >= LEVEL.manage && !project?.archived,
  };
}
export type ReadVersion = Awaited<ReturnType<typeof readVersion>>;

/** The documents cited in these packages, each once, of those whoever asks may open. */
async function documentsOf(
  sql: Sql,
  actor: Pick<Actor, "id">,
  packages: readonly ListedPackage[],
): Promise<VersionDocument[]> {
  if (!packages.length) return [];
  const rows = await sql<{
    id: string;
    package_id: string;
    kind: "document" | "portfolio";
    owner_id: string;
    doc_id: string;
  }>`
    select distinct on (d.owner_id, d.kind, d.doc_id) d.id, d.package_id, d.kind, d.owner_id, d.doc_id
    from work_document d
    where d.package_id = any(string_to_array(${packages.map((one) => one.id).join("\n")}, E'\\n'))
    order by d.owner_id, d.kind, d.doc_id, d.added_at, d.id limit 200
  `;
  if (!rows.length) return [];
  const views = await viewItems(
    sql,
    actor.id,
    rows.map((row) => ({ kind: row.kind, ownerId: row.owner_id, id: row.doc_id })),
  );
  const refs = new Map(packages.map((one) => [one.id, one.ref]));
  return rows.flatMap((row, index) => {
    const view = views[index];
    return view ? [{ id: row.id, packageRef: refs.get(row.package_id) ?? "", view }] : [];
  });
}

/**
 * The draft of the notes, of its finished packages. The notes are read by everyone who sees the
 * project: what is reserved, or classified above the project, stays out, and only how many is said.
 */
export async function draftVersionNotes(
  sql: Sql,
  actor: Actor,
  projectId: string,
  id: string,
  headings: Readonly<Record<NoteGroup, string>>,
): Promise<{ markdown: string; left: number; more: boolean }> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  const [version] = await sql`
    select 1 from project_version where id = ${id} and project_id = ${projectId}
  `;
  if (!version) throw new ProjectError("Esa versión ya no existe.", "missing");
  const rows = await sql<{
    code: string;
    number: number;
    title: string;
    planning: "work" | "summary" | "milestone";
    icon: string;
    issue: boolean;
    reserved: boolean;
    level: ClassLevel | null;
    project_level: ClassLevel;
  }>`
    select c.code, w.number, w.title, t.planning, t.icon, t.issue, w.reserved, w.level,
      p.level as project_level
    from work_package w join project p on p.id = w.project_id
    join project_code c on c.project_id = w.project_id and c.current
    join work_type t on t.id = w.type_id join work_choice s on s.id = w.status_id
    where w.target_version_id = ${id} and w.project_id = ${projectId} and w.deleted_at is null
      and s.category = 'done'
    order by w.closed_at nulls last, w.number limit ${VERSION_PACKAGES + 1}
  `;
  const shown = rows.slice(0, VERSION_PACKAGES);
  const fit = shown.filter(
    (row) =>
      !row.reserved &&
      stricter(row.level ?? row.project_level, row.project_level) === row.project_level,
  );
  const markdown = draftNotes(
    fit.map((row) => ({
      ref: formatRef(row.code, Number(row.number)),
      title: row.title,
      state: "done",
      issue: row.issue,
      planning: row.planning,
      icon: row.icon,
    })),
    headings,
  );
  return { markdown, left: shown.length - fit.length, more: rows.length > VERSION_PACKAGES };
}

export type VersionInput = {
  projectId: string;
  id?: string;
  name: string;
  state: VersionState;
  dueDate: string | null;
  /** Left out: as it was. */
  startDate?: string | null;
  description?: string;
  ownerId?: string | null;
  notes?: string;
  /** The one read; given, a save over another's change is refused. */
  version?: number;
};

/** Save one; of a released one, how many of its packages were still open, to say so. */
export function writeVersion(
  sql: Sql,
  actor: Actor,
  input: VersionInput,
): Promise<{ id: string; open: number }> {
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const taken = await tx`
      select 1 from project_version where project_id = ${input.projectId}
        and lower(name) = lower(${name}) and id <> ${input.id ?? ""}
    `;
    if (taken[0]) throw new ProjectError("Ya hay una versión con ese nombre.");
    const [was] = input.id
      ? await tx<VersionRow>`
          select v.id, v.name, v.state, v.description, v.start_date as "startDate",
            v.due_date as "dueDate", v.owner_id as "ownerId", u.name as "ownerName", v.version, v.notes
          from project_version v left join "user" u on u.id = v.owner_id
          where v.id = ${input.id} and v.project_id = ${input.projectId} for update of v
        `
      : [];
    if (input.id && !was) throw new ProjectError("Esa versión ya no existe.", "missing");
    if (was && input.version !== undefined && Number(was.version) !== input.version)
      throw new ProjectError(
        "Otra persona ha cambiado esta versión mientras la editabas. Vuelve a abrirla.",
        "conflict",
      );
    const next = {
      startDate: input.startDate === undefined ? (was?.startDate ?? null) : input.startDate,
      description:
        input.description === undefined ? (was?.description ?? "") : longText(input.description),
      ownerId: input.ownerId === undefined ? (was?.ownerId ?? null) : input.ownerId,
      notes: input.notes === undefined ? (was?.notes ?? "") : longText(input.notes),
    };
    if (next.startDate && input.dueDate && next.startDate > input.dueDate)
      throw new ProjectError("El inicio no puede ir después de la fecha prevista.");
    let ownerName = was?.ownerName ?? "";
    if (next.ownerId && next.ownerId !== was?.ownerId) {
      await requirePerson(tx, input.projectId, next.ownerId);
      const [owner] = await tx<{ name: string }>`
        select name from "user" where id = ${next.ownerId}
      `;
      ownerName = owner?.name ?? "";
    }
    if (!next.ownerId) ownerName = "";
    const now = Date.now();
    const id = input.id ?? randomUUID();
    if (was)
      await tx`
        update project_version set name = ${name}, state = ${input.state},
          due_date = ${input.dueDate}::date, start_date = ${next.startDate}::date,
          description = ${next.description}, owner_id = ${next.ownerId}, notes = ${next.notes},
          version = version + 1,
          released_at = case when ${input.state} = 'open'
            then null else coalesce(released_at, ${now}::bigint) end
        where id = ${id}
      `;
    else
      await tx`
        insert into project_version (id, project_id, name, state, due_date, start_date, description,
          owner_id, notes, released_at, created_at)
        values (${id}, ${input.projectId}, ${name}, ${input.state}, ${input.dueDate}::date,
          ${next.startDate}::date, ${next.description}, ${next.ownerId}, ${next.notes},
          case when ${input.state} = 'open' then null else ${now}::bigint end, ${now}::bigint)
      `;
    // The name first: the history names the version by it.
    const changes: Change[] = [{ field: "name", ...(was ? { from: was.name } : {}), to: name }];
    const changed = (field: string, from: string | null, to: string | null) => {
      if (was ? from !== to : to !== null) changes.push({ field, ...(was ? { from } : {}), to });
    };
    changed("versionState", was?.state ?? null, input.state);
    changed("startDate", was?.startDate ?? null, next.startDate);
    changed("dueDate", was?.dueDate ?? null, input.dueDate);
    changed("owner", was?.ownerName || null, ownerName || null);
    // Long texts: that they changed, not what they say.
    if (was && was.description !== next.description) changes.push({ field: "description" });
    if (was && was.notes !== next.notes) changes.push({ field: "notes" });
    await writeChange(tx, input.projectId, actor, "version-saved", changes);
    if (input.state !== "released") return { id, open: 0 };
    const [open] = await tx<{ count: number }>`
      select count(*)::int as count from work_package w join work_choice s on s.id = w.status_id
      where w.target_version_id = ${id} and w.deleted_at is null
        and s.category not in ('done', 'cancelled')
    `;
    return { id, open: Number(open?.count ?? 0) };
  });
}

/** As it was asked before the roadmap: what is not given stays as it was. */
export async function saveVersion(sql: Sql, actor: Actor, input: VersionInput): Promise<string> {
  return (await writeVersion(sql, actor, input)).id;
}

/** Take out one that nothing names; one in use is closed instead. */
export function removeVersion(
  sql: Sql,
  actor: Actor,
  projectId: string,
  id: string,
): Promise<void> {
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const used = await tx`
      select 1 from work_package where ${id} in (found_version_id, target_version_id) limit 1
    `;
    if (used[0])
      throw new ProjectError("Hay paquetes con esa versión: ciérrala en vez de quitarla.");
    const [gone] = await tx<{ name: string }>`
      delete from project_version where id = ${id} and project_id = ${projectId} returning name
    `;
    if (!gone) throw new ProjectError("Eso ya no existe.", "missing");
    await writeChange(tx, projectId, actor, "version-removed", [
      { field: "name", from: gone.name, to: null },
    ]);
  });
}
