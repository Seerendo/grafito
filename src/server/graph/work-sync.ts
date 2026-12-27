import type { BatchOp } from "@grafenodb/client";
import type { Sql } from "@/lib/db";
import { extensionActive } from "@/server/extensions";
import { grafeno, grafenoSlow } from "./grafeno.ts";
import { chunkOps } from "./model.ts";
import {
  EDGE_COUNT,
  goneOps,
  workNamespace,
  workOps,
  type WorkEdge,
  type WorkFacts,
} from "./work-model.ts";

/**
 * Copies the projects from PostgreSQL into Grafeno. What changes is written down by the database
 * itself, in the same transaction (`work_graph_queue`); a pass reads it, writes those again as they
 * are now and only then takes them out of the queue. If anything fails in between it is done again,
 * and doing it twice leaves the same. The whole copy goes in slices and carries on where it was.
 */

const PAGE = 500;
/** Slices of the whole copy in one pass: the vaults wait for it. */
const SLICES = 8;
const QUEUE = 1_000;
/** With more than this waiting, copying everything again is less work. */
const TOO_MANY = 50_000;

type Raw = { id: string; open: boolean; edges: WorkEdge[] | null };
const listOf = (ids: readonly string[]) => ids.join("\n");
const PICKED = "string_to_array($1, E'\\n')";

/** One edge per target and label, the same whatever it was read from. */
const EDGES = `coalesce((select jsonb_agg(distinct jsonb_build_object('label', e.label, 'to', e.to, 'id', e.id))
  from edge e where e.own = x.id and e.id is not null), '[]')`;

const FACTS = {
  package: `with picked as (select w.* from work_package w join project p on p.id = w.project_id
      and not p.template where w.id = any(${PICKED})),
    alive as (select * from picked where deleted_at is null),
    edge(own, label, "to", id) as (
      select id, 'belongs_to', 'project', project_id from alive
      union all select id, 'inside', 'package', parent_id from alive
      union all select id, 'assigned_to', 'person', assignee_id from alive
      union all select id, 'responsible', 'person', responsible_id from alive
      union all select id, 'for_team', 'team', team_id from alive
      union all select id, 'targets', 'version', target_version_id from alive
      union all select a.id, case x.role when 'collaborator' then 'collaborates'
          when 'reviewer' then 'reviews' else 'approves' end, 'person', x.user_id
        from alive a join work_person x on x.package_id = a.id and x.role <> 'watcher'
      union all select a.id, r.kind, 'package', r.to_id from alive a join work_relation r on r.from_id = a.id
      union all select a.id, 'depends_on', 'package', d.from_id
        from alive a join work_dependency d on d.to_id = a.id
      union all select a.id, 'documented_by', 'document', d.owner_id || '/' || d.kind || '/' || d.doc_id
        from alive a join work_document d on d.package_id = a.id)
    select x.id, x.closed_at is null as open, ${EDGES} as edges from picked x`,
  project: `with picked as (select * from project where not template and id = any(${PICKED})),
    edge(own, label, "to", id) as (
      select id, 'part_of', 'project', parent_id from picked
      union all select id, 'of_organization', 'org', org_id from picked
      union all select id, 'led_by', 'person', lead_id from picked
      union all select m.project_id, 'has_member', case when m.user_id is not null then 'person'
          when m.team_id is not null then 'team' else 'org' end, coalesce(m.user_id, m.team_id, m.org_id)
        from picked a join project_member m on m.project_id = a.id
      union all select v.project_id, 'has_version', 'version', v.id
        from picked a join project_version v on v.project_id = a.id
      union all select r.project_id, 'uses_repository', 'repository', r.id
        from picked a join work_repo r on r.project_id = a.id
      union all select d.project_id, 'documented_by', 'document', d.owner_id || '/' || d.kind || '/' || d.doc_id
        from picked a join work_document d on d.project_id = a.id and d.package_id is null)
    select x.id, true as open, ${EDGES} as edges from picked x`,
  team: `with picked as (select * from work_team where archived_at is null and id = any(${PICKED})),
    edge(own, label, "to", id) as (
      select id, 'of_organization', 'org', org_id from picked
      union all select id, 'led_by', 'person', lead_id from picked
      union all select m.team_id, 'member', 'person', m.user_id
        from picked a join work_team_member m on m.team_id = a.id)
    select x.id, true as open, ${EDGES} as edges from picked x`,
} as const;

