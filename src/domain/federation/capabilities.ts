/**
 * What a node may delegate to its Hub, and what no delegation reaches. A capability that is not
 * in this list does not exist. None is delegated until the local administrator chooses it.
 */

/** always: the local administrator cannot remove the approval. */
export type Approval = "none" | "optional" | "always";

export const CAPABILITIES = {
  "federation.monitoring.read": { approval: "none" },
  "federation.storage.read": { approval: "none" },
  "federation.services.read": { approval: "none" },
  "federation.backups.read": { approval: "none" },
  "federation.security.read": { approval: "none" },
  "federation.audit.read": { approval: "optional" },
  "federation.users.read": { approval: "none" },
  "federation.users.manage": { approval: "optional" },
  "federation.roles.read": { approval: "none" },
  "federation.roles.manage": { approval: "always" },
  "federation.organizations.read": { approval: "none" },
  "federation.organizations.manage": { approval: "optional" },
  "federation.workspaces.read": { approval: "none" },
  "federation.workspaces.manage": { approval: "optional" },
  "federation.policies.read": { approval: "none" },
  "federation.policies.manage": { approval: "always" },
} as const satisfies Record<string, { approval: Approval }>;

export type Capability = keyof typeof CAPABILITIES;

export function isCapability(value: unknown): value is Capability {
  return typeof value === "string" && Object.hasOwn(CAPABILITIES, value);
}

/** Whether an operation waits for the local administrator, who asked for it or not. */
export function needsApproval(
  capability: Capability,
  options: { required: boolean; destructive: boolean },
): boolean {
  return options.destructive || options.required || CAPABILITIES[capability].approval === "always";
}

/**
 * The permissions of Grafito a remote operation may give, or whose holder it may touch. It lists
 * what is allowed, so a permission added tomorrow is out of reach until somebody decides it
 * (tests/domain/federation/capabilities.test.ts).
 */
const WITHIN_REACH: ReadonlySet<string> = new Set([
  "notes.read",
  "notes.create",
  "notes.edit",
  "notes.delete",
  "notes.export",
  "notes.share",
  "files.upload",
  "files.download",
  "files.delete",
  "portfolios.manage",
  "links.manage",
  "graph.view",
  "git.sync",
  "api.use",
  "mailbox.use",
  "calendar.use",
  "chat.use",
  "calls.use",
  "calls.record",
]);

/** True for a role or a person that remote operations must leave alone. */
export function aboveCeiling(holder: {
  owner?: boolean;
  roleId: string;
  permissions: Iterable<string>;
}): boolean {
  if (holder.owner || holder.roleId === "admin") return true;
  for (const key of holder.permissions) if (!WITHIN_REACH.has(key)) return true;
  return false;
}

export const reachable = (permission: string) => WITHIN_REACH.has(permission);
