import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Sql } from "@/lib/db";
import type { Capability } from "../../domain/federation/capabilities.ts";
import { FEDERATION_ERRORS, type FederationErrorCode } from "../../domain/federation/errors.ts";
import { hubAddress, writeJoinCode } from "../../domain/federation/join-code.ts";
import type { FederationMessage } from "../../domain/federation/message.ts";
import { canMove, type Side, type TrustState } from "../../domain/federation/trust.ts";
import type { ToldPlan } from "../../domain/federation/updates.ts";
import { requestBytes } from "../../domain/federation/message.ts";
import { takesPolicies } from "../../domain/federation/capabilities.ts";
import { delegatedOnly } from "../../domain/federation/report.ts";
import {
  answersSchema,
  askedSchema,
  enrollSchema,
  heartbeatSchema,
  type HubAnswer,
  newKeySchema,
} from "../../domain/federation/trust-messages.ts";
import { closeOperations, takeAnswers, waitForWork } from "./asking.ts";
import { heartbeatSeconds } from "./config.ts";
import { recordFederationEvent } from "./events.ts";
import { adoptKey, type Identity, readIdentity } from "./identity.ts";
import { keepCertificate, keyIdOf, prepareNextKey } from "./instance-key.ts";
import { exchangePeople, forgetPeople } from "./introductions.ts";
import { limiter } from "./limiter.ts";
import { dropAssignments, exchange, forgetResults } from "./policies.ts";
import { lookOnce, noticeRestore } from "./recovery.ts";
import {
  certifyKey,
  followKeys,
  MOST_CERTIFICATES,
  newKeyProved,
  signMessage,
  verifyMessage,
} from "./signing.ts";
import { saveReport } from "./status.ts";
import { wake } from "./switchboard.ts";

/**
 * The Hub's side of the trust: invitations, nodes and what they are answered. The Hub never opens
 * a connection: everything here is an answer to a node, or a decision of an administrator that
 * the node hears the next time it calls.
 */

export type Ready = Extract<Identity, { state: "ready" }>;
/** Who decided it, for the record. */
export type Actor = { id: string; name: string };
export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export type Reply =
  | { status: number; body: { message: string; keys?: string[] } }
  /** Not signed: whoever asked is not known, or was not understood. A node only takes note of it. */
  | { status: number; body: { error: { code: FederationErrorCode } } };

export const ACTIONS = ["enroll", "heartbeat", "keys", "disconnect", "poll", "answers"] as const;
export type Action = (typeof ACTIONS)[number];
export const pathOf = (action: Action) => `/api/federation/v1/${action}`;

const INVITE_HOURS = 24;
const MAX_INVITE_HOURS = 7 * 24;
/** How long the key a node replaced still works. */
const RETIRING = "24 hours";

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const same = (a: Uint8Array | null, b: Uint8Array) =>
  !!a && a.byteLength === b.byteLength && timingSafeEqual(a, b);
const random = () => randomBytes(32).toString("base64url");

/** Proof that a node has the secret of an invitation, worth only for its key and this Hub. */
export function inviteProof(secret: string, hubId: string, nodeId: string, keyId: string): string {
  return proofWith(sha256(secret), hubId, nodeId, keyId).toString("base64url");
}
const proofWith = (secretHash: Uint8Array, hubId: string, nodeId: string, keyId: string) =>
  createHmac("sha256", secretHash)
    .update(`grafito-federation-enroll\n${hubId}\n${nodeId}\n${keyId}`)
    .digest();

export async function ready(sql: Sql, dir?: string): Promise<Ready | null> {
  const identity = await readIdentity(sql, dir);
  return identity?.state === "ready" ? identity : null;
}

const NOT_READY = "Falta la clave de esta instancia: no puede actuar como Hub.";

// Invitations -----------------------------------------------------------------------------------

