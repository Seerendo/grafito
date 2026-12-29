import { dayNumber } from "@/domain/calendar/time";
import { randomUUID } from "node:crypto";
import { stricter, type Level as ClassLevel } from "@/domain/classification";
import { storableText } from "@/domain/storable";
import {
  checkFields,
  linkedIds,
  nameOf,
  withDefaults,
  type Draft,
  type FieldValues,
  type FormField,
} from "@/domain/projects/fields";
import {
  checkTransition,
  isClosed,
  lockedIn,
  neededFields,
  readFlow,
  transitionsFor,
  type Actor as FlowActor,
  type Category,
  type Flow,
  type Outcome,
} from "@/domain/projects/flow";
import {
  clashes,
  PACKAGE_COLUMN,
  PACKAGE_FIELDS,
  PLANNING_FIELDS,
  roleIn,
  type PackageField,
  type PersonRole,
} from "@/domain/projects/package";
import { formatRef, parseRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { isGuest } from "@/server/guests";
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
import { daysOfProject } from "./calendars.ts";
import { formFor, requireLinks } from "./forms.ts";
import { requireParentLinks, requireSound } from "./plan-input.ts";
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
  reserved: boolean;
  version: number;
};

export type Row = {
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
  reserved: boolean;
  version: number;
};

const tag = (from: string) =>
  `case when ${from}.id is null then null else jsonb_build_object('id', ${from}.id, 'name', ${from}.name,
    'color', ${from}.color, 'category', ${from}.category) end`;

/** What a package needs to be shown. */
export const COLUMNS = `
  w.id, w.project_id, c.code, w.number, w.title, w.parent_id, w.assignee_id, who.name as assignee_name,
  w.start_date, w.end_date, w.deadline, w.labels, w.level, p.level as project_level, w.updated_at,
  w.closed_at, w.deleted_at, w.reserved, w.version,
  jsonb_build_object('id', t.id, 'name', t.name, 'icon', t.icon, 'color', t.color,
    'planning', t.planning, 'issue', t.issue) as type,
  ${tag("s")} as status, ${tag("y")} as priority, ${tag("v")} as severity`;
/** And where it is, only of the projects the person ($1) reaches. */
export const FROM = `
  from work_package w join reach a on a.project_id = w.project_id join project p on p.id = w.project_id
  join project_code c on c.project_id = w.project_id and c.current join work_type t on t.id = w.type_id
  join work_choice s on s.id = w.status_id left join work_choice y on y.id = w.priority_id
  left join work_choice v on v.id = w.severity_id left join "user" who on who.id = w.assignee_id`;
const SHOWS = `${COLUMNS}${FROM}`;

/** What the person reaches; and of what is reserved in it, what is theirs, asked once for all the rows. */
export const reachOf = (access: string) => `with recursive reach as materialized (${access}),
  shut as materialized (select project_id, type_id from work_types_shut($1)),
  theirs as materialized (
    select w.id from work_package w join reach r on r.project_id = w.project_id
    where (w.reserved or (w.project_id, w.type_id) in (select project_id, type_id from shut)) and (r.level = 3 or $1 in (w.author_id, w.assignee_id, w.responsible_id)
      or exists (select 1 from work_person x
        where x.package_id = w.id and x.user_id = $1 and x.role <> 'watcher')
      or exists (select 1 from work_team_member t join work_team g on g.id = t.team_id
        where t.team_id = w.team_id and t.user_id = $1 and g.archived_at is null)))`;
const REACH = reachOf("select project_id, level from project_access($1)");

/**
 * A reserved one, or one of a type the person's roles do not show, is only for its people and who
 * manages: goes wherever packages are read. The same as work_seen().
 */
export const seenIn = (row: string) =>
  `((not ${row}.reserved and (${row}.project_id, ${row}.type_id) not in (select project_id, type_id from shut))
    or ${row}.id in (select id from theirs))`;
export const SEEN = seenIn("w");

/** The same for one that was read already. */
export async function requireSeen(
  sql: Sql,
  actor: Pick<Actor, "id">,
  row: { id: string },
): Promise<void> {
  const [seen] = await sql<{ yes: boolean }>`
    select work_seen(${row.id}, ${actor.id}) as yes
  `;
  if (!seen?.yes) throw missingPackage();
}

export const listed = (row: Row): ListedPackage => ({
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
  reserved: row.reserved,
  version: row.version,
});

/** Not there, and not allowed: the same answer. */
export const missingPackage = () =>
  new ProjectError("Ese paquete no existe o no puedes verlo.", "missing");

export type PackagesAsk = {
  projectId: string;
  show: "open" | "all" | "trash";
  /** All, those of the tracker, or of them the ones nobody took or without a priority. */
  only: "all" | "issues" | "triage";
  query: string;
};

