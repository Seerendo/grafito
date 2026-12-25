import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  type ClassAction,
  type ClassPolicy,
  DEFAULT_POLICY,
  isLevel,
  type Level,
  LEVEL_LABEL,
  levelOf,
  LEVELS,
  parsePolicy,
} from "@/domain/classification";
import { underFloor } from "@/domain/federation/policies";
import { guestsAmong, isGuest } from "./guests.ts";
import { policyFloor } from "./policy-floor";
import { VaultError } from "./vault";

/**
 * Classified folders (migrations/0063): the level covers everything inside, the strictest one
 * wins, and the policy says what each level allows (Administración → Seguridad). It is asked on
 * every read, so classifying or moving something takes effect at once on links already given.
 */

const KEY = "classification_policy";

export async function readPolicy(sql: Sql): Promise<ClassPolicy> {
  const [local, floor] = await Promise.all([readLocalPolicy(sql), policyFloor(sql)]);
  return underFloor(local, floor);
}

/** The one set here, without what a policy of the Hub closes. */
export async function readLocalPolicy(sql: Sql): Promise<ClassPolicy> {
  const rows = await sql<{ value: string }>`select value from app_setting where key = ${KEY}`;
  if (!rows[0]) return DEFAULT_POLICY;
  try {
    return parsePolicy(JSON.parse(rows[0].value)) ?? DEFAULT_POLICY;
  } catch {
    return DEFAULT_POLICY;
  }
}

export type Classes = {
  /** Whether the owner classified anything. */
  any: boolean;
  /** Changes with the marks and the policy: for what is kept built from them. */
  stamp: string;
  level: (portfolioId: string | null) => Level;
  allows: (portfolioId: string | null, action: ClassAction) => boolean;
};

export async function classesOf(sql: Sql, ownerId: string): Promise<Classes> {
  const [policy, rows] = await Promise.all([
    readPolicy(sql),
    sql<{ portfolio_id: string; level: string }>`
      select portfolio_id, level from folder_class where owner_id = ${ownerId}
    `,
  ]);
  const marks = new Map<string, Level>();
  for (const row of rows) if (isLevel(row.level)) marks.set(row.portfolio_id, row.level);
  // Folders in the trash too: what is in them keeps its level.
  const parents = new Map<string, string | null>();
  if (marks.size) {
    const folders = await sql<{ id: string; parent_id: string | null }>`
      select id, parent_id from vault_portfolio where user_id = ${ownerId}
    `;
    for (const folder of folders) parents.set(folder.id, folder.parent_id);
  }
  const level = (id: string | null) => levelOf(parents, marks, id);
  const stamp = createHash("sha1")
    .update(JSON.stringify([policy, [...marks].sort(([a], [b]) => (a < b ? -1 : 1))]))
    .digest("base64url")
    .slice(0, 12);
  return { any: marks.size > 0, stamp, level, allows: (id, action) => policy[level(id)][action] };
}

async function folderOf(sql: Sql, ownerId: string, docId: string): Promise<string | null> {
  const rows = await sql<{ portfolio_id: string | null }>`
    select portfolio_id from vault_doc where user_id = ${ownerId} and id = ${docId} limit 1
  `;
  return rows[0]?.portfolio_id ?? null;
}

/** Whether a document's level allows something. */
export async function docAllows(
  sql: Sql,
  ownerId: string,
  docId: string,
  action: ClassAction,
): Promise<boolean> {
  const classes = await classesOf(sql, ownerId);
  return classes.allows(classes.any ? await folderOf(sql, ownerId, docId) : null, action);
}

/** Whether what is shared, a document or a folder, may have a public link. */
export async function linkAllowed(
  sql: Sql,
  ownerId: string,
  kind: "document" | "portfolio",
  targetId: string,
): Promise<boolean> {
  if (kind === "document") return docAllows(sql, ownerId, targetId, "publicLink");
  return (await classesOf(sql, ownerId)).allows(targetId, "publicLink");
}

export const BLOCKED: Record<ClassAction, string> = {
  publicLink: "Su clasificación no permite enlaces públicos.",
  mcp: "Su clasificación no permite el acceso por MCP.",
  download: "Su clasificación no permite descargarlo.",
  index: "Su clasificación no permite buscar en su contenido.",
  outside: "Su clasificación no permite compartirlo con otras instancias.",
};

/**
 * Whether what is in a folder of somebody opens to this person. Only whoever is of another
 * instance is held back by its level; null for the rest, for whom there is nothing to look at.
 */
export type Opens = (portfolioId: string | null) => boolean;

export async function outsideRule(
  sql: Sql,
  ownerId: string,
  userId: string,
): Promise<Opens | null> {
  if (ownerId === userId || !(await isGuest(sql, userId))) return null;
  const classes = await classesOf(sql, ownerId);
  return (id) => classes.allows(id, "outside");
}

/** The same for one document. */
export async function docOpensTo(
  sql: Sql,
  ownerId: string,
  docId: string,
  userId: string,
): Promise<boolean> {
  const opens = await outsideRule(sql, ownerId, userId);
  return !opens || opens(await folderOf(sql, ownerId, docId));
}