export async function createInvite(
  sql: Sql,
  actor: Actor,
  input: { label: string; url: string; hours?: number },
  dir?: string,
): Promise<Outcome<{ code: string }>> {
  const hub = await ready(sql, dir);
  if (!hub) return { ok: false, error: NOT_READY };
  const url = hubAddress(input.url);
  if (!url)
    return { ok: false, error: "La dirección del Hub tiene que ser https:// y solo el servidor." };
  const id = crypto.randomUUID();
  const secret = random();
  const hours = Math.min(MAX_INVITE_HOURS, Math.max(1, input.hours ?? INVITE_HOURS));
  await sql`
    insert into federation_invite (id, secret_hash, label, created_by, expires_at)
    values (${id}, ${sha256(secret)}, ${input.label}, ${actor.name},
      now() + ${`${hours} hours`}::interval)
  `;
  await recordFederationEvent(sql, {
    sourceId: hub.instanceId,
    actor: actor.name,
    operation: "invite.create",
    resource: id,
    outcome: "ok",
  });
  const code = { url, hubId: hub.instanceId, hubKey: hub.key.publicKey, inviteId: id, secret };
  return { ok: true, code: writeJoinCode(code) };
}

export async function cancelInvite(sql: Sql, actor: Actor, id: string): Promise<Outcome> {
  const rows = await sql`
    update federation_invite set cancelled_at = now()
    where id = ${id} and used_at is null and cancelled_at is null
    returning id
  `;
  if (!rows.length) return { ok: false, error: "Esa invitación ya no está pendiente." };
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: "invite.cancel",
    resource: id,
    outcome: "ok",
  });
  return { ok: true };
}

// Decisions of the Hub's administrator ----------------------------------------------------------

/** Approve or resume (active), suspend or revoke a node. */
export async function decide(
  sql: Sql,
  actor: Actor,
  nodeId: string,
  to: "active" | "suspended" | "revoked",
): Promise<Outcome> {
  const done = await sql.transaction(async (tx) => {
    const [node] = await tx<{
      trust: TrustState;
      suspended_by: Side | null;
      trust_reason: string;
    }>`
      select trust, suspended_by, trust_reason from federation_node where id = ${nodeId} for update
    `;
    if (!node || !canMove(node.trust, to, "hub", node.suspended_by)) return false;
    // Nobody here can tell which of the two copies is the good one.
    if (to === "active" && node.trust_reason === "duplicate") return false;
    await tx`
      update federation_node set trust = ${to}, trust_reason = '', updated_at = now(),
        suspended_by = ${to === "suspended" ? "hub" : null},
        approved_by = case when ${node.trust} = 'enrolling' and ${to} = 'active'
          then ${actor.name} else approved_by end,
        approved_at = case when ${node.trust} = 'enrolling' and ${to} = 'active'
          then now() else approved_at end
      where id = ${nodeId}
    `;
    if (to === "revoked") {
      await closeOperations(tx, nodeId);
      await dropAssignments(tx, nodeId);
    }
    return true;
  });
  if (!done) return { ok: false, error: "Ese cambio no es posible en el estado actual." };
  await recordFederationEvent(sql, {
    targetId: nodeId,
    actor: actor.name,
    operation: `trust.${to}`,
    outcome: "ok",
  });
  // The request it holds, if any, ends with the new state.
  await wake(nodeId);
  return { ok: true };
}

/** A new key for this Hub. The nodes follow it from the one they know (signing.ts, followKeys). */
export async function rotateHubKey(sql: Sql, actor: Actor, dir?: string): Promise<Outcome> {
  const hub = await ready(sql, dir);
  if (!hub) return { ok: false, error: NOT_READY };
  const next = prepareNextKey(dir);
  const certificate = await certifyKey(hub.instanceId, hub.key, next);
  keepCertificate(certificate, dir);
  await adoptKey(sql, hub.instanceId, next, {
    dir,
    certificate,
    reason: `rotated by ${actor.name}`,
  });
  return { ok: true };
}

