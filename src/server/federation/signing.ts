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
import { type InstanceKey, publicKeyOf } from "./instance-key.ts";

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

/**
 * Checks a message in this order: size, key, signature, shape, addressee, time and that it was not
 * received before. Whether that instance may do what it asks is for the caller.
 */
export async function verifyMessage(
  sql: Sql,
  token: string,
  expected: { target: string; path: string; maxBytes?: number; now?: number },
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
  const [known] = await sql<{ instance_id: string; public_key: string }>`
    select instance_id, public_key from federation_key
    where key_id = ${kid}
      and (state = 'active' or (state = 'retiring' and retire_at > ${new Date(now).toISOString()}))
  `;
  if (!known) return refuse("unknown_key");

  let payload: Uint8Array;
  try {
    ({ payload } = await compactVerify(token, publicKeyOf(known.public_key), {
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
    source: known.instance_id,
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
