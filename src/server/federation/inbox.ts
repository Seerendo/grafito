import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import type { Capability } from "../../domain/federation/capabilities.ts";
import {
  alwaysApproved,
  type CommandName,
  type CommandResult,
  INPUT_BYTES,
  type NodeState,
  operation,
  OPERATION_VERSION,
  type OperationName,
  type QueryName,
} from "../../domain/federation/operations.ts";
import type { NodeAnswer, RemoteActor, Work } from "../../domain/federation/trust-messages.ts";
import { peopleWhoDelegate } from "./access.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { notice } from "../notices.ts";
import { wrongDay } from "./updates.ts";

/**
 * What a node does with what its Hub asks. Everything is decided here, from its own tables and at
 * the moment of doing it: whether the link is active, the operation exists, it is delegated, for
 * which organizations and with whose approval. How far it may go (the ceiling) is for whoever does
 * it (remote.ts), which this file receives: `Effects`.
 *
 * A command is written down before it is acknowledged and done once, however many times it arrives.
 */

export type Refusal = { code: string; message: string };
/** Thrown by the effects when they do not do something; whatever was written is undone. */
export class Refused extends Error {
  readonly code: string;
  constructor(code: string, message = "") {
    super(message || code);
    this.code = code;
  }
}

/** For the person who approves: what it is about and what would change, from the node's data. */
export type Described = {
  subject: string;
  changes: { what: string; before: string | null; after: string | null }[];
};

/** `orgIds`: the delegated organizations, or null for all. */
export type Effects = {
  query(sql: Sql, name: QueryName, input: unknown, orgIds: string[] | null): Promise<object>;
  /** Refuses with `Refused` what could not be done, without doing anything. */
  check(sql: Sql, name: CommandName, input: unknown, orgIds: string[] | null): Promise<void>;
  /** `actor`: "name @ Hub". */
  command(sql: Sql, name: CommandName, input: unknown, actor: string): Promise<CommandResult>;
  describe(sql: Sql, name: CommandName, input: unknown): Promise<Described>;
  /** Once it is saved. */
  after(): void;
};

/** The largest answer to a query that fits signed in a message. */
const RESULT_MOST = 180 * 1024;
/** Longer than this without an end, whoever was doing it is no longer there. */
const CUT = "15 minutes";
const KEPT_DAYS = 90;

type Row = {
  id: string;
  correlation_id: string;
  operation: string;
  input: unknown;
  actor_id: string;
  actor_name: string;
  second_factor: boolean;
  state: NodeState;
  code: string;
  message: string;
  result: CommandResult | null;
  decided_by: string;
  received_at: Date;
  expires_at: Date;
};

type Link = { hub_id: string; hub_name: string };

/** The Hub, only while both sides want it. */
async function activeLink(sql: Sql): Promise<Link | undefined> {
  const [link] = await sql<Link>`
    select hub_id, hub_name from federation_link where state = 'active' and not paused
  `;
  return link;
}

type Grant = { approval: boolean; org_ids: string[] | null };

async function grantOf(sql: Sql, capability: Capability): Promise<Grant> {
  const [grant] = await sql<Grant>`
    select approval, org_ids from federation_delegation
    where capability = ${capability} and (expires_at is null or expires_at > now())
  `;
  if (!grant) throw new Refused("capability_not_delegated");
  return grant;
}

/** Reads what arrived: only what is in the registry, with the shape it says. */
function understand(name: string, version: number, input: unknown) {
  const known = operation(name);
  if (!known || version !== OPERATION_VERSION) throw new Refused("unsupported_operation");
  if (JSON.stringify(input).length > INPUT_BYTES) throw new Refused("too_large");
  const parsed = known.input.safeParse(input);
  if (!parsed.success) throw new Refused("invalid_payload");
  return { ...known, input: parsed.data as unknown };
}

const nameAt = (person: Pick<RemoteActor, "name">, link: Link) =>
  `${person.name.slice(0, 80)} @ ${link.hub_name || "Hub"}`;

const refusal = (error: unknown): Refusal => {
  if (error instanceof Refused)
    return { code: error.code, message: error.message === error.code ? "" : error.message };
  // The name and no more: its text may carry what was asked.
  console.error("[federation]", error instanceof Error ? error.name : "error");
  return { code: "error", message: "" };
};

// Queries ---------------------------------------------------------------------------------------