export async function listPackages(
  sql: Sql,
  actor: Actor,
  ask: PackagesAsk,
): Promise<{ packages: ListedPackage[]; more: boolean }> {
  await requireLevel(sql, actor.id, ask.projectId, ask.show === "trash" ? LEVEL.work : LEVEL.read);
  // What waits to be looked at, the oldest first.
  const order = ask.only === "triage" ? "w.created_at, w.number" : "w.position, w.number";
  const ref = parseRef(ask.query) ?? { number: /^\d{1,15}$/.exec(ask.query.trim())?.[0] };
  const rows = await sql.query<Row>(
    // Which ones first, and then all of theirs: sorting them whole takes five times as long.
    `${REACH}, picked as (
       select w.id from work_package w
       where w.project_id = $2 and (w.deleted_at is not null) = $3 and ($4 or w.closed_at is null)
         and ${SEEN}
         and ($8 = 'all' or exists (select 1 from work_type t where t.id = w.type_id and t.issue))
         and ($8 <> 'triage' or w.assignee_id is null or w.priority_id is null)
         and ($5 = '' or lower(w.title) like $6 or w.number = $7::bigint)
       order by ${order} limit ${LISTED + 1})
     select ${SHOWS} where w.id = any(array(select id from picked)) order by ${order}`,
    [
      actor.id,
      ask.projectId,
      ask.show === "trash",
      ask.show !== "open",
      ask.query.trim(),
      containing(ask.query),
      ref.number ?? null,
      ask.only,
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
     where w.id = any(string_to_array($2, E'\\n')) and ${SEEN} and (w.deleted_at is null or w.id = $3)`,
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
       where w.deleted_at is null and ${SEEN} and ($2::text is null or w.project_id = $2) and w.id <> $3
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

/** By any reference they ever had, those the person reaches; the others are not told of. */
export async function packagesByRef(
  sql: Sql,
  actor: Pick<Actor, "id">,
  refs: readonly string[],
): Promise<{ asked: string; package: ListedPackage; works: boolean }[]> {
  const asked = refs.flatMap((text) => {
    const ref = parseRef(text);
    return ref ? [{ text, ...ref }] : [];
  });
  if (!asked.length) return [];
  const rows = await sql.query<Row & { asked: string; works: boolean }>(
    `${REACH}, asked as (
       select x.text, x.number, o.project_id
       from jsonb_to_recordset($2::jsonb) as x(text text, code text, number bigint)
       join project_code o on o.code = x.code),
     picked as (
       select a.text, w.id from asked a
       join work_package w on w.project_id = a.project_id and w.number = a.number
       union
       select a.text, l.package_id from asked a
       join work_alias l on l.project_id = a.project_id and l.number = a.number)
     select k.text as asked, a.level >= ${LEVEL.work} and p.archived_at is null as works, ${COLUMNS}${FROM}
     join picked k on k.id = w.id
     where w.deleted_at is null and ${SEEN}`,
    [actor.id, JSON.stringify(asked)],
  );
  return rows.map((row) => ({ asked: row.asked, package: listed(row), works: row.works }));
}

const OFFERED = 8;
/**
 * To name one while writing: by its reference, its number or part of its title. Of a conversation,
 * those of its projects first; with nothing written, one's own open ones come before the rest.
 */
export async function offerPackages(
  sql: Sql,
  actor: Pick<Actor, "id">,
  ask: { query: string; conversationId?: string },
): Promise<ListedPackage[]> {
  const query = ask.query.trim();
  const ref = parseRef(query);
  const order = `near desc, w.closed_at is not null, coalesce(w.assignee_id = $1, false) desc,
    w.updated_at desc, w.id`;
  const near = `exists (select 1 from project_chat h
    where h.project_id = w.project_id and h.conversation_id = $6) as near`;
  const rows = await sql.query<Row>(
    `${REACH}, picked as (
       select w.id, ${near} from work_package w join reach r on r.project_id = w.project_id
       join project q on q.id = w.project_id
       where w.deleted_at is null and q.archived_at is null and not q.template and ${SEEN}
         and (($2 = '' and w.closed_at is null) or ($2 <> '' and (lower(w.title) like $3
           or (w.number = $4::bigint and ($5::text is null or exists (select 1 from project_code o
             where o.project_id = w.project_id and o.code = $5))))))
       order by ${order} limit ${OFFERED})
     select ${COLUMNS}, k.near${FROM} join picked k on k.id = w.id order by ${order.replace("near", "k.near")}`,
    [
      actor.id,
      query,
      containing(query),
      ref?.number ?? /^\d{1,15}$/.exec(query)?.[0] ?? null,
      ref?.code ?? null,
      ask.conversationId ?? "",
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
  fields: FieldValues;
  flow_id: string;
  flow_number: number;
  flow: unknown;
  /** How far who asks gets in its project. */
  mine: number;
} & Record<string, unknown>;

/** One at a time in each project: whatever changes which package is inside which. */
/** Two people could close a circle of dependencies that neither of them sees. Before the tree. */
export const holdLinks = (tx: Sql) =>
  tx`select pg_advisory_xact_lock(hashtext('grafito work dependencies'))`;
export const holdTree = (tx: Sql, projectId: string) =>
  tx`select pg_advisory_xact_lock(hashtext(${`grafito packages ${projectId}`}))`;

/** What somebody may do with a package because of its type; who manages the project, everything. */
export type Right = "sees" | "edits" | "comments" | "deletes";
export type Rights = Record<Right, boolean>;

export async function rightsIn(
  sql: Sql,
  actor: Pick<Actor, "id">,
  row: { id: string; project_id: string; type_id: string },
): Promise<Rights> {
  const [told] = await sql<{ edits: boolean; comments: boolean; deletes: boolean }>`
    select r.edits = 2 or (r.edits = 1 and work_reserved_for(${row.id}, ${actor.id})) as edits,
      r.comments, r.deletes
    from work_type_rights(${actor.id}) r
    where r.project_id = ${row.project_id} and r.type_id = ${row.type_id}
  `;
  return { sees: true, ...(told ?? { edits: true, comments: true, deletes: true }) };
}

/** The types this person does not make in a project. */
export const notMadeBy = async (sql: Sql, personId: string, projectId: string) =>
  new Set(
    (
      await sql<{ type_id: string }>`
        select type_id from work_type_rights(${personId})
        where project_id = ${projectId} and not creates
      `
    ).map((row) => row.type_id),
  );

export async function requireCreates(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  typeIds: readonly string[],
): Promise<void> {
  const not = await notMadeBy(sql, actor.id, projectId);
  if (typeIds.some((id) => not.has(id)))
    throw new ProjectError("Tu papel no crea paquetes de ese tipo en el proyecto.", "forbidden");
}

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
  {
    deleted = false,
    tree = false,
    links = false,
    right = "edits",
  }: { deleted?: boolean; tree?: boolean; links?: boolean; right?: Right } = {},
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
    if (links) await holdLinks(tx);
    if (tree) await holdTree(tx, at.project_id);
    const [row] = await tx<Held>`select * from work_package where id = ${id} for no key update`;
    // Moved to another project while it was waited for: again, from there.
    if (!project || !row || row.project_id !== at.project_id) continue;
    const mine = await levelIn(tx, actor.id, at.project_id);
    if (!mine) throw missingPackage();
    await requireSeen(tx, actor, { id });
    if (mine < level) throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    if (level === LEVEL.work && mine < LEVEL.manage && !(await rightsIn(tx, actor, row))[right])
      throw new ProjectError("Tu papel no lo permite con este tipo de paquete.", "forbidden");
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
      flow_id: string;
      flow_number: number;
      flow: unknown;
    }>`
      select c.code, p.level as project_level, s.category as status_category, t.planning,
        u.flow_id, u.flow_number, f.definition as flow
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

export function flowOf(raw: unknown): Flow {
  const flow = readFlow(raw);
  if (!flow) throw new ProjectError("El flujo de este tipo no se puede leer.");
  return flow;
}

/** Who has which part in a package, as the domain asks it. */
export const placed = (
  row: Pick<Held, "author_id" | "assignee_id" | "responsible_id">,
  people: { userId: string; role: PersonRole }[],
) => ({
  authorId: row.author_id,
  assigneeId: row.assignee_id,
  responsibleId: row.responsible_id,
  people,
});

export const beenAs = (field: string) => (field === "assigneeId" ? "assignee" : "responsible");

/** Who asks, as the flows see them: their level and roles in the project, and what they are in it. */
export async function flowActor(
  sql: Sql,
  actor: Pick<Actor, "id"> & Partial<Pick<Actor, "passes">>,
  row: Held,
): Promise<FlowActor> {
  const people = await sql<{ userId: string; role: PersonRole }>`
    select user_id as "userId", role from work_person
    where package_id = ${row.id} and user_id = ${actor.id}
  `;
  const been = await sql<{ field: string }>`
    select distinct c.value ->> 'field' as field from work_change e, jsonb_array_elements(e.changes) c
    where e.package_id = ${row.id} and c.value ->> 'field' in ('assigneeId', 'responsibleId')
      and ${actor.id} in (c.value ->> 'from', c.value ->> 'to')
  `;
  return {
    level: row.mine,
    roles: await rolesIn(sql, actor.id, row.project_id),
    people: roleIn(placed(row, people), actor.id),
    been: been.map(({ field }) => beenAs(field)),
    passes: actor.passes === true,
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
  foundVersionId: string | null;
  targetVersionId: string | null;
  /** Only its own people and who manages the project see it. */
  reserved: boolean;
  /** `auto`: its dates are only written by the plan (planning.ts). */
  scheduleMode: "manual" | "auto";
  durationDays: number | null;
  durationFrom: "fixed" | "effort";
  notBefore: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  estimatedMinutes: number | null;
  remainingMinutes: number | null;
  allocationPercent: number;
  sprintId: string | null;
  storyPoints: number | null;
  /** Its own progress, 0 to 99 while open (progress.ts); and its weight, 0 to 10,000. */
  progress: number;
  weight: number;
  /** Custom fields, by their id; null takes the value away. */
  fields: Record<string, unknown>;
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
export async function checkPatch(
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
  for (const field of ["foundVersionId", "targetVersionId"] as const) {
    if (!changed.has(field) || !patch[field]) continue;
    const rows = await tx`
      select 1 from project_version where id = ${patch[field]} and project_id = ${projectId}
        and state <> 'closed' for key share
    `;
    if (!rows[0]) throw new ProjectError("Esa versión no existe en el proyecto o está cerrada.");
  }
  if (changed.has("sprintId") && patch.sprintId) {
    const rows = await tx`
      select 1 from project_sprint where id = ${patch.sprintId} and project_id = ${projectId}
        and state <> 'done' for key share
    `;
    if (!rows[0]) throw new ProjectError("Ese sprint no existe en el proyecto o ya terminó.");
  }
  if (changed.has("parentId") && patch.parentId)
    await requireParent(tx, projectId, patch.parentId, id);
}

/** Assigning gives no access: whoever is chosen has to reach the project already. */
export async function requirePerson(tx: Sql, projectId: string, userId: string): Promise<void> {
  if (!(await levelIn(tx, userId, projectId)))
    throw new ProjectError("Esa persona no participa en el proyecto.");
  if (await isGuest(tx, userId))
    throw new ProjectError("Las personas de otras instancias solo miran.");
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

/** The custom fields of a change, checked against the form and with what they name in reach. */
async function checkCustom(
  tx: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  form: readonly FormField[],
  stored: Draft | null,
  change: { columns: Record<string, unknown>; fields?: Record<string, unknown> },
) {
  const checked = checkFields(form, stored, change);
  if (checked.problems.length)
    throw new ProjectError("Revisa los campos marcados.", "invalid", checked.problems);
  await requireLinks(tx, actor, projectId, linkedIds(form, checked.set));
  return checked;
}

const columnsOf = (patch: PackagePatch, row?: Held): Record<string, unknown> =>
  Object.fromEntries(
    PACKAGE_FIELDS.flatMap((field) => {
      const value = patch[field] === undefined ? row?.[PACKAGE_COLUMN[field]] : patch[field];
      return value === undefined ? [] : [[PACKAGE_COLUMN[field], value]];
    }),
  );

// ── Making ───────────────────────────────────────────────────────────────────

export type NewPackage = PackagePatch & {
  projectId: string;
  typeId: string;
  title: string;
  /** The day it is for who makes it, for the fields that start with it. */
  today?: string;
  /** Made by the client, so that sending it twice makes one. */
  id?: string;
  /** Required fields may be missing: who writes to the service desk does not know them. */
  lacking?: boolean;
  /** It comes from another tool: as it was there, and written by whoever wrote it, as a name. */
  imported?: {
    /** Any of its flow, without going through it: what was approved there is not approved again. */
    statusId: string | null;
    author: string;
    createdAt: number | null;
    closedAt: number | null;
    progress: number | null;
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The package an id already is: the same one again for its author in its project; else, a refusal. */
async function madeBefore(tx: Sql, actor: Actor, projectId: string, id: string) {
  const [row] = await tx<{
    project_id: string;
    author_id: string | null;
    code: string;
    number: number;
  }>`
    select w.project_id, w.author_id, c.code, w.number from work_package w
    join project_code c on c.project_id = w.project_id and c.current where w.id = ${id}
  `;
  if (!row) return null;
  // Whose it is, or what it is, is not said.
  if (row.project_id !== projectId || row.author_id !== actor.id)
    throw new ProjectError("Ese id ya está usado.", "conflict", [
      { field: "id", message: "Ese id ya está usado." },
    ]);
  return { id, ref: formatRef(row.code, Number(row.number)), again: true };
}

const PLAN_WRITES =
  "Sus fechas las pone el plan: cambia su duración o de qué depende, o ponlo en manual.";

export async function createPackage(
  sql: Sql,
  actor: Actor,
  { projectId, id: asked, lacking = false, imported, ...input }: NewPackage,
): Promise<{ id: string; ref: string; again?: boolean }> {
  const own = asked?.toLowerCase();
  if (own !== undefined && !UUID.test(own))
    throw new ProjectError("El id debe ser un UUID.", "invalid", [
      { field: "id", message: "El id debe ser un UUID." },
    ]);
  const id = own ?? randomUUID();
  const now = Date.now();
  // Before holding anything: who may not make one does not stop those who may.
  await requireLevel(sql, actor.id, projectId, LEVEL.work);
  return sql.transaction(async (tx) => {
    if (own) {
      // Two at once with the same id: the second waits and finds the first.
      await tx`select pg_advisory_xact_lock(hashtext(${`grafito package id ${id}`}))`;
      const before = await madeBefore(tx, actor, projectId, id);
      if (before) return before;
    }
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
    // What somebody without an account asks for (server/desk) is made for them.
    if (actor.via !== "desk") await requireCreates(tx, actor, projectId, [input.typeId]);
    const next = cleanPatch(input, type.planning);
    const given = PACKAGE_FIELDS.filter(
      (field) => next[field] != null && next[field] !== "" && next[field] !== false,
    );
    await checkPatch(tx, projectId, next, new Set(given));
    if (next.startDate && next.endDate && next.endDate < next.startDate)
      throw new ProjectError("La fecha de fin es anterior a la de inicio.");
    if (next.actualStart && next.actualEnd && next.actualEnd < next.actualStart)
      throw new ProjectError("El fin real es anterior al inicio real.");
    if (next.scheduleMode === "auto" && (next.startDate || next.endDate))
      throw new ProjectError(PLAN_WRITES);
    await checkDays(tx, projectId, next, new Set(given));
    const flow = flowOf(type.flow);
    const asks = await formFor(tx, input.typeId, projectId, type.flow);
    const form = lacking ? asks.map((item) => ({ ...item, required: false })) : asks;
    const at = new Date(now).toISOString();
    const custom = await checkCustom(
      tx,
      actor,
      projectId,
      form,
      null,
      withDefaults(
        form,
        { columns: columnsOf(next), fields: input.fields },
        { today: input.today ?? at.slice(0, 10), now: at, me: actor.id },
      ) as { columns: Record<string, unknown>; fields: Record<string, unknown> },
    );
    const number = Number(project.last_number);
    // What somebody without an account asks for (server/desk) is of nobody here.
    const author = actor.via === "desk" || imported ? null : actor.id;
    const past = imported ? await pastOf(tx, flow, imported, now) : null;
    const born = past?.createdAt ?? now;
    const labels = JSON.stringify(next.labels ?? []);
    await tx`
      insert into work_package (id, project_id, number, type_id, parent_id, title, description,
        acceptance, status_id, priority_id, severity_id, author_id, author_name, assignee_id,
        responsible_id, team_id, level, start_date, end_date, deadline, labels, position,
        created_at, updated_at, found_version_id, target_version_id, reserved, fields,
        schedule_mode, duration_days, duration_from, not_before, actual_start, actual_end,
        estimated_minutes, remaining_minutes, allocation_percent, sprint_id, story_points,
        closed_at, progress)
      values (${id}, ${projectId}, ${number}::bigint, ${input.typeId}, ${next.parentId ?? null},
        ${next.title}, ${next.description ?? ""}, ${next.acceptance ?? ""},
        ${past?.statusId ?? flow.start}, ${next.priorityId ?? null}, ${next.severityId ?? null},
        ${author}, ${imported ? imported.author : actor.name}, ${next.assigneeId ?? null}, ${next.responsibleId ?? null},
        ${next.teamId ?? null}, ${next.classification ?? null}, ${next.startDate ?? null}::date,
        ${next.endDate ?? null}::date, ${next.deadline ?? null}::date,
        array(select jsonb_array_elements_text(${labels}::jsonb)), ${number}, ${born}::bigint,
        ${now}::bigint, ${next.foundVersionId ?? null}, ${next.targetVersionId ?? null},
        ${next.reserved ?? false}, ${JSON.stringify(custom.set)}::jsonb,
        ${next.scheduleMode ?? "manual"}, ${next.durationDays ?? null}::integer,
        ${next.durationFrom ?? "fixed"}, ${next.notBefore ?? null}::date,
        ${next.actualStart ?? null}::date, ${next.actualEnd ?? null}::date,
        ${next.estimatedMinutes ?? null}::integer, ${next.remainingMinutes ?? null}::integer,
        ${next.allocationPercent ?? 100}::integer, ${next.sprintId ?? null},
        ${next.storyPoints ?? null}::integer, ${past?.closedAt ?? null}::bigint,
        ${past?.progress ?? 0}::integer)
    `;
    if (next.parentId) await requireParentLinks(tx, projectId, [next.parentId]);
    await writeChange(
      tx,
      projectId,
      { ...actor, id: actor.via === "desk" ? null : actor.id },
      imported ? "imported" : "created",
      [
        ...given.map((field) => ({ field, to: next[field] as Change["to"] })),
        ...Object.entries(custom.set).map(([field, to]) => ({ field: nameOf(field), to })),
      ],
      { packageId: id, version: 1 },
    );
    return { id, ref: formatRef(type.code, number) };
  });
}

/** Where a package of another tool is left: closed, since when; and never in the future. */
async function pastOf(tx: Sql, flow: Flow, was: NonNullable<NewPackage["imported"]>, now: number) {
  const statusId = was.statusId ?? flow.start;
  if (!flow.statuses.includes(statusId))
    throw new ProjectError("Ese estado no está en el flujo de su tipo.");
  const [status] = await tx<{ category: Category }>`
    select category from work_choice where id = ${statusId} and kind = 'status'
  `;
  const createdAt = Math.min(was.createdAt ?? now, now);
  const closed = !!status && isClosed(status.category);
  return {
    statusId,
    createdAt,
    closedAt: closed ? Math.max(createdAt, Math.min(was.closedAt ?? now, now)) : null,
    // Open, it is never at 100.
    progress: Math.min(was.progress ?? 0, closed ? 100 : 99),
  };
}

// ── Changing ─────────────────────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type Changed = { id: string; projectId: string; version: number; changes: Change[] };

/**
 * Write some fields of a package that is held, made on `version`. If others changed something else
 * since, both stand; if it was the same field, it is refused and says who.
 */
export async function applyChange(
  tx: Sql,
  actor: Actor,
  row: Held,
  version: number,
  patch: PackagePatch,
  /** The transition it is made with, which may write what it asks for; `to`, where it leaves it. */
  move?: {
    id: string;
    to?: { statusId: string; closedAt: number | null; own: readonly PackageField[] };
  },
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
  for (const [field, most, message] of [
    ["progress", 100, "El avance va de 0 a 100."],
    ["weight", 10_000, "El peso va de 0 a 10 000."],
  ] as const) {
    const value = next[field];
    if (value === undefined || same(value, row[field])) continue;
    if (!Number.isInteger(value) || value < 0 || value > most)
      throw new ProjectError(message, "invalid", [{ field, message }]);
    changes.push({ field, from: row[field] as number, to: value });
    sets.push(`${field} = $${values.push(value)}`);
  }
  if (patch.fields || changes.length) {
    const flow = next.typeId && next.typeId !== row.type_id ? null : row.flow;
    const form = await formFor(tx, next.typeId ?? row.type_id, row.project_id, flow);
    const stored = { columns: columnsOf({}, row), fields: row.fields };
    const columns = columnsOf(next);
    const custom = await checkCustom(tx, actor, row.project_id, form, stored, {
      columns,
      fields: patch.fields ?? {},
    });
    const was = (id: string) => row.fields[id] ?? null;
    for (const [id, to] of Object.entries(custom.set))
      changes.push({ field: nameOf(id), from: was(id), to });
    for (const id of custom.removed) changes.push({ field: nameOf(id), from: was(id), to: null });
    if (custom.removed.length || Object.keys(custom.set).length)
      // Only what was touched: somebody else may be writing another one.
      sets.push(
        `fields = (fields - array(select jsonb_array_elements_text($${values.push(JSON.stringify(custom.removed))}::jsonb)))
           || $${values.push(JSON.stringify(custom.set))}::jsonb`,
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
  const flow = flowOf(row.flow);
  const locked = lockedIn(
    flow,
    row.status_id,
    // What the state writes by itself is nobody's edit.
    [...changed]
      .filter((field) => !move?.to?.own.includes(field as PackageField))
      .map((field) => PACKAGE_COLUMN[field as PackageField] ?? field),
    move && flow.transitions.find((item) => item.id === move.id),
  );
  if (locked.length)
    throw new ProjectError(
      "En este estado no se puede cambiar.",
      "forbidden",
      locked.map((field) => ({ field, message: "En este estado no se puede cambiar." })),
    );
  await checkPatch(tx, row.project_id, next, changed, row.id);
  if (changed.has("typeId")) {
    await requireCreates(tx, actor, row.project_id, [next.typeId!]);
    await checkType(tx, row, next.typeId!);
  }
  if (changed.has("classification")) {
    const was = stricter(row.level ?? row.project_level, row.project_level);
    const will = stricter(next.classification ?? row.project_level, row.project_level);
    if (was !== will && stricter(was, will) === was && row.mine < LEVEL.manage)
      throw new ProjectError("Solo quien dirige el proyecto baja una clasificación.", "forbidden");
  }
  if (changed.has("reserved") && row.mine < LEVEL.manage && row.author_id !== actor.id)
    throw new ProjectError(
      "Solo quien lo creó o dirige el proyecto decide si es reservado.",
      "forbidden",
    );
  const start = next.startDate === undefined ? row.start_date : next.startDate;
  const end = next.endDate === undefined ? row.end_date : next.endDate;
  if (start && end && end < start)
    throw new ProjectError("La fecha de fin es anterior a la de inicio.");
  await checkDates(tx, row, next, changed);
  // Finished, it counts as 100 and keeps what was written; open, it is never 100.
  if (changed.has("progress") && !move?.to?.own.includes("progress" as PackageField)) {
    if ((move?.to ? move.to.closedAt : row.closed_at) !== null)
      throw new ProjectError("Está cerrado: su avance ya no se escribe.", "conflict");
    if (next.progress === 100)
      throw new ProjectError("El 100 % es de lo terminado: déjalo en 99 o termínalo.", "invalid", [
        { field: "progress", message: "El 100 % es de lo terminado: déjalo en 99 o termínalo." },
      ]);
  }
  if (move?.to) {
    changes.push({ field: "statusId", from: row.status_id, to: move.to.statusId });
    sets.push(`status_id = $${values.push(move.to.statusId)}`);
    sets.push(`closed_at = $${values.push(move.to.closedAt)}`);
  }
  const done = { id: row.id, projectId: row.project_id, version: row.version, changes };
  if (!changes.length) return done;
  // What is being approved is what it said when it was asked.
  if (await voidApproval(tx, row.id)) changes.push({ field: "approval", to: "void" });
  values.push(Date.now(), row.id);
  await tx.query(
    `update work_package set ${sets.join(", ")}, version = version + 1,
       updated_at = $${values.length - 1} where id = $${values.length}`,
    values,
  );
  done.version += 1;
  // What waited for it now waits for what is inside it too, or it is inside what it waits for.
  if (changed.has("parentId"))
    await requireSound(
      tx,
      actor,
      row.project_id,
      next.parentId
        ? [
            { from: row.id, out: true, to: next.parentId, toOut: true },
            { from: next.parentId, out: false, to: row.id, toOut: false },
          ]
        : [],
    );
  await writeChange(tx, row.project_id, actor, move?.to ? "moved-state" : "updated", changes, {
    packageId: row.id,
    version: done.version,
  });
  return done;
}

const DATES = [
  "startDate",
  "endDate",
  "deadline",
  "notBefore",
  "actualStart",
  "actualEnd",
] as const;
/** What happened is not in the future; and no date is so far that no plan would reach it. */
async function checkDays(
  tx: Sql,
  projectId: string,
  next: PackagePatch,
  changed: ReadonlySet<string>,
): Promise<void> {
  const given = DATES.filter((field) => next[field] && changed.has(field));
  if (!given.length) return;
  const day = dayNumber((await daysOfProject(tx, projectId)).today);
  for (const field of given) {
    const at = dayNumber(next[field]!);
    const message =
      field.startsWith("actual") && at > day + 1
        ? "Lo que ya pasó no puede tener una fecha futura."
        : at < day - 50 * 366 || at > day + 30 * 366
          ? "Esa fecha queda demasiado lejos: revisa el año."
          : "";
    if (message) throw new ProjectError(message, "invalid", [{ field, message }]);
  }
}

/** Dates that are worked out are not written by hand; what happened has its order. */
async function checkDates(
  tx: Sql,
  row: Held,
  next: PackagePatch,
  changed: ReadonlySet<string>,
): Promise<void> {
  const [from, to] = [
    next.actualStart === undefined ? row.actual_start : next.actualStart,
    next.actualEnd === undefined ? row.actual_end : next.actualEnd,
  ];
  if (from && to && to < from) throw new ProjectError("El fin real es anterior al inicio real.");
  await checkDays(tx, row.project_id, next, changed);
  if (!changed.has("startDate") && !changed.has("endDate")) return;
  if ((next.scheduleMode ?? row.schedule_mode) === "auto") throw new ProjectError(PLAN_WRITES);
  const inside = await tx`
    select 1 from work_package w join project p on p.id = w.project_id
    where w.parent_id = ${row.id} and w.project_id = ${row.project_id} and w.deleted_at is null
      and w.end_date is not null and p.planned_at is not null limit 1
  `;
  if (inside[0])
    throw new ProjectError(
      "Sus fechas son las de lo que tiene dentro: cambia las de esos paquetes.",
    );
}

/** An approval that waits is of no use once the package changes: it has to be asked again. */
export async function voidApproval(tx: Sql, packageId: string): Promise<boolean> {
  const rows = await tx`
    update work_approval set state = 'void', ended_at = ${Date.now()}::bigint
    where package_id = ${packageId} and state = 'waiting' returning id
  `;
  return rows.length > 0;
}

/**
 * Another type has to be used in the project, and to have the state the package is in. And it is no
 * way around a flow: once it has left its start, one with other rules is for who runs the project.
 */
async function checkType(tx: Sql, row: Held, typeId: string): Promise<void> {
  const [type] = await tx<{ flow_id: string; flow_number: number; flow: unknown }>`
    select u.flow_id, u.flow_number, f.definition as flow
    from project_type u join work_type t on t.id = u.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where u.project_id = ${row.project_id} and u.type_id = ${typeId} and not t.archived
  `;
  if (!type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
  const [was, next] = [flowOf(row.flow), flowOf(type.flow)];
  if (!next.statuses.includes(row.status_id))
    throw new ProjectError("Ese tipo no tiene el estado en que está el paquete: cámbialo antes.");
  if (row.mine >= LEVEL.manage || row.status_id === was.start) return;
  const asked = async (type: string, flow: unknown) => {
    const here = new Set((await formFor(tx, type, row.project_id, flow)).map((x) => x.field.id));
    return [...neededFields(was)]
      .filter((field) => here.has(field))
      .sort()
      .join();
  };
  const sameRules = type.flow_id === row.flow_id && type.flow_number === row.flow_number;
  if (!sameRules || (await asked(row.type_id, row.flow)) !== (await asked(typeId, type.flow)))
    throw new ProjectError(
      "Ya está en marcha y ese tipo sigue otro flujo: solo lo cambia quien dirige el proyecto.",
      "forbidden",
    );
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
      await holdPackage(tx, actor, id, LEVEL.work, {
        tree: Object.keys(patch).some((field) => PLANNING_FIELDS.has(field)),
        links: patch.parentId !== undefined,
      }),
      version,
      patch,
    ),
  );
}

// ── Transitions ──────────────────────────────────────────────────────────────

/** The package as it would be with a patch, and what is around it, as the flows ask for it. */
export async function factsFor(tx: Sql, row: Held, patch: PackagePatch, comment: string) {
  const [around] = await tx<{ evidence: number; open: number }>`
    select (select count(*)::int from work_document
        where package_id = ${row.id} and purpose = 'evidence')
      + (select count(*)::int from work_file where package_id = ${row.id} and evidence) as evidence,
      (select count(*)::int from work_package where project_id = ${row.project_id}
        and parent_id = ${row.id} and closed_at is null and deleted_at is null) as open
  `;
  const fields = { ...row.fields, ...patch.fields } as FieldValues;
  return {
    form: await formFor(tx, row.type_id, row.project_id, row.flow),
    draft: { columns: columnsOf(patch, row), fields },
    comment,
    evidence: Number(around!.evidence),
    openChildren: Number(around!.open),
  };
}

/** Refuse a transition that cannot be made, saying all that it lacks; else, where it goes. */
export function requireTransition(outcome: Outcome): Extract<Outcome, { kind: "ready" }> {
  if (outcome.kind === "refused")
    throw new ProjectError(outcome.message, outcome.reason === "person" ? "forbidden" : "conflict");
  if (outcome.kind === "missing")
    throw new ProjectError("Falta algo para dar este paso.", "invalid", outcome.missing);
  return outcome;
}

/** What goes with arriving at a state: when it began and was closed, and no result while it is open. */
export async function arrival(tx: Sql, row: Held, statusId: string, patch: PackagePatch) {
  const [to] = await tx<{ category: Category }>`
    select category from work_choice where id = ${statusId} and kind = 'status'
  `;
  if (!to) throw new ProjectError("Ese estado no existe.");
  const closes = isClosed(to.category);
  // Whoever takes the step may have said other days.
  const own: PackagePatch = closes ? {} : { resolutionId: null };
  if (!closes && row.actual_end) own.actualEnd = null;
  // Open again, it is not all done: whoever reopens it may say how far it is.
  if (!closes && Number(row.progress) === 100) own.progress = 99;
  if (to.category === "active" || to.category === "done") {
    const { today } = await daysOfProject(tx, row.project_id);
    if (!row.actual_start) own.actualStart = patch.actualEnd ?? today;
    if (to.category === "done" && !row.actual_end) {
      const from = (patch.actualStart ?? row.actual_start) as string | null;
      own.actualEnd = from && from > today ? from : today;
    }
  }
  const given = Object.keys(own).filter(
    (field) => field === "resolutionId" || patch[field as PackageField] === undefined,
  );
  return {
    to: {
      statusId,
      closedAt: closes ? (row.closed_at ?? Date.now()) : null,
      own: given as PackageField[],
    },
    patch: { ...own, ...patch, ...(closes ? {} : { resolutionId: null }) },
  };
}

export type Moved = Changed & {
  commented: boolean;
  /** It waits in its state for others to approve it. */
  waiting: boolean;
};

/** The only thing that writes the state of a package, besides the last vote of an approval. */
export function transition(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { transition: string; version: number; comment: string; patch: PackagePatch },
): Promise<Moved> {
  return sql.transaction(async (tx) => {
    // The state and the days it happens on are part of the plan.
    const links = ask.patch.parentId !== undefined;
    const row = await holdPackage(tx, actor, id, LEVEL.work, { tree: true, links });
    // One asked before it was moved or came back from the trash waits for nothing.
    await tx`
      update work_approval set state = 'void', ended_at = ${Date.now()}::bigint
      where package_id = ${id} and state = 'waiting' and package_version <> ${row.version}::integer
    `;
    const waits = await tx`
      select 1 from work_approval where package_id = ${id} and state = 'waiting'
    `;
    if (waits[0])
      throw new ProjectError("Está esperando una aprobación: retírala o espera.", "conflict");
    const flow = flowOf(row.flow);
    const outcome = requireTransition(
      checkTransition(
        flow,
        ask.transition,
        row.status_id,
        await flowActor(tx, actor, row),
        await factsFor(tx, row, ask.patch, ask.comment),
      ),
    );
    let done: Changed;
    if (outcome.approval) {
      done = await applyChange(tx, actor, row, ask.version, ask.patch, { id: ask.transition });
      await tx`
        insert into work_approval (id, package_id, transition_id, flow_id, flow_number,
          package_version, asked_by, asked_name, asked_at)
        values (${randomUUID()}, ${id}, ${ask.transition}, ${row.flow_id}, ${row.flow_number},
          ${done.version}, ${actor.id}, ${actor.name}, ${Date.now()}::bigint)
      `;
      const name = flow.transitions.find((item) => item.id === ask.transition)!.name;
      await writeChange(
        tx,
        row.project_id,
        actor,
        "approval-asked",
        [{ field: "transition", to: name }],
        { packageId: id },
      );
    } else {
      const { to, patch } = await arrival(tx, row, outcome.to, ask.patch);
      done = await applyChange(tx, actor, row, ask.version, patch, { id: ask.transition, to });
    }
    const body = longText(ask.comment);
    if (body)
      await tx`
        insert into work_comment (id, package_id, author_id, author_name, body, created_at)
        values (${randomUUID()}, ${id}, ${actor.id}, ${actor.name}, ${body}, ${Date.now()}::bigint)
      `;
    return { ...done, commented: body !== "", waiting: outcome.approval !== null };
  });
}

export type Step = {
  id: string;
  name: string;
  to: Tag;
  comment: boolean;
  /** Columns, and custom fields as `fields.<id>`, that have to be filled in. */
  fields: string[];
  evidence: number;
  childrenClosed: boolean;
  /** Others have to approve it before it is done. */
  approval: boolean;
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
            evidence: step.require.evidence,
            childrenClosed: step.require.childrenClosed,
            approval: step.approval !== null,
            closes: isClosed(to.category as Category),
          },
        ]
      : [];
  });
}
