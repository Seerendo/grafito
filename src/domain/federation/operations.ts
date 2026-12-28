import { z } from "zod";
import { CAPABILITIES, type Capability } from "./capabilities.ts";
import { updateRequestSchema } from "./updates.ts";

/**
 * Everything a Hub may ask a node for. What is not in this list does not exist, and none of it
 * takes the name of a function, SQL, a path, an address or a command. Both sides read it: the Hub
 * to offer and to understand the answer, the node to decide (src/server/remote.ts).
 *
 * A query is never stored on the Hub: its answer goes from the memory of the server to the browser
 * that waits. A command is, with its small input and result, until it ends and its retention.
 */

const id = z.string().min(1).max(80);
const page = z.object({
  query: z.string().max(120).default(""),
  page: z.number().int().min(0).max(1_000_000).default(0),
});
const personName = z.string().trim().min(1).max(80);
const roleName = z.string().trim().min(2).max(40);
const orgName = z.string().trim().min(1).max(80);
const permission = z
  .string()
  .regex(/^[a-z]+\.[a-z]+$/)
  .max(40);
const permissions = z.array(permission).max(64);

/** What the node says is shown, so it is cut and never trusted to be short. */
const text = (most: number) =>
  z
    .string()
    .nullish()
    .transform((value) => (value ?? "").slice(0, most));
const count = z.number().int().min(0).nullable().catch(null);
const rows = <T extends z.ZodType>(row: T) =>
  z.object({ rows: z.array(row).max(100), more: z.boolean().default(false) });
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .catch(null);
const category = z.enum(["open", "active", "done", "cancelled"]).catch("open");

/** Figures and states of a project a node chose to show: no text of its packages. */
const bySeverity = z
  .object({ open: count, bySeverity: z.array(z.object({ name: text(40), count })).max(10) })
  .catch({ open: null, bySeverity: [] });
const projectRow = z.object({
  id,
  code: text(12),
  name: text(120),
  program: text(80),
  orgId: text(80),
  state: text(40),
  category,
  startDate: day,
  endDate: day,
  progress: z
    .object({
      method: text(20),
      percent: z.number().int().min(0).max(100).nullable().catch(null),
      hidden: z.boolean().catch(false),
    })
    .catch({ method: "", percent: null, hidden: false }),
  milestones: z
    .object({ total: count, done: count, late: count, next: day })
    .catch({ total: null, done: null, late: null, next: null }),
  deliverables: z
    .object({ total: count, done: count, approved: count, late: count })
    .catch({ total: null, done: null, approved: null, late: null }),
  incidents: bySeverity,
  risks: bySeverity,
  schedule: z
    .object({
      finish: day,
      baselineFinish: day,
      slipDays: z.number().int().min(-36_600).max(36_600).nullable().catch(null),
      lateOpen: count,
      noCalendar: z.boolean().catch(false),
    })
    .catch({
      finish: null,
      baselineFinish: null,
      slipDays: null,
      lateOpen: null,
      noCalendar: false,
    }),
  at: z.number().int().min(0).catch(0),
});
const milestone = z.object({
  title: text(200),
  due: day,
  category,
  late: z.boolean().catch(false),
});

type Operation = {
  kind: "query" | "command";
  capability: Capability;
  input: z.ZodType;
  output: z.ZodType;
  /** Always with approval: what it destroys does not come back. */
  destructive?: true;
  /** Always with approval, for another reason. */
  approval?: "always";
  /**
   * Its effect goes further than the database (files, mail): it cannot be undone nor saved
   * together with its result, so if it is cut nobody repeats it.
   */
  reaches?: true;
};

/** What a command leaves on the Hub. */
const done = z.object({ id: id.optional(), mailed: z.boolean().optional() });

const command = <I extends z.ZodType>(
  capability: Capability,
  input: I,
  more: Pick<Operation, "destructive" | "approval" | "reaches"> = {},
) => ({ kind: "command" as const, capability, input, output: done, ...more });

const query = <I extends z.ZodType, O extends z.ZodType>(
  capability: Capability,
  input: I,
  output: O,
) => ({ kind: "query" as const, capability, input, output });