/** Those of these that exist, with what goes out of each. */
export async function workFacts(
  sql: Sql,
  kind: WorkFacts["kind"],
  ids: readonly string[],
): Promise<WorkFacts[]> {
  if (!ids.length) return [];
  const rows = await sql.query<Raw>(FACTS[kind], [listOf(ids)]);
  return rows.map(({ id, open, edges }) => ({ kind, id, open, edges: edges ?? [] }));
}

async function write(groups: BatchOp[][]): Promise<void> {
  const engine = grafeno();
  if (!engine || !groups.length) return;
  const space = engine.namespace(workNamespace());
  for (const batch of chunkOps(groups)) await space.batch(batch);
}

async function writeAgain(sql: Sql, kind: WorkFacts["kind"], ids: string[]): Promise<void> {
  const facts = await workFacts(sql, kind, ids);
  const there = new Set(facts.map((one) => one.id));
  await write([
    ...facts.map(workOps),
    ...ids.filter((id) => !there.has(id)).map((id) => goneOps(kind, id)),
  ]);
}

type State = { after: string | null; copied_at: number };

const packagesAfter = (sql: Sql, after: string) => sql<{ id: string }>`
  select id from work_package where id > ${after} order by id limit ${PAGE}
`;

/** All of them, by slices; the projects and the teams go with the first one. */
async function copySlices(sql: Sql, state: State | undefined): Promise<void> {
  let after = state?.after ?? "";
  if (!state) {
    await grafeno()!
      .dropNamespace(workNamespace())
      .catch(() => undefined);
    for (const kind of ["project", "team"] as const) {
      const all = await sql.query<{ id: string }>(
        `select id from ${kind === "project" ? "project" : "work_team"} order by id`,
      );
      for (let at = 0; at < all.length; at += PAGE)
        await write(
          (
            await workFacts(
              sql,
              kind,
              all.slice(at, at + PAGE).map((row) => row.id),
            )
          ).map(workOps),
        );
    }
    await sql`insert into work_graph_state (after) values ('') on conflict (one) do update set after = ''`;
  }
  for (let slice = 0; slice < SLICES; slice += 1) {
    const rows = await packagesAfter(sql, after);
    const ids = rows.map((row) => row.id);
    await write((await workFacts(sql, "package", ids)).map(workOps));
    const whole = rows.length < PAGE;
    after = ids.at(-1) ?? after;
    await sql`update work_graph_state set after = ${whole ? null : after},
      copied_at = ${Date.now()}::bigint, last_error = ''`;
    if (whole) return;
  }
}

/** What changed since; returns how many were written again. */
async function copyQueue(sql: Sql): Promise<number> {
  const rows = await sql<{ id: number; kind: WorkFacts["kind"]; what: string }>`
    select id, kind, what from work_graph_queue order by id limit ${QUEUE}
  `;
  if (!rows.length) return 0;
  for (const kind of ["project", "team", "package"] as const) {
    const ids = [...new Set(rows.filter((row) => row.kind === kind).map((row) => row.what))];
    if (ids.length) await writeAgain(sql, kind, ids);
  }
  // Those that were read, and no other: one that came meanwhile stays for the next pass.
  const done = rows.map((row) => String(row.id)).join(",");
  await sql`delete from work_graph_queue where id = any(string_to_array(${done}, ',')::bigint[])`;
  await sql`update work_graph_state set copied_at = ${Date.now()}::bigint, last_error = ''`;
  return rows.length;
}

