import { linksOf } from "./planning.ts";
import { randomUUID } from "node:crypto";
import type { ItemView } from "@/domain/chat";
import {
  isMutual,
  RELATIONS,
  type PersonRole,
  type Purpose,
  type RelationKind,
} from "@/domain/projects/package";
import { formOf, isLink, linkedIds, nameOf } from "@/domain/projects/fields";
import { countsIn, neededFields, readFlow } from "@/domain/projects/flow";
import type { Sql } from "@/lib/db";
import { viewItems, type ItemPick } from "../chat-items.ts";
import { CLOSED, mayGoOut, queueMail } from "../desk/outbox.ts";
import { cameFrom } from "../imports/store.ts";
import { shareForUser } from "../share.ts";
import {
  LEVEL,
  levelIn,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
  type Change,
} from "./access.ts";
import {
  flowOf,
  holdPackage,
  longText,
  missingPackage,
  packageId,
  packagesById,
  requirePerson,
  requireSeen,
  stepsFor,
  transition,
  voidApproval,
  type Held,
  type ListedPackage,
  notMadeBy,
  rightsIn,
  type Rights,
} from "./packages.ts";
import { approvalOf } from "./approvals.ts";
import { filesOf } from "./files.ts";
import { formFor, namesOfLinks, readFields, readFormRows } from "./forms.ts";
import { namesOf, type ProjectChange } from "./projects.ts";

/** One package whole, and what hangs from it: people, relations, comments, documents, history. */

export type PackageComment = {
  id: string;
  replyTo: string | null;
  authorId: string | null;
  authorName: string;
  body: string;
  at: number;
  edited: boolean;
  deleted: boolean;
  /** In a ticket: whoever asked reads it too, or wrote it. */
  public: boolean;
  requester: boolean;
  /** What it brings, by their ids among those of the package. */
  files: string[];
  documents: string[];
};
export type PackageRelation = {
  id: string;
  kind: RelationKind;
  back: boolean;
  other: ListedPackage;
};
export type PackageDocument = {
  id: string;
  kind: "document" | "portfolio";
  purpose: Purpose;
  addedBy: string;
  /** Given as evidence, and changed since. */
  changed: boolean;
  /** How whoever asks sees it; null when they may not open it, and then it is not named. */
  view: ItemView | null;
};
/** More than this many comments are not read at once. */
const COMMENTS = 500;