/** Answers a query. Null while there is no active link: the Hub is not owed an answer. */
export async function answerQuery(
  sql: Sql,
  work: Work,
  effects: Effects,
): Promise<NodeAnswer | null> {
  const link = await activeLink(sql);
  if (!link) return null;
  let capability = "";
  const record = (outcome: "ok" | "denied" | "error", reason: string) =>
    recordFederationEvent(sql, {
      correlationId: work.correlationId,
      sourceId: link.hub_id,
      actor: nameAt(work.actor, link),
      operation: work.operation,
      capability,
      outcome,
      reason,
    });
  try {
    if (Date.parse(work.expiresAt) <= Date.now()) return null;
    const known = understand(work.operation, work.version, work.input);
    capability = known.capability;
    const grant = await grantOf(sql, known.capability);
    const result = known.output.parse(
      await effects.query(sql, known.name as QueryName, known.input, grant.org_ids),
    ) as Record<string, unknown>;
    if (JSON.stringify(result).length > RESULT_MOST) throw new Refused("too_large");
    await record("ok", `${(result.rows as unknown[] | undefined)?.length ?? 0} rows`);
    return { id: work.id, state: "succeeded", code: "", message: "", result };
  } catch (error) {
    const why = refusal(error);
    const state = error instanceof Refused ? "rejected" : "failed";
    await record(state === "rejected" ? "denied" : "error", why.code);
    return { id: work.id, state, ...why, result: null };
  }
}

// Commands --------------------------------------------------------------------------------------

/** One key order, so that the same content is always the same. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;

const hashOf = (work: Work) =>
  createHash("sha256")
    .update(JSON.stringify([work.operation, work.version, canonical(work.input)]))
    .digest();

/**
 * Writes a command down. Nothing is done yet (runWaiting). What cannot be is refused already here,
 * so that nobody is asked to approve it. Returns what has to be said besides the inbox.
 */
export async function receive(sql: Sql, work: Work, effects: Effects): Promise<NodeAnswer | null> {
  const link = await activeLink(sql);
  // Not taken nor refused: the Hub sends it again if the link comes back.
  if (!link) return null;
  let refused: Refusal | null = null;
  let state: NodeState = "acknowledged";
  let input: unknown = null;
  let capability = "";
  try {
    if (Date.parse(work.expiresAt) <= Date.now()) throw new Refused("expired");
    const known = understand(work.operation, work.version, work.input);
    if (known.kind !== "command") throw new Refused("unsupported_operation");
    capability = known.capability;
    input = known.input;
    const name = known.name as CommandName;
    const grant = await grantOf(sql, known.capability);
    await effects.check(sql, name, input, grant.org_ids);
    if (grant.approval || alwaysApproved(name)) state = "awaiting_approval";
  } catch (error) {
    // The base may be the one failing: without writing it down it is not acknowledged either.
    if (!(error instanceof Refused)) throw error;
    refused = refusal(error);
    state = refused.code === "expired" ? "expired" : "rejected";
  }
  const hash = hashOf(work);
  const [fresh] = await sql`
    insert into federation_inbox (id, correlation_id, hub_id, operation, version, input, input_hash,
      actor_id, actor_name, second_factor, state, code, message, expires_at, ended_at)
    values (${work.id}, ${work.correlationId}, ${link.hub_id}, ${work.operation}, ${work.version},
      ${refused ? null : JSON.stringify(input)}::jsonb, ${hash}, ${work.actor.id},
      ${work.actor.name}, ${work.actor.secondFactor}, ${state}, ${refused?.code ?? ""},
      ${refused?.message ?? ""}, ${work.expiresAt},
      ${refused ? new Date().toISOString() : null}::timestamptz)
    on conflict (id) do nothing returning id
  `;
  if (!fresh) {
    const [held] = await sql<{ input_hash: Uint8Array }>`
      select input_hash from federation_inbox where id = ${work.id}
    `;
    if (held && Buffer.compare(held.input_hash, hash) !== 0)
      return {
        id: work.id,
        state: "rejected",
        code: "idempotency_conflict",
        message: "",
        result: null,
      };
    // Sent again because the Hub did not hear of it: it is told again.
    await sql`update federation_inbox set told = '' where id = ${work.id}`;
    return null;
  }
  if (refused)
    await recordFederationEvent(sql, {
      correlationId: work.correlationId,
      sourceId: link.hub_id,
      actor: nameAt(work.actor, link),
      operation: work.operation,
      capability,
      resource: work.id,
      outcome: "denied",
      reason: refused.code,
    });
  if (state === "awaiting_approval")
    await notice(sql, {
      kind: "federation",
      actorId: "",
      actor: "",
      title: link.hub_name || "Hub",
      people: await peopleWhoDelegate(sql),
      target: { view: { kind: "admin" } },
    });
  return null;
}

