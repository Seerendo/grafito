import { randomUUID } from "node:crypto";
import type { ItemView } from "@/domain/chat";
import {
  isMutual,
  RELATIONS,
  type PersonRole,
  type Purpose,
  type RelationKind,
} from "@/domain/projects/package";
import type { Sql } from "@/lib/db";
import { viewItems, type ItemPick } from "../chat-items.ts";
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
  holdPackage,
  longText,
  missingPackage,
  packageId,
  packagesById,
  requirePerson,
  stepsFor,
  type Held,
  type ListedPackage,
} from "./packages.ts";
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
      author_name: string;
      created_at: number;
      archived: boolean;
      project_name: string;
    }
  >`
    select w.*, c.code, p.level as project_level, p.name as project_name,
      p.archived_at is not null as archived, s.category as status_category, t.planning,
      f.definition as flow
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
  row.mine = mine;
  const [basic] = await sql<{
    responsible: string | null;
    team: string | null;
    resolution: string | null;
  }>`
    select (select name from "user" where id = ${row.responsible_id}) as responsible,
      (select name from work_team where id = ${row.team_id}) as team,
      (select name from work_choice where id = ${row.resolution_id}) as resolution
  `;
  const [people, comments, relations, documents, children] = await Promise.all([
    sql<{ userId: string; name: string; role: PersonRole; reaches: boolean }>`
      select x.user_id as "userId", u.name, x.role from work_person x join "user" u on u.id = x.user_id
      where x.package_id = ${id} order by x.role, lower(u.name)
    `,
    commentsOf(sql, id),
    relationsOf(sql, actor, id),
    documentsOf(sql, actor, id),
    sql<{ id: string }>`
      select id from work_package
      where project_id = ${row.project_id} and parent_id = ${id} and deleted_at is null
      order by position, number limit 1000
    `,
  ]);
  const near = await packagesById(
    sql,
    actor.id,
    [id, ...children.map((child) => child.id), ...(row.parent_id ? [row.parent_id] : [])],
    id,
  );
  const changes = mine >= LEVEL.work && !row.archived;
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
    planning: row.planning,
    status: near.get(id)?.status ?? null,
    // With their names: one that was put away since is no longer in the lists to choose from.
    priorityId: row.priority_id as string | null,
    priority: near.get(id)?.priority ?? null,
    severityId: row.severity_id as string | null,
    severity: near.get(id)?.severity ?? null,
    resolutionId: row.resolution_id,
    resolution: row.resolution_id ? { id: row.resolution_id, name: basic?.resolution ?? "" } : null,
    authorName: row.author_name,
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
    labels: row.labels as string[],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    closedAt: row.closed_at === null ? null : Number(row.closed_at),
    deleted: row.deleted_at !== null,
    archived: row.archived,
    parent: row.parent_id ? (near.get(row.parent_id) ?? null) : null,
    children: children.flatMap((child) => near.get(child.id) ?? []),
    people,
    comments,
    relations,
    documents,
    watching: people.some((one) => one.userId === actor.id && one.role === "watcher"),
    steps: changes && row.deleted_at === null ? await stepsFor(sql, actor, row) : [],
    may: {
      change: changes && row.deleted_at === null,
      manage: mine >= LEVEL.manage && !row.archived,
      remove: changes && (mine >= LEVEL.manage || (row.author_id === actor.id && !children.length)),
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
  }>`
    select * from (
      select id, reply_to, author_id, author_name, body, created_at, edited_at, deleted_at
      from work_comment where package_id = ${id} order by created_at desc, id desc limit ${COMMENTS}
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
  }));
}

export async function addComment(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { body: string; replyTo: string | null },
): Promise<{ projectId: string }> {
  const body = longText(ask.body);
  if (!body) throw new ProjectError("Escribe un comentario.");
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id);
    // An answer to an answer goes with the first one: there is one level.
    const [first] = ask.replyTo
      ? await tx<{ id: string }>`
          select coalesce(reply_to, id) as id from work_comment
          where id = ${ask.replyTo} and package_id = ${id}
        `
      : [];
    if (ask.replyTo && !first) throw new ProjectError("Ese comentario ya no existe.", "missing");
    await tx`
      insert into work_comment (id, package_id, reply_to, author_id, author_name, body, created_at)
      values (${randomUUID()}, ${id}, ${first?.id ?? null}, ${actor.id}, ${actor.name}, ${body},
        ${Date.now()}::bigint)
    `;
    return { projectId: row.project_id };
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
    const row = await holdPackage(tx, actor, id);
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
    if (!body) throw new ProjectError("Escribe un comentario.");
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
  }>`
    select d.id, d.kind, d.owner_id, d.doc_id, d.purpose, u.name from work_document d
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
  const ownerId = pick.shareId
    ? (await shareForUser(sql, actor.id, pick.shareId))?.ownerId
    : actor.id;
  const item = ownerId ? { kind: pick.kind, ownerId, id: pick.id } : null;
  if (!item || !(await viewItems(sql, actor.id, [item]))[0])
    throw new ProjectError("Ese documento ya no está, o no puedes abrirlo.", "missing");
  await sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id);
    const made = await tx`
      insert into work_document (id, project_id, package_id, owner_id, kind, doc_id, purpose,
        added_by, added_at)
      values (${randomUUID()}, ${row.project_id}, ${id}, ${item.ownerId}, ${item.kind}, ${item.id},
        ${purpose}, ${actor.id}, ${Date.now()}::bigint)
      on conflict do nothing returning id
    `;
    // Its title is not written: who reads the history may not be allowed to know it.
    if (made[0])
      await writeChange(
        tx,
        row.project_id,
        actor,
        "document-added",
        [{ field: "purpose", to: purpose }],
        { packageId: id },
      );
  });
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
  const named = await namesOf(sql, actor, shown);
  return {
    // A relation with one out of reach is not shown here either.
    changes: named.filter(
      (entry) =>
        !entry.kind.startsWith("relation-") ||
        entry.changes.some((change) => change.field === "package" && change.to !== "—"),
    ),
    more: rows.length > 50,
    projectId: at.project_id,
  };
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
  const [types, choices, teams] = await Promise.all([
    sql<ListedPackage["type"]>`
      select t.id, t.name, t.icon, t.color, t.planning, t.issue from project_type u
      join work_type t on t.id = u.type_id where u.project_id = ${projectId} and not t.archived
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
  ]);
  return { types, choices, teams };
}
