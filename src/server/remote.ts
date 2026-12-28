import { aboveCeiling, reachable } from "@/domain/federation/capabilities";
import type { CommandName, InputOf, OutputOf, QueryName } from "@/domain/federation/operations";
import { orgSubtree, withPaths } from "@/domain/orgs";
import { formatBytes } from "@/domain/space";
import type { Sql } from "@/lib/db";
import * as accounts from "@/server/accounts";
import type { Ceiling } from "@/server/admin-ceiling";
import { listFederationEvents } from "@/server/federation/events";
import { type Described, type Effects, Refused } from "@/server/federation/inbox";
import {
  createOrg,
  deleteOrg,
  directMembers,
  listOrgs,
  moveOrg,
  orgCounts,
  orgsPage,
  reachOf,
  renameOrg,
  setOrgMember,
} from "@/server/orgs";
import { inOrder, PAGE, peoplePage } from "@/server/people";
import { shownFigures, shownPage } from "@/server/projects/figures";
import { forgetRoleGrants } from "@/server/profile";
import { workspacesUsed } from "@/server/space-pages";
import { checkWorkspaceBytes, createWorkspace, workspaces } from "@/server/workspace";
import { isGuestRole } from "@/domain/federation/guests";
import { compareVersions, FARTHEST_MS } from "@/domain/federation/updates";
import { readPlan, writePlan, wrongDay } from "@/server/federation/updates";
import { APP_VERSION } from "@/server/version";

/**
 * What the operations of the federation do on a node (domain/federation/operations.ts), with the
 * same rules as the administration's screens and two limits more: the ceiling, which no delegation
 * lifts, and the organizations that were delegated. Whether they were delegated at all, and
 * approved, was already decided (federation/inbox.ts).
 */

// The ceiling -----------------------------------------------------------------------------------

/** The Hub has no account here: how far it goes is a list in the code (capabilities.ts). */
async function remoteCeiling(sql: Sql): Promise<Ceiling> {
  const held = await permissionsByRole(sql);
  // Those of another instance are between it and this one.
  const role = (roleId: string) =>
    !isGuestRole(roleId) && !aboveCeiling({ roleId, permissions: held.get(roleId) ?? [] });
  return {
    permission: reachable,
    role,
    person: ({ owner, roleId }) => !owner && (roleId === null || role(roleId)),
  };
}

async function permissionsByRole(sql: Sql): Promise<Map<string, string[]>> {
  const rows = await sql<{ role_id: string; permission_key: string }>`
    select role_id, permission_key from app_role_permission order by permission_key
  `;
  const held = new Map<string, string[]>();
  for (const row of rows) {
    const keys = held.get(row.role_id);
    if (keys) keys.push(row.permission_key);
    else held.set(row.role_id, [row.permission_key]);
  }
  return held;
}

const MAY: Partial<Record<CommandName, readonly string[]>> = {
  "users.create": ["users.create"],
  "users.update": ["users.update"],
  "users.delete": ["users.delete"],
  "roles.create": ["roles.manage"],
  "roles.rename": ["roles.manage"],
  "roles.permissions": ["roles.manage"],
  "roles.delete": ["roles.manage"],
};

const remoteAdministrator = (
  sql: Sql,
  name: string,
  command: CommandName,
): accounts.Administrator => ({
  id: null,
  name,
  may: (permission) => !!MAY[command]?.includes(permission),
  ceiling: () => remoteCeiling(sql),
});

async function roleWithin(sql: Sql, roleId: string): Promise<void> {
  if (!(await remoteCeiling(sql)).role(roleId)) throw new Refused("above_ceiling");
}

