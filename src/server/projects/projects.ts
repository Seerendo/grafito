import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { isGuest } from "@/server/guests";
import type { Level as ClassLevel } from "@/domain/classification";
import { isCode, proposeCode } from "@/domain/projects/refs";
import { containing } from "../people.ts";
import {
  holdOpenProject,
  holdProject,
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
  type Change,
} from "./access.ts";
import { copyRoles, membersOf } from "./members.ts";
import { copyPackages } from "./package-moves.ts";
import { moduleOnOrg } from "@/server/switches";

/** Projects, programs and portfolios: listing, reading, making, changing and archiving them. */

export type ProjectKind = "portfolio" | "program" | "project";

/** How many a list carries; more, and it says so: they are searched. */
export const SHOWN = 500;

export type Tag = { id: string; name: string; color: string; category: string | null };

export type ListedProject = {
  id: string;
  code: string;
  name: string;
  kind: ProjectKind;
  parentId: string | null;
  orgName: string;
  leadName: string;
  state: Tag;
  priority: Tag | null;
  classification: ClassLevel;
  startDate: string | null;
  endDate: string | null;
  archived: boolean;
  /** How far the person who asks gets in it. */
  level: number;
  /** Nobody is left who runs it: said only to whom passes every project. */
  unmanaged: boolean;
};

type Row = {
  id: string;
  code: string;
  name: string;
  kind: ProjectKind;
  parent_id: string | null;
  org_id: string;
  org_name: string;
  lead_id: string | null;
  lead_name: string | null;
  state_id: string;
  state_name: string;
  state_color: string;
  state_category: string;
  priority_id: string | null;
  priority_name: string | null;
  priority_color: string | null;
  level: ClassLevel;
  start_date: string | null;
  end_date: string | null;
  archived_at: number | null;
  mine: number;
  unmanaged: boolean;
};

/** What a project needs to be shown; `a` is who asks and how far they get. */
const SHOWS = `
  p.id, c.code, p.name, p.kind, p.org_id, o.name as org_name, p.lead_id, lead.name as lead_name,
  s.id as state_id, s.name as state_name, s.color as state_color, s.category as state_category,
  y.id as priority_id, y.name as priority_name, y.color as priority_color,
  p.level, p.start_date, p.end_date, p.archived_at, a.level as mine,
  -- A parent out of reach is not named.
  up.project_id as parent_id
  from project p join reach a on a.project_id = p.id
  left join reach up on up.project_id = p.parent_id
  join project_code c on c.project_id = p.id and c.current
  join app_org o on o.id = p.org_id join work_choice s on s.id = p.state_id
  left join work_choice y on y.id = p.priority_id left join "user" lead on lead.id = p.lead_id`;

function listed(row: Row): ListedProject {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    parentId: row.parent_id,
    orgName: row.org_name,
    leadName: row.lead_name ?? "",
    state: {
      id: row.state_id,
      name: row.state_name,
      color: row.state_color,
      category: row.state_category,
    },
    priority: row.priority_id
      ? {
          id: row.priority_id,
          name: row.priority_name ?? "",
          color: row.priority_color ?? "",
          category: null,
        }
      : null,
    classification: row.level,
    startDate: row.start_date,
    endDate: row.end_date,
    archived: row.archived_at !== null,
    level: Number(row.mine),
    unmanaged: row.unmanaged === true,
  };
}

export type ProjectsAsk = {
  /** Every one, or only those they are in. Unsaid, all that they reach: who passes them, every one. */
  all?: boolean;
  archived: boolean;
  templates: boolean;
  query: string;
};

