import { z } from "zod";
import { ACTIONS, type ClassPolicy, LEVELS } from "../classification.ts";
import { allowedSessionTtl } from "../session.ts";

/**
 * What a policy of a Hub may say. A rule asks for a minimum: the node compares it with what it has,
 * and where Grafito has a setting for it, puts it on top of that setting without touching it, so
 * the stricter of both always counts and withdrawing the policy gives the local one back. What
 * would delete something, or needs a person, is only checked.
 */

const days = (min: number, max: number) => z.number().int().min(min).max(max);

/** Each thing a level of classification may allow. */
const CELLS: ReadonlySet<string> = new Set(
  LEVELS.flatMap((level) => ACTIONS.map((action) => `${level}.${action}`)),
);

/** `apply`: Grafito can make it hold. The rest are only compared. */
export const RULES = {
  /** Seconds a session lasts at most. */
  "session.max": { apply: true, value: z.number().int().refine(allowedSessionTtl) },
  /** Days the audit is kept at least. */
  "audit.keep": { apply: true, value: days(7, 3650) },
  /** What a level of classification does not allow: "restricted.mcp". */
  "classes.forbid": {
    apply: true,
    value: z
      .array(z.string().refine((item) => CELLS.has(item)))
      .min(1)
      .max(LEVELS.length * ACTIONS.length)
      .transform((items) => [...new Set(items)].sort()),
  },
  "antivirus.on": { apply: true, value: z.literal(true) },
  /** Days before untouched documents may be deleted by themselves. */
  "documents.keep": { apply: false, value: days(1, 36_500) },
  "files.encrypted": { apply: false, value: z.literal(true) },
  /** Hours since the last good backup of the database. */
  "backups.every": { apply: false, value: z.number().int().min(1).max(720) },
  "version.min": { apply: false, value: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/) },
  /** Characters of a password. */
  "password.min": { apply: false, value: z.number().int().min(8).max(64) },
  "secondfactor.all": { apply: false, value: z.literal(true) },
  /** Days a token of a person lasts at most. */
  "tokens.max": { apply: false, value: days(1, 3650) },
} as const satisfies Record<string, { apply: boolean; value: z.ZodType }>;

export type RuleName = keyof typeof RULES;
export type RuleValue = number | string | boolean | string[];
/** What was chosen of each rule, by its name. */
export type Values = Partial<Record<RuleName, RuleValue>>;
export const RULE_NAMES = Object.keys(RULES) as RuleName[];

export const isRule = (name: string): name is RuleName => Object.hasOwn(RULES, name);

/** In the order of the forms, and at the end those of a newer version. */
export const inOrder = (names: string[]): string[] => [
  ...RULE_NAMES.filter((name) => names.includes(name)),
  ...names.filter((name) => !isRule(name)),
];

/** The value of a rule, or null when this version does not know the rule or the value. */
export function readRule(name: string, value: unknown): RuleValue | null {
  if (!isRule(name)) return null;
  const read = RULES[name].value.safeParse(value);
  return read.success ? (read.data as RuleValue) : null;
}

export const POLICIES_PER_NODE = 10;
/** Of one policy, with room for those of newer versions. */
const MAX_RULES = 20;
export const DOCUMENT_BYTES = 16 * 1024;

/** What the Hub signs. Rules of a newer version arrive and are said not to be supported. */
export const documentSchema = z.object({
  policyId: z.uuid(),
  version: z.number().int().min(1).max(1_000_000),
  issuer: z.uuid(),
  name: z.string().trim().min(1).max(80),
  issuedAt: z.iso.datetime(),
  startsAt: z.iso.datetime(),
  rules: z
    .record(
      z
        .string()
        .regex(/^[a-z]+\.[a-z]+$/)
        .max(40),
      z.unknown(),
    )
    .refine((rules) => Object.keys(rules).length <= MAX_RULES),
});
export type PolicyDocument = z.infer<typeof documentSchema>;

// What holds on top of the local settings ---------------------------------------------------------

export type Floor = {
  session?: number;
  audit?: number;
  forbid?: string[];
  antivirus?: true;
};

export const floorSchema = z.object({
  session: RULES["session.max"].value.optional().catch(undefined),
  audit: RULES["audit.keep"].value.optional().catch(undefined),
  forbid: RULES["classes.forbid"].value.optional().catch(undefined),
  antivirus: z.literal(true).optional().catch(undefined),
});

/** Of several policies, the strictest of each. */
export function floorOf(all: readonly Values[]): Floor {
  const floor: Floor = {};
  for (const values of all) {
    const session = values["session.max"] as number | undefined;
    const audit = values["audit.keep"] as number | undefined;
    const forbid = values["classes.forbid"] as string[] | undefined;
    if (session !== undefined) floor.session = Math.min(floor.session ?? session, session);
    if (audit !== undefined) floor.audit = Math.max(floor.audit ?? audit, audit);
    if (forbid) floor.forbid = [...new Set([...(floor.forbid ?? []), ...forbid])].sort();
    if (values["antivirus.on"]) floor.antivirus = true;
  }
  return floor;
}

/** What each level allows once the floor counts. It only takes away. */
export function underFloor(policy: ClassPolicy, floor: Floor): ClassPolicy {
  if (!floor.forbid?.length) return policy;
  const closed = new Set(floor.forbid);
  return mapCells(policy, (allowed, cell) => allowed && !closed.has(cell));
}

export function mapCells(
  policy: ClassPolicy,
  change: (allowed: boolean, cell: string) => boolean,
): ClassPolicy {
  return Object.fromEntries(
    LEVELS.map((level) => [
      level,
      Object.fromEntries(
        ACTIONS.map((action) => [action, change(policy[level][action], `${level}.${action}`)]),
      ),
    ]),
  ) as ClassPolicy;
}