/** Somebody the Hub may touch: a person, below the ceiling and in what was delegated. */
async function personWithin(sql: Sql, userId: string, scope: Scope): Promise<{ name: string }> {
  const [person] = await sql<{
    name: string;
    owner: boolean;
    role_id: string | null;
    org_ids: string;
  }>`
    select u.name, exists(select 1 from app_admin a where a.user_id = u.id) as owner, m.role_id,
      coalesce((select string_agg(org_id, E'\\n') from app_org_member where user_id = u.id), '')
        as org_ids
    from "user" u left join app_user_role m on m.user_id = u.id
    where u.id = ${userId} and u.id not in (select owner_id from workspace)
  `;
  if (!person) throw new Refused("refused", "Ese usuario no está.");
  if (!(await remoteCeiling(sql)).person({ owner: person.owner, roleId: person.role_id }))
    throw new Refused("above_ceiling");
  // Also somebody of another organization is not theirs: being above it is what comes with it.
  const mine = person.org_ids.split("\n").filter(Boolean);
  if (scope && !(mine.some((id) => scope.ids.has(id)) && mine.every((id) => scope.reach.has(id))))
    throw new Refused("out_of_scope");
  return person;
}

// The organizations delegated -------------------------------------------------------------------

/** `ids`: the delegated ones with all below them. `reach`: also those above. Null: all. */
type Scope = { roots: Set<string>; ids: Set<string>; reach: Set<string> } | null;

async function scopeOf(sql: Sql, orgIds: string[] | null): Promise<Scope> {
  if (!orgIds) return null;
  const orgs = await listOrgs(sql);
  const parents = new Map(orgs.map((org) => [org.id, org.parentId]));
  const roots = new Set(orgIds.filter((id) => parents.has(id)));
  const ids = new Set([...roots].flatMap((id) => [...orgSubtree(orgs, id)]));
  const reach = new Set(ids);
  for (const root of roots)
    for (let at = parents.get(root); at && !reach.has(at); at = parents.get(at)) reach.add(at);
  return { roots, ids, reach };
}

function inside(scope: Scope, orgId: string | null): void {
  if (scope && (orgId === null || !scope.ids.has(orgId))) throw new Refused("out_of_scope");
}

/** Not the delegated ones themselves: moving or deleting them would change what is delegated. */
function below(scope: Scope, orgId: string): void {
  inside(scope, orgId);
  if (scope?.roots.has(orgId)) throw new Refused("out_of_scope");
}

async function org(sql: Sql, id: string) {
  const found = (await listOrgs(sql)).find((item) => item.id === id);
  if (!found) throw new Refused("refused", "Esa organización no existe.");
  return found;
}

const role = async (sql: Sql, id: string) => {
  const [found] = await sql<{ name: string }>`select name from app_role where id = ${id}`;
  if (!found) throw new Refused("refused", "Ese rol no está.");
  return found;
};

// Queries ---------------------------------------------------------------------------------------

type Queries = {
  [N in QueryName]: (sql: Sql, input: InputOf<N>, scope: Scope) => Promise<OutputOf<N>>;
};