/** Does what was acknowledged and waits for nobody, one after another. */
export async function runWaiting(sql: Sql, effects: Effects): Promise<number> {
  let done = 0;
  for (;;) {
    const link = await activeLink(sql);
    if (!link) return done;
    const [row] = await sql<Row>`
      select * from federation_inbox
      where state = 'acknowledged' and hub_id = ${link.hub_id} order by received_at limit 1
    `;
    if (!row) return done;
    await run(sql, row, link, effects);
    done += 1;
  }
}

/** All of it is checked again: between its arrival and now somebody may have decided otherwise. */
async function run(sql: Sql, row: Row, link: Link, effects: Effects): Promise<void> {
  const known = operation(row.operation);
  const name = row.operation as CommandName;
  const actor = nameAt({ name: row.actor_name }, link);
  /** Takes it, if nobody did nor cancelled it. */
  const claim = async (on: Sql) => {
    const taken = await on`
      update federation_inbox set state = 'running', started_at = now()
      where id = ${row.id} and state = 'acknowledged' returning id
    `;
    return taken.length > 0;
  };
  const finish = (on: Sql, state: NodeState, why: Refusal, result: CommandResult | null = null) =>
    on`
      update federation_inbox set state = ${state}, code = ${why.code}, message = ${why.message},
        result = ${result && JSON.stringify(result)}::jsonb, input = null, ended_at = now()
      where id = ${row.id} and state in ('acknowledged', 'running', 'unknown')
    `;
  const none = { code: "", message: "" };
  let started = false;
  let outcome: NodeState = "succeeded";
  let why: Refusal = none;
  try {
    if (!known || known.kind !== "command") throw new Refused("unsupported_operation");
    if (+new Date(row.expires_at) <= Date.now()) throw new Refused("expired");
    const grant = await grantOf(sql, known.capability);
    if (!row.decided_by && (grant.approval || alwaysApproved(known.name))) {
      await sql`
        update federation_inbox set state = 'awaiting_approval'
        where id = ${row.id} and state = 'acknowledged'
      `;
      return;
    }
    if (known.reaches) {
      await effects.check(sql, name, row.input, grant.org_ids);
      if (!(await claim(sql))) return;
      started = true;
      await finish(sql, "succeeded", none, await effects.command(sql, name, row.input, actor));
    } else {
      const mine = await sql.transaction(async (tx) => {
        if (!(await claim(tx))) return false;
        await effects.check(tx, name, row.input, grant.org_ids);
        // Last: if anything before failed without saying so, this does too and all is undone.
        await finish(tx, "succeeded", none, await effects.command(tx, name, row.input, actor));
        return true;
      });
      if (!mine) return;
    }
    effects.after();
  } catch (error) {
    why = refusal(error);
    const said = error instanceof Refused;
    // Cut half way through something that reaches further: nobody knows how much of it was done.
    outcome = said
      ? why.code === "expired"
        ? "expired"
        : "rejected"
      : started
        ? "unknown"
        : "failed";
    if (said && why.code === "refused") outcome = "failed";
    await finish(sql, outcome, why);
  }
  await recordFederationEvent(sql, {
    correlationId: row.correlation_id,
    sourceId: link.hub_id,
    actor,
    operation: row.operation,
    capability: known?.capability,
    resource: row.id,
    outcome: outcome === "succeeded" ? "ok" : outcome === "rejected" ? "denied" : "error",
    reason: why.code,
    approval: row.decided_by,
  });
}

/** The Hub no longer wants it: in time only if nothing began. */
export async function cancelReceived(sql: Sql, ids: readonly string[]): Promise<NodeAnswer[]> {
  if (!ids.length) return [];
  await sql`
    update federation_inbox set state = 'cancelled', ended_at = now(), input = null
    where id = any(string_to_array(${ids.join("\n")}, E'\\n')::uuid[])
      and state in ('acknowledged', 'awaiting_approval')
  `;
  return tellAgain(sql, ids, "cancelled");
}

/** What the Hub asks about is told again; what never arrived is over with the state given. */
export async function tellAgain(
  sql: Sql,
  ids: readonly string[],
  missing: "cancelled" | "expired",
): Promise<NodeAnswer[]> {
  if (!ids.length) return [];
  const rows = await sql<{ id: string }>`
    update federation_inbox set told = ''
    where id = any(string_to_array(${ids.join("\n")}, E'\\n')::uuid[]) returning id
  `;
  const known = new Set(rows.map((row) => row.id));
  return ids
    .filter((id) => !known.has(id))
    .map((id) => ({ id, state: missing, code: "", message: "", result: null }));
}

