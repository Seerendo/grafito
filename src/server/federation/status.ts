import type { Sql } from "@/lib/db";
import { clampRetentionDays } from "../../domain/audit-export.ts";
import {
  type Alert,
  type AlertKind,
  alertsOf,
  PATIENCE_SECONDS,
} from "../../domain/federation/alerts.ts";
import { type Report, reportSchema } from "../../domain/federation/report.ts";
import type { TrustState } from "../../domain/federation/trust.ts";
import { systemAdminIds } from "../profile.ts";
import { notice } from "../notices.ts";
import { offlineSeconds } from "./config.ts";

/**
 * What the Hub keeps of what its nodes report: the last report, one row per node; summaries by
 * hour and by day; and the alerts. It asks no node anything.
 */

const DAYS = 90;
const DAILY_DAYS = 730;
/** The same node and the same cause ring the bell once in this time. */
const AGAIN = "1 hour";

const share = (space: { total: number; used: number } | null | undefined) =>
  space ? (space.used / space.total) * 100 : null;

/** Inside the transaction of the heartbeat that brought it, which holds the row of the node. */
export async function saveReport(
  sql: Sql,
  nodeId: string,
  report: Report,
  now: Date = new Date(),
): Promise<void> {
  await sql`
    insert into federation_status (node_id, reported_at, report)
    values (${nodeId}, ${now.toISOString()}, ${JSON.stringify(report)}::jsonb)
    on conflict (node_id) do update set reported_at = excluded.reported_at, report = excluded.report
  `;
  const cpu = report.monitoring?.cpu ?? null;
  const memory = share(report.monitoring?.memory);
  const files = report.storage?.files?.used ?? null;
  const database = report.storage?.database ?? null;
  await sql`
    insert into federation_metric as kept (node_id, period, at, reports, cpu_sum, cpu_count, cpu_max,
      memory_sum, memory_count, memory_max, files_used, database_bytes)
    select ${nodeId}::uuid, period,
      date_trunc(period, ${now.toISOString()}::timestamptz at time zone 'UTC') at time zone 'UTC',
      1, ${cpu ?? 0}::real, ${cpu === null ? 0 : 1}::int, ${cpu}::real,
      ${memory ?? 0}::real, ${memory === null ? 0 : 1}::int, ${memory}::real,
      ${files}::bigint, ${database}::bigint
    from (values ('hour'), ('day')) as periods (period)
    on conflict (node_id, period, at) do update set
      reports = kept.reports + 1,
      cpu_sum = kept.cpu_sum + excluded.cpu_sum,
      cpu_count = kept.cpu_count + excluded.cpu_count,
      cpu_max = greatest(kept.cpu_max, excluded.cpu_max),
      memory_sum = kept.memory_sum + excluded.memory_sum,
      memory_count = kept.memory_count + excluded.memory_count,
      memory_max = greatest(kept.memory_max, excluded.memory_max),
      files_used = coalesce(excluded.files_used, kept.files_used),
      database_bytes = coalesce(excluded.database_bytes, kept.database_bytes)
  `;
}

// Reading ---------------------------------------------------------------------------------------

export async function listReports(sql: Sql): Promise<Map<string, { at: number; report: Report }>> {
  const rows = await sql<{ node_id: string; reported_at: Date; report: unknown }>`
    select node_id, reported_at, report from federation_status
  `;
  return new Map(
    rows.map((row) => [
      row.node_id,
      { at: +new Date(row.reported_at), report: reportSchema.parse(row.report) },
    ]),
  );
}

export type Metric = {
  at: number;
  reports: number;
  cpu: number | null;
  cpuMax: number | null;
  memory: number | null;
  memoryMax: number | null;
  files: number | null;
  database: number | null;
};

/** The last day by hours, or the last month by days, the newest first. */
export async function listMetrics(
  sql: Sql,
  nodeId: string,
  period: "hour" | "day",
): Promise<Metric[]> {
  const rows = await sql<{
    at: Date;
    reports: number;
    cpu: number | null;
    cpu_max: number | null;
    memory: number | null;
    memory_max: number | null;
    files_used: number | string | null;
    database_bytes: number | string | null;
  }>`
    select at, reports, cpu_sum / nullif(cpu_count, 0) as cpu, cpu_max,
      memory_sum / nullif(memory_count, 0) as memory, memory_max, files_used, database_bytes
    from federation_metric
    where node_id = ${nodeId} and period = ${period}
      and at > now() - ${period === "hour" ? "24 hours" : "30 days"}::interval
    order by at desc
  `;
  const number = (value: number | string | null) => (value === null ? null : Number(value));
  return rows.map((row) => ({
    at: +new Date(row.at),
    reports: Number(row.reports),
    cpu: number(row.cpu),
    cpuMax: number(row.cpu_max),
    memory: number(row.memory),
    memoryMax: number(row.memory_max),
    files: number(row.files_used),
    database: number(row.database_bytes),
  }));
}

export type HubAlert = {
  id: string;
  nodeId: string;
  node: string;
  kind: AlertKind;
  detail: string;
  openedAt: number;
  closedAt: number | null;
};

/** Those open, and the last ones that ended. */
export async function listAlerts(sql: Sql): Promise<HubAlert[]> {
  const rows = await sql<{
    id: string;
    node_id: string;
    name: string;
    kind: AlertKind;
    detail: string;
    opened_at: Date;
    closed_at: Date | null;
  }>`
    select a.id, a.node_id, n.name, a.kind, a.detail, a.opened_at, a.closed_at
    from federation_alert a join federation_node n on n.id = a.node_id
    order by a.closed_at desc nulls first, a.opened_at desc limit 200
  `;
  return rows.map((row) => ({
    id: row.id,
    nodeId: row.node_id,
    node: row.name,
    kind: row.kind,
    detail: row.detail,
    openedAt: +new Date(row.opened_at),
    closedAt: row.closed_at ? +new Date(row.closed_at) : null,
  }));
}