const queries: Queries = {
  async "users.list"(sql, input, scope) {
    const { ids, more } = await peoplePage(sql, input, scope && [...scope.ids]);
    const ceiling = await remoteCeiling(sql);
    const rows = await sql<{
      id: string;
      name: string;
      login_name: string | null;
      email: string | null;
      role_id: string | null;
      role_name: string | null;
      source: string | null;
      owner: boolean;
      second_factor: boolean | null;
      last_seen_at: Date | string | number | null;
    }>`
      select u.id, u.name, m.login_name, p.contact_email as email, m.role_id, r.name as role_name,
        m.source, u."twoFactorEnabled" as second_factor, p.last_seen_at,
        exists(select 1 from app_admin a where a.user_id = u.id) as owner
      from "user" u
      left join app_user_role m on m.user_id = u.id
      left join app_role r on r.id = m.role_id
      left join app_profile p on p.user_id = u.id
      where u.id = any(string_to_array(${ids.join("\n")}, E'\\n'))
    `;
    return {
      more,
      rows: inOrder(ids, rows).map((row) => ({
        id: row.id,
        name: row.name ?? "",
        loginName: row.login_name ?? "",
        email: row.email ?? "",
        roleId: row.role_id ?? "",
        roleName: row.role_name ?? "",
        source: row.source ?? "local",
        secondFactor: row.second_factor === true,
        lastSeenAt: row.last_seen_at === null ? null : +new Date(row.last_seen_at),
        within: ceiling.person({ owner: row.owner, roleId: row.role_id }),
      })),
    };
  },

  async "roles.list"(sql) {
    const ceiling = await remoteCeiling(sql);
    const held = await permissionsByRole(sql);
    const rows = await sql<{ id: string; name: string; fixed: boolean; people: unknown }>`
      select r.id, r.name, r.fixed,
        (select count(*)::int from app_user_role m where m.role_id = r.id) as people
      from app_role r order by lower(r.name), r.id limit ${PAGE + 1}
    `;
    return {
      more: rows.length > PAGE,
      rows: rows.slice(0, PAGE).map((row) => ({
        id: row.id,
        name: row.name,
        fixed: row.fixed,
        people: Number(row.people),
        permissions: held.get(row.id) ?? [],
        within: ceiling.role(row.id),
      })),
    };
  },

  async "organizations.list"(sql, input, scope) {
    const { rows, more } = await orgsWithin(sql, input, scope);
    const ids = rows.map((row) => row.id);
    const people = await directMembers(sql, ids);
    const reach = await reachOf(sql, ids);
    return {
      more,
      rows: rows.map(({ id, name, path, parentId }) => ({
        id,
        name,
        path,
        parentId,
        people: people.get(id) ?? 0,
        reach: reach.get(id) ?? 0,
      })),
    };
  },

  async "workspaces.list"(sql, input, scope) {
    const byOrg = new Map((await workspaces(sql)).map((row) => [row.org_id, row]));
    const { rows, more } = await orgsWithin(sql, input, scope, (id) => byOrg.has(id));
    const ids = rows.map((row) => row.id);
    const people = await directMembers(sql, ids);
    const used = await workspacesUsed(
      sql,
      ids.map((id) => byOrg.get(id)!.owner_id),
    );
    return {
      more,
      rows: rows.map(({ id, path }) => {
        const space = byOrg.get(id)!;
        return {
          id,
          path,
          people: people.get(id) ?? 0,
          limit: space.bytes === null || space.bytes === undefined ? null : Number(space.bytes),
          used: used.get(space.owner_id) ?? 0,
        };
      }),
    };
  },

  "projects.list": (sql, input, scope) => shownPage(sql, input, scope && scope.ids),

  "projects.figures": (sql, input, scope) => shownFigures(sql, input.projectId, scope && scope.ids),

  async "audit.list"(sql, { page }) {
    const events = await listFederationEvents(sql, PAGE + 1, page * PAGE);
    return {
      more: events.length > PAGE,
      rows: events.slice(0, PAGE).map(({ id, at, operation, outcome, reason }) => ({
        id,
        at,
        operation,
        outcome,
        reason,
      })),
    };
  },
};

async function orgsWithin(
  sql: Sql,
  input: InputOf<"organizations.list">,
  scope: Scope,
  also: (id: string) => boolean = () => true,
) {
  const all = await listOrgs(sql);
  const kept = new Set(
    all
      .filter((item) => (!scope || scope.ids.has(item.id)) && also(item.id))
      .map((item) => item.id),
  );
  // What is above of what was delegated is not told, not even its name.
  return orgsPage(
    all
      .filter((item) => kept.has(item.id))
      .map((item) => ({ ...item, parentId: nearest(all, kept, item.parentId) })),
    input,
  );
}

/** The closest one above that is shown. */
function nearest(
  orgs: readonly { id: string; parentId: string | null }[],
  kept: ReadonlySet<string>,
  from: string | null,
): string | null {
  let at = from;
  for (let steps = 0; at && !kept.has(at) && steps < 100; steps += 1)
    at = orgs.find((item) => item.id === at)?.parentId ?? null;
  return at && kept.has(at) ? at : null;
}

// Commands --------------------------------------------------------------------------------------

type Done = { ok: true } | { ok: false; error: string };
function must<T extends Done>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Refused("refused", result.error);
  return result as Extract<T, { ok: true }>;
}

/** Translated by the screen, as the names of what changes are. */
const URGENT = "Corrige un problema de seguridad";
const NO_LIMIT = "Sin límite";

const changed = () => new Refused("precondition_failed");

type Command<N extends CommandName> = {
  /** Throws `Refused` when it may not be done. */
  check(sql: Sql, input: InputOf<N>, scope: Scope): Promise<void>;
  run(
    sql: Sql,
    input: InputOf<N>,
    who: accounts.Administrator,
  ): Promise<{ id?: string; mailed?: boolean } | void>;
  describe(sql: Sql, input: InputOf<N>): Promise<Described>;
};

