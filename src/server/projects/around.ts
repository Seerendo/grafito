import type { Around, AroundKind, AroundNode } from "@/domain/projects/around";
import type { Sql } from "@/lib/db";
import { viewItems } from "../chat-items.ts";
import { grafeno, markGrafenoDown } from "../graph/grafeno.ts";
import { graphOnline } from "../graph/read.ts";
import { keyOf, readAround, workNamespace, type ReadNode } from "../graph/work-model.ts";
import { workGraphStatus } from "../graph/work-sync.ts";
import { missing, ProjectError, type Actor } from "./access.ts";
import { packagesById } from "./packages.ts";
import { blockedAmong } from "./query.ts";

/**
 * What is around somebody or something of the projects. Grafeno says what is next to what, one step
 * at a time; who asks, what they may see and what it is called is always of PostgreSQL, and a step
 * is only taken from what they see. So nothing is reached through something hidden.
 */

/** Packages from which the second step is taken, and how many of all kinds are given. */
const PACKAGES = 120;
const MOST = 400;

type Visible = Map<string, AroundNode>;
const listOf = (nodes: readonly ReadNode[], kind: string) =>
  nodes.filter((node) => node.kind === kind).map((node) => node.id);
const lines = (ids: readonly string[]) => ids.join("\n");

/** Those that who asks reaches, by themselves; the people and the teams come with what names them. */
async function visible(sql: Sql, actor: Actor, nodes: readonly ReadNode[]): Promise<Visible> {
  const shown: Visible = new Map();
  const put = (node: Omit<AroundNode, "key">) =>
    shown.set(`${node.kind}:${node.id}`, { key: `${node.kind}:${node.id}`, ...node });
  const documents = listOf(nodes, "document").flatMap((id) => {
    const [ownerId, kind, ...rest] = id.split("/");
    return kind === "document" || kind === "portfolio"
      ? [{ id, item: { ownerId: ownerId!, kind, id: rest.join("/") } as const }]
      : [];
  });
  const packages = listOf(nodes, "package");
  const [found, blocked, projects, versions, views] = await Promise.all([
    packagesById(sql, actor.id, packages),
    blockedAmong(sql, actor, packages),
    sql<{ id: string; name: string; code: string }>`
      select p.id, p.name, c.code from project p
      join project_access(${actor.id}) a on a.project_id = p.id
      join project_code c on c.project_id = p.id and c.current
      where p.archived_at is null and not p.template
        and p.id = any(string_to_array(${lines(listOf(nodes, "project"))}, E'\\n'))
    `,
    sql<{ id: string; kind: "version" | "repository"; name: string; project_id: string }>`
      with own as (
        select id, 'version' as kind, name, project_id from project_version
          where id = any(string_to_array(${lines(listOf(nodes, "version"))}, E'\\n'))
        union all
        select id, 'repository', repo, project_id from work_repo
          where id = any(string_to_array(${lines(listOf(nodes, "repository"))}, E'\\n')))
      select o.* from own o join project_access(${actor.id}) a on a.project_id = o.project_id
    `,
    viewItems(
      sql,
      actor.id,
      documents.map((one) => one.item),
    ),
  ]);
  for (const one of found.values())
    put({
      kind: "package",
      id: one.id,
      name: one.title,
      ref: one.ref,
      projectId: one.projectId,
      state: { name: one.status.name, color: one.status.color },
      milestone: one.type.planning === "milestone",
      closed: one.closed,
      blocked: blocked.has(one.id),
      assigned: one.assigneeId !== null,
    });
  for (const one of projects) put({ kind: "project", id: one.id, name: one.name, ref: one.code });
  for (const one of versions)
    put({ kind: one.kind, id: one.id, name: one.name, projectId: one.project_id });
  views.forEach((view, index) => {
    if (view) put({ kind: "document", id: documents[index]!.id, name: view.title });
  });
  return shown;
}

/** The teams whose people they may know: their own, and all for who sets them up. */
async function knownTeams(sql: Sql, actor: Actor, ids: readonly string[]): Promise<Set<string>> {
  if (actor.passes || actor.configures) return new Set(ids);
  const rows = await sql<{ team_id: string }>`
    with recursive mine(id) as (select org_id from app_org_member where user_id = ${actor.id}
      union select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null)
    select t.team_id from work_team_member t join work_team g on g.id = t.team_id
      join mine on mine.id = g.org_id
    where t.user_id = ${actor.id} and t.team_id = any(string_to_array(${lines(ids)}, E'\\n'))
  `;
  return new Set(rows.map((row) => row.team_id));
}

async function named(sql: Sql, nodes: readonly ReadNode[]): Promise<Map<string, string>> {
  const rows = await sql<{ key: string; name: string }>`
    select 'person:' || id as key, name from "user"
      where id = any(string_to_array(${lines(listOf(nodes, "person"))}, E'\\n'))
    union all select 'team:' || id, name from work_team
      where id = any(string_to_array(${lines(listOf(nodes, "team"))}, E'\\n'))
    union all select 'org:' || id, name from app_org
      where id = any(string_to_array(${lines(listOf(nodes, "org"))}, E'\\n'))
  `;
  return new Map(rows.map((row) => [row.key, row.name]));
}