export async function readPackage(sql: Sql, actor: Actor, ref: string) {
  const id = await packageId(sql, ref);
  const [row] = await sql<
    Held & {
      description: string;
      acceptance: string;
      resolution_id: string | null;
      found_version_id: string | null;
      target_version_id: string | null;
      sprint_id: string | null;
      reserved: boolean;
      author_name: string;
      created_at: number;
      archived: boolean;
      project_name: string;
      type_name: string;
      issue: boolean;
    }
  >`
    select w.*, c.code, p.level as project_level, p.name as project_name, t.name as type_name,
      p.archived_at is not null as archived, s.category as status_category, t.planning, t.issue,
      u.flow_id, u.flow_number, f.definition as flow
    from work_package w join project p on p.id = w.project_id
    join project_code c on c.project_id = p.id and c.current
    join work_choice s on s.id = w.status_id join work_type t on t.id = w.type_id
    join project_type u on u.project_id = p.id and u.type_id = t.id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where w.id = ${id}
  `;
  const mine = row ? await levelIn(sql, actor.id, row.project_id) : 0;
  // In the trash, only for who could bring it back.
  if (!row || !mine || (row.deleted_at !== null && mine < LEVEL.work)) throw missingPackage();
  await requireSeen(sql, actor, { id });
  row.mine = mine;
  const [basic] = await sql<{
    responsible: string | null;
    team: string | null;
    resolution: string | null;
    found: string | null;
    target: string | null;
    sprint: string | null;
    rolled: boolean;
  }>`
    select (select name from "user" where id = ${row.responsible_id}) as responsible,
      (select name from work_team where id = ${row.team_id}) as team,
      (select name from work_choice where id = ${row.resolution_id}) as resolution,
      (select name from project_version where id = ${row.found_version_id}) as found,
      (select name from project_version where id = ${row.target_version_id}) as target,
      (select name from project_sprint where id = ${row.sprint_id}) as sprint,
      exists (select 1 from work_package x join project p on p.id = x.project_id
        where x.parent_id = ${id} and x.project_id = ${row.project_id} and x.deleted_at is null
          and x.end_date is not null and p.planned_at is not null) as rolled
  `;
  const [people, comments, relations, dependencies, documents, children] = await Promise.all([
    sql<{ userId: string; name: string; role: PersonRole; reaches: boolean }>`
      select x.user_id as "userId", u.name, x.role from work_person x join "user" u on u.id = x.user_id
      where x.package_id = ${id} order by x.role, lower(u.name)
    `,
    commentsOf(sql, id),
    relationsOf(sql, actor, id),
    linksOf(sql, actor, id),
    documentsOf(sql, actor, id),
    sql<{ id: string }>`
      select id from work_package
      where project_id = ${row.project_id} and parent_id = ${id} and deleted_at is null
      order by position, number limit 1000
    `,
  ]);
  // What it is inside of, from the top; a chain has no more levels than this.
  const above = row.parent_id
    ? await sql<{ id: string }>`
        with recursive up as (
          select id, parent_id, 1 as step from work_package where id = ${row.parent_id}
          union all
          select w.id, w.parent_id, up.step + 1 from up join work_package w on w.id = up.parent_id
          where up.step < 50)
        select id from up order by step desc
      `
    : [];
  const near = await packagesById(
    sql,
    actor.id,
    [id, ...children.map((child) => child.id), ...above.map((one) => one.id)],
    id,
  );
  const works = mine >= LEVEL.work && !row.archived;
  const rights: Rights = await rightsIn(sql, actor, row);
  const changes = works && rights.edits;
  const form = await formFor(sql, row.type_id, row.project_id, row.flow);
  const flow = readFlow(row.flow);
  const [links, files, approval] = await Promise.all([
    namesOfLinks(sql, actor.id, linkedIds(form, row.fields)),
    filesOf(sql, id),
    row.deleted_at === null ? approvalOf(sql, actor, row) : null,
  ]);
  // Whoever is no longer in the project keeps their name in it, and it says so.
  const gone = await withoutAccess(sql, row.project_id, [row.assignee_id, row.responsible_id]);
  return {
    id,
    ref: `${row.code}-${String(row.number).padStart(4, "0")}`,
    projectId: row.project_id,
    projectName: row.project_name,
    version: row.version,
    title: row.title,
    description: row.description,
    acceptance: row.acceptance,
    typeId: row.type_id,
    typeName: row.type_name,
    planning: row.planning,
    issue: row.issue,
    status: near.get(id)?.status ?? null,
    // With their names: one that was put away since is no longer in the lists to choose from.
    priorityId: row.priority_id as string | null,
    priority: near.get(id)?.priority ?? null,
    severityId: row.severity_id as string | null,
    severity: near.get(id)?.severity ?? null,
    resolutionId: row.resolution_id,
    resolution: row.resolution_id ? { id: row.resolution_id, name: basic?.resolution ?? "" } : null,
    authorName: row.author_name,
    /** What it was in the tool it was brought from. */
    cameFrom: await cameFrom(sql, id),
    assigneeId: row.assignee_id,
    assigneeName: near.get(id)?.assigneeName ?? "",
    responsibleId: row.responsible_id,
    responsibleName: basic?.responsible ?? "",
    gone,
    teamId: row.team_id,
    teamName: basic?.team ?? "",
    classification: row.level,
    projectClassification: row.project_level,
    startDate: row.start_date,
    endDate: row.end_date,
    deadline: row.deadline as string | null,
    /** Who writes its dates, when it is not a person: the plan, or what it has inside. */
    datesFrom: (basic?.rolled ? "inside" : row.schedule_mode === "auto" ? "plan" : null) as
      "inside" | "plan" | null,
    scheduleMode: row.schedule_mode as "manual" | "auto",
    durationDays: row.duration_days as number | null,
    durationFrom: row.duration_from as "fixed" | "effort",
    notBefore: row.not_before as string | null,
    actualStart: row.actual_start as string | null,
    actualEnd: row.actual_end as string | null,
    estimatedMinutes: row.estimated_minutes as number | null,
    remainingMinutes: row.remaining_minutes as number | null,
    allocationPercent: row.allocation_percent as number,
    labels: row.labels as string[],
    foundVersion: row.found_version_id
      ? { id: row.found_version_id, name: basic?.found ?? "" }
      : null,
    targetVersion: row.target_version_id
      ? { id: row.target_version_id, name: basic?.target ?? "" }
      : null,
    sprint: row.sprint_id ? { id: row.sprint_id, name: basic?.sprint ?? "" } : null,
    storyPoints: row.story_points as number | null,
    reserved: row.reserved,
    form,
    // Of another type or put away since, they stay in it but say nothing here.
    fields: Object.fromEntries(
      form.flatMap(({ field }) =>
        Object.hasOwn(row.fields, field.id) ? [[field.id, row.fields[field.id]!]] : [],
      ),
    ),
    /** What the fields name, by its id; without a name, out of reach. */
    links: Object.fromEntries(links),
    /** Columns and custom fields that are not edited in this state. */
    locked: flow && Object.hasOwn(flow.readOnly, row.status_id) ? flow.readOnly[row.status_id] : [],
    files,
    approval,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    closedAt: row.closed_at === null ? null : Number(row.closed_at),
    deleted: row.deleted_at !== null,
    archived: row.archived,
    parent: row.parent_id ? (near.get(row.parent_id) ?? null) : null,
    /** All it is inside of, from the top, as far as they may see. */
    ancestors: above.flatMap((one) => near.get(one.id) ?? []),
    children: children.flatMap((child) => near.get(child.id) ?? []),
    people,
    comments,
    relations,
    /** What it waits for and what waits for it, in the plan. */
    dependencies,
    documents,
    watching: people.some((one) => one.userId === actor.id && one.role === "watcher"),
    steps: changes && row.deleted_at === null && !approval ? await stepsFor(sql, actor, row) : [],
    may: {
      change: changes && row.deleted_at === null,
      comment: works && rights.comments && row.deleted_at === null,
      manage: mine >= LEVEL.manage && !row.archived,
      reserve: changes && (mine >= LEVEL.manage || row.author_id === actor.id),
      remove:
        works &&
        rights.deletes &&
        (mine >= LEVEL.manage || (row.author_id === actor.id && !children.length)),
    },
  };
}
export type ReadPackage = Awaited<ReturnType<typeof readPackage>>;

