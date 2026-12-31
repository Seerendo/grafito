import type { BatchOp } from "@grafenodb/client";
import type { Sql } from "@/lib/db";
import { extensionChosen, moduleOn } from "@/server/switches";
import { withJob } from "@/server/jobs";
import { nextMark, SETTLE_MS, type IndexMark } from "@/server/index/mark";
import { parseLinks } from "@/server/vault-index";
import {
  grafeno,
  grafenoReachable,
  grafenoProblem,
  grafenoVersion,
  markGrafenoDown,
  namespacePrefix,
  ownerNamespace,
  sdkVersion,
} from "./grafeno";
import { chunkOps, docOps, portfolioOps, removeOps } from "./model";
import { onGraphNudge } from "./nudge";
import { analysisPass, clearAnalyses } from "./analysis";
import { clinicGraphPass, clinicNamespace, lostClinicGraph } from "./clinic-sync";
import { workNamespace } from "./work-model";
import { lostWorkGraph, resetWorkGraph, workGraphPass } from "./work-sync";

/**
 * Copies vaults from Postgres into Grafeno. Postgres stays the source of truth; Grafeno holds
 * the links between notes, files and portfolios so the graph and mentions are read without
 * scanning every document. Each owner's vault_state revision says what changed: a pass writes
 * the rows with a newer rev and records the revision in graph_sync. One replica syncs at a time.
 *
 * A revision is reserved before its rows are written, so a pass can go by one that is not there
 * yet: a minute after a change (index/mark.ts) a pass looks again at everything since the last
 * time it did.
 */

const TICK_MS = 2_000;
/** After a write, wait for it to commit before reading. */
const NUDGE_MS = 800;
const LOCK = "graph-sync";
const LOCK_MS = 120_000;
const OWNERS_PER_PASS = 25;
const PAGE = 1_000;
/**
 * Each pass re-reads this many revisions back, for the writes that end soon after it; rewriting
 * is harmless.
 */
const OVERLAP = 20;
/** Revisions that may still be being written when a vault is copied whole. */
const IN_FLIGHT = 200;
const HEAL_MS = 5 * 60_000;

type DocRow = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  content: string | null;
  links_json: string | null;
  deleted: unknown;
};

type PortfolioRow = { id: string; links_json: string | null; deleted: unknown };

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

/** The Grafo plugin, on unless an administrator paused it. */
export const graphPluginOn = (sql: Sql): Promise<boolean> => extensionChosen(sql, "grafo");

/** Delete a node whether or not it reached Grafeno: a lone delete of a missing node fails. */
function gone(kind: "doc" | "portfolio", id: string): BatchOp[] {
  const [remove] = removeOps(kind, id) as [{ op: "delete_node"; id: string }];
  return [{ op: "upsert_node", node: { id: remove.id, labels: ["Gone"], props: {} } }, remove];
}

async function writeOps(namespace: string, groups: BatchOp[][]): Promise<void> {
  const engine = grafeno();
  if (!engine || groups.length === 0) return;
  const ns = engine.namespace(namespace);
  for (const batch of chunkOps(groups)) await ns.batch(batch);
}

/** Where the copy of one owner's vault is: the last revision read, and what to look at again. */
type SyncRow = {
  rev: unknown;
  mark_rev: unknown;
  settle_rev: unknown;
  settle_at: unknown;
};

function markOf(row: SyncRow): IndexMark {
  const rev = Number(row.rev);
  return {
    rev: row.mark_rev === null ? Math.max(0, rev - IN_FLIGHT) : Number(row.mark_rev),
    settleRev: row.settle_rev === null ? null : Number(row.settle_rev),
    settleAt: Number(row.settle_at),
    readRev: rev,
  };
}