/** What the federation takes in the database of the Hub, indexes included. */
export async function centralBytes(sql: Sql): Promise<number> {
  const [row] = await sql<{ bytes: number | string }>`
    select coalesce(sum(pg_total_relation_size(c.oid)), 0) as bytes from pg_class c
    where c.relkind = 'r' and c.relname like 'federation\\_%'
      and c.relnamespace = current_schema()::regnamespace
  `;
  return Number(row?.bytes ?? 0);
}

// Watching --------------------------------------------------------------------------------------

/**
 * Opens the alerts whose cause is there, ends the others, and rings the bell of the administrators
 * once for each. `upSince`: when this process began to listen. While the Hub was stopped nobody
 * could reach it, so a node is only offline once it had its time to call again.
 */
export async function watchNodes(
  sql: Sql,
  options: { upSince: number; now?: number },
): Promise<void> {
  const now = options.now ?? Date.now();
  const at = new Date(now).toISOString();
  const tell = await sql.transaction(async (tx) => {
    // One replica at a time; the others leave it for their next turn.
    const [lock] = await tx<{ mine: boolean }>`
      select pg_try_advisory_xact_lock(hashtext('grafito:federation-watch')) as mine
    `;
    if (!lock?.mine) return [];
    const nodes = await tx<{
      id: string;
      name: string;
      trust: TrustState;
      trust_reason: string;
      seen_at: Date | null;
      report: unknown;
    }>`
      select n.id, n.name, n.trust, n.trust_reason, n.seen_at, s.report
      from federation_node n left join federation_status s on s.node_id = n.id
    `;
    const open = await tx<{
      id: string;
      node_id: string;
      kind: AlertKind;
      detail: string;
      opened_at: Date;
      told_at: Date | null;
    }>`select * from federation_alert where closed_at is null`;
    const ring: string[] = [];
    for (const node of nodes) {
      const mine = open.filter((item) => item.node_id === node.id);
      const wanted = alertsOf(
        {
          trust: node.trust,
          reason: node.trust_reason,
          seenAt: node.seen_at ? +new Date(node.seen_at) : null,
          report: node.report ? reportSchema.parse(node.report) : null,
        },
        now,
        offlineSeconds(),
      );
      const early = now - options.upSince <= offlineSeconds() * 1000;
      const waiting = early && wanted.some((item) => item.kind === "offline");
      // Too soon to say anything new about it: what was open stays.
      if (waiting) continue;
      await closeOthers(tx, mine, wanted, at);
      for (const alert of wanted) {
        const known = mine.find((item) => item.kind === alert.kind);
        if (known && known.detail !== alert.detail)
          await tx`update federation_alert set detail = ${alert.detail} where id = ${known.id}`;
        if (!known)
          await tx`
            insert into federation_alert (id, node_id, kind, detail, opened_at)
            values (${crypto.randomUUID()}, ${node.id}, ${alert.kind}, ${alert.detail}, ${at})
          `;
        if (known?.told_at) continue;
        const since = known ? +new Date(known.opened_at) : now;
        if (now - since < PATIENCE_SECONDS[alert.kind] * 1000) continue;
        const [lately] = await tx`
          select 1 as one from federation_alert where node_id = ${node.id} and kind = ${alert.kind}
            and told_at > ${at}::timestamptz - ${AGAIN}::interval limit 1
        `;
        await tx`
          update federation_alert set told_at = ${at}
          where node_id = ${node.id} and kind = ${alert.kind} and closed_at is null
        `;
        if (!lately && !ring.includes(node.name)) ring.push(node.name);
      }
    }
    return ring;
  });
  if (!tell.length) return;
  const people = [...(await systemAdminIds(sql))];
  for (const title of tell)
    await notice(sql, {
      kind: "federation",
      actorId: "",
      actor: "",
      title,
      people,
      target: { view: { kind: "admin" } },
    });
}

async function closeOthers(
  sql: Sql,
  open: readonly { id: string; kind: AlertKind }[],
  wanted: readonly Alert[],
  at: string,
): Promise<void> {
  for (const item of open)
    if (!wanted.some((alert) => alert.kind === item.kind))
      await sql`update federation_alert set closed_at = ${at} where id = ${item.id}`;
}

// Retention -------------------------------------------------------------------------------------

/** How many days the record, the hours and the alerts are kept, on either side. */
export async function keptDays(sql: Sql): Promise<number> {
  const [setting] = await sql<{ value: string }>`
    select value from app_setting where key = 'federation_event_days' limit 1
  `;
  return clampRetentionDays(Number(setting?.value)) ?? DAYS;
}

export async function setKeptDays(sql: Sql, days: number): Promise<boolean> {
  const value = clampRetentionDays(days);
  if (value === null) return false;
  await sql`
    insert into app_setting (key, value) values ('federation_event_days', ${String(value)})
    on conflict (key) do update set value = excluded.value
  `;
  return true;
}

/** The days are kept two years, and what a node that is gone said last is not kept at all. */
export async function sweepStatus(sql: Sql): Promise<void> {
  const kept = `${await keptDays(sql)} days`;
  await sql`delete from federation_metric where period = 'hour' and at < now() - ${kept}::interval`;
  await sql`
    delete from federation_metric where period = 'day' and at < now() - ${`${DAILY_DAYS} days`}::interval
  `;
  await sql`delete from federation_alert where closed_at < now() - ${kept}::interval`;
  await sql`
    delete from federation_status where node_id in
      (select id from federation_node where trust in ('revoked', 'disconnected'))
  `;
}
