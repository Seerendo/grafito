import { z } from "zod";
import { isCapability } from "./capabilities.ts";
import { reportSchema } from "./report.ts";
import { TRUST_STATES } from "./trust.ts";

/** What the messages of the trust carry (src/server/federation/hub.ts and node.ts). */

const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const proof = z.string().regex(/^[A-Za-z0-9_-]{43,86}$/);
const continuity = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Capabilities of a newer version are left out instead of refusing the rest. */
export const delegationSchema = z
  .array(z.object({ capability: z.string().max(80), approval: z.boolean() }))
  .max(64)
  .transform((items) => items.filter((item) => isCapability(item.capability)));

export const enrollSchema = z.object({
  publicKey,
  inviteId: z.uuid(),
  proof,
  name: z.string().trim().max(80),
  software: z.string().max(40),
  delegation: delegationSchema,
});

export const heartbeatSchema = z.object({
  name: z.string().trim().max(80),
  software: z.string().max(40),
  paused: z.boolean(),
  delegation: delegationSchema,
  continuity: continuity.nullable(),
  /** Only when the trust is active. One that is not understood does not stop the heartbeat. */
  report: reportSchema.nullable().catch(null).default(null),
});

export const newKeySchema = z.object({ publicKey, proof });

/** In every message: the key of the Hub the node knows, to be told how the present one follows. */
export const askedSchema = z.object({ hubKey: z.string().regex(/^[0-9a-f]{64}$/) });

/** Every signed answer of the Hub says how the trust stands. */
export const answerSchema = z.object({
  trust: z.enum(TRUST_STATES),
  reason: z.string().max(80).default(""),
  hubName: z.string().max(80).default(""),
  continuity: continuity.optional(),
  heartbeatSeconds: z.number().int().min(5).max(3600).default(60),
});
export type HubAnswer = z.infer<typeof answerSchema>;

export const certificateSchema = z.object({ instanceId: z.uuid(), publicKey });
