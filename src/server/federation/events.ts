import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import { clampRetentionDays } from "../../domain/audit-export.ts";
import { recordAudit } from "../audit.ts";

/**
 * The record of the federation. Each row carries the hash of the one before, so a row changed or
 * taken out of the middle shows. It does not stop somebody who can write in the database from
 * making the whole chain again, or from cutting its end: for that, the other side will keep the
 * last hash it was told.
 *
 * Only ids, names of operations and short reasons: never what an answer said.
 */

export type FederationEvent = {
  correlationId?: string | null;
  sourceId?: string | null;
  targetId?: string | null;
  actor?: string;
  org?: string;
  operation: string;
  capability?: string;
  resource?: string;
  outcome: "ok" | "denied" | "error";
  reason?: string;
  approval?: string;
};

const START = Buffer.alloc(32);
const DAYS = 90;
const SWEEP_MS = 10 * 60 * 1000;
const PAGE = 1000;
let sweptAt = 0;

type Row = {
  seq: number;
  id: string;
  at: Date | string;
  correlation_id: string | null;
  source_id: string | null;
  target_id: string | null;
  actor: string;
  org: string;
  operation: string;
  capability: string;
  resource: string;
  outcome: string;
  reason: string;
  approval: string;
  previous: Uint8Array;
  hash: Uint8Array;
};

const clip = (value: string | undefined, max: number) =>
  // Postgres keeps neither a NUL nor half a character in a text.
  (value ?? "")
    .replaceAll("\0", " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .replace(/\p{Surrogate}/gu, "\ufffd");

function hashOf(row: Omit<Row, "seq" | "hash">): Buffer {
  return createHash("sha256")
    .update(row.previous)
    .update(
      JSON.stringify([
        row.id,
        new Date(row.at).toISOString(),
        row.correlation_id,
        row.source_id,
        row.target_id,
        row.actor,
        row.org,
        row.operation,
        row.capability,
        row.resource,
        row.outcome,
        row.reason,
        row.approval,
      ]),
    )
    .digest();
}

export async function recordFederationEvent(sql: Sql, event: FederationEvent): Promise<void> {
  const text = {
    actor: clip(event.actor, 200),
    org: clip(event.org, 80),
    operation: clip(event.operation, 80),
    capability: clip(event.capability, 80),
    resource: clip(event.resource, 200),
    outcome: event.outcome,
    reason: clip(event.reason, 200),
    approval: clip(event.approval, 200),
  };
  await sql.transaction(async (tx) => {
    // One at a time, or two rows would follow the same one.
    await tx`select pg_advisory_xact_lock(hashtext('grafito:federation-event'))`;
    const [last] = await tx<{ hash: Uint8Array }>`
      select hash from federation_event order by seq desc limit 1
    `;
    const row = {
      id: crypto.randomUUID() as string,
      at: new Date().toISOString(),
      correlation_id: event.correlationId ?? null,
      source_id: event.sourceId ?? null,
      target_id: event.targetId ?? null,
      ...text,
      previous: last ? Buffer.from(last.hash) : START,
    };
    await tx`
      insert into federation_event (id, at, correlation_id, source_id, target_id, actor, org,
        operation, capability, resource, outcome, reason, approval, previous, hash)
      values (${row.id}, ${row.at}, ${row.correlation_id}, ${row.source_id}, ${row.target_id},
        ${row.actor}, ${row.org}, ${row.operation}, ${row.capability}, ${row.resource},
        ${row.outcome}, ${row.reason}, ${row.approval}, ${row.previous}, ${hashOf(row)})
    `;
  });
  // The ordinary record of the installation shows it too.
  await recordAudit(sql, {
    actorName: text.actor,
    action: text.operation,
    outcome: text.outcome,
    area: "Federación",
    target: text.resource,
    detail: text.reason,
  });
  if (Date.now() - sweptAt < SWEEP_MS) return;
  sweptAt = Date.now();
  await sweepFederationEvents(sql);
}

/**
 * Deletes what is older than its retention: always the oldest rows without a gap, and never the
 * last one, which the next row follows.
 */
export async function sweepFederationEvents(sql: Sql): Promise<void> {
  const [setting] = await sql<{ value: string }>`
    select value from app_setting where key = 'federation_event_days' limit 1
  `;
  const days = clampRetentionDays(Number(setting?.value)) ?? DAYS;
  await sql`
    delete from federation_event where seq < coalesce(
      (select min(seq) from federation_event where at >= now() - ${`${days} days`}::interval),
      (select max(seq) from federation_event)
    )
  `;
}

export type ShownEvent = {
  id: string;
  at: number;
  actor: string;
  operation: string;
  outcome: string;
  reason: string;
};

/** The latest, for the screens. */
export async function listFederationEvents(sql: Sql, limit = 50): Promise<ShownEvent[]> {
  const rows = await sql<ShownEvent & { at: Date | string }>`
    select id, at, actor, operation, outcome, reason from federation_event
    order by seq desc limit ${limit}
  `;
  return rows.map((row) => ({ ...row, at: +new Date(row.at) }));
}

/** Follows the chain from the oldest row left: the first one that does not fit, or none. */
export async function checkFederationEvents(
  sql: Sql,
): Promise<{ checked: number; brokenAt: number | null }> {
  let after = 0;
  let checked = 0;
  let previous: Uint8Array | null = null;
  for (;;) {
    const rows: Row[] = await sql<Row>`
      select * from federation_event where seq > ${after} order by seq limit ${PAGE}
    `;
    for (const row of rows) {
      const follows = !previous || Buffer.compare(previous, row.previous) === 0;
      if (!follows || Buffer.compare(hashOf(row), row.hash) !== 0)
        return { checked, brokenAt: Number(row.seq) };
      previous = row.hash;
      after = Number(row.seq);
      checked += 1;
    }
    if (rows.length < PAGE) return { checked, brokenAt: null };
  }
}
