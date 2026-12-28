import { sign, verify } from "node:crypto";
import { CompactSign, compactVerify, decodeProtectedHeader } from "jose";
import type { Sql } from "@/lib/db";
import type { FederationErrorCode } from "../../domain/federation/errors.ts";
import {
  type FederationMessage,
  MESSAGE_SECONDS,
  messageSchema,
  PROTOCOL_VERSION,
  type Read,
  readMessage,
  REQUEST_BYTES,
} from "../../domain/federation/message.ts";
import { certificateSchema } from "../../domain/federation/trust-messages.ts";
import { type InstanceKey, keyIdOf, publicKeyOf } from "./instance-key.ts";

/**
 * Every message between instances is a compact JWS (RFC 7515) signed with Ed25519, over TLS. TLS
 * ends in a proxy outside Grafito, so the signature, and not the connection, says who speaks.
 */

/** The only algorithm accepted: what the message says about it is never asked. */
const ALGORITHM = "EdDSA";
const TYPE = "grafito-federation+jws";

export type Outgoing = Pick<FederationMessage, "targetInstanceId" | "path" | "payload"> &
  Partial<
    Pick<
      FederationMessage,
      "correlationId" | "operation" | "operationVersion" | "idempotencyKey" | "actor"
    >
  >;

export async function signMessage(
  from: { instanceId: string; key: InstanceKey },
  message: Outgoing,
  now = Date.now(),
): Promise<string> {
  // The same check the other side makes: a message it would refuse is not sent.
  const whole = messageSchema.parse({
    correlationId: crypto.randomUUID(),
    ...message,
    protocolVersion: PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    sourceInstanceId: from.instanceId,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + MESSAGE_SECONDS * 1000).toISOString(),
  });
  return new CompactSign(new TextEncoder().encode(JSON.stringify(whole)))
    .setProtectedHeader({ alg: ALGORITHM, typ: TYPE, kid: from.key.id })
    .sign(from.key.privateKey);
}

async function findKey(sql: Sql, id: string, now: number) {
  const [row] = await sql<{ instance_id: string; public_key: string }>`
    select instance_id, public_key from federation_key
    where key_id = ${id}
      and (state = 'active' or (state = 'retiring' and retire_at > ${new Date(now).toISOString()}))
  `;
  return row && { instanceId: row.instance_id, publicKey: row.public_key };
}

/**
 * Checks a message in this order: size, key, signature, shape, addressee, time and that it was not
 * received before. Whether that instance may do what it asks is for the caller.
 */
export async function verifyMessage(
  sql: Sql,
  token: string,
  expected: {
    target: string;
    path: string;
    maxBytes?: number;
    now?: number;
    /** A key that is not in the table yet: an instance that enrolls, or the Hub it enrolls in. */
    known?: { instanceId: string; publicKey: string };
  },
): Promise<Read> {
  const refuse = (code: FederationErrorCode): Read => ({ ok: false, code });
  if (token.length > (expected.maxBytes ?? REQUEST_BYTES)) return refuse("too_large");

  let kid: string;
  try {
    const header = decodeProtectedHeader(token);
    if (header.typ !== TYPE || !/^[0-9a-f]{64}$/.test(header.kid ?? ""))
      return refuse("invalid_message");
    kid = header.kid!;
  } catch {
    return refuse("invalid_message");
  }
  const now = expected.now ?? Date.now();
  const known = expected.known
    ? keyIdOf(expected.known.publicKey) === kid && expected.known
    : await findKey(sql, kid, now);
  if (!known) return refuse("unknown_key");

  let payload: Uint8Array;
  try {
    ({ payload } = await compactVerify(token, publicKeyOf(known.publicKey), {
      algorithms: [ALGORITHM],
    }));
  } catch {
    return refuse("bad_signature");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    return refuse("invalid_message");
  }
  const read = readMessage(value, {
    source: known.instanceId,
    target: expected.target,
    path: expected.path,
    now,
  });
  if (!read.ok) return read;

  // Last, so that nobody without a key can fill the table.
  const first = await sql`
    insert into federation_nonce (key_id, message_id, expires_at)
    values (${kid}, ${read.message.messageId}, ${read.message.expiresAt})
    on conflict do nothing
    returning message_id
  `;
  return first.length ? read : refuse("replayed");
}

/** Forgets the messages that are refused by their time anyway, with room for another clock. */
export async function sweepNonces(sql: Sql): Promise<void> {
  await sql`delete from federation_nonce where expires_at < now() - interval '5 minutes'`;
}

const KEY_TYPE = "grafito-federation-key+jws";
/** The last ones: whoever is further behind is linked again. */
export const MOST_CERTIFICATES = 20;

/** The old key says which one follows it. */
export function certifyKey(instanceId: string, old: InstanceKey, next: InstanceKey) {
  return new CompactSign(
    new TextEncoder().encode(JSON.stringify({ instanceId, publicKey: next.publicKey })),
  )
    .setProtectedHeader({ alg: ALGORITHM, typ: KEY_TYPE, kid: old.id })
    .sign(old.privateKey);
}

