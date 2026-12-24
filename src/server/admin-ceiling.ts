import type { Sql } from "@/lib/db";

/**
 * The ceiling of the administration: nobody gives a role or a permission they do not have, nor
 * acts on somebody above them. Holding `users.*` or `roles.manage` says what kind of thing one
 * may do; this says how far. The initial administrator and the Administrador role have none.
 *
 * Read from the database on every use, never from the cache of role permissions.
 */

export type Ceiling = {
  /** Whether one may give this permission. */
  permission(key: string): boolean;
  /** Whether everything this role allows is within one's own permissions. */
  role(roleId: string): boolean;
  /** Whether this person is not above; without a role there is nothing to be above with. */
  person(person: { owner: boolean; roleId: string | null }): boolean;
};

export async function readCeiling(sql: Sql, actorId: string): Promise<Ceiling> {
  const [actor, grants] = await Promise.all([
    sql<{ owner: boolean; role_id: string | null }>`
      select exists(select 1 from app_admin where user_id = ${actorId}) as owner,
        (select role_id from app_user_role where user_id = ${actorId}) as role_id
    `,
    sql<{ role_id: string; permission_key: string }>`
      select role_id, permission_key from app_role_permission
    `,
  ]);
  const mine = actor[0]?.role_id ?? null;
  const unlimited = actor[0]?.owner === true || mine === "admin";
  const held = new Set(
    grants
      .filter((grant) => grant.role_id === mine)
      .map((grant) => grant.permission_key)
      // Whom this installation trusts is for the system's administrators to share out.
      .filter((key) => !key.startsWith("federation.")),
  );
  const beyond = new Set(
    grants.filter((grant) => !held.has(grant.permission_key)).map((grant) => grant.role_id),
  );
  const role = (roleId: string) => unlimited || (roleId !== "admin" && !beyond.has(roleId));
  return {
    permission: (key) => unlimited || held.has(key),
    role,
    person: ({ owner, roleId }) => unlimited || (!owner && (roleId === null || role(roleId))),
  };
}

/**
 * Why the ceiling refuses an operation, or "" when it does not. Every function that gives a role
 * or a permission, or acts on another person's account, asks here before changing anything.
 */
export async function ceilingError(sql: Sql, actorId: string, what: Touched): Promise<string> {
  return ceilingRefusal(sql, await readCeiling(sql, actorId), what);
}

type Touched = { userId?: string; roleId?: string; permission?: string };

/** The same for a ceiling already read, or for one that is not of a local account. */
export async function ceilingRefusal(sql: Sql, ceiling: Ceiling, what: Touched): Promise<string> {
  if (what.userId !== undefined) {
    const rows = await sql<{ owner: boolean; role_id: string | null }>`
      select exists(select 1 from app_admin where user_id = ${what.userId}) as owner,
        (select role_id from app_user_role where user_id = ${what.userId}) as role_id
    `;
    const person = { owner: rows[0]?.owner === true, roleId: rows[0]?.role_id ?? null };
    if (!ceiling.person(person)) return "Esa persona tiene permisos que tú no tienes.";
  }
  if (what.roleId !== undefined && !ceiling.role(what.roleId))
    return "Ese rol tiene permisos que tú no tienes.";
  if (what.permission !== undefined && !ceiling.permission(what.permission))
    return "No puedes dar un permiso que tú no tienes.";
  return "";
}