export async function listProjects(
  sql: Sql,
  actor: Actor,
  ask: ProjectsAsk,
): Promise<{ projects: ListedProject[]; more: boolean }> {
  const all = ask.all !== false && actor.passes;
  const rows = await sql.query<Row>(
    `with reach as materialized (select project_id, level from project_access($1, $2))
     select ${SHOWS.replace("a.level as mine,", `a.level as mine, ${all ? "not project_managed(p.id)" : "false"} as unmanaged,`)}
     where (p.archived_at is not null) = $3 and p.template = $4
       and ($5 = '' or lower(p.name) like $6 or lower(c.code) like $6)
     order by lower(p.name), p.id limit ${SHOWN + 1}`,
    [actor.id, all, ask.archived, ask.templates, ask.query.trim(), containing(ask.query)],
  );
  return { projects: rows.slice(0, SHOWN).map(listed), more: rows.length > SHOWN };
}

/** The id of a project from its id or from any code it had. */
export async function projectId(sql: Sql, ref: string): Promise<string> {
  const rows = await sql<{ id: string }>`
    select id from project where id = ${ref}
    union all
    select project_id from project_code where code = ${ref.toUpperCase()} and project_id is not null
    limit 1
  `;
  if (!rows[0]) throw missing();
  return rows[0].id;
}

export async function readProject(sql: Sql, actor: Actor, ref: string) {
  const id = await projectId(sql, ref);
  const level = await requireLevel(sql, actor.id, id, LEVEL.read);
  const rows = await sql.query<
    Row & {
      description: string;
      goals: string;
      scope: string;
      visibility: "members" | "org";
      labels: string[];
      template: boolean;
      version: number;
      created_at: number;
      created_by_name: string;
      given: boolean;
      desk: boolean;
      progress_method: NonNullable<ProjectPatch["progressMethod"]>;
      approves_time: boolean;
    }
  >(
    `with reach as materialized (select project_id, level from project_access($1))
     select p.description, p.goals, p.scope, p.visibility, p.labels, p.template, p.version,
       p.created_at, p.created_by_name, p.progress_method, p.approves_time,
       exists (select 1 from project_access($1, false) g where g.project_id = p.id) as given,
       exists (select 1 from desk_queue q where q.project_id = p.id) as desk, ${SHOWS}
     where p.id = $2`,
    [actor.id, id],
  );
  const row = rows[0];
  if (!row) throw missing();
  const [members, children, parent, begun, desk] = await Promise.all([
    membersOf(sql, id),
    childrenOf(sql, actor.id, id),
    row.parent_id ? nameOf(sql, row.parent_id) : null,
    level === LEVEL.manage ? begunIn(sql, id, row.org_id) : null,
    row.desk ? moduleOnOrg(sql, "mesa", row.org_id) : false,
  ]);
  return {
    ...listed(row),
    /** For who runs it: what there is already in it, and so what is next. */
    begun,
    orgId: row.org_id,
    leadId: row.lead_id,
    description: row.description,
    goals: row.goals,
    scope: row.scope,
    visibility: row.visibility,
    labels: row.labels,
    template: row.template,
    /** Requests come in here, from people without an account. */
    desk,
    progressMethod: row.progress_method,
    approvesTime: row.approves_time,
    version: row.version,
    createdAt: Number(row.created_at),
    createdBy: row.created_by_name,
    parent,
    members,
    children,
    /** They only get here because they pass every project: it is written in the audit. */
    passing: !row.given,
  };
}

async function begunIn(sql: Sql, id: string, orgId: string) {
  const [row] = await sql<{
    any: boolean;
    assigned: boolean;
    dated: boolean;
    linked: boolean;
    calendar: boolean;
  }>`
    with recursive above(id) as (
      select ${orgId}::text union
      select o.parent_id from app_org o join above on above.id = o.id where o.parent_id is not null)
    select exists (select 1 from work_package where project_id = ${id} and deleted_at is null) as any,
      exists (select 1 from work_package where project_id = ${id} and deleted_at is null
        and assignee_id is not null) as assigned,
      exists (select 1 from work_package where project_id = ${id} and deleted_at is null
        and end_date is not null) as dated,
      exists (select 1 from work_dependency d join work_package w on w.id = d.to_id
        where w.project_id = ${id} and w.deleted_at is null) as linked,
      exists (select 1 from work_calendar c where c.week is not null and (c.scope = 'instance'
        or c.project_id = ${id} or c.org_id in (select id from above))) as calendar
  `;
  return row!;
}

