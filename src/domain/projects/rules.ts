import { z } from "zod";
import { SLA_EVENTS } from "../desk/clock.ts";
import { CODE_EVENTS } from "./code.ts";
import { condition, type Condition } from "./query.ts";

/**
 * Rules: an event, conditions and actions (docs/PROJECTS-ENGINE.md, 6.4). The conditions are those
 * of a query of the work, and the actions are of a closed list: nothing here runs code.
 */

/** How long a chain of rules that set each other off may be. */
export const CHAIN = 5;
export const MOST_RULES = 50;
/** More than this in an hour and it is turned off. */
export const MOST_RUNS = 200;
/** What waited longer than this is not done: things have changed since. */
export const EXPIRES_MS = 24 * 3_600_000;
export const MOST_TRIES = 5;

const id = z.string().min(1).max(80);
const trigger = z.discriminatedUnion("on", [
  z.strictObject({ on: z.literal("created") }),
  /** Of these fields; none, any of them. */
  z.strictObject({ on: z.literal("changed"), fields: z.array(z.string().max(90)).max(30) }),
  /** To one of these states; none, any. The one it is in is asked with a condition. */
  z.strictObject({ on: z.literal("moved"), to: z.array(id).max(50) }),
  z.strictObject({ on: z.literal("commented") }),
  /** Days after the day it has to be done; negative, before. */
  z.strictObject({ on: z.literal("due"), days: z.number().int().min(-60).max(60) }),
  /** Once on each of these days, 0 is Sunday, for each package that meets the conditions. */
  z.strictObject({
    on: z.literal("weekly"),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  }),
  /** Something in a repository that names it. */
  z.strictObject({
    on: z.literal("code"),
    what: z.array(z.enum(CODE_EVENTS)).min(1).max(CODE_EVENTS.length),
  }),
  /** A ticket is running out of the time that its queue promises, or ran out. */
  z.strictObject({
    on: z.literal("sla"),
    what: z.array(z.enum(SLA_EVENTS)).min(1).max(SLA_EVENTS.length),
  }),
]);
export type Trigger = z.infer<typeof trigger>;
export const TRIGGERS = [
  "created",
  "changed",
  "moved",
  "commented",
  "due",
  "weekly",
  "code",
  "sla",
] as const;

export const TOLD = ["assignee", "responsible", "author", "watchers", "managers"] as const;
export type Told = (typeof TOLD)[number];

const action = z.discriminatedUnion("do", [
  /** By a transition of its flow that says that rules may make it. */
  z.strictObject({ do: z.literal("move"), to: id }),
  z.strictObject({ do: z.literal("assign"), userId: id.nullable() }),
  z.strictObject({ do: z.literal("team"), teamId: id.nullable() }),
  z.strictObject({ do: z.literal("priority"), priorityId: id.nullable() }),
  z.strictObject({ do: z.literal("label"), label: z.string().trim().min(1).max(40) }),
  z.strictObject({ do: z.literal("deadline"), days: z.number().int().min(0).max(365) }),
  z.strictObject({ do: z.literal("comment"), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({
    do: z.literal("create"),
    typeId: id,
    title: z.string().trim().min(1).max(300),
    inside: z.boolean(),
  }),
  /** To an address outside that who configures the projects approved. */
  z.strictObject({ do: z.literal("webhook"), hookId: id, note: z.string().trim().max(500) }),
  /** In the conversation of the project. */
  z.strictObject({ do: z.literal("chat") }),
  z.strictObject({ do: z.literal("tell"), who: z.array(z.enum(TOLD)).min(1).max(TOLD.length) }),
]);
export type Action = z.infer<typeof action>;
export const ACTIONS = [
  "move",
  "assign",
  "team",
  "priority",
  "label",
  "deadline",
  "comment",
  "create",
  "tell",
  "chat",
  "webhook",
] as const;

export const ruleSchema = z.strictObject({
  trigger,
  where: z.array(condition).max(15),
  actions: z.array(action).min(1).max(10),
});
export type Rule = z.infer<typeof ruleSchema>;

export function readRule(raw: unknown): Rule | null {
  const read = ruleSchema.safeParse(raw);
  return read.success ? read.data : null;
}

/** What can be asked of the package of a rule: not what depends on who is reading. */
export function asksWhoReads({ field, value }: Condition): boolean {
  return field === "toApprove" || (Array.isArray(value) ? value : [value]).includes("me");
}

export type RuleEvent = {
  kind: string;
  fields: readonly string[];
  /** The state the package is in now. */
  statusId: string;
};

/** Whether something that was written sets a rule off. The dates that come have their own way. */
export function firedBy(when: Trigger, event: RuleEvent): boolean {
  switch (when.on) {
    case "created":
      return event.kind === "created";
    case "changed":
      return (
        event.kind !== "created" &&
        event.kind !== "commented" &&
        event.kind !== "code" &&
        event.kind !== "sla" &&
        (when.fields.length === 0 || event.fields.some((field) => when.fields.includes(field)))
      );
    case "moved":
      return (
        event.kind === "moved-state" && (when.to.length === 0 || when.to.includes(event.statusId))
      );
    case "commented":
      return event.kind === "commented";
    case "code":
    case "sla":
      return event.kind === when.on && when.what.some((one) => event.fields.includes(one));
    default:
      return event.kind === when.on;
  }
}

/** Why a rule does not take an event of this chain; null: it does. */
export function chainStops(ruleId: string, chain: readonly string[]): "loop" | "long" | null {
  if (chain.includes(ruleId)) return "loop";
  return chain.length >= CHAIN ? "long" : null;
}

/** How long to wait before trying again: 1, 4, 16, 64 minutes. */
export const waitAfter = (attempts: number): number => 60_000 * 4 ** Math.max(0, attempts - 1);