async function withoutAccess(
  sql: Sql,
  projectId: string,
  ids: (string | null)[],
): Promise<string[]> {
  const asked = [...new Set(ids.filter((one) => one !== null))];
  const levels = await Promise.all(asked.map((one) => levelIn(sql, one, projectId)));
  return asked.filter((_, index) => !levels[index]);
}

// ── People ───────────────────────────────────────────────────────────────────

/** Put somebody in a package or take them out. Anybody who sees it may watch it, and stop. */
export async function setPerson(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { userId: string; role: PersonRole; on: boolean },
): Promise<void> {
  const own = ask.role === "watcher" && ask.userId === actor.id;
  await sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, own ? LEVEL.read : LEVEL.work);
    // Where the flow asks for it, giving it to oneself would be a way around the flow.
    if (ask.role !== "watcher" && row.mine < LEVEL.manage && countsIn(flowOf(row.flow), ask.role))
      throw new ProjectError(
        "El flujo cuenta con ese papel: solo lo da quien dirige el proyecto.",
        "forbidden",
      );
    if (ask.on) await requirePerson(tx, row.project_id, ask.userId);
    const done = ask.on
      ? await tx`
          insert into work_person (package_id, user_id, role, added_at)
          values (${id}, ${ask.userId}, ${ask.role}, ${Date.now()}::bigint)
          on conflict do nothing returning user_id
        `
      : await tx`
          delete from work_person where package_id = ${id} and user_id = ${ask.userId}
            and role = ${ask.role} returning user_id
        `;
    // Watching is each one's, and says nothing of the work.
    if (!done[0] || own) return;
    await writeChange(
      tx,
      row.project_id,
      actor,
      ask.on ? "person-added" : "person-removed",
      [
        { field: "userId", to: ask.userId },
        { field: "role", to: ask.role },
      ],
      { packageId: id },
    );
  });
}

// ── Relations ────────────────────────────────────────────────────────────────

async function relationsOf(sql: Sql, actor: Actor, id: string): Promise<PackageRelation[]> {
  const rows = await sql<{ id: string; kind: RelationKind; other: string; back: boolean }>`
    select id, kind, to_id as other, false as back from work_relation where from_id = ${id}
    union all
    select id, kind, from_id, true from work_relation where to_id = ${id}
    order by kind, back, id limit 500
  `;
  const others = await packagesById(
    sql,
    actor.id,
    rows.map((row) => row.other),
  );
  // One out of reach is not shown, nor counted.
  return rows.flatMap((row) => {
    const other = others.get(row.other);
    return other ? [{ id: row.id, kind: row.kind, back: row.back, other }] : [];
  });
}

