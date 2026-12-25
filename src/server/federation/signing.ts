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

/** The old key says which one follows it. */
export function certifyKey(instanceId: string, old: InstanceKey, next: InstanceKey) {
  return new CompactSign(
    new TextEncoder().encode(JSON.stringify({ instanceId, publicKey: next.publicKey })),
  )
    .setProtectedHeader({ alg: ALGORITHM, typ: KEY_TYPE, kid: old.id })
    .sign(old.privateKey);
}

/** From a known key, through what each one signed about the next, to the present one. */
export async function followKeys(
  instanceId: string,
  publicKey: string,
  certificates: readonly string[],
): Promise<string> {
  let current = publicKey;
  for (const certificate of certificates) {
    const { payload, protectedHeader } = await compactVerify(certificate, publicKeyOf(current), {
      algorithms: [ALGORITHM],
    });
    if (protectedHeader.typ !== KEY_TYPE) throw new Error("not a key certificate");
    const next = certificateSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
    if (next.instanceId !== instanceId) throw new Error("the key of another instance");
    current = next.publicKey;
  }
  return current;
}

const POLICY_TYPE = "grafito-policy+jws";

/** A policy, signed by itself: it can be checked long after the message that brought it. */
export function signPolicy(key: InstanceKey, document: string): Promise<string> {
  return new CompactSign(new TextEncoder().encode(document))
    .setProtectedHeader({ alg: ALGORITHM, typ: POLICY_TYPE, kid: key.id })
    .sign(key.privateKey);
}

/** The text of a policy signed with that key. Throws if it is not. */
export async function openPolicy(token: string, publicKey: string): Promise<string> {
  const { payload, protectedHeader } = await compactVerify(token, publicKeyOf(publicKey), {
    algorithms: [ALGORITHM],
  });
  if (protectedHeader.typ !== POLICY_TYPE) throw new Error("not a policy");
  return new TextDecoder("utf-8", { fatal: true }).decode(payload);
}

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
