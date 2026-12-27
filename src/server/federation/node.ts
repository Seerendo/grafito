import type { Sql } from "@/lib/db";
import {
  CAPABILITIES,
  type Capability,
  isCapability,
  limitable,
  reachesAll,
} from "../../domain/federation/capabilities.ts";
import { readJoinCode } from "../../domain/federation/join-code.ts";
import { ANSWER_BYTES } from "../../domain/federation/message.ts";
import { delegatedOnly, type Report, reportSchema } from "../../domain/federation/report.ts";
import { answerSchema, type HubAnswer } from "../../domain/federation/trust-messages.ts";
import { recordFederationEvent } from "./events.ts";
import {
  enforce,
  type PolicyEffects,
  policiesToTell,
  receivePolicies,
  tellPending,
} from "./received.ts";
import { closeInbox } from "./inbox.ts";
import { dropPeers, type PeopleEffects, peopleToTell, receivePeople } from "./peers.ts";
import { type Action, type Actor, inviteProof, type Outcome, pathOf, type Ready } from "./hub.ts";
import { callHub, type HubAddress, HubUnreachable, type Transport } from "./hub-client.ts";
import { adoptKey, ensureIdentity, type Identity, readIdentity, renameSelf } from "./identity.ts";
import { type InstanceKey, keyIdOf, nextKeyWaits, prepareNextKey } from "./instance-key.ts";
import {
  certifyKey,
  followKeys,
  type KnownKeys,
  MOST_CERTIFICATES,
  newKeyProof,
  signMessage,
  verifyMessage,
} from "./signing.ts";
import { planToTell } from "./updates.ts";

/**
 * The node's side of the trust: its only Hub, what it delegates and the heartbeat. Everything the
 * local administrator decides is written here first and counts at once; telling the Hub comes
 * after, and may fail.
 */

export type LinkState = "enrolling" | "active" | "suspended" | "revoked" | "disconnected";
/** `limited`: only in some organizations. `until`: when it ends by itself. */
export type Delegated = {
  capability: Capability;
  approval: boolean;
  limited?: boolean;
  until?: number | null;
};
/** The same for all that is delegated. Without organizations, in all of them. */
export type Limits = { organizations: string[] | null; until: number | null };
const NO_LIMITS: Limits = { organizations: null, until: null };

export type LinkRow = {
  hub_id: string;
  hub_name: string;
  hub_url: string;
  ca_pem: string | null;
  allow_private: boolean;
  state: LinkState;
  reason: string;
  paused: boolean;
  continuity: string | null;
  contact_at: Date | null;
  error: string;
  failures: number;
  heartbeat_seconds: number;
  report: unknown;
  recovery_key: string | null;
  recovered_at: number | string;
};

/**
 * `software`: the version of this Grafito, for the Hub to show. `measure`: what it says of itself
 * (measure.ts), asked only for what is delegated.
 */
export type Options = {
  dir?: string;
  transport?: Transport;
  software?: string;
  /** The last migration this build knows. */
  data?: string;
  measure?: (sql: Sql, delegated: readonly Delegated[]) => Promise<Report>;
  /** What the policies of the Hub mean here (policy.ts). Without it none is told nor taken. */
  policies?: PolicyEffects;
  /** What happens when a visit ends (peers.ts). Without it there are none. */
  people?: PeopleEffects;
};

const ENDED: readonly LinkState[] = ["revoked", "disconnected"];
/** Longer than a request to the Hub may take. */
const LEASE = "45 seconds";
const MAX_WAIT_SECONDS = 300;

export const readLink = async (sql: Sql): Promise<LinkRow | undefined> =>
  (await sql<LinkRow>`select * from federation_link limit 1`)[0];

export const addressOf = (link: LinkRow): HubAddress => ({
  url: link.hub_url,
  caPem: link.ca_pem,
  allowPrivate: link.allow_private,
});

// Talking to the Hub ----------------------------------------------------------------------------