/** `back`: the other one is who blocks, duplicates or causes this one. */
export async function addRelation(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { kind: RelationKind; back: boolean; otherId: string },
): Promise<void> {
  if (id === ask.otherId) throw new ProjectError("Un paquete no se relaciona consigo mismo.");
  await sql.transaction(async (tx) => {
    await holdProjects(tx, id, ask.otherId);
    const row = await holdPackage(tx, actor, id);
    const other = (await packagesById(tx, actor.id, [ask.otherId])).get(ask.otherId);
    if (!other) throw missingPackage();
    // It is written in the other one too: whoever may not change that one does not do it from here.
    await requireOpen(tx, actor, other.projectId);
    let [from, to] = ask.back ? [ask.otherId, id] : [id, ask.otherId];
    if (isMutual(ask.kind) && from > to) [from, to] = [to, from];
    // Two that block each other would leave both waiting for ever: each pair, one at a time.
    const pair = [id, ask.otherId].sort().join(" ");
    await tx`select pg_advisory_xact_lock(hashtext(${`grafito relation ${pair}`}))`;
    const turned = isMutual(ask.kind)
      ? []
      : await tx`
          select 1 from work_relation where from_id = ${to} and to_id = ${from} and kind = ${ask.kind}
        `;
    if (turned[0])
      throw new ProjectError("Esa relación ya existe al revés: quítala antes de poner esta.");
    const made = await tx`
      insert into work_relation (id, from_id, to_id, kind, author_id, created_at)
      values (${randomUUID()}, ${from}, ${to}, ${ask.kind}, ${actor.id}, ${Date.now()}::bigint)
      on conflict (from_id, to_id, kind) do nothing returning id
    `;
    if (made[0]) await tellRelation(tx, actor, "relation-added", row, other, ask);
  });
}

/** It is the same as another one: the relation and the step that closes it, both or none. */
export function markDuplicate(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { otherId: string; transition: string; version: number; comment: string },
) {
  return sql.transaction(async (tx) => {
    await addRelation(tx, actor, id, { kind: "duplicates", back: false, otherId: ask.otherId });
    const [result] = await tx<{ id: string }>`
      select id from work_choice where id = 'resolution-duplicate' and not archived
    `;
    return transition(tx, actor, id, {
      ...ask,
      patch: result ? { resolutionId: result.id } : {},
    });
  });
}

export async function removeRelation(
  sql: Sql,
  actor: Actor,
  id: string,
  relationId: string,
): Promise<{ otherId: string }> {
  return sql.transaction(async (tx) => {
    const [ends] = await tx<{ from_id: string; to_id: string }>`
      select from_id, to_id from work_relation
      where id = ${relationId} and (from_id = ${id} or to_id = ${id})
    `;
    if (ends) await holdProjects(tx, ends.from_id, ends.to_id);
    const row = await holdPackage(tx, actor, id);
    const [relation] = (await relationsOf(tx, actor, id)).filter((one) => one.id === relationId);
    if (!relation) throw new ProjectError("Esa relación ya no existe.", "missing");
    await tx`delete from work_relation where id = ${relationId}`;
    await tellRelation(tx, actor, "relation-removed", row, relation.other, relation);
    return { otherId: relation.other.id };
  });
}

/** The projects of both ends, held in the same order as a move does, so that neither goes away. */
async function holdProjects(tx: Sql, one: string, other: string): Promise<void> {
  const placesOf = async () =>
    (
      await tx<{ project_id: string }>`
        select distinct project_id from work_package where id in (${one}, ${other}) order by project_id
      `
    ).map((row) => row.project_id);
  const places = await placesOf();
  await tx`
    select id from project where id = any(string_to_array(${places.join("\n")}, E'\\n'))
    order by id for key share
  `;
  if ((await placesOf()).join() !== places.join())
    throw new ProjectError("Alguien lo está moviendo: prueba otra vez.", "conflict");
}