export const OPERATIONS = {
  "users.list": query(
    "federation.users.read",
    page,
    rows(
      z.object({
        id,
        name: text(120),
        loginName: text(80),
        email: text(200),
        roleId: text(48),
        roleName: text(80),
        source: text(40),
        secondFactor: z.boolean().default(false),
        lastSeenAt: count,
        /** Whether a remote operation may touch this person: see the ceiling. */
        within: z.boolean().default(false),
      }),
    ),
  ),
  "roles.list": query(
    "federation.roles.read",
    z.object({}),
    rows(
      z.object({
        id,
        name: text(80),
        fixed: z.boolean().default(false),
        people: count,
        permissions: z.array(z.string().max(40)).max(200).default([]),
        within: z.boolean().default(false),
      }),
    ),
  ),
  "organizations.list": query(
    "federation.organizations.read",
    page,
    rows(
      z.object({
        id,
        name: text(80),
        path: text(600),
        parentId: id.nullable(),
        people: count,
        /** With those below it: what deleting it says it expects to find. */
        reach: count,
      }),
    ),
  ),
  "workspaces.list": query(
    "federation.workspaces.read",
    page,
    rows(
      z.object({
        id,
        path: text(600),
        people: count,
        /** Null: without a limit. */
        limit: count,
        used: count,
      }),
    ),
  ),
  /** The node's own record of the federation: no names, and nothing of what its people do. */
  "audit.list": query(
    "federation.audit.read",
    z.object({ page: page.shape.page }),
    rows(
      z.object({
        id,
        at: z.number(),
        operation: text(80),
        outcome: text(20),
        reason: text(200),
      }),
    ),
  ),
  /** Only the projects its people chose to show; of their packages, counts and dates. */
  "projects.list": query("federation.projects.read", page, rows(projectRow)),
  "projects.figures": query(
    "federation.projects.read",
    z.strictObject({ projectId: id }),
    projectRow.extend({ nearest: z.array(milestone).max(20).default([]) }),
  ),

  // The address of the access is the Hub's word: without a person here in between, whoever holds
  // the Hub could give themselves an account.
  "users.create": command(
    "federation.users.manage",
    z.strictObject({
      name: personName,
      username: z.string().trim().min(1).max(32),
      email: z.string().trim().min(3).max(120),
      roleId: id.max(48),
      organizationId: id.nullable(),
    }),
    { approval: "always", reaches: true },
  ),
  // Not the email: with another person's address one gets into their account.
  "users.update": command(
    "federation.users.manage",
    z.strictObject({ userId: id, name: personName, roleId: id.max(48) }),
  ),
  "users.delete": command(
    "federation.users.manage",
    z.strictObject({ userId: id, expected: z.strictObject({ name: z.string().max(120) }) }),
    { destructive: true, reaches: true },
  ),
  "roles.create": command(
    "federation.roles.manage",
    z.strictObject({ name: roleName, permissions }),
  ),
  "roles.rename": command(
    "federation.roles.manage",
    z.strictObject({ roleId: id.max(48), name: roleName }),
  ),
  "roles.permissions": command(
    "federation.roles.manage",
    z.strictObject({ roleId: id.max(48), give: permissions, take: permissions }),
  ),
  "roles.delete": command(
    "federation.roles.manage",
    z.strictObject({
      roleId: id.max(48),
      expected: z.strictObject({ name: z.string().max(80) }),
    }),
    { destructive: true },
  ),
  "organizations.create": command(
    "federation.organizations.manage",
    z.strictObject({ name: orgName, parentId: id.nullable() }),
  ),
  "organizations.rename": command(
    "federation.organizations.manage",
    z.strictObject({ organizationId: id, name: orgName }),
  ),
  "organizations.move": command(
    "federation.organizations.manage",
    z.strictObject({ organizationId: id, parentId: id.nullable() }),
  ),
  "organizations.member": command(
    "federation.organizations.manage",
    z.strictObject({ organizationId: id, userId: id, member: z.boolean() }),
  ),
  "organizations.delete": command(
    "federation.organizations.manage",
    z.strictObject({
      organizationId: id,
      expected: z.strictObject({ name: z.string().max(80), people: z.number().int().min(0) }),
    }),
    { destructive: true },
  ),
  "workspaces.create": command(
    "federation.workspaces.manage",
    z.strictObject({ organizationId: id }),
  ),
  "workspaces.limit": command(
    "federation.workspaces.manage",
    z.strictObject({
      organizationId: id,
      bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    }),
  ),

  // Doing it writes down a plan and no more. Whoever approves says when.
  "updates.request": command("federation.updates.request", updateRequestSchema, {
    approval: "always",
  }),
} satisfies Record<string, Operation>;

type Registry = typeof OPERATIONS;
export type OperationName = keyof Registry;
type Named<K extends Operation["kind"]> = {
  [N in OperationName]: Registry[N]["kind"] extends K ? N : never;
}[OperationName];
export type QueryName = Named<"query">;
export type CommandName = Named<"command">;
export type InputOf<N extends OperationName> = z.output<Registry[N]["input"]>;
export type OutputOf<N extends OperationName> = z.output<Registry[N]["output"]>;
export type CommandResult = z.output<typeof done>;

export const OPERATION_VERSION = 1;
export const INPUT_BYTES = 16 * 1024;
export const RESULT_BYTES = 8 * 1024;

export function operation(name: string): (Operation & { name: OperationName }) | null {
  if (!Object.hasOwn(OPERATIONS, name)) return null;
  return { ...(OPERATIONS[name as OperationName] as Operation), name: name as OperationName };
}

/** Whether a person of the node has to say yes, whatever its administrator chose. */
export function alwaysApproved(name: OperationName): boolean {
  const { destructive, approval, capability } = OPERATIONS[name] as Operation;
  return !!destructive || approval === "always" || CAPABILITIES[capability].approval === "always";
}

// States ----------------------------------------------------------------------------------------

/** On the Hub. The node uses those from `acknowledged` on. */
export const OPERATION_STATES = [
  "pending",
  "dispatched",
  "acknowledged",
  "awaiting_approval",
  "running",
  "succeeded",
  "failed",
  "rejected",
  "expired",
  "cancelled",
  "unknown",
] as const;
export type OperationState = (typeof OPERATION_STATES)[number];
export type NodeState = Exclude<OperationState, "pending" | "dispatched">;

/** `unknown` is not here: it was cut or not heard of, and the node may still tell. */
export const ENDED: readonly OperationState[] = [
  "succeeded",
  "failed",
  "rejected",
  "expired",
  "cancelled",
];
export const ended = (state: OperationState) => ENDED.includes(state);

/** Whether what the node says now follows from what the Hub knew: an old answer changes nothing. */
export function follows(from: OperationState, to: NodeState): boolean {
  if (ended(from) || from === to) return false;
  if (ended(to) || to === "unknown") return true;
  if (from === "unknown") return true;
  return OPERATION_STATES.indexOf(to) > OPERATION_STATES.indexOf(from);
}