/**
 * What each key signed about the next one, from the one a node knows. One that is not here was
 * made after the copy this Hub was restored from: the node looks for what it can follow.
 */
async function keysSince(sql: Sql, hub: Ready, known: string): Promise<string[]> {
  if (known === hub.key.id) return [];
  const rows = await sql<{ key_id: string; certificate: string | null }>`
    select key_id, certificate from federation_key
    where instance_id = ${hub.instanceId} order by created_at
  `;
  const from = rows.findIndex((row) => row.key_id === known);
  return rows
    .slice(from + 1)
    .flatMap((row) => row.certificate ?? [])
    .slice(-MOST_CERTIFICATES);
}

async function recoveryOf(sql: Sql): Promise<HubAnswer["recovery"]> {
  const [row] = await sql<{ recovery_public_key: string | null; recovered_at: number | string }>`
    select recovery_public_key, recovered_at from federation_self
  `;
  return row?.recovery_public_key
    ? { key: row.recovery_public_key, at: Number(row.recovered_at) }
    : undefined;
}

// What nodes ask --------------------------------------------------------------------------------

type NodeRow = {
  id: string;
  name: string;
  trust: TrustState;
  suspended_by: Side | null;
  trust_reason: string;
  continuity_hash: Uint8Array | null;
  continuity_previous: Uint8Array | null;
  beat_issued_at: Date | string | null;
};

const refuse = (code: FederationErrorCode, status: number): Reply => ({
  status,
  body: { error: { code } },
});

export async function answerNode(
  sql: Sql,
  action: Action,
  token: string,
  options: { dir?: string; now?: number; holdMs?: number; signal?: AbortSignal } = {},
): Promise<Reply> {
  await lookOnce(sql, options.dir);
  const hub = await ready(sql, options.dir);
  if (!hub) return refuse("busy", 503);
  const expected = {
    target: hub.instanceId,
    path: pathOf(action),
    now: options.now,
    maxBytes: requestBytes(action),
  };
  const read = await verifyMessage(sql, token, {
    ...expected,
    known:
      action === "enroll"
        ? claimed(token)
        : action === "keys"
          ? await successor(sql, token)
          : undefined,
  });
  if (!read.ok) {
    return refuse(read.code, FEDERATION_ERRORS[read.code].status);
  }
  const { message } = read;
  const asked = askedSchema.safeParse(message.payload);
  if (!asked.success) return refuse("invalid_payload", 400);
  // In every answer: the key may have changed since the node knew it, or since the code was made.
  const keys = await keysSince(sql, hub, asked.data.hubKey);
  const recovery = await recoveryOf(sql);
  const reply: Sign = async (answer) => ({
    status: 200,
    body: {
      message: await signMessage(hub, {
        targetInstanceId: message.sourceInstanceId,
        path: message.path,
        correlationId: message.correlationId,
        payload: { hubName: hub.name, heartbeatSeconds: heartbeatSeconds(), recovery, ...answer },
      }),
      ...(keys.length ? { keys } : {}),
    },
  });

  if (action === "enroll") return enroll(sql, hub, message, reply);
  if (action === "heartbeat") return heartbeat(sql, hub, message, reply, options.dir);
  if (action === "keys") return newKey(sql, hub, message, reply);
  if (action === "poll") return poll(sql, message, reply, options);
  if (action === "answers") return answers(sql, message, reply);
  return disconnect(sql, message, reply);
}

type Sign = (answer: Partial<HubAnswer> & { trust: TrustState }) => Promise<Reply>;

/**
 * A node whose key this Hub does not know, but follows from the one it does: the node changed it
 * after the copy this Hub was restored from. It proves no less than a change signed by the old key.
 */