/** The Hub answered that it does not take the message, without signing it: only a hint. */
export class HubRefused extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`hub refused: ${code}`);
    this.code = code;
  }
}

export const reasonOf = (error: unknown): string => {
  if (error instanceof HubRefused) return error.code;
  if (error instanceof HubUnreachable) return error.reason;
  return "bad_answer";
};

/** Where the Hub is and the keys it is known by. */
export type KnownHub = HubAddress & { id: string } & KnownKeys;
export async function hubOf(sql: Sql, link: LinkRow): Promise<KnownHub> {
  return {
    ...addressOf(link),
    id: link.hub_id,
    publicKey: await hubKeyOf(sql, link.hub_id),
    recoveryKey: link.recovery_key,
    recoveredAt: Number(link.recovered_at),
  };
}

/** One question to the Hub. Whatever its signature does not cover changes nothing here. */
export async function ask(
  sql: Sql,
  self: { instanceId: string; key: InstanceKey },
  hub: KnownHub,
  action: Action,
  payload: Record<string, unknown>,
  transport: Transport,
  limits?: Parameters<Transport>[3],
): Promise<{ answer: HubAnswer; keys: { publicKey: string; recoveredAt: number } }> {
  const path = pathOf(action);
  const correlationId = crypto.randomUUID();
  const message = await signMessage(self, {
    targetInstanceId: hub.id,
    path,
    correlationId,
    payload: { ...payload, hubKey: keyIdOf(hub.publicKey) },
  });
  const reply = await transport(hub, path, message, limits);
  let body: { message?: unknown; keys?: unknown; error?: { code?: unknown } };
  try {
    body = JSON.parse(reply.body);
  } catch {
    throw new HubRefused("bad_answer");
  }
  if (typeof body?.message !== "string") {
    const code = String(body?.error?.code ?? "");
    throw new HubRefused(/^[a-z_]{1,40}$/.test(code) ? code : "bad_answer");
  }
  const keys = Array.isArray(body.keys) ? body.keys.filter((item) => typeof item === "string") : [];
  const { publicKey, recoveredAt } = (await followKeys(hub.id, hub, keys)).at(-1) ?? {
    publicKey: hub.publicKey,
    recoveredAt: hub.recoveredAt ?? 0,
  };
  const read = await verifyMessage(sql, body.message, {
    target: self.instanceId,
    path,
    maxBytes: ANSWER_BYTES,
    known: { instanceId: hub.id, publicKey },
  });
  if (!read.ok) throw new HubRefused(read.code === "clock_skew" ? read.code : "bad_answer");
  // The answer to this question, and not to another one.
  if (read.message.correlationId !== correlationId) throw new HubRefused("bad_answer");
  return {
    answer: answerSchema.parse(read.message.payload),
    keys: { publicKey, recoveredAt },
  };
}

export async function hubKeyOf(sql: Sql, hubId: string): Promise<string> {
  const [row] = await sql<{ public_key: string }>`
    select public_key from federation_key where instance_id = ${hubId} and state = 'active'
  `;
  if (!row) throw new HubRefused("unknown_key");
  return row.public_key;
}

export async function trustHubKey(sql: Sql, hubId: string, publicKey: string): Promise<void> {
  const id = keyIdOf(publicKey);
  await sql`
    update federation_key set state = 'revoked', revoked_at = now(), reason = 'replaced'
    where instance_id = ${hubId} and state <> 'revoked' and key_id <> ${id}
  `;
  await sql`
    insert into federation_key (key_id, instance_id, public_key, state)
    values (${id}, ${hubId}, ${publicKey}, 'active')
    on conflict (key_id) do update set state = 'active', revoked_at = null, reason = ''
      where federation_key.instance_id = excluded.instance_id
  `;
}