async function requireOpen(tx: Sql, actor: Actor, projectId: string): Promise<void> {
  await requireLevel(tx, actor.id, projectId, LEVEL.work);
  const [project] = await tx<{ archived: boolean }>`
    select archived_at is not null as archived from project where id = ${projectId}
  `;
  if (project?.archived) throw new ProjectError("Ese proyecto está archivado.");
}

/** In the history of both: each one says it from its side. */
async function tellRelation(
  tx: Sql,
  actor: Actor,
  kind: string,
  row: Held,
  other: ListedPackage,
  relation: { kind: RelationKind; back: boolean },
): Promise<void> {
  const says = RELATIONS[relation.kind];
  for (const [projectId, packageId, to, back] of [
    [row.project_id, row.id, other.id, relation.back],
    [other.projectId, other.id, row.id, !relation.back],
  ] as const)
    await writeChange(
      tx,
      projectId,
      actor,
      kind,
      [
        { field: "relation", to: says[back ? 1 : 0] },
        { field: "package", to },
      ],
      { packageId },
    );
}

// ── Comments ─────────────────────────────────────────────────────────────────

async function commentsOf(sql: Sql, id: string): Promise<PackageComment[]> {
  const rows = await sql<{
    id: string;
    reply_to: string | null;
    author_id: string | null;
    author_name: string;
    body: string;
    created_at: number;
    edited_at: number | null;
    deleted_at: number | null;
    public: boolean;
    requester_id: string | null;
    files: string[] | null;
    documents: string[] | null;
  }>`
    select last.*,
      (select array_agg(i.file_id) from work_comment_item i
        where i.comment_id = last.id and i.file_id is not null) as files,
      (select array_agg(i.document_id) from work_comment_item i
        where i.comment_id = last.id and i.document_id is not null) as documents
    from (
      select c.id, reply_to, author_id, coalesce(r.name, author_name) as author_name, body,
        c.created_at, edited_at, deleted_at, public, requester_id
      from work_comment c left join desk_requester r on r.id = c.requester_id
      where package_id = ${id} order by c.created_at desc, c.id desc limit ${COMMENTS}
    ) last order by created_at, id
  `;
  return rows.map((row) => ({
    id: row.id,
    replyTo: row.reply_to,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    at: Number(row.created_at),
    edited: row.edited_at !== null,
    deleted: row.deleted_at !== null,
    public: row.public,
    requester: row.requester_id !== null,
    files: row.files ?? [],
    documents: row.documents ?? [],
  }));
}

export async function addComment(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: {
    body: string;
    replyTo: string | null;
    /** For whoever asked too; only in a ticket. It is not changed later: a mail cannot be taken back. */
    public?: boolean;
    /** Written by whoever asked (server/desk). */
    requesterId?: string;
    /** Files that were sent for it, by whoever writes it. */
    files?: readonly string[];
    documents?: readonly ItemPick[];
  },
): Promise<{ projectId: string; commentId: string }> {
  const body = longText(ask.body);
  const { files = [], documents = [] } = ask;
  const brings = files.length + documents.length > 0;
  if (!body && !brings) throw new ProjectError("Escribe un comentario.");
  if (brings && ask.public)
    throw new ProjectError("Los archivos y los documentos solo van en comentarios internos.");
  const cited: Item[] = [];
  for (const pick of documents) cited.push(await itemOf(sql, actor, pick));
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.work, { right: "comments" });
    // An answer to an answer goes with the first one: there is one level.
    const [first] = ask.replyTo
      ? await tx<{ id: string }>`
          select coalesce(reply_to, id) as id from work_comment
          where id = ${ask.replyTo} and package_id = ${id}
        `
      : [];
    if (ask.replyTo && !first) throw new ProjectError("Ese comentario ya no existe.", "missing");
    // Not of who answers for a rule: they did not write it. Through an assistant, it is the person's.
    const own = !actor.via || actor.via === "mcp";
    const now = Date.now();
    if (ask.public) {
      const [ticket] = await tx`
        update desk_ticket set first_reply_at = case when ${ask.requesterId ?? null}::text is null
          then coalesce(first_reply_at, ${now}::bigint) else first_reply_at end
        where package_id = ${id} returning 1
      `;
      if (!ticket) throw new ProjectError("Solo se responde a quien pidió algo en un ticket.");
      if (!ask.requesterId && !(await mayGoOut(tx, id))) throw new ProjectError(CLOSED);
    }
    const commentId = randomUUID();
    await tx`
      insert into work_comment (id, package_id, reply_to, author_id, author_name, body, created_at,
        public, requester_id)
      values (${commentId}, ${id}, ${first?.id ?? null}, ${own ? actor.id : null},
        ${actor.via === "mcp" ? `${actor.name} (MCP)` : actor.name}, ${body}, ${now}::bigint,
        ${ask.public ?? false}, ${ask.requesterId ?? null})
    `;
    if (files.length) {
      const rows = await tx`
        insert into work_comment_item (comment_id, file_id)
        select ${commentId}, f.id from work_file f where f.package_id = ${id}
          and f.uploader_id = ${actor.id} and f.id = any(string_to_array(${files.join("\n")}, E'\\n'))
        on conflict do nothing returning file_id
      `;
      if (rows.length !== new Set(files).size)
        throw new ProjectError("Ese archivo ya no está.", "missing");
    }
    for (const item of cited)
      await tx`
        insert into work_comment_item (comment_id, document_id)
        values (${commentId}, ${await cite(tx, actor, row, item, "reference")})
        on conflict do nothing
      `;
    if (ask.public && !ask.requesterId)
      await queueMail(tx, { packageId: id, kind: "reply", commentId });
    return { projectId: row.project_id, commentId };
  });
}