/** Start again from nothing, the next time. What waits stays: a copy may be going on now. */
export async function resetWorkGraph(sql: Sql): Promise<void> {
  await sql`delete from work_graph_state`;
}

/** The engine has nothing of them: it is copied again, unless there is nothing to copy. */
export async function lostWorkGraph(sql: Sql): Promise<void> {
  await sql`
    delete from work_graph_state where exists (select 1 from project where not template)
      or exists (select 1 from work_team where archived_at is null)
  `;
}

/** One pass, with the engine answering and nobody else copying. */
export async function workGraphPass(sql: Sql): Promise<void> {
  const [state] = await sql<State>`select after, copied_at from work_graph_state`;
  if (!(await extensionActive(sql, "proyectos"))) {
    // What is off leaves nothing there.
    if (!state) return;
    await grafeno()
      ?.dropNamespace(workNamespace())
      .catch(() => undefined);
    return resetWorkGraph(sql);
  }
  try {
    if (!state || state.after !== null) await copySlices(sql, state);
    else for (let turn = 0; turn < SLICES; turn += 1) if ((await copyQueue(sql)) < QUEUE) break;
  } catch (error) {
    const said = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    await sql`update work_graph_state set last_error = ${said}`.catch(() => undefined);
    throw error;
  }
}

/** With the graph off nobody reads the queue: it does not grow for ever. */
export async function sweepWorkGraph(sql: Sql): Promise<void> {
  const [row] = await sql<{ n: number }>`
    select count(*)::int as n from (select 1 from work_graph_queue limit ${TOO_MANY + 1}) q
  `;
  if (Number(row!.n) > TOO_MANY) await resetWorkGraph(sql);
}

export type WorkGraphStatus = {
  copied: boolean;
  waiting: number;
  copiedAt: number | null;
  lastError: string;
};
export async function workGraphStatus(sql: Sql): Promise<WorkGraphStatus> {
  const [row] = await sql<State & { waiting: number; last_error: string }>`
    select s.after, s.copied_at, s.last_error,
      (select count(*)::int from work_graph_queue) as waiting from work_graph_state s
  `;
  return {
    copied: Boolean(row) && row!.after === null,
    waiting: Number(row?.waiting ?? 0),
    copiedAt: Number(row?.copied_at ?? 0) || null,
    lastError: row?.last_error ?? "",
  };
}

/**
 * Whether Grafeno holds what PostgreSQL says: how many edges of each kind there should be, worked
 * out again from the tables, and how many there are. Something may be changing meanwhile.
 */
export async function checkWorkGraph(
  sql: Sql,
): Promise<{ right: boolean; kinds: { label: string; should: number; is: number }[] }> {
  const should = new Map<string, number>();
  const add = (facts: WorkFacts[]) => {
    for (const { edges } of facts)
      for (const { label } of edges) should.set(label, (should.get(label) ?? 0) + 1);
  };
  for (const kind of ["project", "team"] as const)
    add(
      await workFacts(
        sql,
        kind,
        (
          await sql.query<{ id: string }>(
            `select id from ${kind === "project" ? "project" : "work_team"}`,
          )
        ).map((row) => row.id),
      ),
    );
  for (let after = ""; ;) {
    const ids = (await packagesAfter(sql, after)).map((row) => row.id);
    add(await workFacts(sql, "package", ids));
    if (ids.length < PAGE) break;
    after = ids.at(-1)!;
  }
  const { rows } = await grafenoSlow()!.namespace(workNamespace()).query(EDGE_COUNT);
  const is = new Map((rows as [string, number][]).map(([label, n]) => [label, Number(n)]));
  const kinds = [...new Set([...should.keys(), ...is.keys()])].sort().map((label) => ({
    label,
    should: should.get(label) ?? 0,
    is: is.get(label) ?? 0,
  }));
  return { right: kinds.every((one) => one.should === one.is), kinds };
}