/** The Hub answered with another key, that follows from the one it was known by. */
export async function followHub(
  sql: Sql,
  hub: KnownHub,
  now: { publicKey: string; recoveredAt: number },
): Promise<void> {
  if (now.publicKey === hub.publicKey) return;
  const recovered = now.recoveredAt > (hub.recoveredAt ?? 0);
  await sql.transaction(async (tx) => {
    await trustHubKey(tx, hub.id, now.publicKey);
    await tx`update federation_link set recovered_at = greatest(recovered_at, ${now.recoveredAt})`;
  });
  await recordFederationEvent(sql, {
    sourceId: hub.id,
    operation: "link.hubkey",
    resource: keyIdOf(now.publicKey),
    outcome: "ok",
    reason: recovered ? "recovery" : "rotation",
  });
}

// Joining and leaving ---------------------------------------------------------------------------

export async function join(
  sql: Sql,
  actor: Actor,
  input: {
    code: string;
    name: string;
    delegation: Delegated[];
    allowPrivate: boolean;
    caPem: string | null;
  },
  options: Options = {},
): Promise<Outcome> {
  const code = readJoinCode(input.code);
  if (!code)
    return { ok: false, error: "El código de vinculación no es válido o está incompleto." };
  const link = await readLink(sql);
  const known = await ensureIdentity(sql, options.dir);
  if (link && !ENDED.includes(link.state) && known.state === "ready")
    return { ok: false, error: "Esta instancia ya tiene un Hub. Desvincúlala antes." };
  if (code.hubId === known.instanceId)
    return { ok: false, error: "Ese código es de esta misma instancia." };

  // The key of before may be in a copy of this server: every link starts with a new one.
  const key = prepareNextKey(options.dir, true);
  const hub = {
    id: code.hubId,
    publicKey: code.hubKey,
    url: code.url,
    caPem: input.caPem,
    allowPrivate: input.allowPrivate,
  };
  const delegation = clean(input.delegation);
  let result: Awaited<ReturnType<typeof ask>>;
  try {
    result = await ask(
      sql,
      { instanceId: known.instanceId, key },
      hub,
      "enroll",
      {
        publicKey: key.publicKey,
        inviteId: code.inviteId,
        proof: inviteProof(code.secret, code.hubId, known.instanceId, key.id),
        name: input.name,
        software: options.software ?? "",
        delegation,
      },
      options.transport ?? callHub,
    );
  } catch (error) {
    const reason = reasonOf(error);
    await recordFederationEvent(sql, {
      sourceId: known.instanceId,
      targetId: code.hubId,
      actor: actor.name,
      operation: "link.join",
      outcome: "error",
      reason,
    });
    return { ok: false, error: explain(reason) };
  }

  await adoptKey(sql, known.instanceId, key, { dir: options.dir, reason: "linked" });
  await renameSelf(sql, input.name);
  await sql.transaction(async (tx) => {
    // The Hub before this one, if there was, is no longer believed.
    await tx`
      update federation_key set state = 'revoked', revoked_at = now(), reason = 'unlinked'
      where instance_id <> ${known.instanceId} and instance_id <> ${code.hubId}
        and state <> 'revoked'
    `;
    await trustHubKey(tx, code.hubId, result.keys.publicKey);
    await dropPeers(tx);
    await tx`delete from federation_link`;
    await tx`
      insert into federation_link (hub_id, hub_name, hub_url, ca_pem, allow_private, state,
        continuity, contact_at, heartbeat_seconds, next_at, recovery_key, recovered_at)
      values (${code.hubId}, ${result.answer.hubName}, ${code.url}, ${input.caPem},
        ${input.allowPrivate}, 'enrolling', ${result.answer.continuity ?? null}, now(),
        ${result.answer.heartbeatSeconds}, now() + interval '5 seconds',
        ${result.answer.recovery?.key ?? null}, ${result.answer.recovery?.at ?? 0})
    `;
    await writeDelegation(tx, actor, delegation);
  });
  await recordFederationEvent(sql, {
    sourceId: known.instanceId,
    targetId: code.hubId,
    actor: actor.name,
    operation: "link.join",
    outcome: "ok",
  });
  return { ok: true };
}

