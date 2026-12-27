import { z } from "zod";
import { isCapability } from "./capabilities.ts";
import { assignedSchema, heldSchema, POLICIES_PER_NODE } from "./policies.ts";
import { peopleNewsSchema, peopleToldSchema } from "./people.ts";
import { OPERATION_STATES } from "./operations.ts";
import { reportSchema } from "./report.ts";
import { TRUST_STATES } from "./trust.ts";
import { migrationSchema, planSchema } from "./updates.ts";

/** What the messages of the trust carry (src/server/federation/hub.ts and node.ts). */

const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const proof = z.string().regex(/^[A-Za-z0-9_-]{43,86}$/);
const continuity = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Capabilities of a newer version are left out instead of refusing the rest. */
export const delegationSchema = z
  .array(
    z.object({
      capability: z.string().max(80),
      approval: z.boolean(),
      /** Only in some organizations, and until when: for the Hub to show, which is not told more. */
      limited: z.boolean().default(false),
      until: z.number().nullable().default(null),
    }),
  )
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
  /** Only when policies are delegated: those it holds, and how each rule stands. */
  policies: z.array(heldSchema).max(POLICIES_PER_NODE).optional().catch(undefined),
  /** Only when its people may visit other instances, or theirs come here (people.ts). */
  people: peopleToldSchema.optional().catch(undefined),
  /** The last migration it knows, and the plan of its update while asking for one is delegated. */
  data: migrationSchema.optional().catch(undefined),
  update: planSchema.optional().catch(undefined),
});

/** `chain`: when the Hub, restored from a copy, does not know the key that signs this. */
export const newKeySchema = z.object({
  publicKey,
  proof,
  chain: z.array(z.string().max(1000)).max(20).default([]),
});

/** In every message: the key of the Hub the node knows, to be told how the present one follows. */
export const askedSchema = z.object({ hubKey: z.string().regex(/^[0-9a-f]{64}$/) });

// Operations (operations.ts) --------------------------------------------------------------------

const actor = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(120),
  secondFactor: z.boolean(),
});
export type RemoteActor = z.infer<typeof actor>;

/** One operation on its way to the node. `id` is also its idempotency key. */
const workSchema = z.object({
  id: z.uuid(),
  correlationId: z.uuid(),
  operation: z.string().max(80),
  version: z.number().int().min(1).max(999),
  expiresAt: z.iso.datetime(),
  actor,
  input: z.record(z.string(), z.unknown()),
});
export type Work = z.infer<typeof workSchema>;

/** At most this many in one answer, so that ten of the largest fit in it. */
export const WORK_AT_ONCE = 10;

export const answersSchema = z.object({
  answers: z
    .array(
      z.object({
        id: z.uuid(),
        state: z.enum(OPERATION_STATES).exclude(["pending", "dispatched"]),
        /** Why not: a code of errors.ts or operations, and a sentence for a person. */
        code: z.string().max(40).default(""),
        message: z.string().max(400).default(""),
        result: z.record(z.string(), z.unknown()).nullable().default(null),
      }),
    )
    .min(1)
    .max(WORK_AT_ONCE),
});
export type NodeAnswer = z.infer<typeof answersSchema>["answers"][number];

/** Every signed answer of the Hub says how the trust stands. */
export const answerSchema = z.object({
  trust: z.enum(TRUST_STATES),
  reason: z.string().max(80).default(""),
  hubName: z.string().max(80).default(""),
  continuity: continuity.optional(),
  heartbeatSeconds: z.number().int().min(5).max(3600).default(60),
  /** The public half of the Hub's recovery code, and when it was last used. */
  recovery: z
    .object({ key: publicKey, at: z.number().int().nonnegative() })
    .optional()
    .catch(undefined),
  /** To a heartbeat: all the policies of the node. Without the list there is no news of them. */
  policies: z.array(assignedSchema).max(POLICIES_PER_NODE).optional().catch(undefined),
  people: peopleNewsSchema.optional().catch(undefined),
  /** To a poll: what to do, what is no longer wanted, and what the Hub lost track of. */
  work: z.array(workSchema).max(WORK_AT_ONCE).default([]),
  cancel: z.array(z.uuid()).max(100).default([]),
  check: z.array(z.uuid()).max(100).default([]),
  /** To the answers: those it has now. */
  taken: z.array(z.uuid()).max(WORK_AT_ONCE).default([]),
});
export type HubAnswer = z.infer<typeof answerSchema>;

export const certificateSchema = z.object({
  instanceId: z.uuid(),
  publicKey,
  /** When it was the recovery code that signed it. */
  at: z.number().int().nonnegative().default(0),
});