const RECOVERY_TYPE = "grafito-federation-recovery+jws";

/** `at` grows with each use, so that an old one does not bring back a key that was left. */
export function certifyRecovery(
  instanceId: string,
  recovery: InstanceKey,
  next: InstanceKey,
  at: number,
) {
  return new CompactSign(
    new TextEncoder().encode(JSON.stringify({ instanceId, publicKey: next.publicKey, at })),
  )
    .setProtectedHeader({ alg: ALGORITHM, typ: RECOVERY_TYPE, kid: recovery.id })
    .sign(recovery.privateKey);
}

/** What one instance knows of the keys of another. `recoveryKey`: of its recovery code, public. */
export type KnownKeys = {
  publicKey: string;
  recoveryKey?: string | null;
  /** The last use of the recovery code that was followed. */
  recoveredAt?: number;
};
export type Step = { publicKey: string; recoveredAt: number; certificate: string };

/**
 * From a known key to the present one, by the certificates that follow from what is known: signed
 * by the last key, or by the recovery code. The others say nothing and are left out; one that
 * should follow and does not hold is an error.
 */
export async function followKeys(
  instanceId: string,
  known: KnownKeys,
  certificates: readonly string[],
): Promise<Step[]> {
  let { publicKey, recoveredAt = 0 } = known;
  const steps: Step[] = [];
  for (const certificate of certificates.slice(-MOST_CERTIFICATES)) {
    const { kid, typ } = decodeProtectedHeader(certificate);
    const byCode =
      typ === RECOVERY_TYPE && !!known.recoveryKey && kid === keyIdOf(known.recoveryKey);
    if (!byCode && !(typ === KEY_TYPE && kid === keyIdOf(publicKey))) continue;
    const signer = byCode ? known.recoveryKey! : publicKey;
    const { payload } = await compactVerify(certificate, publicKeyOf(signer), {
      algorithms: [ALGORITHM],
    });
    const next = certificateSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
    if (next.instanceId !== instanceId) throw new Error("the key of another instance");
    if (byCode && next.at <= recoveredAt) continue;
    if (byCode) recoveredAt = next.at;
    publicKey = next.publicKey;
    steps.push({ publicKey, recoveredAt, certificate });
  }
  return steps;
}

/**
 * What an instance says to another one, or to anybody, apart from the messages: it can be checked
 * long after. Each kind has its type, so that none passes for another.
 */
const STATEMENTS = {
  policy: "grafito-policy+jws",
  card: "grafito-federation-card+jws",
  person: "grafito-federation-person+jwt",
  search: "grafito-federation-search+jwt",
  news: "grafito-federation-news+jwt",
  calendar: "grafito-federation-calendar+jwt",
  work: "grafito-federation-work+jwt",
  ending: "grafito-federation-ending+jws",
  ended: "grafito-federation-ended+jws",
  offer: "grafito-federation-offer+jws",
  withdrawal: "grafito-federation-withdrawal+jws",
} as const;
export type Statement = keyof typeof STATEMENTS;

export function signStatement(key: InstanceKey, kind: Statement, text: string): Promise<string> {
  return new CompactSign(new TextEncoder().encode(text))
    .setProtectedHeader({ alg: ALGORITHM, typ: STATEMENTS[kind], kid: key.id })
    .sign(key.privateKey);
}

/** The text of a statement of that kind signed with that key. Throws if it is not. */
export async function openStatement(
  token: string,
  kind: Statement,
  publicKey: string,
): Promise<string> {
  const { payload, protectedHeader } = await compactVerify(token, publicKeyOf(publicKey), {
    algorithms: [ALGORITHM],
  });
  if (protectedHeader.typ !== STATEMENTS[kind]) throw new Error(`not a ${kind}`);
  return new TextDecoder("utf-8", { fatal: true }).decode(payload);
}

/** A policy, signed by itself. */
export const signPolicy = (key: InstanceKey, document: string) =>
  signStatement(key, "policy", document);
export const openPolicy = (token: string, publicKey: string) =>
  openStatement(token, "policy", publicKey);

const proofText = (hubId: string, instanceId: string, keyId: string) =>
  Buffer.from(`grafito-federation-new-key\n${hubId}\n${instanceId}\n${keyId}`);

/** What a new key signs to show that whoever announces it holds it. */
export function newKeyProof(key: InstanceKey, hubId: string, instanceId: string): string {
  return sign(null, proofText(hubId, instanceId, key.id), key.privateKey).toString("base64url");
}

export function newKeyProved(
  publicKey: string,
  hubId: string,
  instanceId: string,
  proof: string,
): boolean {
  return verify(
    null,
    proofText(hubId, instanceId, keyIdOf(publicKey)),
    publicKeyOf(publicKey),
    Buffer.from(proof, "base64url"),
  );
}