/** Ends the link here, at once. The Hub is told when it can be reached; nothing waits for it. */
export async function leave(
  sql: Sql,
  actor: Actor,
  options: Options = {},
): Promise<Outcome<{ told: boolean }>> {
  const [link] = await sql<LinkRow>`
    update federation_link set state = 'disconnected', reason = '', paused = false, error = ''
    where state not in ('revoked', 'disconnected')
    returning *
  `;
  if (!link) return { ok: false, error: "Esta instancia no está vinculada." };
  await sql`delete from federation_delegation`;
  await closeInbox(sql);
  await dropPeers(sql);
  await recordFederationEvent(sql, {
    targetId: link.hub_id,
    actor: actor.name,
    operation: "link.leave",
    outcome: "ok",
  });
  try {
    const identity = await readIdentity(sql, options.dir);
    if (identity?.state !== "ready") return { ok: true, told: false };
    const hub = await hubOf(sql, link);
    await ask(sql, identity, hub, "disconnect", {}, options.transport ?? callHub);
    return { ok: true, told: true };
  } catch {
    return { ok: true, told: false };
  }
}

// What the local administrator decides ----------------------------------------------------------

/** One of each, and with approval wherever it is always asked. */
function clean(items: readonly Delegated[]): Delegated[] {
  const chosen = new Map<Capability, boolean>();
  for (const { capability, approval } of items) {
    if (!isCapability(capability)) continue;
    const rule = CAPABILITIES[capability].approval;
    chosen.set(capability, rule === "always" || (rule === "optional" && approval));
  }
  return [...chosen].map(([capability, approval]) => ({ capability, approval }));
}

async function writeDelegation(
  sql: Sql,
  actor: Actor,
  items: Delegated[],
  { organizations, until }: Limits = NO_LIMITS,
): Promise<void> {
  await sql`delete from federation_delegation`;
  const orgs = organizations && JSON.stringify([...new Set(organizations)]);
  const expires = until === null ? null : new Date(until).toISOString();
  for (const { capability, approval } of items)
    await sql`
      insert into federation_delegation (capability, approval, org_ids, expires_at, granted_by)
      values (${capability}, ${approval}, ${limitable(capability) ? orgs : null}::jsonb,
        ${expires}::timestamptz, ${actor.name})
    `;
}

/** What is delegated now: what ended by its date is no longer there. */
export async function listDelegation(sql: Sql): Promise<Required<Delegated>[]> {
  const rows = await sql<{
    capability: Capability;
    approval: boolean;
    limited: boolean;
    expires_at: Date | null;
  }>`
    select capability, approval, org_ids is not null as limited, expires_at
    from federation_delegation where expires_at is null or expires_at > now() order by capability
  `;
  return rows
    .filter((row) => isCapability(row.capability))
    .map(({ capability, approval, limited, expires_at }) => ({
      capability,
      approval,
      limited,
      until: expires_at && +new Date(expires_at),
    }));
}

/** The organizations it is limited to, for its screen. */
export async function delegatedOrgs(sql: Sql): Promise<string[] | null> {
  const [row] = await sql<{ org_ids: string[] }>`
    select org_ids from federation_delegation where org_ids is not null limit 1
  `;
  return row?.org_ids ?? null;
}