const pathOf = async (sql: Sql, id: string | null) =>
  id === null ? "" : (withPaths(await listOrgs(sql)).find((item) => item.id === id)?.path ?? "");
const roleName = async (sql: Sql, id: string) =>
  (await sql<{ name: string }>`select name from app_role where id = ${id}`)[0]?.name ?? id;
const personOf = async (sql: Sql, id: string) =>
  (
    await sql<{ name: string; login: string | null; role: string | null }>`
      select u.name, m.login_name as login, r.name as role from "user" u
      left join app_user_role m on m.user_id = u.id left join app_role r on r.id = m.role_id
      where u.id = ${id}
    `
  )[0] ?? { name: "", login: "", role: "" };
const change = (what: string, before: string | null, after: string | null) => ({
  what,
  before,
  after,
});

async function permissionNames(sql: Sql, keys: readonly string[]): Promise<string[]> {
  const rows = await sql<{ key: string; label: string }>`select key, label from app_permission`;
  const labels = new Map(rows.map((row) => [row.key, row.label]));
  return keys.map((key) => labels.get(key) ?? key);
}

const reachableOnly = (keys: readonly string[]) => {
  if (!keys.every(reachable)) throw new Refused("above_ceiling");
};

const commands: { [N in CommandName]: Command<N> } = {
  "users.create": {
    async check(sql, input, scope) {
      await role(sql, input.roleId);
      await roleWithin(sql, input.roleId);
      if (input.organizationId !== null || scope) inside(scope, input.organizationId);
      if (input.organizationId) await org(sql, input.organizationId);
    },
    async run(sql, input, who) {
      const made = must(await accounts.createAccount(sql, who, input));
      if (input.organizationId) await setOrgMember(sql, input.organizationId, made.id, true);
      // The link to get in, when no mail took it, stays here: whoever administers sends another.
      return { id: made.id, mailed: made.access.mailed };
    },
    describe: async (sql, input) => ({
      subject: input.name,
      changes: [
        change("Usuario", null, input.username),
        change("Correo", null, input.email),
        change("Rol", null, await roleName(sql, input.roleId)),
        ...(input.organizationId
          ? [change("Organización", null, await pathOf(sql, input.organizationId))]
          : []),
      ],
    }),
  },
  "users.update": {
    async check(sql, input, scope) {
      await personWithin(sql, input.userId, scope);
      await role(sql, input.roleId);
      await roleWithin(sql, input.roleId);
    },
    async run(sql, input, who) {
      must(await accounts.updateAccount(sql, who, input));
    },
    async describe(sql, input) {
      const now = await personOf(sql, input.userId);
      return {
        subject: `${now.name} (${now.login ?? ""})`,
        changes: [
          change("Nombre", now.name, input.name),
          change("Rol", now.role ?? "", await roleName(sql, input.roleId)),
        ].filter(({ before, after }) => before !== after),
      };
    },
  },
  "users.delete": {
    async check(sql, input, scope) {
      const { name } = await personWithin(sql, input.userId, scope);
      if (name !== input.expected.name) throw changed();
    },
    async run(sql, input, who) {
      must(await accounts.deleteAccount(sql, who, input));
    },
    async describe(sql, input) {
      const now = await personOf(sql, input.userId);
      return {
        subject: `${now.name} (${now.login ?? ""})`,
        changes: [change("Cuenta, con sus documentos y archivos", now.name, null)],
      };
    },
  },
  "roles.create": {
    async check(_sql, input) {
      reachableOnly(input.permissions);
    },
    async run(sql, input, who) {
      const { id } = must(await accounts.createRole(sql, who, input));
      const wanted = new Set(input.permissions);
      // It starts with this one (accounts.ts).
      if (!wanted.has("notes.read"))
        must(
          await accounts.setPermission(sql, who, { roleId: id, key: "notes.read", granted: false }),
        );
      for (const key of wanted)
        must(await accounts.setPermission(sql, who, { roleId: id, key, granted: true }));
      return { id };
    },
    describe: async (sql, input) => ({
      subject: input.name,
      changes: [
        change("Permisos", null, (await permissionNames(sql, input.permissions)).join(", ")),
      ],
    }),
  },
  "roles.rename": {
    async check(sql, input) {
      await role(sql, input.roleId);
      await roleWithin(sql, input.roleId);
    },
    async run(sql, input, who) {
      must(await accounts.renameRole(sql, who, { id: input.roleId, name: input.name }));
    },
    async describe(sql, input) {
      const now = await roleName(sql, input.roleId);
      return { subject: now, changes: [change("Nombre", now, input.name)] };
    },
  },
  "roles.permissions": {
    async check(sql, input) {
      await role(sql, input.roleId);
      await roleWithin(sql, input.roleId);
      reachableOnly([...input.give, ...input.take]);
    },
    async run(sql, input, who) {
      const { roleId } = input;
      for (const key of input.take)
        must(await accounts.setPermission(sql, who, { roleId, key, granted: false }));
      for (const key of input.give)
        must(await accounts.setPermission(sql, who, { roleId, key, granted: true }));
    },
    describe: async (sql, input) => ({
      subject: await roleName(sql, input.roleId),
      changes: [
        ...(await permissionNames(sql, input.give)).map((name) => change("Permiso", null, name)),
        ...(await permissionNames(sql, input.take)).map((name) => change("Permiso", name, null)),
      ],
    }),
  },
  "roles.delete": {
    async check(sql, input) {
      const { name } = await role(sql, input.roleId);
      await roleWithin(sql, input.roleId);
      if (name !== input.expected.name) throw changed();
    },
    async run(sql, input, who) {
      must(await accounts.deleteRole(sql, who, { id: input.roleId }));
    },
    async describe(sql, input) {
      const now = await roleName(sql, input.roleId);
      return { subject: now, changes: [change("Rol", now, null)] };
    },
  },
  "organizations.create": {
    async check(sql, input, scope) {
      inside(scope, input.parentId);
      if (input.parentId) await org(sql, input.parentId);
    },
    async run(sql, input) {
      return { id: must(await createOrg(sql, input.name, input.parentId)).id };
    },
    describe: async (sql, input) => ({
      subject: input.name,
      changes: [
        change("Organización", null, input.name),
        ...(input.parentId ? [change("Dentro de", null, await pathOf(sql, input.parentId))] : []),
      ],
    }),
  },
  "organizations.rename": {
    async check(sql, input, scope) {
      inside(scope, input.organizationId);
      await org(sql, input.organizationId);
    },
    async run(sql, input) {
      must(await renameOrg(sql, input.organizationId, input.name));
    },
    describe: async (sql, input) => {
      const now = await pathOf(sql, input.organizationId);
      return { subject: now, changes: [change("Nombre", now, input.name)] };
    },
  },
  "organizations.move": {
    async check(sql, input, scope) {
      below(scope, input.organizationId);
      inside(scope, input.parentId);
      await org(sql, input.organizationId);
      if (input.parentId) await org(sql, input.parentId);
    },
    async run(sql, input) {
      must(await moveOrg(sql, input.organizationId, input.parentId));
    },
    async describe(sql, input) {
      const all = withPaths(await listOrgs(sql));
      const now = all.find((item) => item.id === input.organizationId);
      const path = (id: string | null | undefined) =>
        all.find((item) => item.id === id)?.path ?? "";
      return {
        subject: now?.path ?? "",
        changes: [change("Dentro de", path(now?.parentId), path(input.parentId))],
      };
    },
  },
  "organizations.member": {
    async check(sql, input, scope) {
      inside(scope, input.organizationId);
      await org(sql, input.organizationId);
      await personWithin(sql, input.userId, scope);
    },
    async run(sql, input) {
      await setOrgMember(sql, input.organizationId, input.userId, input.member);
    },
    async describe(sql, input) {
      const { name } = await personOf(sql, input.userId);
      const path = await pathOf(sql, input.organizationId);
      return {
        subject: path,
        changes: [change("Persona", input.member ? null : name, input.member ? name : null)],
      };
    },
  },
  "organizations.delete": {
    async check(sql, input, scope) {
      below(scope, input.organizationId);
      const { name } = await org(sql, input.organizationId);
      const { reach } = await orgCounts(sql, input.organizationId);
      if (name !== input.expected.name || reach !== input.expected.people) throw changed();
    },
    async run(sql, input) {
      must(await deleteOrg(sql, input.organizationId));
    },
    async describe(sql, input) {
      const now = await pathOf(sql, input.organizationId);
      const { reach } = await orgCounts(sql, input.organizationId);
      return {
        subject: now,
        changes: [
          change("Organización, con las que tiene dentro", now, null),
          change("Personas en ella", String(reach), null),
        ],
      };
    },
  },
  "workspaces.create": {
    async check(sql, input, scope) {
      inside(scope, input.organizationId);
      await org(sql, input.organizationId);
    },
    async run(sql, input) {
      must(await createWorkspace(sql, input.organizationId));
    },
    async describe(sql, input) {
      const path = await pathOf(sql, input.organizationId);
      return { subject: path, changes: [change("Espacio de trabajo", null, path)] };
    },
  },
  "workspaces.limit": {
    async check(sql, input, scope) {
      inside(scope, input.organizationId);
      const space = (await workspaces(sql)).find((row) => row.org_id === input.organizationId);
      if (!space) throw new Refused("refused", "Esa organización no tiene espacio de trabajo.");
    },
    async run(sql, input) {
      const problem = await checkWorkspaceBytes(sql, input.organizationId, input.bytes);
      if (problem) throw new Refused("refused", problem);
      await sql`
        update workspace set bytes = ${input.bytes} where org_id = ${input.organizationId}
      `;
    },
    async describe(sql, input) {
      const space = (await workspaces(sql)).find((row) => row.org_id === input.organizationId);
      const shown = (bytes: unknown) =>
        bytes === null || bytes === undefined ? NO_LIMIT : formatBytes(Number(bytes));
      return {
        subject: await pathOf(sql, input.organizationId),
        changes: [change("Espacio", shown(space?.bytes), shown(input.bytes))],
      };
    },
  },
  "updates.request": {
    async check(_, input) {
      if (compareVersions(input.version, APP_VERSION) <= 0)
        throw new Refused("refused", "Esa instancia ya tiene esa versión o una posterior.");
      if (input.before <= Date.now() || input.before > Date.now() + FARTHEST_MS)
        throw new Refused("refused", "La fecha tiene que estar entre mañana y dentro de un año.");
    },
    /** `at` and `by` are of whoever approved it here (decideReceived): the Hub cannot send them. */
    async run(sql, input, who) {
      const { at, by } = input as typeof input & { at?: number; by?: string };
      if (!at || !by || wrongDay(at)) throw new Refused("precondition_failed");
      const { version, before, urgent } = input;
      await writePlan(sql, { version, before, urgent, at, askedBy: who.name, approvedBy: by });
    },
    async describe(sql, input) {
      const plan = await readPlan(sql);
      const pending = plan && (plan.state === "planned" || plan.state === "late") ? plan : null;
      return {
        subject: `Grafito ${input.version}`,
        changes: [
          change("Versión", APP_VERSION, input.version),
          change("Antes del", null, String(input.before)),
          ...(input.urgent ? [change("Urgente", null, URGENT)] : []),
          ...(pending ? [change("Ocupa el lugar del plan", pending.version, null)] : []),
        ],
      };
    },
  },
};

/** The name was checked against the registry, and its input against its schema (inbox.ts). */
const command = (name: CommandName) => commands[name] as unknown as Command<CommandName>;

export const remoteEffects: Effects = {
  async query(sql, name, input, orgIds) {
    const run = queries[name] as unknown as Queries["users.list"];
    return run(sql, input as InputOf<"users.list">, await scopeOf(sql, orgIds));
  },
  async check(sql, name, input, orgIds) {
    await command(name).check(sql, input as never, await scopeOf(sql, orgIds));
  },
  async command(sql, name, input, actor) {
    return (
      (await command(name).run(sql, input as never, remoteAdministrator(sql, actor, name))) ?? {}
    );
  },
  describe: (sql, name, input) => command(name).describe(sql, input as never),
  after: forgetRoleGrants,
};