/** Correct one's own comment, or take one out: one's own, or any for who manages the project. */
export async function setComment(
  sql: Sql,
  actor: Actor,
  id: string,
  commentId: string,
  /** Null: take it out. What it said goes with it, because that is why some are taken out. */
  text: string | null,
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.work, { right: "comments" });
    const [comment] = await tx<{ author_id: string | null; body: string }>`
      select author_id, body from work_comment
      where id = ${commentId} and package_id = ${id} and deleted_at is null for update
    `;
    if (!comment) throw new ProjectError("Ese comentario ya no existe.", "missing");
    const own = comment.author_id === actor.id;
    if (!own && (text !== null || row.mine < LEVEL.manage))
      throw new ProjectError("Ese comentario no es tuyo.", "forbidden");
    if (text === null) {
      await tx`
        update work_comment set body = '', deleted_at = ${Date.now()}::bigint where id = ${commentId}
      `;
      // What it brought stays in the package, where it is taken out.
      await tx`delete from work_comment_item where comment_id = ${commentId}`;
      // Also what it said before each time it was corrected.
      await tx`
        update work_change set kind = 'redacted', changes = '[]'::jsonb
        where package_id = ${id} and kind = 'comment-changed'
          and changes @> ${JSON.stringify([{ field: "commentId", to: commentId }])}::jsonb
      `;
      await writeChange(tx, row.project_id, actor, "comment-removed", [], { packageId: id });
      return { projectId: row.project_id };
    }
    const body = longText(text);
    const [item] = await tx`
      select 1 from work_comment_item where comment_id = ${commentId} limit 1
    `;
    if (!body && !item) throw new ProjectError("Escribe un comentario.");
    if (body === comment.body) return { projectId: row.project_id };
    await tx`
      update work_comment set body = ${body}, edited_at = ${Date.now()}::bigint where id = ${commentId}
    `;
    await writeChange(
      tx,
      row.project_id,
      actor,
      "comment-changed",
      [
        { field: "comment", from: comment.body, to: body },
        { field: "commentId", to: commentId },
      ],
      { packageId: id },
    );
    return { projectId: row.project_id };
  });
}

// ── Documents ────────────────────────────────────────────────────────────────

async function documentsOf(sql: Sql, actor: Actor, id: string): Promise<PackageDocument[]> {
  const rows = await sql<{
    id: string;
    kind: "document" | "portfolio";
    owner_id: string;
    doc_id: string;
    purpose: Purpose;
    name: string | null;
    changed: boolean;
  }>`
    select d.id, d.kind, d.owner_id, d.doc_id, d.purpose, u.name,
      d.stamp <> '' and d.stamp is distinct from work_stamp(d.owner_id, d.doc_id) as changed
    from work_document d
    left join "user" u on u.id = d.added_by where d.package_id = ${id} order by d.added_at, d.id
    limit 200
  `;
  if (!rows.length) return [];
  const views = await viewItems(
    sql,
    actor.id,
    rows.map((row) => ({ kind: row.kind, ownerId: row.owner_id, id: row.doc_id })),
  );
  return rows.map((row, index) => ({
    id: row.id,
    kind: row.kind,
    purpose: row.purpose,
    addedBy: row.name ?? "",
    changed: Boolean(row.changed && views[index]),
    view: views[index] ?? null,
  }));
}