/** Whoever is told by what names them. */
const TOLD = new Set(["person", "team", "org"]);

export type ReadAroundWork = Around & {
  center: string;
  /** There is more than what fits. */
  more: boolean;
  /** Something changed and is still on its way to the graph. */
  waiting: boolean;
};

export async function aroundWork(
  sql: Sql,
  actor: Actor,
  center: { kind: AroundKind; id: string },
  ask: { closed: boolean },
): Promise<ReadAroundWork> {
  if (!(await graphOnline(sql)))
    throw new ProjectError("El grafo no está disponible ahora mismo.", "conflict");
  const status = await workGraphStatus(sql);
  if (!status.copied)
    throw new ProjectError("El grafo se está preparando: prueba en un momento.", "conflict");
  const space = grafeno()!.namespace(workNamespace());
  const step = async (from: readonly ReadNode[]) => {
    try {
      return await readAround(space, from);
    } catch (error) {
      // Nothing was ever copied: there is no space.
      if (error instanceof Error && "status" in error)
        return { nodes: new Map<string, ReadNode>(), edges: [] };
      markGrafenoDown();
      throw new ProjectError("El grafo no está disponible ahora mismo.", "conflict");
    }
  };
  const middle = keyOf(center);
  const shown: Visible = new Map();
  const all = new Map<string, ReadNode>([[middle, center]]);
  const edges = new Map<string, { from: string; to: string; label: string }>();
  let more = false;
  const take = async (from: readonly ReadNode[]) => {
    const found = await step(from);
    const fresh = [...found.nodes.values()].filter((node) => !all.has(keyOf(node)));
    for (const node of fresh) all.set(keyOf(node), node);
    const seen = await visible(sql, actor, shown.size ? fresh : [...all.values()]);
    for (const [key, node] of seen)
      if (ask.closed || !node.closed || key === middle) shown.set(key, node);
    for (const edge of found.edges)
      edges.set(`${edge.from} ${edge.label} ${edge.to}`, {
        from: edge.from,
        to: edge.to,
        label: edge.label,
      });
  };
  await take([center]);
  if ((center.kind === "package" || center.kind === "project") && !shown.has(middle))
    throw missing();
  const near = [...shown.values()].filter((one) => one.kind === "package" && one.key !== middle);
  more ||= near.length > PACKAGES;
  const kept = new Set(near.slice(0, PACKAGES).map((one) => one.key));
  for (const one of near) if (!kept.has(one.key)) shown.delete(one.key);
  if (kept.size) await take(near.slice(0, PACKAGES));

  // People, teams and organizations are there when something that is seen names them.
  const teams = await knownTeams(
    sql,
    actor,
    [...all.values()].filter((node) => node.kind === "team").map((node) => node.id),
  );
  const told = new Set<string>();
  const good = [...edges.values()].filter(({ from, to }) => {
    const [a, b] = [all.get(from)!, all.get(to)!];
    if (a.kind === "team") {
      if (!teams.has(a.id)) return false;
      told.add(from);
      if (TOLD.has(b.kind)) told.add(to);
      return TOLD.has(b.kind);
    }
    if (!shown.has(from)) return false;
    if (TOLD.has(b.kind)) return Boolean(told.add(to));
    return shown.has(to);
  });
  const who = [...told].map((key) => all.get(key)!);
  if (center.kind === "person" && center.id === actor.id) who.push(center);
  const names = await named(sql, who);
  for (const node of who) {
    const key = keyOf(node);
    const name = names.get(key);
    if (name) shown.set(key, { key, kind: node.kind, id: node.id, name } as AroundNode);
  }
  // Whoever has nothing to do with what is seen: the same answer as if they were not there.
  if (!shown.has(middle)) throw new ProjectError("Eso no existe o no puedes verlo.", "missing");

  // Only what hangs from the middle, by steps that are seen.
  const next = new Map<string, string[]>();
  for (const { from, to } of good)
    if (shown.has(from) && shown.has(to)) {
      next.set(from, [...(next.get(from) ?? []), to]);
      next.set(to, [...(next.get(to) ?? []), from]);
    }
  const reached = new Set([middle]);
  for (const key of reached)
    for (const other of next.get(key) ?? []) {
      if (reached.has(other)) continue;
      if (reached.size >= MOST) more = true;
      else reached.add(other);
    }
  return {
    center: middle,
    nodes: [...shown.values()].filter((node) => reached.has(node.key)),
    edges: good.filter(({ from, to }) => reached.has(from) && reached.has(to)),
    more,
    waiting: status.waiting > 0,
  };
}

/** The projects of what was read, to note those that an administrator only passes. */
export const projectsIn = ({ nodes }: Around): string[] => [
  ...new Set(
    nodes.flatMap((node) =>
      node.kind === "project" ? [node.id] : node.projectId ? [node.projectId] : [],
    ),
  ),
];
