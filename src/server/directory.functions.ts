import { randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { ldapEmail, searchPeople, findPerson } from "@/lib/auth/ldap.server";
import {
  domainAllowed,
  providerReady,
  readProvider,
  type LdapConfig,
} from "@/lib/auth/providers.server";
import { provisionExternalUser } from "@/lib/auth/provision.server";
import { ceilingError } from "@/server/admin-ceiling";
import { logActivity } from "@/server/audit";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { GUEST_ROLE, isGuestRole } from "@/domain/federation/guests";

/**
 * Add people from the directory (LDAP or Active Directory) before their first sign-in: the
 * administrator searches it with the provider's service account and picks who to add. Each one
 * gets the account their first LDAP sign-in would have made (same email, linked to their DN),
 * with the role chosen here, so they can be given access and space right away.
 */

async function directory(userId: string) {
  const sql = await requireLease(userId);
  const actor = await readUserProfile(sql, userId);
  if (!allows(actor, "users.create"))
    return { sql, actor, error: "Sin permiso para crear usuarios." } as const;
  const provider = await readProvider(sql, "ldap");
  if (!providerReady(provider)) return { sql, actor, error: "LDAP no está activado." } as const;
  return { sql, actor, provider, error: null } as const;
}

export const searchDirectory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ text: z.string().trim().min(2).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const found = await directory(context.userId);
    if (found.error) return { ok: false as const, error: found.error };
    const { sql, provider } = found;
    let result;
    try {
      result = await searchPeople(provider.config as LdapConfig, data.text);
    } catch {
      return { ok: false as const, error: "No se pudo conectar con el directorio." };
    }
    const emails = result.people.map(ldapEmail);
    const known = new Set(
      (
        await sql<{ email: string }>`
          select email from "user" where email = any(string_to_array(${emails.join("\n")}, E'\\n'))
        `
      ).map((row) => row.email),
    );
    return {
      ok: true as const,
      more: result.more,
      people: result.people.map((person) => ({
        uid: person.uid,
        name: person.name,
        email: person.email,
        added: known.has(ldapEmail(person)),
      })),
    };
  });

export const addFromDirectory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        uids: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
        roleId: z.string().min(1).max(80),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const found = await directory(context.userId);
    if (found.error) return { ok: false as const, error: found.error };
    const { sql, actor, provider } = found;
    const role = await sql<{ id: string }>`select id from app_role where id = ${data.roleId}`;
    if (!role[0]) return { ok: false as const, error: "Ese rol no existe." };
    if (isGuestRole(data.roleId)) return { ok: false as const, error: GUEST_ROLE };
    const above = await ceilingError(sql, context.userId, { roleId: data.roleId });
    if (above) return { ok: false as const, error: above };
    const added: string[] = [];
    const skipped: { uid: string; reason: string }[] = [];
    for (const uid of [...new Set(data.uids)]) {
      let person;
      try {
        // Read again from the directory: only what it says is used.
        person = await findPerson(provider.config as LdapConfig, uid);
      } catch {
        return { ok: false as const, error: "No se pudo conectar con el directorio." };
      }
      if (!person) {
        skipped.push({ uid, reason: "No está en el directorio." });
        continue;
      }
      const email = ldapEmail(person);
      if (!domainAllowed(provider, email)) {
        skipped.push({ uid, reason: "Su dominio de correo no tiene acceso." });
        continue;
      }
      const existing = await sql<{ id: string }>`select id from "user" where email = ${email}`;
      if (existing[0]) {
        skipped.push({ uid, reason: "Ya tiene una cuenta." });
        continue;
      }
      const id = randomUUID();
      await sql`
        insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        values (${id}, ${person.name}, ${email}, true, now(), now())
      `;
      await sql`
        insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt")
        values (${randomUUID()}, ${person.dn}, 'ldap', ${id}, now(), now())
      `;
      await provisionExternalUser(sql, {
        userId: id,
        source: "ldap",
        login: person.uid,
        roleId: data.roleId,
      });
      added.push(person.name);
    }
    if (added.length > 0)
      await logActivity(sql, {
        actorId: context.userId,
        actorName: actor.loginName || actor.displayName,
        area: "Usuarios",
        message: `Da de alta desde el directorio a ${added.join(", ")}`,
      });
    return { ok: true as const, added, skipped };
  });