/** Cite a document or a folder. It opens it to nobody: each reader sees it if they already could. */
export async function addDocument(
  sql: Sql,
  actor: Actor,
  id: string,
  { pick, purpose }: { pick: ItemPick; purpose: Purpose },
): Promise<void> {
  const item = await itemOf(sql, actor, pick);
  await sql.transaction(async (tx) => {
    await cite(tx, actor, await holdPackage(tx, actor, id), item, purpose);
  });
}

type Item = { kind: ItemPick["kind"]; ownerId: string; id: string };

/** What somebody chose, when they may open it. */
async function itemOf(sql: Sql, actor: Actor, pick: ItemPick): Promise<Item> {
  const ownerId = pick.shareId
    ? (await shareForUser(sql, actor.id, pick.shareId))?.ownerId
    : actor.id;
  const item = ownerId ? { kind: pick.kind, ownerId, id: pick.id } : null;
  if (!item || !(await viewItems(sql, actor.id, [item]))[0])
    throw new ProjectError("Ese documento ya no está, o no puedes abrirlo.", "missing");
  return item;
}

/** Write it in a package that is held, once; which one it is there. */
async function cite(
  tx: Sql,
  actor: Actor,
  row: { id: string; project_id: string },
  item: Item,
  purpose: Purpose,
): Promise<string> {
  const [made] = await tx<{ id: string }>`
    insert into work_document (id, project_id, package_id, owner_id, kind, doc_id, purpose,
      added_by, added_at, stamp)
    values (${randomUUID()}, ${row.project_id}, ${row.id}, ${item.ownerId}, ${item.kind}, ${item.id},
      ${purpose}, ${actor.id}, ${Date.now()}::bigint,
      case when ${purpose} = 'evidence' then coalesce(work_stamp(${item.ownerId}, ${item.id}), '')
        else '' end)
    on conflict do nothing returning id
  `;
  if (!made) {
    const [there] = await tx<{ id: string }>`
      select id from work_document where project_id = ${row.project_id} and package_id = ${row.id}
        and owner_id = ${item.ownerId} and doc_id = ${item.id} and purpose = ${purpose}
    `;
    return there!.id;
  }
  // Its title is not written: who reads the history may not be allowed to know it.
  if (purpose === "evidence") await voidApproval(tx, row.id);
  await writeChange(
    tx,
    row.project_id,
    actor,
    "document-added",
    [{ field: "purpose", to: purpose }],
    { packageId: row.id },
  );
  return made.id;
}

export async function removeDocument(
  sql: Sql,
  actor: Actor,
  id: string,
  linkId: string,
): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id);
    const [gone] = await tx<{ purpose: string }>`
      delete from work_document where id = ${linkId} and package_id = ${id} returning purpose
    `;
    if (!gone) throw new ProjectError("Ese documento ya no está, o no puedes abrirlo.", "missing");
    if (gone.purpose === "evidence") await voidApproval(tx, id);
    await writeChange(
      tx,
      row.project_id,
      actor,
      "document-removed",
      [{ field: "purpose", to: gone.purpose }],
      { packageId: id },
    );
  });
}

// ── History ──────────────────────────────────────────────────────────────────

export async function packageHistory(
  sql: Sql,
  actor: Actor,
  id: string,
  before?: number,
): Promise<{ changes: ProjectChange[]; more: boolean; projectId: string }> {
  const [at] = await sql<{ project_id: string; deleted: boolean }>`
    select project_id, deleted_at is not null as deleted from work_package where id = ${id}
  `;
  const mine = at ? await levelIn(sql, actor.id, at.project_id) : 0;
  if (!at || !mine || (at.deleted && mine < LEVEL.work)) throw missingPackage();
  await requireSeen(sql, actor, { id });
  const rows = await sql<{
    id: number;
    at: number;
    actor_name: string;
    kind: string;
    changes: Change[];
  }>`
    select id, at, actor_name, kind, changes from work_change
    where package_id = ${id} and (${before ?? null}::bigint is null or id < ${before ?? null}::bigint)
    order by id desc limit 51
  `;
  const shown = rows.slice(0, 50).map((row) => ({
    id: Number(row.id),
    at: Number(row.at),
    actorName: row.actor_name,
    kind: row.kind,
    changes: row.changes.filter((change) => change.field !== "commentId"),
  }));
  const named = await fieldNames(sql, actor, await namesOf(sql, actor, shown));
  return {
    // A relation with one out of reach is not shown here either.
    changes: named.filter(
      (entry) =>
        !/^(relation|dependency)-/.test(entry.kind) ||
        entry.changes.some((change) => change.field === "package" && change.to !== "—"),
    ),
    more: rows.length > 50,
    projectId: at.project_id,
  };
}