async function successor(
  sql: Sql,
  token: string,
): Promise<{ instanceId: string; publicKey: string } | undefined> {
  try {
    const body = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    const { publicKey, chain } = newKeySchema.parse(body.payload);
    if (!chain.length) return undefined;
    const instanceId = String(body.sourceInstanceId);
    const [known] = await sql<{ public_key: string }>`
      select public_key from federation_key
      where instance_id::text = ${instanceId} and state = 'active'
    `;
    if (!known) return undefined;
    const steps = await followKeys(instanceId, { publicKey: known.public_key }, chain);
    return steps.at(-1)?.publicKey === publicKey ? { instanceId, publicKey } : undefined;
  } catch {
    return undefined;
  }
}

/** Who an instance that enrolls says it is. Its signature must match before any of it is used. */
function claimed(token: string): { instanceId: string; publicKey: string } | undefined {
  try {
    const body = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    const publicKey = enrollSchema.shape.publicKey.parse(body.payload.publicKey);
    return { instanceId: String(body.sourceInstanceId), publicKey };
  } catch {
    return undefined;
  }
}

async function enroll(
  sql: Sql,
  hub: Ready,
  message: FederationMessage,
  reply: Sign,
): Promise<Reply> {
  const parsed = enrollSchema.safeParse(message.payload);
  if (!parsed.success) return refuse("invalid_payload", 400);
  const input = parsed.data;
  const nodeId = message.sourceInstanceId;
  const keyId = keyIdOf(input.publicKey);
  const [invite] = await sql<{ secret_hash: Uint8Array }>`
    select secret_hash from federation_invite where id = ${input.inviteId}
  `;
  // An unknown invitation is not written down: anybody could fill the record with them.
  if (!invite) return refuse("invalid_invite", 403);
  const denied = async (code: FederationErrorCode, status: number) => {
    await recordFederationEvent(sql, {
      correlationId: message.correlationId,
      sourceId: nodeId,
      targetId: hub.instanceId,
      operation: "trust.enroll",
      resource: input.inviteId,
      outcome: "denied",
      reason: code,
    });
    return refuse(code, status);
  };
  const right = proofWith(invite.secret_hash, hub.instanceId, nodeId, keyId);
  if (!same(Buffer.from(input.proof, "base64url"), right)) return refuse("invalid_invite", 403);

  const continuity = random();
  const code = await sql.transaction(async (tx): Promise<FederationErrorCode | null> => {
    if (nodeId === hub.instanceId) return "duplicate_instance";
    // Two at once for the same instance: one waits here for the other.
    await tx`select pg_advisory_xact_lock(hashtext(${`grafito:federation-node:${nodeId}`}))`;
    const [known] = await tx<{ trust: TrustState }>`
      select trust from federation_node where id = ${nodeId} for update
    `;
    if (known && known.trust !== "revoked" && known.trust !== "disconnected")
      return "duplicate_instance";
    // A key used before does not come back: a copy may hold it too.
    if ((await tx`select 1 from federation_key where key_id = ${keyId}`).length)
      return "duplicate_instance";
    // The statement that takes it is the check: of two at once, only one gets the row.
    const [taken] = await tx<{ label: string }>`
      update federation_invite set used_at = now()
      where id = ${input.inviteId} and used_at is null and cancelled_at is null
        and expires_at > now()
      returning label
    `;
    if (!taken) return "invalid_invite";
    const name = taken.label || input.name || nodeId.slice(0, 8);
    await tx`
      insert into federation_node (id, name, trust, software_version, delegation, continuity_hash,
        beat_issued_at)
      values (${nodeId}, ${name}, 'enrolling', ${input.software},
        ${JSON.stringify(input.delegation)}::jsonb, ${sha256(continuity)}, ${message.issuedAt})
      on conflict (id) do update set name = excluded.name, trust = excluded.trust,
        suspended_by = null, trust_reason = '', software_version = excluded.software_version,
        delegation = excluded.delegation, continuity_hash = excluded.continuity_hash,
        continuity_previous = null, beat_issued_at = excluded.beat_issued_at, seen_at = null,
        approved_by = null, approved_at = null, updated_at = now()
    `;
    await tx`update federation_invite set node_id = ${nodeId} where id = ${input.inviteId}`;
    await tx`
      update federation_key set state = 'revoked', revoked_at = now(), reason = 'linked again'
      where instance_id = ${nodeId} and state <> 'revoked'
    `;
    await tx`
      insert into federation_key (key_id, instance_id, public_key, state)
      values (${keyId}, ${nodeId}, ${input.publicKey}, 'active')
    `;
    return null;
  });
  if (code) return denied(code, code === "invalid_invite" ? 403 : 409);
  await recordFederationEvent(sql, {
    correlationId: message.correlationId,
    sourceId: nodeId,
    targetId: hub.instanceId,
    operation: "trust.enroll",
    resource: input.inviteId,
    outcome: "ok",
  });
  return reply({ trust: "enrolling", continuity });
}

