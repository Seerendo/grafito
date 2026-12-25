import type { Sql } from "@/lib/db";
import { type Ceiling, ceilingRefusal, readCeiling } from "@/server/admin-ceiling";
import { logActivity } from "@/server/audit";
import { dropRecordings } from "@/server/call-recordings";
import { forgetPerson } from "@/server/chat";
import { removeUserFiles } from "@/server/files";
import { revokeUser } from "@/server/lease";
import { emailForUsername } from "@/server/platform";
import { allows, forgetRoleGrants, readUserProfile } from "@/server/profile";
import {
  GUEST_ACCOUNT,
  GUEST_LIMIT,
  GUEST_PERMISSIONS,
  GUEST_ROLE,
  GUEST_SOURCE,
  isGuestRole,
} from "@/domain/federation/guests";

/**
 * The rules of the administration of people and roles, for whoever acts: somebody with a session
 * here (admin.functions.ts) or the Hub of a federation (federation/remote.ts). What each may do
 * and how far is asked to the actor, never supposed.
 */
export type Administrator = {
  /** The local account, or null when it is not one. */
  id: string | null;
  /** For the record. */
  name: string;
  may(permission: string): boolean;
  /** Read on every use: a role changed a moment ago already counts. */
  ceiling(): Promise<Ceiling>;
};

export async function localAdministrator(sql: Sql, userId: string): Promise<Administrator> {
  const profile = await readUserProfile(sql, userId);
  return {
    id: userId,
    name: profile.loginName || profile.displayName,
    may: (permission) => allows(profile, permission),
    ceiling: () => readCeiling(sql, userId),
  };
}

const flag = (value: unknown) => value === true || value === "t" || value === "true" || value === 1;

const writeLog = (sql: Sql, actor: Administrator, area: string, message: string) =>
  logActivity(sql, { actorId: actor.id, actorName: actor.name, area, message });

export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type NewAccount = { name: string; username: string; email: string; roleId: string };

/**
 * Account creation/resend outcome: email delivery or a one-time link for manual delivery when
 * mail is unavailable or fails; see temp-access.ts.
 */
export type AccessOutcome =
  | { mailed: true; expiresAt: number }
  | { mailed: false; link: string; expiresAt: number; reason: string };

export function outcome(
  result: Awaited<ReturnType<typeof import("@/server/temp-access").issueAccess>>,
): AccessOutcome {
  return result.mailed
    ? { mailed: true, expiresAt: result.expiresAt }
    : { mailed: false, link: result.link, expiresAt: result.expiresAt, reason: result.reason };
}

function roleSlug(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  const suffix = crypto.randomUUID().slice(0, 8);
  return `r-${base || "rol"}-${suffix}`;
}

export async function authHeaders(): Promise<Headers> {
  const headers = new Headers();
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();
    const origin = request?.headers.get("origin") || (request ? new URL(request.url).origin : "");
    if (origin) headers.set("origin", origin);
  } catch {
    /* called outside a request */
  }
  if (!headers.has("origin")) headers.set("origin", "http://127.0.0.1:8080");
  return headers;
}

export async function setPermission(
  sql: Sql,
  actor: Administrator,
  data: { roleId: string; key: string; granted: boolean },
) {
  if (!actor.may("roles.manage"))
    return { ok: false as const, error: "No tienes permiso para esto." };
  if (data.roleId === "admin")
    return { ok: false as const, error: "El rol Administrador siempre lo tiene todo." };
  const roles = await sql<{
    id: string;
  }>`select id from app_role where id = ${data.roleId} limit 1`;
  if (!roles[0]) return { ok: false as const, error: "Ese rol no está." };
  const above = await ceilingRefusal(sql, await actor.ceiling(), {
    roleId: data.roleId,
    permission: data.key,
  });
  if (above) return { ok: false as const, error: above };
  if (data.granted && isGuestRole(data.roleId) && !GUEST_PERMISSIONS.includes(data.key))
    return { ok: false as const, error: GUEST_LIMIT };
  if (data.granted) {
    await sql`
      insert into app_role_permission (role_id, permission_key)
      values (${data.roleId}, ${data.key})
      on conflict do nothing
    `;
  } else {
    await sql`delete from app_role_permission where role_id = ${data.roleId} and permission_key = ${data.key}`;
  }
  forgetRoleGrants();
  await writeLog(
    sql,
    actor,
    "Roles",
    `${data.granted ? "Activa" : "Quita"} ${data.key} en ${data.roleId}`,
  );
  return { ok: true as const };
}