export async function saveDelegation(
  sql: Sql,
  actor: Actor,
  items: Delegated[],
  limits: Limits = NO_LIMITS,
): Promise<Outcome> {
  const wanted = clean(items);
  if (limits.organizations && wanted.some((item) => reachesAll(item.capability)))
    return {
      ok: false,
      error: "Administrar roles alcanza a toda la instancia: no se puede limitar a organizaciones.",
    };
  if (limits.until !== null && limits.until <= Date.now())
    return { ok: false, error: "Esa fecha ya pasó." };
  const [link] = await sql.transaction(async (tx) => {
    const held = await tx<LinkRow>`
      select * from federation_link where state not in ('revoked', 'disconnected') for update
    `;
    if (held.length) await writeDelegation(tx, actor, wanted, limits);
    return held;
  });
  if (!link) return { ok: false, error: "Esta instancia no está vinculada." };
  await recordFederationEvent(sql, {
    targetId: link.hub_id,
    actor: actor.name,
    operation: "link.delegation",
    resource: wanted.map((item) => item.capability.replace("federation.", "")).join(" "),
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

export async function pause(sql: Sql, actor: Actor, paused: boolean): Promise<Outcome> {
  const [link] = await sql<LinkRow>`
    update federation_link set paused = ${paused}
    where state not in ('revoked', 'disconnected') and paused <> ${paused}
    returning *
  `;
  if (!link) return { ok: false, error: "Ese cambio no es posible en el estado actual." };
  await recordFederationEvent(sql, {
    targetId: link.hub_id,
    actor: actor.name,
    operation: paused ? "link.pause" : "link.resume",
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

/** The Hub hears of it in the next heartbeat, which does not wait for its hour. */
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

/** A new key, announced to the Hub in the next heartbeat (tend). */
export async function rotateNodeKey(
  sql: Sql,
  actor: Actor,
  options: Options = {},
): Promise<Outcome> {
  const identity = await readIdentity(sql, options.dir);
  const link = await readLink(sql);
  if (
    identity?.state !== "ready" ||
    !link ||
    (link.state !== "active" && link.state !== "enrolling")
  )
    return { ok: false, error: "Ese cambio no es posible en el estado actual." };
  prepareNextKey(options.dir);
  await recordFederationEvent(sql, {
    sourceId: identity.instanceId,
    actor: actor.name,
    operation: "link.key",
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

// The heartbeat ---------------------------------------------------------------------------------

/** Doubling from one second to five minutes, at random within it: not all the nodes at once. */
export function waitAfter(failures: number, chance = Math.random()): number {
  return Math.max(1, chance * Math.min(MAX_WAIT_SECONDS, 2 ** Math.min(failures, 20)));
}

/**
 * Talks to the Hub if it is time. Of several replicas, and of several calls, one does it: the
 * value the Hub hands over in each heartbeat allows for no other. Returns whether it did.
 */
export async function tend(sql: Sql, options: Options = {}): Promise<boolean> {
  const owner = crypto.randomUUID();
  const [link] = await sql<LinkRow>`
    update federation_link
    set lease_owner = ${owner}, lease_until = now() + ${LEASE}::interval,
      next_at = now() + ${LEASE}::interval
    where state not in ('revoked', 'disconnected') and next_at <= now()
      and (lease_until is null or lease_until < now())
    returning *
  `;
  if (!link) return false;
  try {
    const identity = await readIdentity(sql, options.dir);
    if (identity?.state !== "ready") throw new HubRefused("no_key");
    const self = await finishRotation(sql, identity, link, options);
    const hub = await hubOf(sql, link);
    const measured =
      link.state === "active" && !link.paused && options.measure
        ? await options.measure(sql, await listDelegation(sql))
        : null;
    // Read again: it may have been decided a moment ago, while it was measured.
    const [paused, delegation] = [(await readLink(sql))?.paused ?? true, await listDelegation(sql)];
    const policies =
      link.state === "active" && !paused && options.policies
        ? await policiesToTell(sql, options.policies)
        : undefined;
    const people =
      link.state === "active" && !paused && options.people
        ? await peopleToTell(sql, self, options.people)
        : undefined;
    const update = link.state === "active" && !paused ? await planToTell(sql) : undefined;
    const report = measured && !paused ? delegatedOnly(measured, delegation) : null;
    const beat = () =>
      ask(
        sql,
        self,
        hub,
        "heartbeat",
        {
          name: identity.name,
          software: options.software ?? "",
          paused,
          delegation,
          continuity: link.continuity,
          report,
          policies,
          people,
          data: options.data,
          update,
        },
        options.transport ?? callHub,
      );
    const { answer, keys } = await beat().catch(async (error: unknown) => {
      if (!(error instanceof HubRefused) || error.code !== "unknown_key") throw error;
      if (!(await showChain(sql, self, hub, options))) throw error;
      return beat();
    });
    await followHub(sql, hub, keys);
    await settle(sql, owner, link, answer, report);
    if (options.policies && policies && answer.policies && answer.trust === "active")
      await takePolicies(sql, link, answer, keys.publicKey, options.policies);
    if (options.people && people && answer.people && answer.trust === "active")
      await receivePeople(sql, self, people, answer.people, options.people);
  } catch (error) {
    const failures = link.failures + 1;
    await sql`
      update federation_link set error = ${reasonOf(error)}, failures = ${failures},
        next_at = now() + ${`${waitAfter(failures)} seconds`}::interval,
        lease_owner = null, lease_until = null
      where lease_owner = ${owner}
    `;
  }
  return true;
}

/** The policies that came with the answer. If something changed, the Hub hears it at once. */
async function takePolicies(
  sql: Sql,
  link: LinkRow,
  answer: HubAnswer,
  publicKey: string,
  effects: PolicyEffects,
): Promise<void> {
  const hub = { id: link.hub_id, name: answer.hubName, publicKey };
  const news = await receivePolicies(sql, hub, answer.policies!);
  const applied = await enforce(sql, effects);
  if (news) await tellPending(sql, effects, hub.name);
  if (news || applied) await soon(sql);
}

/** What the Hub says about the trust. Leaving or suspending here is not undone by it. */
async function settle(
  sql: Sql,
  owner: string,
  link: LinkRow,
  answer: HubAnswer,
  report: Report | null,
): Promise<void> {
  const state: LinkState = answer.trust === "pending" ? "enrolling" : answer.trust;
  const ended = ENDED.includes(state);
  const saved = await sql.transaction(async (tx) => {
    const rows = await tx`
      update federation_link set state = ${state}, reason = ${answer.reason},
        hub_name = ${answer.hubName}, continuity = coalesce(${answer.continuity ?? null}, continuity),
        contact_at = now(), error = '', failures = 0,
        -- Taken once: whoever stole the key of the Hub cannot put another in its place.
        recovered_at = case when recovery_key is null then ${answer.recovery?.at ?? 0}::bigint
          else recovered_at end,
        recovery_key = coalesce(recovery_key, ${answer.recovery?.key ?? null}),
        report = ${report && JSON.stringify(report)}::jsonb, heartbeat_seconds = ${answer.heartbeatSeconds},
        -- Unless something was decided meanwhile (soon).
        next_at = case when next_at <= now() then now()
          else now() + ${`${answer.heartbeatSeconds} seconds`}::interval end,
        lease_owner = null, lease_until = null
      where lease_owner = ${owner} and state <> 'disconnected'
      returning 1 as done
    `;
    if (rows.length && ended) {
      await tx`delete from federation_delegation`;
      await closeInbox(tx);
      await dropPeers(tx);
    }
    return rows.length > 0;
  });
  if (!saved || state === link.state) return;
  await recordFederationEvent(sql, {
    sourceId: link.hub_id,
    operation: `link.${state}`,
    outcome: "ok",
    reason: answer.reason,
  });
}

/**
 * The Hub does not know the key of this instance: if it was restored from a copy, it may know one
 * from before. It is shown how that one led to this. False when there is nothing to show.
 */
async function showChain(sql: Sql, self: Ready, hub: KnownHub, options: Options): Promise<boolean> {
  const rows = await sql<{ certificate: string }>`
    select certificate from federation_key
    where instance_id = ${self.instanceId} and certificate is not null
    order by created_at desc limit ${MOST_CERTIFICATES}
  `;
  if (!rows.length) return false;
  const proof = newKeyProof(self.key, hub.id, self.instanceId);
  const chain = rows.map((row) => row.certificate).reverse();
  const payload = { publicKey: self.key.publicKey, proof, chain };
  await ask(sql, self, hub, "keys", payload, options.transport ?? callHub);
  return true;
}

/** Announces the key that waits, signed by the old one, and only then uses it. */
async function finishRotation(
  sql: Sql,
  identity: Ready,
  link: LinkRow,
  options: Options,
): Promise<Ready> {
  if (!nextKeyWaits(options.dir)) return identity;
  const next = prepareNextKey(options.dir);
  if (next.id !== identity.key.id) {
    const hub = await hubOf(sql, link);
    const { answer } = await ask(
      sql,
      identity,
      hub,
      "keys",
      {
        publicKey: next.publicKey,
        proof: newKeyProof(next, link.hub_id, identity.instanceId),
      },
      options.transport ?? callHub,
    );
    // The Hub takes no key then: the old one goes on.
    if (answer.trust !== "active" && answer.trust !== "enrolling") return identity;
  }
  const certificate =
    next.id === identity.key.id
      ? undefined
      : await certifyKey(identity.instanceId, identity.key, next);
  await adoptKey(sql, identity.instanceId, next, {
    dir: options.dir,
    certificate,
    reason: "rotated",
  });
  return { ...identity, key: next };
}

// What the screens show -------------------------------------------------------------------------

export type NodeLink = {
  hubId: string;
  hubName: string;
  hubUrl: string;
  hubKeyId: string;
  state: LinkState;
  reason: string;
  paused: boolean;
  contactAt: number | null;
  error: string;
  /** What the Hub was told with the last heartbeat. */
  report: Report | null;
};

export async function showLink(sql: Sql): Promise<NodeLink | null> {
  const link = await readLink(sql);
  if (!link) return null;
  return {
    hubId: link.hub_id,
    hubName: link.hub_name,
    hubUrl: link.hub_url,
    hubKeyId: await hubKeyOf(sql, link.hub_id).then(keyIdOf, () => ""),
    state: link.state,
    reason: link.reason,
    paused: link.paused,
    contactAt: link.contact_at ? +new Date(link.contact_at) : null,
    error: link.error && explain(link.error),
    report: link.report ? reportSchema.parse(link.report) : null,
  };
}

export type { Identity };

/** What went wrong with the Hub, for the administrator. */
export function explain(code: string): string {
  return (
    {
      not_found: "No se encontró el servidor del Hub.",
      forbidden_address: "Esa dirección no se puede usar como Hub.",
      private_address:
        "El Hub está en una red privada. Si es la tuya, marca que el Hub está en tu red y repite.",
      certificate:
        "El certificado del Hub no es válido para ese nombre. Si es de una autoridad propia, pega su certificado.",
      timeout: "El Hub no respondió a tiempo.",
      connection: "No se pudo contactar con el Hub.",
      invalid_invite: "La invitación venció, ya se usó o se canceló. Pide otra al Hub.",
      duplicate_instance:
        "El Hub ya conoce esta instancia. Su administrador tiene que revocarla antes de vincularla otra vez.",
      clock_skew: "La hora de este servidor y la del Hub no coinciden. Corrige la que esté mal.",
      incompatible_protocol: "Este Grafito y el Hub tienen versiones que no se entienden.",
      unknown_key: "El Hub no reconoce la clave de esta instancia.",
      rate_limited: "Demasiados intentos. Espera un minuto.",
      busy: "El Hub no puede atender ahora.",
      no_key: "Falta la clave de esta instancia. Vincúlala otra vez con un código nuevo.",
    }[code] ?? "El Hub dio una respuesta que no se entiende."
  );
}