/**
 * A node says that it is there, and gives back the last value it was given. Whoever gives an
 * older one is a copy, or the original after a copy spoke: nobody can tell which, so both stop.
 * The value before the last is taken too: the answer that carried the last may have been lost.
 * After this Hub was restored from a copy it takes any value, once from each node (recovery.ts):
 * of two copies, the second to speak is noticed as always.
 */
async function heartbeat(
  sql: Sql,
  hub: Ready,
  message: FederationMessage,
  reply: Sign,
  dir?: string,
): Promise<Reply> {
  const parsed = heartbeatSchema.safeParse(message.payload);
  if (!parsed.success) return refuse("invalid_payload", 400);
  const input = parsed.data;
  const nodeId = message.sourceInstanceId;
  const next = random();
  const turn = (sure: boolean) =>
    sql.transaction(async (tx) => {
      const [node] = await tx<NodeRow>`
      select * from federation_node where id = ${nodeId} for update
    `;
      if (!node) return null;
      const { trust } = node;
      if (trust === "revoked" || trust === "disconnected") return { trust, event: null };
      if (node.beat_issued_at && Date.parse(message.issuedAt) <= +new Date(node.beat_issued_at))
        return "stale" as const;
      const given = input.continuity ? sha256(input.continuity) : null;
      if (node.trust_reason === "duplicate") return { trust, reason: "duplicate", event: null };
      const last = [node.continuity_hash, node.continuity_previous];
      if (node.continuity_hash && !(given && last.some((value) => same(value, given)))) {
        if (!sure) return "unsure" as const;
        await tx`
        update federation_node set trust = 'suspended', suspended_by = 'hub',
          trust_reason = 'duplicate', beat_issued_at = ${message.issuedAt}, updated_at = now()
        where id = ${nodeId}
      `;
        return { trust: "suspended" as const, reason: "duplicate", event: "trust.duplicate" };
      }
      // What the local administrator decided counts as soon as it is known here.
      let now: TrustState = trust;
      if (input.paused && canMove(trust, "suspended", "node")) now = "suspended";
      if (!input.paused && canMove(trust, "active", "node", node.suspended_by)) now = "active";
      const asksUpdates = input.delegation.some(
        (item) => item.capability === "federation.updates.request",
      );
      const by = now === trust ? node.suspended_by : now === "suspended" ? "node" : null;
      await tx`
      update federation_node set trust = ${now}, suspended_by = ${by},
        software_version = ${input.software}, delegation = ${JSON.stringify(input.delegation)}::jsonb,
        continuity_hash = ${sha256(next)}, continuity_previous = ${given},
        beat_issued_at = ${message.issuedAt}, seen_at = now(),
        data_version = ${input.data ?? ""},
        update_plan = ${asksUpdates && input.update ? JSON.stringify(input.update) : null}::jsonb
      where id = ${nodeId}
    `;
      if (now === "active" && input.report)
        await saveReport(tx, nodeId, delegatedOnly(input.report, input.delegation));
      const takes = takesPolicies(input.delegation);
      if (!takes) await forgetResults(tx, nodeId);
      const policies =
        now === "active" && takes && input.policies
          ? await exchange(tx, hub, nodeId, input.policies)
          : undefined;
      if (!input.people) await forgetPeople(tx, nodeId);
      const people =
        now === "active" && input.people
          ? await exchangePeople(tx, nodeId, input.people)
          : undefined;
      return {
        trust: now,
        continuity: next,
        policies,
        people,
        event: now === trust ? null : `trust.${now}`,
      };
    });
  let result = await turn(false);
  if (result === "unsure") {
    // Before taking it for a copy: it may be this Hub that went back in time.
    await noticeRestore(sql, dir);
    result = await turn(true);
  }
  if (!result || result === "unsure") return refuse("unknown_key", 401);
  if (result === "stale") return refuse("stale", 409);
  if (result.event)
    await recordFederationEvent(sql, {
      correlationId: message.correlationId,
      sourceId: nodeId,
      targetId: hub.instanceId,
      operation: result.event,
      outcome: result.event === "trust.duplicate" ? "denied" : "ok",
    });
  const { event: _, ...answer } = result;
  return reply(answer);
}