/** What the Hub does not know yet. */
export async function untold(sql: Sql, hubId: string, most: number): Promise<NodeAnswer[]> {
  const rows = await sql<Row>`
    select id, state, code, message, result from federation_inbox
    where told <> state and hub_id = ${hubId} order by received_at limit ${most}
  `;
  return rows.map(({ id, state, code, message, result }) => ({ id, state, code, message, result }));
}

export async function markTold(
  sql: Sql,
  answers: readonly NodeAnswer[],
  taken: readonly string[],
): Promise<void> {
  for (const { id, state } of answers)
    if (taken.includes(id)) await sql`update federation_inbox set told = ${state} where id = ${id}`;
}

/** The link ended, on either side: nothing of what waited will be done. */
export async function closeInbox(sql: Sql): Promise<void> {
  await sql`
    update federation_inbox set state = 'cancelled', ended_at = now(), input = null
    where state in ('acknowledged', 'awaiting_approval')
  `;
}

export async function sweepInbox(sql: Sql): Promise<void> {
  await sql`
    update federation_inbox set state = 'expired', ended_at = now(), input = null
    where state = 'awaiting_approval' and expires_at <= now()
  `;
  await sql`
    update federation_inbox set state = 'unknown', code = 'cut', ended_at = now(), input = null
    where state = 'running' and started_at < now() - ${CUT}::interval
  `;
  await sql`
    delete from federation_inbox where ended_at < now() - ${`${KEPT_DAYS} days`}::interval
  `;
}

// The local administrator -----------------------------------------------------------------------

export async function decideReceived(
  sql: Sql,
  actor: Actor,
  id: string,
  approve: boolean,
  /** The day of an update: whoever approves it chooses it. */
  at: number | null = null,
): Promise<Outcome> {
  const day = approve && at !== null ? { at, by: actor.name } : null;
  const wrong = day && wrongDay(day.at);
  if (wrong) return { ok: false, error: wrong };
  const [row] = await sql<Row & Link>`
    update federation_inbox i set decided_by = ${actor.name},
      state = ${approve ? "acknowledged" : "rejected"}, code = ${approve ? "" : "declined"},
      input = case when ${approve} then i.input || ${JSON.stringify(day ?? {})}::jsonb end,
      ended_at = case when ${approve} then null else now() end
    from federation_link l
    where i.id = ${id} and i.state = 'awaiting_approval' and i.expires_at > now()
      and (${!approve} or (i.operation = 'updates.request') = ${day !== null})
      and l.hub_id = i.hub_id and l.state = 'active' and not l.paused
    returning i.*, l.hub_id, l.hub_name
  `;
  if (!row) return { ok: false, error: "Esa orden ya no espera aprobación." };
  await recordFederationEvent(sql, {
    correlationId: row.correlation_id,
    actor: actor.name,
    operation: approve ? "inbox.approve" : "inbox.decline",
    capability: operation(row.operation)?.capability,
    resource: id,
    outcome: "ok",
    reason: row.operation,
  });
  return { ok: true };
}

export type Received = {
  id: string;
  operation: OperationName;
  actor: string;
  secondFactor: boolean;
  state: NodeState;
  code: string;
  message: string;
  result: CommandResult | null;
  decidedBy: string;
  at: number;
  expiresAt: number;
  /** Only of those that wait. */
  described: Described | null;
};

const SHOWN = 50;

/** Those that wait for approval first, and the latest of the rest. */
export async function listReceived(sql: Sql, effects: Effects): Promise<Received[]> {
  const rows = await sql<Row>`
    select * from federation_inbox
    order by (state = 'awaiting_approval') desc, received_at desc limit ${SHOWN}
  `;
  const out: Received[] = [];
  for (const row of rows) {
    const known = operation(row.operation);
    if (!known) continue;
    out.push({
      id: row.id,
      operation: known.name,
      actor: row.actor_name,
      secondFactor: row.second_factor,
      state: row.state,
      code: row.code,
      message: row.message,
      result: row.result,
      decidedBy: row.decided_by,
      at: +new Date(row.received_at),
      expiresAt: +new Date(row.expires_at),
      described:
        row.state === "awaiting_approval"
          ? await effects.describe(sql, known.name as CommandName, row.input)
          : null,
    });
  }
  return out;
}
