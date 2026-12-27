import { randomUUID } from "node:crypto";
import { stricter, type Level as ClassLevel } from "@/domain/classification";
import { storableText } from "@/domain/storable";
import {
  checkTransition,
  isClosed,
  lockedIn,
  readFlow,
  transitionsFor,
  type Actor as FlowActor,
  type Category,
  type Flow,
} from "@/domain/projects/flow";
import {
  clashes,
  PACKAGE_COLUMN,
  PACKAGE_FIELDS,
  roleIn,
  type PackageField,
  type PersonRole,
} from "@/domain/projects/package";
import { formatRef, parseRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { containing } from "../people.ts";
import {
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
  type Change,
  type ProjectLevel,
} from "./access.ts";
import type { Tag } from "./projects.ts";

/**
 * Work packages: listing, reading, making and changing them. Every change of a field goes through
 * `changePackage` and every change of state through `transition`: both hold the row, raise its
 * version and write the history in the same transaction.
 */

/** How many a list carries; more, and it says so. */
export const LISTED = 1000;

export type PackageType = {
  id: string;
  name: string;
  icon: string;
  color: string;
  planning: "work" | "summary" | "milestone";
  issue: boolean;
};
export type ListedPackage = {
  id: string;
  ref: string;
  projectId: string;
  title: string;
  parentId: string | null;
  type: PackageType;
  status: Tag;
  priority: Tag | null;
  severity: Tag | null;
  assigneeId: string | null;
  assigneeName: string;
  startDate: string | null;
  endDate: string | null;
  deadline: string | null;
  labels: string[];
  /** The stricter of its own and its project's. */
  classification: ClassLevel;
  updatedAt: number;
  closed: boolean;
  deleted: boolean;
  version: number;
};

type Row = {
  id: string;
  project_id: string;
  code: string;
  number: number;
  title: string;
  parent_id: string | null;
  type: PackageType;
  status: Tag;
  priority: Tag | null;
  severity: Tag | null;
  assignee_id: string | null;
  assignee_name: string | null;
  start_date: string | null;
  end_date: string | null;
  deadline: string | null;
  labels: string[];
  level: ClassLevel | null;
  project_level: ClassLevel;
  updated_at: number;
  closed_at: number | null;
  deleted_at: number | null;
  version: number;
};

const tag = (from: string) =>
  `case when ${from}.id is null then null else jsonb_build_object('id', ${from}.id, 'name', ${from}.name,
    'color', ${from}.color, 'category', ${from}.category) end`;

/** What a package needs to be shown, only of the projects the person ($1) reaches. */
const SHOWS = `
  w.id, w.project_id, c.code, w.number, w.title, w.parent_id, w.assignee_id, who.name as assignee_name,
  w.start_date, w.end_date, w.deadline, w.labels, w.level, p.level as project_level, w.updated_at,
  w.closed_at, w.deleted_at, w.version,
  jsonb_build_object('id', t.id, 'name', t.name, 'icon', t.icon, 'color', t.color,
    'planning', t.planning, 'issue', t.issue) as type,
  ${tag("s")} as status, ${tag("y")} as priority, ${tag("v")} as severity
  from work_package w join reach a on a.project_id = w.project_id join project p on p.id = w.project_id
  join project_code c on c.project_id = w.project_id and c.current join work_type t on t.id = w.type_id
  join work_choice s on s.id = w.status_id left join work_choice y on y.id = w.priority_id
  left join work_choice v on v.id = w.severity_id left join "user" who on who.id = w.assignee_id`;
const REACH = "with reach as materialized (select project_id, level from project_access($1))";

const listed = (row: Row): ListedPackage => ({
  id: row.id,
  ref: formatRef(row.code, Number(row.number)),
  projectId: row.project_id,
  title: row.title,
  parentId: row.parent_id,
  type: row.type,
  status: row.status,
  priority: row.priority,
  severity: row.severity,
  assigneeId: row.assignee_id,
  assigneeName: row.assignee_name ?? "",
  startDate: row.start_date,
  endDate: row.end_date,
  deadline: row.deadline,
  labels: row.labels,
  classification: stricter(row.level ?? row.project_level, row.project_level),
  updatedAt: Number(row.updated_at),
  closed: row.closed_at !== null,
  deleted: row.deleted_at !== null,
  version: row.version,
});

/** Not there, and not allowed: the same answer. */
export const missingPackage = () =>
  new ProjectError("Ese paquete no existe o no puedes verlo.", "missing");

export type PackagesAsk = {
  projectId: string;
  show: "open" | "all" | "trash";
  query: string;
};

export async function listPackages(
  sql: Sql,
  actor: Actor,
  ask: PackagesAsk,
): Promise<{ packages: ListedPackage[]; more: boolean }> {
  await requireLevel(sql, actor.id, ask.projectId, ask.show === "trash" ? LEVEL.work : LEVEL.read);
  const ref = parseRef(ask.query) ?? { number: /^\d{1,15}$/.exec(ask.query.trim())?.[0] };
  const rows = await sql.query<Row>(
    // Which ones first, and then all of theirs: sorting them whole takes five times as long.
    `${REACH}, picked as (
       select w.id from work_package w
       where w.project_id = $2 and (w.deleted_at is not null) = $3 and ($4 or w.closed_at is null)
         and ($5 = '' or lower(w.title) like $6 or w.number = $7::bigint)
       order by w.position, w.number limit ${LISTED + 1})
     select ${SHOWS} where w.id = any(array(select id from picked)) order by w.position, w.number`,
    [
      actor.id,
      ask.projectId,
      ask.show === "trash",
      ask.show !== "open",
      ask.query.trim(),
      containing(ask.query),
      ref.number ?? null,
    ],
  );
  return { packages: rows.slice(0, LISTED).map(listed), more: rows.length > LISTED };
}

/** Some by their id, those the person reaches; in no order. */
export async function packagesById(
  sql: Sql,
  personId: string,
  ids: readonly string[],
  /** This one, also from the trash. */
  even = "",
): Promise<Map<string, ListedPackage>> {
  if (!ids.length) return new Map();
  const rows = await sql.query<Row>(
    `${REACH} select ${SHOWS}
     where w.id = any(string_to_array($2, E'\\n')) and (w.deleted_at is null or w.id = $3)`,
    [personId, ids.join("\n"), even],
  );
  return new Map(rows.map((row) => [row.id, listed(row)]));
}

/** To choose one: of every project the person reaches, by its reference or part of its title. */
export async function findPackages(
  sql: Sql,
  actor: Actor,
  ask: { query: string; projectId?: string; not?: string },
): Promise<ListedPackage[]> {
  const ref = parseRef(ask.query);
  // One letter is in almost all of them.
  if (!ref && ask.query.trim().length < 2) return [];
  const rows = await sql.query<Row>(
    `${REACH}, picked as (
       select w.id from work_package w join reach r on r.project_id = w.project_id
       where w.deleted_at is null and ($2::text is null or w.project_id = $2) and w.id <> $3
         and (lower(w.title) like $4 or (w.number = $5::bigint and exists (
           select 1 from project_code o where o.project_id = w.project_id and o.code = $6)))
       order by w.closed_at is not null, w.updated_at desc, w.id limit 30)
     select ${SHOWS} where w.id = any(array(select id from picked))
     order by w.closed_at is not null, w.updated_at desc, w.id`,
    [
      actor.id,
      ask.projectId ?? null,
      ask.not ?? "",
      containing(ask.query),
      ref?.number ?? null,
      ref?.code ?? null,
    ],
  );
  return rows.map(listed);
}

/** The id of a package from its id, or from any reference it ever had. */
export async function packageId(sql: Sql, text: string): Promise<string> {
  const ref = parseRef(text);
  const rows = ref
    ? await sql<{ id: string }>`
        with place as (select project_id from project_code where code = ${ref.code})
        select id from work_package
          where project_id in (select project_id from place) and number = ${ref.number}::bigint
        union all
        select package_id from work_alias
          where project_id in (select project_id from place) and number = ${ref.number}::bigint
        limit 1
      `
    : await sql<{ id: string }>`select id from work_package where id = ${text}`;
  if (!rows[0]) throw missingPackage();
  return rows[0].id;
}

// ── Holding one ──────────────────────────────────────────────────────────────

export type Held = {
  id: string;
  project_id: string;
  number: number;
  code: string;
  type_id: string;
  parent_id: string | null;
  title: string;
  status_id: string;
  status_category: Category;
  team_id: string | null;
  author_id: string | null;
  assignee_id: string | null;
  responsible_id: string | null;
  level: ClassLevel | null;
  project_level: ClassLevel;
  start_date: string | null;
  end_date: string | null;
  planning: PackageType["planning"];
  closed_at: number | null;
  deleted_at: number | null;
  version: number;
  flow: unknown;
  /** How far who asks gets in its project. */
  mine: number;
} & Record<string, unknown>;

/** One at a time in each project: whatever changes which package is inside which. */
export const holdTree = (tx: Sql, projectId: string) =>
  tx`select pg_advisory_xact_lock(hashtext(${`grafito packages ${projectId}`}))`;

/**
 * Hold a package while something in it changes: first its project, so that it is not archived nor
 * anybody taken out meanwhile (those hold it `for update`; making others does not wait for this),
 * then its tree if that changes, and then its row. Then the level is asked.
 */
export async function holdPackage(
  tx: Sql,
  actor: Pick<Actor, "id">,
  id: string,
  level: ProjectLevel = LEVEL.work,
  { deleted = false, tree = false }: { deleted?: boolean; tree?: boolean } = {},
): Promise<Held> {
  await tx`savepoint before_holding`;
  for (let tries = 0; tries < 3; tries += 1) {
    // Again without what it held: two projects taken out of order would wait for a move for ever.
    if (tries) await tx`rollback to savepoint before_holding`;
    const [at] = await tx<{ project_id: string }>`
      select project_id from work_package where id = ${id}
    `;
    if (!at) throw missingPackage();
    const [project] = await tx<{ archived_at: number | null }>`
      select archived_at from project where id = ${at.project_id} for key share
    `;
    if (tree) await holdTree(tx, at.project_id);
    const [row] = await tx<Held>`select * from work_package where id = ${id} for no key update`;
    // Moved to another project while it was waited for: again, from there.
    if (!project || !row || row.project_id !== at.project_id) continue;
    const mine = await levelIn(tx, actor.id, at.project_id);
    if (!mine) throw missingPackage();
    if (mine < level) throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    if (project.archived_at !== null)
      throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
    if ((row.deleted_at !== null) !== deleted)
      throw deleted
        ? new ProjectError("Ese paquete no está en la papelera.")
        : new ProjectError("Ese paquete está en la papelera: recupéralo para cambiarlo.");
    const [around] = await tx<{
      code: string;
      project_level: ClassLevel;
      status_category: Category;
      planning: PackageType["planning"];
      flow: unknown;
    }>`
      select c.code, p.level as project_level, s.category as status_category, t.planning,
        f.definition as flow
      from project p join project_code c on c.project_id = p.id and c.current
      join work_choice s on s.id = ${row.status_id} join work_type t on t.id = ${row.type_id}
      join project_type u on u.project_id = p.id and u.type_id = t.id
      join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
      where p.id = ${row.project_id}
    `;
    return { ...row, ...around!, number: Number(row.number), mine };
  }
  throw new ProjectError("Alguien lo está moviendo: prueba otra vez.", "conflict");
}

function flowOf(raw: unknown): Flow {
  const flow = readFlow(raw);
  if (!flow) throw new ProjectError("El flujo de este tipo no se puede leer.");
  return flow;
}

const placed = (row: Held, people: { userId: string; role: PersonRole }[]) => ({
  authorId: row.author_id,
  assigneeId: row.assignee_id,
  responsibleId: row.responsible_id,
  people,
});

/** Who asks, as the flows see them: their level and roles in the project, and what they are in it. */
async function flowActor(sql: Sql, actor: Pick<Actor, "id">, row: Held): Promise<FlowActor> {
  const people = await sql<{ userId: string; role: PersonRole }>`
    select user_id as "userId", role from work_person
    where package_id = ${row.id} and user_id = ${actor.id}
  `;
  return {
    level: row.mine,
    roles: await rolesIn(sql, actor.id, row.project_id),
    people: roleIn(placed(row, people), actor.id),
  };
}

/** The roles somebody has in a project: theirs, of their teams and of their organizations. */
export async function rolesIn(sql: Sql, personId: string, projectId: string): Promise<string[]> {
  const rows = await sql<{ role_id: string }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${personId}
      union
      select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
    )
    select distinct m.role_id from project_member m
    left join work_team t on t.id = m.team_id and t.archived_at is null
    where m.project_id = ${projectId} and (m.user_id = ${personId}
      or m.org_id in (select id from mine)
      or (t.org_id in (select id from mine) and exists (
        select 1 from work_team_member x where x.team_id = t.id and x.user_id = ${personId})))
  `;
  return rows.map((row) => row.role_id);
}

// ── Checking what is written ─────────────────────────────────────────────────

export type PackagePatch = Partial<{
  title: string;
  description: string;
  acceptance: string;
  typeId: string;
  parentId: string | null;
  priorityId: string | null;
  severityId: string | null;
  resolutionId: string | null;
  assigneeId: string | null;
  responsibleId: string | null;
  teamId: string | null;
  classification: ClassLevel | null;
  startDate: string | null;
  endDate: string | null;
  deadline: string | null;
  labels: string[];
}>;

const line = (text: string, max: number) =>
  storableText(text).replace(/\s+/g, " ").trim().slice(0, max);
export const longText = (text: string) => storableText(text).trim().slice(0, 50_000);

export function cleanLabels(labels: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const label of labels) {
    const clean = line(label, 40);
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()].slice(0, 20);
}

/** What was written, clean, without asking the database yet. */
function cleanPatch(patch: PackagePatch, planning: PackageType["planning"]): PackagePatch {
  const next = { ...patch };
  if (patch.title !== undefined) {
    next.title = line(patch.title, 300);
    if (!next.title) throw new ProjectError("Escribe un título.");
  }
  if (patch.description !== undefined) next.description = longText(patch.description);
  if (patch.acceptance !== undefined) next.acceptance = longText(patch.acceptance);
  if (patch.labels) next.labels = cleanLabels(patch.labels);
  // A milestone is one day.
  if (planning === "milestone") {
    const day = patch.endDate !== undefined ? patch.endDate : patch.startDate;
    if (day !== undefined) next.startDate = next.endDate = day;
  }
  return next;
}

const CHOICES = {
  priorityId: ["priority", "Esa prioridad no existe."],
  severityId: ["severity", "Esa gravedad no existe."],
  resolutionId: ["resolution", "Esa resolución no existe."],
} as const;

/** What a package points to has to be there and be reached; only what changes is asked. */
async function checkPatch(
  tx: Sql,
  projectId: string,
  patch: PackagePatch,
  changed: ReadonlySet<string>,
  id?: string,
): Promise<void> {
  for (const [field, [kind, message]] of Object.entries(CHOICES)) {
    const value = patch[field as keyof typeof CHOICES];
    if (!changed.has(field) || !value) continue;
    const rows = await tx`
      select 1 from work_choice where id = ${value} and kind = ${kind} and not archived
    `;
    if (!rows[0]) throw new ProjectError(message);
  }
  for (const field of ["assigneeId", "responsibleId"] as const)
    if (changed.has(field) && patch[field]) await requirePerson(tx, projectId, patch[field]);
  if (changed.has("teamId") && patch.teamId) {
    const rows = await tx`
      select 1 from project_member m join work_team t on t.id = m.team_id and t.archived_at is null
      where m.project_id = ${projectId} and m.team_id = ${patch.teamId} limit 1
    `;
    if (!rows[0]) throw new ProjectError("Ese equipo no participa en el proyecto.");
  }
  if (changed.has("parentId") && patch.parentId)
    await requireParent(tx, projectId, patch.parentId, id);
}

/** Assigning gives no access: whoever is chosen has to reach the project already. */
export async function requirePerson(tx: Sql, projectId: string, userId: string): Promise<void> {
  if (!(await levelIn(tx, userId, projectId)))
    throw new ProjectError("Esa persona no participa en el proyecto.");
}

async function requireParent(
  tx: Sql,
  projectId: string,
  parentId: string,
  id?: string,
): Promise<void> {
  // Two at once could close a circle that neither of them sees.
  await holdTree(tx, projectId);
  const above = await tx<{ id: string }>`
    with recursive up(id, parent_id) as (
      select id, parent_id from work_package
        where id = ${parentId} and project_id = ${projectId} and deleted_at is null
      union
      select w.id, w.parent_id from work_package w join up on w.id = up.parent_id
    )
    select id from up
  `;
  if (!above.length) throw new ProjectError("El paquete de encima no está en este proyecto.");
  if (id && above.some((step) => step.id === id))
    throw new ProjectError("Un paquete no puede estar dentro de sí mismo.");
}

// ── Making ───────────────────────────────────────────────────────────────────

export type NewPackage = PackagePatch & { projectId: string; typeId: string; title: string };

export async function createPackage(
  sql: Sql,
  actor: Actor,
  { projectId, ...input }: NewPackage,
): Promise<{ id: string; ref: string }> {
  const id = randomUUID();
  const now = Date.now();
  // Before holding anything: who may not make one does not stop those who may.
  await requireLevel(sql, actor.id, projectId, LEVEL.work);
  return sql.transaction(async (tx) => {
    // Its row held, which puts those made at once in order; if this fails, the number goes back.
    const [project] = await tx<{ last_number: number; archived_at: number | null }>`
      update project set last_number = last_number + 1 where id = ${projectId}
      returning last_number, archived_at
    `;
    if (!project) throw missing();
    await requireLevel(tx, actor.id, projectId, LEVEL.work);
    if (project.archived_at !== null)
      throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
    const [type] = await tx<{ planning: PackageType["planning"]; flow: unknown; code: string }>`
      select t.planning, f.definition as flow, c.code from project_type u
      join work_type t on t.id = u.type_id and not t.archived
      join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
      join project_code c on c.project_id = u.project_id and c.current
      where u.project_id = ${projectId} and u.type_id = ${input.typeId}
    `;
    if (!type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
    const next = cleanPatch(input, type.planning);
    const given = PACKAGE_FIELDS.filter((field) => next[field] != null && next[field] !== "");
    await checkPatch(tx, projectId, next, new Set(given));
    if (next.startDate && next.endDate && next.endDate < next.startDate)
      throw new ProjectError("La fecha de fin es anterior a la de inicio.");
    const number = Number(project.last_number);
    const labels = JSON.stringify(next.labels ?? []);
    await tx`
      insert into work_package (id, project_id, number, type_id, parent_id, title, description,
        acceptance, status_id, priority_id, severity_id, author_id, author_name, assignee_id,
        responsible_id, team_id, level, start_date, end_date, deadline, labels, position,
        created_at, updated_at)
      values (${id}, ${projectId}, ${number}::bigint, ${input.typeId}, ${next.parentId ?? null},
        ${next.title}, ${next.description ?? ""}, ${next.acceptance ?? ""},
        ${flowOf(type.flow).start}, ${next.priorityId ?? null}, ${next.severityId ?? null},
        ${actor.id}, ${actor.name}, ${next.assigneeId ?? null}, ${next.responsibleId ?? null},
        ${next.teamId ?? null}, ${next.classification ?? null}, ${next.startDate ?? null}::date,
        ${next.endDate ?? null}::date, ${next.deadline ?? null}::date,
        array(select jsonb_array_elements_text(${labels}::jsonb)), ${number}, ${now}::bigint,
        ${now}::bigint)
    `;
    await writeChange(
      tx,
      projectId,
      actor,
      "created",
      given.map((field) => ({ field, to: next[field] as Change["to"] })),
      { packageId: id, version: 1 },
    );
    return { id, ref: formatRef(type.code, number) };
  });
}

// ── Changing ─────────────────────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type Changed = { id: string; projectId: string; version: number; changes: Change[] };

/**
 * Write some fields of a package that is held, made on `version`. If others changed something else
 * since, both stand; if it was the same field, it is refused and says who.
 */
async function applyChange(
  tx: Sql,
  actor: Actor,
  row: Held,
  version: number,
  patch: PackagePatch,
  /** What a transition writes besides, and what its history is called. */
  move?: { statusId: string; closedAt: number | null; flow: Flow; id: string },
): Promise<Changed> {
  const next = cleanPatch(patch, row.planning);
  const changes: Change[] = [];
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of PACKAGE_FIELDS) {
    const column = PACKAGE_COLUMN[field];
    if (next[field] === undefined || same(next[field], row[column])) continue;
    const from = row[column] as Change["from"];
    changes.push({ field, from: from ?? null, to: next[field] as Change["to"] });
    // The labels go as text: a list is not a parameter that both databases take alike.
    sets.push(
      field === "labels"
        ? `labels = array(select jsonb_array_elements_text($${values.push(JSON.stringify(next.labels))}::jsonb))`
        : `${column} = $${values.push(next[field])}`,
    );
  }
  const changed = new Set(changes.map((change) => change.field));
  if (version < row.version && changes.length) {
    const since = await tx<{ version: number; actorName: string; changes: Change[] }>`
      select version, actor_name as "actorName", changes from work_change
      where package_id = ${row.id} and version > ${version} order by version
    `;
    const clash = clashes(changed, since);
    if (clash.length)
      throw new ProjectError(
        "Alguien lo cambió mientras lo editabas. Mira cómo está ahora y repite tu cambio.",
        "conflict",
        clash.map(({ field, by }) => ({ field, message: "Lo cambió {who}.", vars: { who: by } })),
      );
  }
  const flow = move?.flow ?? flowOf(row.flow);
  const locked = lockedIn(
    flow,
    row.status_id,
    [...changed].map((field) => PACKAGE_COLUMN[field as PackageField]),
    move && flow.transitions.find((item) => item.id === move.id),
  );
  if (locked.length)
    throw new ProjectError(
      "En este estado no se puede cambiar.",
      "forbidden",
      locked.map((field) => ({ field, message: "En este estado no se puede cambiar." })),
    );
  await checkPatch(tx, row.project_id, next, changed, row.id);
  if (changed.has("typeId")) await checkType(tx, row, next.typeId!);
  if (changed.has("classification")) {
    const was = stricter(row.level ?? row.project_level, row.project_level);
    const will = stricter(next.classification ?? row.project_level, row.project_level);
    if (was !== will && stricter(was, will) === was && row.mine < LEVEL.manage)
      throw new ProjectError("Solo quien dirige el proyecto baja una clasificación.", "forbidden");
  }
  const start = next.startDate === undefined ? row.start_date : next.startDate;
  const end = next.endDate === undefined ? row.end_date : next.endDate;
  if (start && end && end < start)
    throw new ProjectError("La fecha de fin es anterior a la de inicio.");
  if (move) {
    changes.push({ field: "statusId", from: row.status_id, to: move.statusId });
    sets.push(`status_id = $${values.push(move.statusId)}`);
    sets.push(`closed_at = $${values.push(move.closedAt)}`);
  }
  const done = { id: row.id, projectId: row.project_id, version: row.version, changes };
  if (!changes.length) return done;
  values.push(Date.now(), row.id);
  await tx.query(
    `update work_package set ${sets.join(", ")}, version = version + 1,
       updated_at = $${values.length - 1} where id = $${values.length}`,
    values,
  );
  done.version += 1;
  await writeChange(tx, row.project_id, actor, move ? "moved-state" : "updated", changes, {
    packageId: row.id,
    version: done.version,
  });
  return done;
}

/** Another type has to be used in the project, and to have the state the package is in. */
async function checkType(tx: Sql, row: Held, typeId: string): Promise<void> {
  const [type] = await tx<{ flow: unknown }>`
    select f.definition as flow from project_type u join work_type t on t.id = u.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where u.project_id = ${row.project_id} and u.type_id = ${typeId} and not t.archived
  `;
  if (!type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
  if (!flowOf(type.flow).statuses.includes(row.status_id))
    throw new ProjectError("Ese tipo no tiene el estado en que está el paquete: cámbialo antes.");
}

export function changePackage(
  sql: Sql,
  actor: Actor,
  id: string,
  version: number,
  patch: PackagePatch,
): Promise<Changed> {
  return sql.transaction(async (tx) =>
    applyChange(
      tx,
      actor,
      await holdPackage(tx, actor, id, LEVEL.work, { tree: patch.parentId !== undefined }),
      version,
      patch,
    ),
  );
}

// ── Transitions ──────────────────────────────────────────────────────────────

const draftOf = (row: Held, patch: PackagePatch) => ({
  columns: Object.fromEntries(
    PACKAGE_FIELDS.map((field) => [
      PACKAGE_COLUMN[field],
      patch[field] === undefined ? row[PACKAGE_COLUMN[field]] : patch[field],
    ]),
  ),
  fields: {},
});

/** The only thing that writes the state of a package. */
export function transition(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { transition: string; version: number; comment: string; patch: PackagePatch },
): Promise<Changed & { commented: boolean }> {
  return sql.transaction(async (tx) => {
    const tree = ask.patch.parentId !== undefined;
    const row = await holdPackage(tx, actor, id, LEVEL.work, { tree });
    const flow = flowOf(row.flow);
    const [around] = await tx<{ evidence: number; open: number }>`
      select (select count(*)::int from work_document
          where package_id = ${id} and purpose = 'evidence') as evidence,
        (select count(*)::int from work_package
          where project_id = ${row.project_id} and parent_id = ${id} and closed_at is null and deleted_at is null) as open
    `;
    const outcome = checkTransition(
      flow,
      ask.transition,
      row.status_id,
      await flowActor(tx, actor, row),
      {
        form: [],
        draft: draftOf(row, ask.patch),
        comment: ask.comment,
        evidence: Number(around!.evidence),
        openChildren: Number(around!.open),
      },
    );
    if (outcome.kind === "refused")
      throw new ProjectError(
        outcome.message,
        outcome.reason === "person" ? "forbidden" : "conflict",
      );
    if (outcome.kind === "missing")
      throw new ProjectError("Falta algo para dar este paso.", "invalid", outcome.missing);
    if (outcome.approval) throw new ProjectError("Las aprobaciones todavía no están disponibles.");
    const [to] = await tx<{ category: Category }>`
      select category from work_choice where id = ${outcome.to} and kind = 'status'
    `;
    if (!to) throw new ProjectError("Ese estado no existe.");
    const closes = isClosed(to.category);
    const patch = { ...ask.patch };
    // What is open again has no result yet.
    if (!closes) patch.resolutionId = null;
    const done = await applyChange(tx, actor, row, ask.version, patch, {
      statusId: outcome.to,
      closedAt: closes ? (row.closed_at ?? Date.now()) : null,
      flow,
      id: ask.transition,
    });
    const body = longText(ask.comment);
    if (body)
      await tx`
        insert into work_comment (id, package_id, author_id, author_name, body, created_at)
        values (${randomUUID()}, ${id}, ${actor.id}, ${actor.name}, ${body}, ${Date.now()}::bigint)
      `;
    return { ...done, commented: body !== "" };
  });
}

export type Step = {
  id: string;
  name: string;
  to: Tag;
  comment: boolean;
  /** Columns that have to be filled in. */
  fields: string[];
  closes: boolean;
};

/** The steps somebody may take from where a package is. */
export async function stepsFor(sql: Sql, actor: Actor, row: Held): Promise<Step[]> {
  const flow = readFlow(row.flow);
  if (!flow) return [];
  const steps = transitionsFor(flow, row.status_id, await flowActor(sql, actor, row));
  const states = await sql<Tag>`
    select id, name, color, category from work_choice where kind = 'status'
  `;
  return steps.flatMap((step) => {
    const to = states.find((state) => state.id === step.to);
    return to
      ? [
          {
            id: step.id,
            name: step.name,
            to,
            comment: step.require.comment,
            fields: step.require.fields,
            closes: isClosed(to.category as Category),
          },
        ]
      : [];
  });
}