export async function createAccount(sql: Sql, actor: Administrator, data: NewAccount) {
  if (!actor.may("users.create"))
    return { ok: false as const, error: "Sin permiso para crear usuarios." };
  const email = emailForUsername(data.username);
  if (!email)
    return {
      ok: false as const,
      error: "El usuario solo admite letras, números, punto, guion y guion bajo.",
    };
  if (!emailPattern.test(data.email))
    return { ok: false as const, error: "El correo no es válido." };
  const role = await sql<{
    id: string;
  }>`select id from app_role where id = ${data.roleId} limit 1`;
  if (!role[0]) return { ok: false as const, error: "Ese rol no existe." };
  if (isGuestRole(data.roleId)) return { ok: false as const, error: GUEST_ROLE };
  const above = await ceilingRefusal(sql, await actor.ceiling(), { roleId: data.roleId });
  if (above) return { ok: false as const, error: above };
  const login = data.username.trim().toLowerCase();
  const taken = await sql<{
    user_id: string;
  }>`select user_id from app_user_role where login_name = ${login} limit 1`;
  if (taken[0]) return { ok: false as const, error: "Ese usuario ya existe." };
  const auth = await (await import("@/lib/auth/server")).getAuth();
  const { issueAccess, temporaryPassword } = await import("@/server/temp-access");
  try {
    // Generate an unknown password; issueAccess installs the actual temporary credential.
    await auth.api.signUpEmail({
      body: {
        name: data.name.trim(),
        email,
        password: `${temporaryPassword()}${temporaryPassword()}`,
      },
      headers: await authHeaders(),
    });
  } catch {
    return { ok: false as const, error: "No se pudo crear el usuario." };
  }
  const created = await sql<{ id: string }>`select id from "user" where email = ${email} limit 1`;
  const id = created[0]?.id;
  if (!id) return { ok: false as const, error: "No se pudo crear el usuario." };
  await sql`delete from "session" where "userId" = ${id}`;
  await sql`
    insert into app_user_role (user_id, role_id, login_name)
    values (${id}, ${data.roleId}, ${login})
  `;
  await sql`
    insert into app_profile (user_id, contact_email) values (${id}, ${data.email})
    on conflict (user_id) do update set contact_email = excluded.contact_email
  `;
  await writeLog(sql, actor, "Usuarios", `Crea a ${login}`);
  const access = await issueAccess(sql, id, { resent: false });
  return { ok: true as const, id, access: outcome(access) };
}

/** Without `email`, the one it has stays. */
export async function updateAccount(
  sql: Sql,
  actor: Administrator,
  data: { userId: string; name: string; roleId: string; email?: string },
) {
  if (!actor.may("users.update"))
    return { ok: false as const, error: "Sin permiso para actualizar usuarios." };
  if (data.email && !emailPattern.test(data.email))
    return { ok: false as const, error: "El correo no es válido." };
  const current = await sql<{
    role_id: string | null;
    owner: unknown;
    source: string | null;
    name: string;
  }>`
    select m.role_id, m.source, u.name,
      exists(select 1 from app_admin a where a.user_id = u.id) as owner
    from "user" u
    left join app_user_role m on m.user_id = u.id
    where u.id = ${data.userId}
    limit 1
  `;
  const row = current[0];
  if (!row) return { ok: false as const, error: "Ese usuario no está." };
  if (row.source === GUEST_SOURCE) return { ok: false as const, error: GUEST_ACCOUNT };
  const role = await sql<{
    id: string;
  }>`select id from app_role where id = ${data.roleId} limit 1`;
  if (!role[0]) return { ok: false as const, error: "Ese rol no existe." };
  if (isGuestRole(data.roleId)) return { ok: false as const, error: GUEST_ROLE };
  const above = await ceilingRefusal(sql, await actor.ceiling(), {
    userId: data.userId,
    roleId: data.roleId,
  });
  if (above) return { ok: false as const, error: above };
  if (flag(row.owner) && data.roleId !== "admin") {
    return { ok: false as const, error: "El administrador inicial conserva ese rol." };
  }
  if (row.role_id === "admin" && data.roleId !== "admin") {
    const count = await sql<{
      n: number;
    }>`select count(*)::int as n from app_user_role where role_id = 'admin'`;
    if (Number(count[0]?.n ?? 0) <= 1) {
      return { ok: false as const, error: "Tiene que quedar al menos un administrador." };
    }
  }
  // LDAP owns the name of directory accounts.
  const name = row.source === "ldap" ? row.name : data.name.trim();
  await sql`update "user" set name = ${name}, "updatedAt" = now() where id = ${data.userId}`;
  await sql`update app_user_role set role_id = ${data.roleId} where user_id = ${data.userId}`;
  // External providers control email through syncExternalEmail.
  const { externalEmail } = await import("@/lib/auth/provision.server");
  if (data.email !== undefined && !(await externalEmail(sql, data.userId))) {
    const contact = data.email || null;
    await sql`
      insert into app_profile (user_id, contact_email) values (${data.userId}, ${contact})
      on conflict (user_id) do update set contact_email = excluded.contact_email
    `;
  }
  await writeLog(sql, actor, "Usuarios", `Actualiza a ${name}`);
  return { ok: true as const };
}