/** Write one owner's changes; without a mark, copies the whole vault. */
export async function syncOwner(
  sql: Sql,
  ownerId: string,
  mark: IndexMark | null,
  revision: number,
): Promise<void> {
  const engine = grafeno();
  if (!engine) return;
  const namespace = ownerNamespace(ownerId);
  const whole = mark === null;
  const askedAt = Date.now();
  if (whole) {
    // Start clean: the engine may hold an older copy of this vault.
    await engine.dropNamespace(namespace).catch(() => undefined);
  }
  const settling = mark !== null && mark.settleRev !== null && askedAt - mark.settleAt >= SETTLE_MS;
  const from = !mark ? -1 : settling ? mark.rev : Math.max(-1, mark.readRev - OVERLAP);

  const portfolios = await sql<PortfolioRow>`
    select id, links_json, deleted from vault_portfolio where user_id = ${ownerId} and rev > ${from}
  `;
  await writeOps(
    namespace,
    portfolios.flatMap((row) =>
      flag(row.deleted)
        ? whole
          ? []
          : [gone("portfolio", row.id)]
        : [portfolioOps({ id: row.id, links: parseLinks(row.links_json) })],
    ),
  );

  // Pages by id, so a large vault is never read into memory at once.
  let after = "";
  for (;;) {
    const docs = await sql<DocRow>`
      select id, title, kind, case when kind = 'markdown' then content else null end as content,
        links_json, deleted
      from vault_doc
      where user_id = ${ownerId} and rev > ${from} and id > ${after}
      order by id limit ${PAGE}
    `;
    if (docs.length === 0) break;
    await writeOps(
      namespace,
      docs.flatMap((row) =>
        flag(row.deleted)
          ? whole
            ? []
            : [gone("doc", row.id)]
          : [
              docOps({
                id: row.id,
                title: row.title,
                kind: row.kind,
                content: row.content,
                links: parseLinks(row.links_json),
              }),
            ],
      ),
    );
    after = docs[docs.length - 1]!.id;
    if (docs.length < PAGE) break;
  }

  const now = Date.now();
  const start = Math.max(0, revision - IN_FLIGHT);
  const next = nextMark(
    mark ?? { rev: start, settleRev: null, settleAt: 0, readRev: 0 },
    revision,
    askedAt,
  );
  await sql`
    insert into graph_sync (owner_id, rev, synced_at, last_error, mark_rev, settle_rev, settle_at)
    values (${ownerId}, ${revision}, ${now}, '', ${next.rev}, ${next.settleRev}, ${next.settleAt})
    on conflict (owner_id) do update set rev = excluded.rev, synced_at = excluded.synced_at,
      last_error = '', mark_rev = excluded.mark_rev, settle_rev = excluded.settle_rev,
      settle_at = excluded.settle_at
  `;
}

async function noteError(sql: Sql, ownerId: string, error: unknown): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  await sql`
    insert into graph_sync (owner_id, rev, synced_at, last_error) values (${ownerId}, -1, 0, ${message})
    on conflict (owner_id) do update set last_error = excluded.last_error
  `.catch(() => undefined);
}

let lastHeal = 0;

/**
 * Copy vaults again whose namespace the engine lost (a new or restored engine volume), and drop
 * namespaces of owners that no longer exist.
 */
async function heal(sql: Sql): Promise<void> {
  if (Date.now() - lastHeal < HEAL_MS) return;
  lastHeal = Date.now();
  const engine = grafeno();
  if (!engine) return;
  const held = new Set((await engine.namespaces()).map((item) => item.name));
  const rows = await sql<{ owner_id: string; alive: unknown }>`
    select g.owner_id, (s.user_id is not null) as alive
    from graph_sync g left join vault_state s on s.user_id = g.owner_id
  `;
  const known = new Set<string>();
  for (const row of rows) {
    const namespace = ownerNamespace(row.owner_id);
    if (!flag(row.alive)) {
      await engine.dropNamespace(namespace).catch(() => undefined);
      await sql`delete from graph_sync where owner_id = ${row.owner_id}`;
      continue;
    }
    known.add(namespace);
    if (!held.has(namespace)) await sql`delete from graph_sync where owner_id = ${row.owner_id}`;
  }
  const owners = await sql<{ user_id: string }>`select user_id from vault_state`;
  for (const owner of owners) known.add(ownerNamespace(owner.user_id));
  // The projects have theirs: if the engine lost it, it is copied again.
  known.add(workNamespace());
  if (!held.has(workNamespace())) await lostWorkGraph(sql);
  // The families of Salud too, while it is on: off, its space goes with those nobody has.
  if (await moduleOn(sql, "salud")) {
    known.add(clinicNamespace());
    if (!held.has(clinicNamespace())) await lostClinicGraph(sql);
  }
  const prefix = namespacePrefix();
  for (const name of held) {
    if (name.startsWith(prefix) && !known.has(name)) {
      await engine.dropNamespace(name).catch(() => undefined);
    }
  }
}

let running = false;
/** Whether the last pass found the extension on and Grafeno answering. */
let wasUp = true;