export type ReadProject = Awaited<ReturnType<typeof readProject>>;

const nameOf = async (sql: Sql, id: string) => {
  const rows = await sql<{ id: string; code: string; name: string }>`
    select p.id, c.code, p.name from project p
    join project_code c on c.project_id = p.id and c.current where p.id = ${id}
  `;
  return rows[0] ?? null;
};

/** Those right inside it that the person reaches. */
async function childrenOf(sql: Sql, personId: string, id: string): Promise<ListedProject[]> {
  const rows = await sql.query<Row>(
    `with reach as materialized (select project_id, level from project_access($1))
     select ${SHOWS} where p.parent_id = $2 and p.archived_at is null order by lower(p.name), p.id
     limit ${SHOWN}`,
    [personId, id],
  );
  return rows.map(listed);
}

// ── Where they may be ────────────────────────────────────────────────────────

/**
 * The organizations a person may make projects in: theirs, or all for whom passes; and of those,
 * the ones that have projects (`module_org`), with those below them.
 */
export async function orgsForProjects(
  sql: Sql,
  actor: Actor,
): Promise<{ id: string; name: string; parentId: string | null }[]> {
  return sql<{ id: string; name: string; parentId: string | null }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${actor.id}
      union
      select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
    ),
    open(id) as (
      select org_id from module_org where module_id = 'proyectos'
      union
      select o.id from app_org o join open on open.id = o.parent_id
    )
    select o.id, o.name, o.parent_id as "parentId" from app_org o
    where (${actor.passes}::boolean or o.id in (select id from mine))
      and (o.id in (select id from open) or not exists (
        select 1 from app_plugin where id = 'proyectos' and scope = 'chosen'))
    order by o.name
  `;
}

async function requireOrg(sql: Sql, actor: Actor, orgId: string): Promise<void> {
  if (!(await orgsForProjects(sql, actor)).some((org) => org.id === orgId))
    throw new ProjectError("No puedes poner proyectos en esa organización.", "forbidden");
}

const holdTree = (tx: Sql) => tx`select pg_advisory_xact_lock(hashtext('grafito project tree'))`;

/** The parent of a project: one the person runs, not archived, and not below the project itself. */
async function requireParent(tx: Sql, actor: Actor, parentId: string, id?: string): Promise<void> {
  // One at a time: two moves at once could close a circle that neither of them sees.
  await holdTree(tx);
  // Held, so that nobody archives it meanwhile.
  await tx`select id from project where id = ${parentId} for update`;
  await requireLevel(tx, actor.id, parentId, LEVEL.manage);
  const above = await tx<{ id: string; archived: boolean; template: boolean }>`
    with recursive up(id, parent_id, archived, template, n) as (
      select id, parent_id, archived_at is not null, template, 0 from project where id = ${parentId}
      union all
      select p.id, p.parent_id, p.archived_at is not null, p.template, up.n + 1
      from project p join up on p.id = up.parent_id where up.n < 50
    )
    select id, archived, template from up order by n
  `;
  if (id && above.some((step) => step.id === id))
    throw new ProjectError("Un proyecto no puede estar dentro de sí mismo.");
  if (above[0]?.archived) throw new ProjectError("Ese proyecto está archivado.");
  if (above[0]?.template) throw new ProjectError("Una plantilla no lleva proyectos dentro.");
}

async function requireChoice(sql: Sql, kind: "project_state" | "priority", id: string) {
  const rows = await sql`
    select id from work_choice where id = ${id} and kind = ${kind} and not archived
  `;
  if (!rows[0])
    throw new ProjectError(
      kind === "priority" ? "Esa prioridad no existe." : "Ese estado no existe.",
    );
}

/** Whoever leads it has to reach it: being named gives no access. */
async function requireLead(sql: Sql, projectId: string, leadId: string): Promise<void> {
  if (!(await levelIn(sql, leadId, projectId)))
    throw new ProjectError("Quien lo dirige tiene que participar en el proyecto.");
  if (await isGuest(sql, leadId))
    throw new ProjectError("Las personas de otras instancias solo miran.");
}

// ── Codes ────────────────────────────────────────────────────────────────────

/** Take a code for a project. It is never given to another, not even when its own is deleted. */
async function takeCode(tx: Sql, id: string, code: string): Promise<void> {
  if (!isCode(code))
    throw new ProjectError(
      "El código lleva de 2 a 10 letras mayúsculas o cifras, y empieza por letra.",
    );
  await tx`update project_code set current = false where project_id = ${id} and current`;
  // A project may go back to a code that was its own.
  const rows = await tx`
    insert into project_code (code, project_id, current, created_at)
    values (${code}, ${id}, true, ${Date.now()}::bigint)
    on conflict (code) do update set current = true where project_code.project_id = ${id}
    returning code
  `;
  if (!rows[0]) throw new ProjectError("Ese código ya es, o fue, de otro proyecto.", "conflict");
}

/** A free code for a name. */
export async function suggestCode(sql: Sql, name: string): Promise<string> {
  const base = proposeCode(name);
  const taken = await sql<{ code: string }>`
    select code from project_code where code like ${`${base.slice(0, 6)}%`}
  `;
  return proposeCode(name, new Set(taken.map((row) => row.code)));
}

// ── Making and changing ──────────────────────────────────────────────────────

const plain = (text: string, max: number) =>
  text.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, max);
const long = (text: string) => text.replaceAll("\0", "").trim().slice(0, 50_000);

function cleanLabels(labels: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const label of labels) {
    const clean = plain(label, 40);
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()].slice(0, 20);
}

export type NewProject = {
  name: string;
  code: string;
  kind: ProjectKind;
  orgId: string;
  parentId: string | null;
  /** What it starts from: its texts, its settings and the roles to fill, but not its people. */
  templateId: string | null;
  /** Make a template, to start others from. */
  template: boolean;
};

async function makeManager(tx: Sql, actor: Actor, id: string, now: number): Promise<void> {
  const [role] = await tx<{ id: string; name: string }>`
    select id, name from project_role where level = 3 and not archived order by position, id limit 1
  `;
  if (!role) throw new ProjectError("No hay ningún papel que dirija proyectos.");
  await tx`
    insert into project_member (id, project_id, role_id, user_id, added_at)
    values (${randomUUID()}, ${id}, ${role.id}, ${actor.id}, ${now}::bigint)
  `;
  await writeChange(tx, id, actor, "member-added", [
    { field: "user", to: actor.name },
    { field: "role", to: role.name },
  ]);
}

export async function createProject(sql: Sql, actor: Actor, input: NewProject): Promise<string> {
  if (!actor.creates) throw new ProjectError("Tu rol no permite crear proyectos.", "forbidden");
  const name = plain(input.name, 160);
  if (!name) throw new ProjectError("Escribe un nombre.");
  await requireOrg(sql, actor, input.orgId);
  const id = randomUUID();
  const now = Date.now();
  await sql.transaction(async (tx) => {
    if (input.parentId) await requireParent(tx, actor, input.parentId);
    if (input.templateId) await requireLevel(tx, actor.id, input.templateId, LEVEL.read);
    await tx`
      insert into project (id, org_id, parent_id, kind, name, state_id, template, created_by,
        created_by_name, created_at, updated_at)
      values (${id}, ${input.orgId}, ${input.parentId}, ${input.kind}, ${name},
        (select id from work_choice where kind = 'project_state' and not archived
          order by position, id limit 1),
        ${input.template}, ${actor.id}, ${actor.name}, ${now}::bigint, ${now}::bigint)
    `;
    await takeCode(tx, id, input.code);
    await writeChange(tx, id, actor, "created", [{ field: "name", to: name }]);
    // Whoever makes it runs it; an administrator already does, as every other, without being in it.
    if (!actor.passes) await makeManager(tx, actor, id, now);
    // With the types of the template, on the version of their flow it has; else, with all there are.
    await tx`
      insert into project_type (project_id, type_id, flow_id, flow_number)
      select ${id}, type_id, flow_id, flow_number from project_type where project_id = ${input.templateId}
    `;
    await tx`
      insert into work_type_field (id, type_id, project_id, field_id, section, position, required,
        hidden, shown_when)
      select gen_random_uuid()::text, type_id, ${id}, field_id, section, position, required, hidden,
        shown_when from work_type_field where project_id = ${input.templateId}
    `;
    if (!input.templateId)
      await tx`
        insert into project_type (project_id, type_id, flow_id, flow_number)
        select ${id}, t.id, t.flow_id, max(f.number) from work_type t
        join work_flow_version f on f.flow_id = t.flow_id and f.state = 'published'
        where not t.archived group by t.id, t.flow_id
      `;
    if (input.templateId) {
      const copied = await tx<{
        level: string;
        visibility: string;
        priority_id: string | null;
        labels: string[];
      }>`
        update project p set description = m.description, goals = m.goals, scope = m.scope,
          labels = m.labels, level = m.level, visibility = m.visibility, priority_id = m.priority_id,
          progress_method = m.progress_method, approves_time = m.approves_time
        from project m where p.id = ${id} and m.id = ${input.templateId} and m.template
        returning p.level, p.visibility, p.priority_id, p.labels
      `;
      if (!copied[0]) throw new ProjectError("Esa plantilla no existe.", "missing");
      await writeChange(tx, id, actor, "updated", [
        { field: "classification", from: null, to: copied[0].level },
        { field: "visibility", from: null, to: copied[0].visibility },
        { field: "priorityId", from: null, to: copied[0].priority_id },
        { field: "labels", from: null, to: copied[0].labels },
        { field: "description" },
        { field: "goals" },
        { field: "scope" },
      ]);
      await copyRoles(tx, actor, input.templateId, id);
      await copyPackages(tx, actor, input.templateId, id);
    }
  });
  return id;
}

export type ProjectPatch = Partial<{
  name: string;
  code: string;
  kind: ProjectKind;
  orgId: string;
  parentId: string | null;
  description: string;
  goals: string;
  scope: string;
  stateId: string;
  priorityId: string | null;
  leadId: string | null;
  visibility: "members" | "org";
  classification: ClassLevel;
  startDate: string | null;
  endDate: string | null;
  labels: string[];
  /** How its progress is worked out (progress.ts). */
  progressMethod: "packages" | "weighted" | "effort" | "deliverables" | "manual";
  /** The hours logged in it wait for somebody to approve them (time.ts). */
  approvesTime: boolean;
}>;

/** What each field is in the table. The code has its own. */
const COLUMN = {
  name: "name",
  kind: "kind",
  orgId: "org_id",
  parentId: "parent_id",
  description: "description",
  goals: "goals",
  scope: "scope",
  stateId: "state_id",
  priorityId: "priority_id",
  leadId: "lead_id",
  visibility: "visibility",
  classification: "level",
  startDate: "start_date",
  endDate: "end_date",
  labels: "labels",
  progressMethod: "progress_method",
  approvesTime: "approves_time",
} as const satisfies Record<Exclude<keyof ProjectPatch, "code">, string>;

type Value = Change["to"];
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Change some fields of a project, made on `version`; who arrives late is told, and nothing is lost. */
export async function updateProject(
  sql: Sql,
  actor: Actor,
  id: string,
  version: number,
  patch: ProjectPatch,
): Promise<{ version: number; changes: Change[] }> {
  return sql.transaction(async (tx) => {
    // Before the project itself, and always in this order: two moves do not wait for each other.
    if (patch.parentId) await holdTree(tx);
    await holdOpenProject(tx, id);
    await requireLevel(tx, actor.id, id, LEVEL.manage);
    const [now] = await tx<Record<string, unknown> & { version: number; code: string }>`
      select p.*, c.code from project p join project_code c on c.project_id = p.id and c.current
      where p.id = ${id}
    `;
    if (!now) throw missing();
    if (now.version !== version)
      throw new ProjectError(
        "Alguien lo cambió mientras lo editabas. Mira cómo está ahora y repite tu cambio.",
        "conflict",
      );
    const next: Record<string, unknown> = { ...patch };
    if (patch.name !== undefined) {
      next.name = plain(patch.name, 160);
      if (!next.name) throw new ProjectError("Escribe un nombre.");
    }
    for (const field of ["description", "goals", "scope"] as const)
      if (patch[field] !== undefined) next[field] = long(patch[field]);
    if (patch.labels) next.labels = cleanLabels(patch.labels);
    const changes: Change[] = [];
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [field, column] of Object.entries(COLUMN)) {
      if (next[field] === undefined || same(next[field], now[column])) continue;
      changes.push({ field, from: now[column] as Value, to: next[field] as Value });
      // The labels go as text: a list is not a parameter that both databases take alike.
      sets.push(
        field === "labels"
          ? `labels = array(select jsonb_array_elements_text($${values.push(JSON.stringify(next.labels))}::jsonb))`
          : `${column} = $${values.push(next[field])}`,
      );
    }
    const changed = new Set(changes.map((change) => change.field));
    if (changed.has("orgId")) await requireOrg(tx, actor, patch.orgId!);
    if (changed.has("parentId") && patch.parentId)
      await requireParent(tx, actor, patch.parentId, id);
    if (changed.has("stateId")) await requireChoice(tx, "project_state", patch.stateId!);
    if (changed.has("priorityId") && patch.priorityId)
      await requireChoice(tx, "priority", patch.priorityId);
    if (changed.has("leadId") && patch.leadId) await requireLead(tx, id, patch.leadId);
    const start = next.startDate === undefined ? now.start_date : next.startDate;
    const end = next.endDate === undefined ? now.end_date : next.endDate;
    if (start && end && String(end) < String(start))
      throw new ProjectError("La fecha de fin es anterior a la de inicio.");
    if (patch.code !== undefined && patch.code !== now.code) {
      await takeCode(tx, id, patch.code);
      changes.push({ field: "code", from: now.code, to: patch.code });
    }
    if (!changes.length) return { version, changes };
    values.push(Date.now(), id);
    await tx.query(
      `update project set ${[...sets, "version = version + 1"].join(", ")},
         updated_at = $${values.length - 1} where id = $${values.length}`,
      values,
    );
    await writeChange(tx, id, actor, "updated", changes);
    return { version: version + 1, changes };
  });
}

/** Out of the lists and read only, or back. */
export async function archiveProject(
  sql: Sql,
  actor: Actor,
  id: string,
  archived: boolean,
): Promise<void> {
  await sql.transaction(async (tx) => {
    const held = await holdProject(tx, id);
    await requireLevel(tx, actor.id, id, LEVEL.manage);
    if (held.archived === archived) return;
    const now = Date.now();
    await tx`
      update project set archived_at = ${archived ? now : null}::bigint, version = version + 1,
        updated_at = ${now}::bigint where id = ${id}
    `;
    await writeChange(tx, id, actor, archived ? "archived" : "restored");
  });
}

/** For good: only archived, with nothing inside, and by whoever writes its code. */
export async function deleteProject(
  sql: Sql,
  actor: Actor,
  id: string,
  code: string,
): Promise<{ code: string; name: string }> {
  return sql.transaction(async (tx) => {
    const held = await holdProject(tx, id);
    await requireLevel(tx, actor.id, id, LEVEL.manage);
    if (!held.archived) throw new ProjectError("Archívalo antes de eliminarlo.");
    const project = await nameOf(tx, id);
    if (project?.code !== code.trim().toUpperCase())
      throw new ProjectError("Ese no es el código del proyecto.");
    const inside = await tx`select id from project where parent_id = ${id} limit 1`;
    // One the person may not reach also counts, and it is not said which.
    if (inside[0]) throw new ProjectError("Tiene proyectos dentro: muévelos o elimínalos antes.");
    // Before it: a package is tied to the types of its project.
    await tx`delete from work_package where project_id = ${id}`;
    await tx`delete from project where id = ${id}`;
    return { code: project.code, name: project.name };
  });
}

export type ProjectChange = {
  id: number;
  at: number;
  actorName: string;
  kind: string;
  changes: Change[];
};

/** The history, the latest first; `before` is the last one seen. */
export async function projectHistory(
  sql: Sql,
  actor: Actor,
  id: string,
  before?: number,
): Promise<{ changes: ProjectChange[]; more: boolean }> {
  await requireLevel(sql, actor.id, id, LEVEL.read);
  const rows = await sql<{
    id: number;
    at: number;
    actor_name: string;
    kind: string;
    changes: Change[];
  }>`
    select id, at, actor_name, kind, changes from work_change
    where project_id = ${id} and package_id is null and (${before ?? null}::bigint is null or id < ${before ?? null}::bigint)
    order by id desc limit 51
  `;
  const shown = rows.slice(0, 50);
  return {
    changes: await namesOf(
      sql,
      actor,
      shown.map((row) => ({
        id: Number(row.id),
        at: Number(row.at),
        actorName: row.actor_name,
        kind: row.kind,
        changes: row.changes,
      })),
    ),
    more: rows.length > 50,
  };
}

const BY_ID = new Set([
  "orgId",
  "parentId",
  "stateId",
  "statusId",
  "typeId",
  "priorityId",
  "severityId",
  "resolutionId",
  "leadId",
  "assigneeId",
  "responsibleId",
  "teamId",
  "userId",
  "package",
  "foundVersionId",
  "targetVersionId",
  "sprintId",
]);

/** Ids in the history as the names they have now; a project the person does not reach has none. */
export async function namesOf(
  sql: Sql,
  actor: Actor,
  changes: ProjectChange[],
): Promise<ProjectChange[]> {
  const ids = new Set<string>();
  for (const { changes: fields } of changes)
    for (const { field, from, to } of fields)
      if (BY_ID.has(field)) for (const id of [from, to]) if (typeof id === "string") ids.add(id);
  if (!ids.size) return changes;
  const list = [...ids].join("\n");
  const rows = await sql<{ id: string; name: string }>`
    with asked as (select unnest(string_to_array(${list}, E'\\n')) as id)
    select id, name from work_choice where id in (select id from asked)
    union all select id, name from app_org where id in (select id from asked)
    union all select id, name from "user" where id in (select id from asked)
    union all select id, name from work_type where id in (select id from asked)
    union all select id, name from work_team where id in (select id from asked)
    union all select p.id, p.name from project p join project_access(${actor.id}) a on a.project_id = p.id
      where p.id in (select id from asked)
    union all select w.id, c.code || '-' || lpad(w.number::text, greatest(4, length(w.number::text)), '0')
        || ' ' || w.title
      from work_package w join project_access(${actor.id}) a on a.project_id = w.project_id
      join project_code c on c.project_id = w.project_id and c.current
      where w.id in (select id from asked)
        and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${actor.id})))
        or work_reserved_for(w.id, ${actor.id}))
    union all select v.id, v.name from project_version v
      join project_access(${actor.id}) a on a.project_id = v.project_id
      where v.id in (select id from asked)
    union all select s.id, s.name from project_sprint s
      join project_access(${actor.id}) a on a.project_id = s.project_id
      where s.id in (select id from asked)
  `;
  const names = new Map(rows.map((row) => [row.id, row.name]));
  const named = (id: Value) => (typeof id === "string" ? (names.get(id) ?? "—") : id);
  return changes.map((entry) => ({
    ...entry,
    changes: entry.changes.map((change) =>
      BY_ID.has(change.field)
        ? { ...change, from: named(change.from), to: named(change.to) }
        : change,
    ),
  }));
}