/** The custom fields in the history, by the name they have now and with what they say in words. */
async function fieldNames(
  sql: Sql,
  actor: Actor,
  changes: ProjectChange[],
): Promise<ProjectChange[]> {
  if (!changes.some((entry) => entry.changes.some(({ field }) => field.startsWith("fields."))))
    return changes;
  const fields = new Map((await readFields(sql)).map((field) => [nameOf(field.id), field]));
  const links = changes.flatMap((entry) =>
    entry.changes.flatMap(({ field, from, to }) => {
      const type = fields.get(field)?.type;
      if (!type || !isLink(type)) return [];
      return [from, to].flat().flatMap((id) => (typeof id === "string" ? [{ type, id }] : []));
    }),
  );
  const names = await namesOfLinks(sql, actor.id, links);
  return changes.map((entry) => ({
    ...entry,
    changes: entry.changes.map((change) => {
      const field = fields.get(change.field);
      if (!field) return change;
      const said = (value: Change["to"]): Change["to"] => {
        if (value === null || value === undefined) return null;
        if (field.type === "select" || isLink(field.type))
          return [value]
            .flat()
            .map((one) =>
              field.type === "select"
                ? (field.options.choices?.find((choice) => choice.id === one)?.name ?? "—")
                : (names.get(String(one)) ?? "—"),
            );
        return value;
      };
      return {
        field: change.field,
        label: field.name,
        from: said(change.from),
        to: said(change.to),
      };
    }),
  }));
}

/** Empty an entry of the history: for a password that somebody pasted. It leaves its mark. */
export async function redactChange(
  sql: Sql,
  actor: Actor,
  id: string,
  changeId: number,
): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.manage);
    const done = await tx`
      update work_change set kind = 'redacted', changes = '[]'::jsonb
      where id = ${changeId}::bigint and package_id = ${id} returning id
    `;
    if (!done[0]) throw new ProjectError("Eso ya no existe.", "missing");
    await writeChange(tx, row.project_id, actor, "redaction", [], { packageId: id });
  });
}

/** What the forms of a project choose from. */
export async function packageChoices(sql: Sql, actor: Actor, projectId: string) {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [types, choices, teams, versions, sprints, fields, rows, notMade] = await Promise.all([
    sql<ListedPackage["type"] & { template: string; flow: unknown }>`
      select t.id, t.name, t.icon, t.color, t.planning, t.issue, t.template, f.definition as flow
      from project_type u join work_type t on t.id = u.type_id
      join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
      where u.project_id = ${projectId} and not t.archived
      order by t.position, t.id
    `,
    sql<{ id: string; kind: string; name: string; color: string; category: string | null }>`
      select id, kind, name, color, category from work_choice
      where kind in ('priority', 'severity', 'resolution') and not archived order by position, id
    `,
    sql<{ id: string; name: string }>`
      select distinct t.id, t.name from project_member m
      join work_team t on t.id = m.team_id and t.archived_at is null
      where m.project_id = ${projectId} order by t.name
    `,
    sql<{ id: string; name: string; state: string }>`
      select id, name, state from project_version where project_id = ${projectId}
      order by state <> 'open', created_at desc limit 500
    `,
    sql<{ id: string; name: string }>`
      select id, name from project_sprint where project_id = ${projectId} and state <> 'done'
      order by state = 'active' desc, start_date nulls last, created_at limit 500
    `,
    readFields(sql),
    readFormRows(sql, projectId),
    notMadeBy(sql, actor.id, projectId),
  ]);
  return {
    choices,
    teams,
    versions,
    /** Those that take work: one that ended does not. */
    sprints,
    types: types.map(({ flow, ...type }) => {
      const read = readFlow(flow);
      const needed = read ? neededFields(read) : undefined;
      return {
        ...type,
        creates: !notMade.has(type.id),
        form: formOf(fields, rows, { typeId: type.id, projectId, needed }),
      };
    }),
  };
}