/** A node changes its key: the old one, which signs this, still works for a day. */
async function newKey(
  sql: Sql,
  hub: Ready,
  message: FederationMessage,
  reply: Sign,
): Promise<Reply> {
  const parsed = newKeySchema.safeParse(message.payload);
  const nodeId = message.sourceInstanceId;
  if (
    !parsed.success ||
    !newKeyProved(parsed.data.publicKey, hub.instanceId, nodeId, parsed.data.proof)
  )
    return refuse("invalid_payload", 400);
  const { publicKey } = parsed.data;
  const keyId = keyIdOf(publicKey);
  const result = await sql.transaction(async (tx) => {
    const [node] = await tx<NodeRow>`
      select * from federation_node where id = ${nodeId} for update
    `;
    if (!node) return null;
    // One that follows a key from before a copy was restored has no other way to speak.
    const follows = parsed.data.chain.length > 0 && canMove(node.trust, "revoked", "hub");
    if (node.trust !== "active" && node.trust !== "enrolling" && !follows)
      return { trust: node.trust };
    const [held] = await tx<{ instance_id: string; state: string }>`
      select instance_id, state from federation_key where key_id = ${keyId}
    `;
    // Asked again because the answer was lost.
    if (held?.instance_id === nodeId && held.state === "active") return { trust: node.trust };
    if (held) return "duplicate_instance" as const;
    await tx`
      update federation_key set state = 'retiring', retire_at = now() + ${RETIRING}::interval
      where instance_id = ${nodeId} and state = 'active'
    `;
    await tx`
      insert into federation_key (key_id, instance_id, public_key, state)
      values (${keyId}, ${nodeId}, ${publicKey}, 'active')
    `;
    return { trust: node.trust, changed: true };
  });
  if (!result) return refuse("unknown_key", 401);
  if (result === "duplicate_instance") return refuse(result, 409);
  if (result.changed)
    await recordFederationEvent(sql, {
      correlationId: message.correlationId,
      sourceId: nodeId,
      targetId: hub.instanceId,
      operation: "trust.key",
      resource: keyId,
      outcome: "ok",
    });
  return reply({ trust: result.trust });
}

/** A node asks what there is to do. It is answered when there is something, or after a while. */
async function poll(
  sql: Sql,
  message: FederationMessage,
  reply: Sign,
  options: { holdMs?: number; signal?: AbortSignal },
): Promise<Reply> {
  const turn = await waitForWork(sql, message.sourceInstanceId, options);
  return turn ? reply(turn) : refuse("busy", 503);
}

const answersPerNode = limiter(120);