/** Whether a value asks for no more than another one of the same rule. */
export function asksNoMore(name: RuleName, next: RuleValue, than: RuleValue): boolean {
  if (name === "session.max") return Number(next) >= Number(than);
  if (name === "audit.keep") return Number(next) <= Number(than);
  if (name === "classes.forbid")
    return (next as string[]).every((cell) => (than as string[]).includes(cell));
  return JSON.stringify(next) === JSON.stringify(than);
}

// Comparing --------------------------------------------------------------------------------------

/** What the node has. Null is "not known", which is neither well nor badly. */
export type Facts = {
  session: number;
  audit: number;
  classes: ClassPolicy;
  antivirus: boolean;
  /** Days until untouched documents are deleted; null in `days` for never. */
  documents: { days: number | null } | null;
  encryption: "on" | "off" | "missing" | null;
  /** Hours since the last good backup. */
  backup: number | null;
  version: string;
  passwordMin: number;
  withoutSecondFactor: number | null;
};

const versionNumber = (text: string) =>
  text
    .split("-")[0]!
    .split(".")
    .reduce((sum, part) => sum * 10_000 + (Number(part) || 0), 0);

/** Whether it holds: null when it is not known, "none" when Grafito has nothing to do it with. */
export function holds(name: RuleName, value: RuleValue, facts: Facts): boolean | null | "none" {
  switch (name) {
    case "session.max":
      return facts.session <= Number(value);
    case "audit.keep":
      return facts.audit >= Number(value);
    case "classes.forbid":
      return (value as string[]).every((cell) => {
        const [level, action] = cell.split(".") as [keyof ClassPolicy, "mcp"];
        return !facts.classes[level][action];
      });
    case "antivirus.on":
      return facts.antivirus;
    case "documents.keep":
      return (
        facts.documents && (facts.documents.days === null || facts.documents.days >= Number(value))
      );
    case "files.encrypted":
      return facts.encryption && facts.encryption === "on";
    case "backups.every":
      return facts.backup === null ? null : facts.backup <= Number(value);
    case "version.min":
      return versionNumber(facts.version) >= versionNumber(String(value));
    case "password.min":
      return facts.passwordMin >= Number(value) ? true : "none";
    case "secondfactor.all":
      return facts.withoutSecondFactor === null ? null : facts.withoutSecondFactor === 0;
    case "tokens.max":
      return "none";
  }
}

/** The figure behind a rule, for whoever reads it; null when there is none. */
export function figure(name: RuleName, facts: Facts): number | null {
  switch (name) {
    case "session.max":
      return facts.session;
    case "audit.keep":
      return facts.audit;
    case "documents.keep":
      return facts.documents?.days ?? null;
    case "backups.every":
      return facts.backup;
    case "password.min":
      return facts.passwordMin;
    case "secondfactor.all":
      return facts.withoutSecondFactor;
    default:
      return null;
  }
}

export const RULE_STATES = [
  /** `by` says whether by itself or because of the policy. */
  "compliant",
  "non_compliant",
  /** Somebody of the node has to accept it, or it has not started. */
  "pending",
  "excepted",
  "not_supported",
  "unknown",
] as const;
export type RuleState = (typeof RULE_STATES)[number];

const exceptionState = z.enum(["asked", "approved", "refused"]);
const time = z.number().int().positive().max(8.64e15);
const ruleName = z.string().max(40);

export const exceptionSchema = z.object({
  rule: ruleName,
  /** When it was asked for: a later request is another one. */
  at: time,
  reason: z
    .string()
    .max(300)
    // Postgres keeps no NUL.
    .transform((text) => text.replaceAll("\0", " "))
    .default(""),
  state: exceptionState.default("asked"),
  until: time.nullable().default(null),
  by: z.string().max(120).default(""),
});
export type Exception = z.infer<typeof exceptionSchema>;

/** What a node says of a policy it holds. */
export const heldSchema = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  rules: z
    .array(
      z.object({
        rule: ruleName,
        state: z.enum(RULE_STATES),
        /** Holds because the policy makes it. */
        applied: z.boolean().default(false),
        declined: z.boolean().default(false),
        now: z.number().nullable().catch(null).default(null),
      }),
    )
    .max(MAX_RULES),
  exceptions: z.array(exceptionSchema).max(MAX_RULES).default([]),
});
export type Held = z.infer<typeof heldSchema>;

/** What the Hub gives a node of each policy assigned to it: the text, only when it lacks it. */
export const assignedSchema = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  document: z
    .string()
    .max(DOCUMENT_BYTES * 2)
    .optional(),
  exceptions: z.array(exceptionSchema).max(MAX_RULES).default([]),
});
export type Assigned = z.infer<typeof assignedSchema>;

export const inForce = (item: Pick<Exception, "state" | "until">, now = Date.now()) =>
  item.state === "approved" && item.until !== null && item.until > now;

export const POLICY_STATES = [
  "compliant",
  "partially_compliant",
  "non_compliant",
  "not_supported",
  "pending",
  "unknown",
] as const;
export type PolicyState = (typeof POLICY_STATES)[number];

/** One word for all the rules. What is excepted counts as in order: the Hub agreed to it. */
export function overall(states: readonly RuleState[]): PolicyState {
  if (!states.length) return "unknown";
  const count = (...wanted: RuleState[]) => states.filter((item) => wanted.includes(item)).length;
  const good = count("compliant", "excepted");
  if (good === states.length) return "compliant";
  if (count("pending")) return "pending";
  if (good) return "partially_compliant";
  if (count("non_compliant")) return "non_compliant";
  return count("unknown") ? "unknown" : "not_supported";
}