export async function deleteAccount(sql: Sql, actor: Administrator, data: { userId: string }) {
  if (!actor.may("users.delete"))
    return { ok: false as const, error: "Sin permiso para eliminar usuarios." };
  if (data.userId === actor.id)
    return { ok: false as const, error: "No puedes eliminarte a ti mismo." };
  const current = await sql<{ role_id: string | null; owner: unknown; name: string }>`
    select u.name, m.role_id, exists(select 1 from app_admin a where a.user_id = u.id) as owner
    from "user" u
    left join app_user_role m on m.user_id = u.id
    where u.id = ${data.userId}
    limit 1
  `;
  const row = current[0];
  if (!row) return { ok: false as const, error: "Ese usuario no está." };
  const above = await ceilingRefusal(sql, await actor.ceiling(), { userId: data.userId });
  if (above) return { ok: false as const, error: above };
  if (flag(row.owner))
    return { ok: false as const, error: "El administrador inicial no se elimina." };
  if (row.role_id === "admin") {
    const count = await sql<{
      n: number;
    }>`select count(*)::int as n from app_user_role where role_id = 'admin'`;
    if (Number(count[0]?.n ?? 0) <= 1) {
      return { ok: false as const, error: "Tiene que quedar al menos un administrador." };
    }
  }
  await removeUserFiles(sql, data.userId);
  await forgetPerson(sql, data.userId);
  await dropRecordings(sql, data.userId);
  await revokeUser(sql, data.userId);
  await sql`delete from "user" where id = ${data.userId}`;
  await writeLog(sql, actor, "Usuarios", `Elimina a ${row.name}`);
  return { ok: true as const };
}

export async function createRole(sql: Sql, actor: Administrator, data: { name: string }) {
  if (!actor.may("roles.manage"))
    return { ok: false as const, error: "Sin permiso para crear roles." };
  const name = data.name.trim();
  const clash = await sql<{
    id: string;
  }>`select id from app_role where lower(name) = lower(${name}) limit 1`;
  if (clash[0]) return { ok: false as const, error: "Ya hay un rol con ese nombre." };
  const id = roleSlug(name);
  await sql`insert into app_role (id, name, fixed) values (${id}, ${name}, false)`;
  // A role starts by reading notes, unless its maker cannot.
  if (!(await ceilingRefusal(sql, await actor.ceiling(), { permission: "notes.read" })))
    await sql`
      insert into app_role_permission (role_id, permission_key)
      values (${id}, 'notes.read')
      on conflict do nothing
    `;
  await writeLog(sql, actor, "Roles", `Crea el rol ${name}`);
  return { ok: true as const, id };
}

export async function renameRole(
  sql: Sql,
  actor: Administrator,
  data: { id: string; name: string },
) {
  if (!actor.may("roles.manage"))
    return { ok: false as const, error: "Sin permiso para renombrar roles." };
  const role = await sql<{
    fixed: unknown;
  }>`select fixed from app_role where id = ${data.id} limit 1`;
  if (!role[0]) return { ok: false as const, error: "Ese rol no está." };
  const above = await ceilingRefusal(sql, await actor.ceiling(), { roleId: data.id });
  if (above) return { ok: false as const, error: above };
  if (flag(role[0].fixed))
    return { ok: false as const, error: "Los roles predeterminados no se renombran." };
  const name = data.name.trim();
  const clash = await sql<{ id: string }>`
    select id from app_role where lower(name) = lower(${name}) and id <> ${data.id} limit 1
  `;
  if (clash[0]) return { ok: false as const, error: "Ya hay un rol con ese nombre." };
  await sql`update app_role set name = ${name} where id = ${data.id}`;
  await writeLog(sql, actor, "Roles", `Renombra un rol a ${name}`);
  return { ok: true as const };
}

export async function deleteRole(sql: Sql, actor: Administrator, data: { id: string }) {
  if (!actor.may("roles.manage"))
    return { ok: false as const, error: "Sin permiso para eliminar roles." };
  const role = await sql<{
    fixed: unknown;
    name: string;
  }>`select fixed, name from app_role where id = ${data.id} limit 1`;
  if (!role[0]) return { ok: false as const, error: "Ese rol no está." };
  const above = await ceilingRefusal(sql, await actor.ceiling(), { roleId: data.id });
  if (above) return { ok: false as const, error: above };
  if (flag(role[0].fixed))
    return { ok: false as const, error: "Los roles predeterminados no se eliminan." };
  const used = await sql<{
    n: number;
  }>`select count(*)::int as n from app_user_role where role_id = ${data.id}`;
  if (Number(used[0]?.n ?? 0) > 0) {
    return { ok: false as const, error: "Hay usuarios con este rol. Cámbiales el rol antes." };
  }
  await sql`delete from app_role where id = ${data.id}`;
  forgetRoleGrants();
  await writeLog(sql, actor, "Roles", `Elimina el rol ${role[0].name}`);
  return { ok: true as const };
}