/** One pass: the vaults whose revision moved past what Grafeno holds. */
export async function graphPass(sql: Sql): Promise<void> {
  if (running) return;
  running = true;
  try {
    const up = Boolean(grafeno()) && (await graphPluginOn(sql)) && (await grafenoReachable());
    // Back after an outage or a pause: check at once which vaults Grafeno still holds (it may
    // have restarted empty), so the copy resumes without waiting for the next five-minute heal.
    if (up && !wasUp) lastHeal = 0;
    wasUp = up;
    if (!up) return;
    await withJob(sql, LOCK, LOCK_MS, async () => {
      await heal(sql);
      const owners = await sql<SyncRow & { user_id: string; revision: unknown }>`
        select s.user_id, s.revision, g.rev, g.mark_rev, g.settle_rev, g.settle_at
        from vault_state s left join graph_sync g on g.owner_id = s.user_id
        where g.owner_id is null or s.revision > g.rev
          or (g.settle_rev is not null and g.settle_at <= ${Date.now() - SETTLE_MS})
        order by g.owner_id is not null, s.user_id
        limit ${OWNERS_PER_PASS}
      `;
      for (const owner of owners) {
        const whole = owner.rev === null || owner.rev === undefined || Number(owner.rev) < 0;
        try {
          await syncOwner(sql, owner.user_id, whole ? null : markOf(owner), Number(owner.revision));
        } catch (error) {
          await noteError(sql, owner.user_id, error);
          // The engine stopped answering: wait for the next health check instead of failing
          // every owner in this pass.
          if (!(error instanceof Error && "status" in error)) {
            markGrafenoDown();
            break;
          }
        }
      }
      await workGraphPass(sql).catch((error: unknown) => {
        if (!(error instanceof Error && "status" in error)) markGrafenoDown();
      });
      if (await moduleOn(sql, "salud"))
        await clinicGraphPass(sql).catch((error: unknown) => {
          console.error("[clinic graph]", error instanceof Error ? error.message : "error");
          if (!(error instanceof Error && "status" in error)) markGrafenoDown();
        });
      // Communities and importance follow, at their own slower pace.
      await analysisPass(sql);
    });
  } finally {
    running = false;
  }
}

const globalRef = globalThis as typeof globalThis & {
  __grafitoGraphSync__?: ReturnType<typeof setInterval>;
};

let nudgeTimer: ReturnType<typeof setTimeout> | null = null;

async function passNow(): Promise<void> {
  const { getSql } = await import("@/lib/db");
  await graphPass(await getSql()).catch(() => undefined);
}

/** Start the loop once per process. */
export function startGraphSync(): void {
  if (globalRef.__grafitoGraphSync__ || !grafeno()) return;
  onGraphNudge(() => {
    if (nudgeTimer) return;
    nudgeTimer = setTimeout(() => {
      nudgeTimer = null;
      void passNow();
    }, NUDGE_MS);
  });
  globalRef.__grafitoGraphSync__ = setInterval(() => void passNow(), TICK_MS);
  void passNow();
}

/** Copy every vault again (Administración → Monitorización → Grafo). */
export async function requestGraphRebuild(sql: Sql): Promise<void> {
  await sql`delete from graph_sync`;
  await resetWorkGraph(sql);
  await clearAnalyses(sql);
  lastHeal = 0;
}

export type GraphSyncStatus = {
  configured: boolean;
  reachable: boolean;
  plugin: boolean;
  vaults: number;
  synced: number;
  pending: number;
  lastError: string;
  lastSyncedAt: number | null;
  version: string;
  /** Vaults with communities and importance computed. */
  analyzed: number;
  /** The SDK version in this build, and why the engine is not used if it answers but cannot be. */
  sdk: string;
  problem: string;
};

export async function readGraphStatus(sql: Sql): Promise<GraphSyncStatus> {
  const [counts] = await sql<{ vaults: unknown; synced: unknown; last: unknown }>`
    select count(*) as vaults,
      count(*) filter (where g.owner_id is not null and g.rev >= s.revision) as synced,
      max(g.synced_at) as last
    from vault_state s left join graph_sync g on g.owner_id = s.user_id
  `;
  const errors = await sql<{ last_error: string }>`
    select last_error from graph_sync where last_error <> '' order by synced_at desc limit 1
  `;
  const analyzed = await sql<{ n: unknown }>`
    select count(*) as n from graph_analysis where rev >= 0
  `;
  const vaults = Number(counts?.vaults ?? 0);
  const synced = Number(counts?.synced ?? 0);
  const last = Number(counts?.last ?? 0);
  return {
    configured: Boolean(grafeno()),
    reachable: await grafenoReachable(),
    plugin: await graphPluginOn(sql),
    vaults,
    synced,
    pending: Math.max(0, vaults - synced),
    lastError: errors[0]?.last_error ?? "",
    lastSyncedAt: last > 0 ? last : null,
    version: grafenoVersion(),
    analyzed: Number(analyzed[0]?.n ?? 0),
    sdk: sdkVersion(),
    problem: grafenoProblem(),
  };
}