async function answers(sql: Sql, message: FederationMessage, reply: Sign): Promise<Reply> {
  const nodeId = message.sourceInstanceId;
  if (!answersPerNode(nodeId)) return refuse("rate_limited", 429);
  const parsed = answersSchema.safeParse(message.payload);
  if (!parsed.success) return refuse("invalid_payload", 400);
  const [node] = await sql<{ trust: TrustState }>`
    select trust from federation_node where id = ${nodeId}
  `;
  if (!node) return refuse("unknown_key", 401);
  // Suspended, it still says how what it had went.
  if (node.trust !== "active" && node.trust !== "suspended") return reply({ trust: node.trust });
  const taken = await takeAnswers(sql, nodeId, parsed.data.answers);
  return reply({ trust: node.trust, taken });
}

async function disconnect(sql: Sql, message: FederationMessage, reply: Sign): Promise<Reply> {
  const nodeId = message.sourceInstanceId;
  const trust = await sql.transaction(async (tx) => {
    const [node] = await tx<NodeRow>`
      select * from federation_node where id = ${nodeId} for update
    `;
    if (!node) return null;
    if (!canMove(node.trust, "disconnected", "node")) return node.trust;
    await tx`
      update federation_node set trust = 'disconnected', suspended_by = null, trust_reason = '',
        updated_at = now()
      where id = ${nodeId}
    `;
    await closeOperations(tx, nodeId);
    await dropAssignments(tx, nodeId);
    return "left" as const;
  });
  if (!trust) return refuse("unknown_key", 401);
  if (trust !== "left") return reply({ trust });
  await recordFederationEvent(sql, {
    correlationId: message.correlationId,
    sourceId: nodeId,
    operation: "trust.disconnected",
    outcome: "ok",
  });
  return reply({ trust: "disconnected" });
}

// What the screens show -------------------------------------------------------------------------

export type HubNode = {
  id: string;
  name: string;
  trust: TrustState;
  suspendedBy: Side | null;
  reason: string;
  software: string;
  /** The last migration its build knows; empty when it does not say. */
  data: string;
  update: ToldPlan | null;
  delegation: {
    capability: Capability;
    approval: boolean;
    limited?: boolean;
    until?: number | null;
  }[];
  keyId: string;
  seenAt: number | null;
  approvedBy: string | null;
};
export type HubInvite = { id: string; label: string; createdBy: string; expiresAt: number };

const LISTED = 200;
const ms = (value: Date | string | null) => (value ? +new Date(value) : null);

export async function listNodes(sql: Sql): Promise<HubNode[]> {
  const rows = await sql<
    NodeRow & {
      software_version: string;
      data_version: string;
      update_plan: ToldPlan | null;
      delegation: HubNode["delegation"];
      key_id: string | null;
      seen_at: Date | null;
      approved_by: string | null;
    }
  >`
    select n.*, k.key_id from federation_node n
    left join federation_key k on k.instance_id = n.id and k.state = 'active'
    order by (n.trust in ('revoked', 'disconnected')), lower(n.name), n.id limit ${LISTED}
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    trust: row.trust,
    suspendedBy: row.suspended_by,
    reason: row.trust_reason,
    software: row.software_version,
    data: row.data_version,
    update: row.update_plan,
    delegation: row.delegation,
    keyId: row.key_id ?? "",
    seenAt: ms(row.seen_at),
    approvedBy: row.approved_by,
  }));
}

export async function listInvites(sql: Sql): Promise<HubInvite[]> {
  const rows = await sql<{ id: string; label: string; created_by: string; expires_at: Date }>`
    select id, label, created_by, expires_at from federation_invite
    where used_at is null and cancelled_at is null and expires_at > now()
    order by created_at desc limit ${LISTED}
  `;
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    createdBy: row.created_by,
    expiresAt: +new Date(row.expires_at),
  }));
}

/** Invitations that ended long ago are not worth keeping: what happened is in the record. */
export async function sweepInvites(sql: Sql): Promise<void> {
  await sql`delete from federation_invite where expires_at < now() - interval '90 days'`;
}
