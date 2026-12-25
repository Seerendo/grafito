import { z } from "zod";
import type { FederationErrorCode } from "./errors.ts";

/**
 * What two instances say to each other, before it is signed and after its signature was checked
 * (src/server/federation/signing.ts). Nothing here trusts the message: the instance it comes from
 * is the owner of the key, and `sourceInstanceId` is only compared with it.
 */

export const PROTOCOL_VERSION = "1.0";
/** How long a message lives, and how far apart two clocks may be. */
export const MESSAGE_SECONDS = 60;
/** The largest signed request and the largest signed answer. */
export const REQUEST_BYTES = 64 * 1024;
export const ANSWER_BYTES = 256 * 1024;
/** What a node answers to the Hub, or says of its policies, may be as large as an answer. */
export const requestBytes = (action: string) =>
  action === "answers" || action === "heartbeat" ? ANSWER_BYTES : REQUEST_BYTES;

const time = z.iso.datetime();

/** Unknown fields are dropped, so a newer minor version can add some. */
export const messageSchema = z.object({
  protocolVersion: z.string().regex(/^\d{1,3}\.\d{1,3}$/),
  messageId: z.uuid(),
  correlationId: z.uuid(),
  sourceInstanceId: z.uuid(),
  targetInstanceId: z.uuid(),
  path: z.string().regex(/^\/api\/federation\/v\d{1,3}\/[a-z/-]{1,80}$/),
  operation: z
    .string()
    .regex(/^[a-z]+(\.[a-z_]+){1,3}$/)
    .max(80)
    .optional(),
  operationVersion: z.number().int().min(1).max(999).optional(),
  issuedAt: time,
  expiresAt: time,
  idempotencyKey: z.uuid().optional(),
  /** The person, as the other instance says: nobody here is impersonated with it. */
  actor: z
    .object({
      id: z.string().min(1).max(80),
      name: z.string().max(120),
      secondFactor: z.boolean(),
    })
    .optional(),
  payload: z.record(z.string(), z.unknown()),
});

export type FederationMessage = z.infer<typeof messageSchema>;

export type Read =
  { ok: true; message: FederationMessage } | { ok: false; code: FederationErrorCode };

/** Two versions talk when their first number is the same. */
export function compatible(version: string): boolean {
  return version.split(".")[0] === PROTOCOL_VERSION.split(".")[0];
}

/** Reads a message whose signature is good: its shape, who it is from and for, and its time. */
export function readMessage(
  value: unknown,
  expected: { source: string; target: string; path: string; now: number },
): Read {
  const refuse = (code: FederationErrorCode): Read => ({ ok: false, code });
  // Before the shape, which another major version may have changed.
  const version = (value as { protocolVersion?: unknown } | null)?.protocolVersion;
  if (typeof version === "string" && /^\d{1,3}\.\d{1,3}$/.test(version) && !compatible(version))
    return refuse("incompatible_protocol");

  const parsed = messageSchema.safeParse(value);
  if (!parsed.success) return refuse("invalid_message");
  const message = parsed.data;
  if (message.sourceInstanceId !== expected.source) return refuse("bad_signature");
  if (message.targetInstanceId !== expected.target || message.path !== expected.path)
    return refuse("invalid_message");

  const issued = Date.parse(message.issuedAt);
  const expires = Date.parse(message.expiresAt);
  const life = MESSAGE_SECONDS * 1000;
  if (expires <= issued || expires - issued > life) return refuse("invalid_message");
  if (Math.abs(expected.now - issued) > life) return refuse("clock_skew");
  if (expected.now >= expires) return refuse("expired");
  return { ok: true, message };
}