/** Of these people, those whom the level of a folder lets read what is in it. */
export async function openedTo(
  sql: Sql,
  ownerId: string,
  portfolioId: string | null,
  userIds: readonly string[],
): Promise<Set<string>> {
  const guests = await guestsAmong(sql, userIds);
  const closed = guests.size > 0 && !(await classesOf(sql, ownerId)).allows(portfolioId, "outside");
  return new Set(closed ? userIds.filter((id) => !guests.has(id)) : userIds);
}

/** Of each of these documents and folders, whether it is there and may go to other instances. */
export async function openOutside(
  sql: Sql,
  items: readonly { ownerId: string; kind: "document" | "portfolio"; targetId: string }[],
): Promise<boolean[]> {
  const ids = [...new Set(items.map((item) => item.targetId))].join("\n");
  const rows = await sql<{ kind: string; owner: string; id: string; folder: string | null }>`
    select 'document' as kind, user_id as owner, id, portfolio_id as folder from vault_doc
      where id = any(string_to_array(${ids}, E'\\n')) and not deleted
    union all
    select 'portfolio', user_id, id, id from vault_portfolio
      where id = any(string_to_array(${ids}, E'\\n')) and not deleted
  `;
  const keyOf = (kind: string, owner: string, id: string) => JSON.stringify([kind, owner, id]);
  const folders = new Map(rows.map((row) => [keyOf(row.kind, row.owner, row.id), row.folder]));
  const marked = new Set(
    (await sql<{ id: string }>`select distinct owner_id as id from folder_class`).map(
      (row) => row.id,
    ),
  );
  // Whoever classified nothing is like the rest who did not.
  const known = new Map<string, Promise<Classes>>();
  const classesFor = (ownerId: string) => {
    const key = marked.has(ownerId) ? ownerId : "";
    if (!known.has(key)) known.set(key, classesOf(sql, ownerId));
    return known.get(key)!;
  };
  const opens: boolean[] = [];
  for (const { kind, ownerId, targetId } of items) {
    const folder = folders.get(keyOf(kind, ownerId, targetId));
    opens.push(folder !== undefined && (await classesFor(ownerId)).allows(folder, "outside"));
  }
  return opens;
}

/** Moving something to a less strict folder lowers its level: only who manages it may. */
export async function refuseLowering(
  sql: Sql,
  ownerId: string,
  from: string | null,
  to: string | null,
): Promise<void> {
  const classes = await classesOf(sql, ownerId);
  if (!classes.any) return;
  if (LEVELS.indexOf(classes.level(to)) < LEVELS.indexOf(classes.level(from)))
    throw new VaultError("Ahí quedaría con una clasificación menos estricta.", 403);
}

/**
 * The owner's vault counts as changed, so shared trees are built again, and what search holds of
 * it is looked at again by the next index pass.
 */
async function reviseClasses(sql: Sql, ownerId: string, reindex: boolean): Promise<void> {
  const { nextRevision } = await import("./vault");
  await nextRevision(sql, ownerId);
  if (reindex) await reindexOwner(sql, ownerId);
}

/** For what changes the level of documents without touching them. */
export async function reindexOwner(sql: Sql, ownerId: string): Promise<void> {
  await sql`update content_index set rev = -1 where user_id = ${ownerId}`;
  const { reconcileSoon } = await import("./index/run");
  reconcileSoon();
}

export async function classifyFolder(
  sql: Sql,
  input: { ownerId: string; portfolioId: string; level: Level | null; actorId: string },
): Promise<void> {
  if (input.level)
    await sql`
      insert into folder_class (owner_id, portfolio_id, level, set_by)
      values (${input.ownerId}, ${input.portfolioId}, ${input.level}, ${input.actorId})
      on conflict (owner_id, portfolio_id) do update set level = excluded.level,
        set_by = excluded.set_by, set_at = now()
    `;
  else
    await sql`
      delete from folder_class where owner_id = ${input.ownerId} and portfolio_id = ${input.portfolioId}
    `;
  const policy = await readPolicy(sql);
  await reviseClasses(
    sql,
    input.ownerId,
    LEVELS.some((level) => !policy[level].index),
  );
}

/** The level put on the folder itself, and the one that applies to it. */
export async function folderClass(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<{ own: Level | null; level: Level }> {
  const rows = await sql<{ level: string }>`
    select level from folder_class where owner_id = ${ownerId} and portfolio_id = ${portfolioId}
  `;
  const own = rows[0]?.level;
  return {
    own: isLevel(own) ? own : null,
    level: (await classesOf(sql, ownerId)).level(portfolioId),
  };
}

export async function writePolicy(sql: Sql, policy: ClassPolicy): Promise<void> {
  const before = await readPolicy(sql);
  await sql`
    insert into app_setting (key, value) values (${KEY}, ${JSON.stringify(policy)})
    on conflict (key) do update set value = excluded.value
  `;
  await policyChanged(sql, before);
}

/** What nobody classified follows its level's policy too. */
export async function policyChanged(sql: Sql, before: ClassPolicy): Promise<void> {
  const policy = await readPolicy(sql);
  const reindex = LEVELS.some((level) => before[level].index !== policy[level].index);
  const owners = await sql<{ user_id: string }>`select user_id from vault_state`;
  for (const owner of owners) await reviseClasses(sql, owner.user_id, reindex);
}

export function levelLabel(level: Level | null): string {
  return level ? LEVEL_LABEL[level] : "sin clasificar";
}
