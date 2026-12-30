import { createServerFn } from "@tanstack/react-start";
import { claimJob } from "@/server/jobs";
import { announceSetupCode, sameSetupCode, setupCode } from "@/server/setup-code";
import { filterInstant, likePattern } from "@/domain/log-filter";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { providerReady, readProvider } from "@/lib/auth/providers.server";
import { requireLease, readTtl } from "@/server/lease";
import { measureSystem } from "@/server/measure";
import {
  ADMIN_EMAIL,
  STRONG_PASSWORD,
  documentEngine,
  emailForUsername,
  fileEngine,
  relationalEngine,
} from "@/server/platform";
import * as accounts from "@/server/accounts";
import { isLightHub } from "@/domain/federation/light";
import { federationMode } from "@/domain/federation/mode";
import { shownPermission } from "@/server/federation/access";
import { ceilingError, readCeiling } from "@/server/admin-ceiling";
import { allows, readUserProfile } from "@/server/profile";
import { queryContent } from "@/server/index/query";
import { searchShared } from "@/server/index/shared-search";
import { logActivity } from "@/server/audit";
import { inOrder, pageQuery, peoplePage } from "@/server/people";
import { probeClamd } from "@/server/clamav";
import { probeBucket } from "@/server/storage";
import { readExtensions, setExtension } from "@/server/extensions";
import { FIRST_START, START_IDS } from "@/domain/modules/starts";
import { startOffers, startWith } from "@/server/first-modules";
import { saveReach } from "@/server/module-reach";
import { isPlaced, moduleOnFor } from "@/server/switches";
import { listOrgs } from "@/server/orgs";

type Sql = Awaited<ReturnType<typeof import("@/lib/db").getSql>>;

const docSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().max(200),
  kind: z.enum(["markdown", "file"]),
  portfolioId: z.string().max(80).nullable(),
  body: z.string().max(4000),
  links: z
    .array(z.object({ targetId: z.string().max(80), kind: z.enum(["referencia", "llama"]) }))
    .max(80),
});

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

/** Database timestamp in milliseconds, or null. */
function epoch(value: unknown): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
  return Number.isNaN(ms) ? null : ms;
}

async function sqlClient(): Promise<Sql> {
  const { getSql } = await import("@/lib/db");
  return getSql();
}

async function isAdmin(sql: Sql, userId: string): Promise<boolean> {
  const rows = await sql<{
    user_id: string;
  }>`select user_id from app_admin where user_id = ${userId} limit 1`;
  return rows.length > 0;
}

async function ensureAdminGrants(sql: Sql): Promise<void> {
  await sql`
    insert into app_role_permission (role_id, permission_key)
    select 'admin', key from app_permission
    on conflict do nothing
  `;
}

async function writeLog(
  sql: Sql,
  actor: string,
  area: string,
  message: string,
  actorId: string,
): Promise<void> {
  await logActivity(sql, { actorId, actorName: actor, area, message });
}

/** Who asks, for the rules of accounts.ts. */
async function administrator(userId: string) {
  const sql = await requireLease(userId);
  return { sql, actor: await accounts.localAdministrator(sql, userId) };
}

export const accessState = createServerFn({ method: "GET" }).handler(async () => {
  const sql = await sqlClient();
  const rows = await sql<{ login_name: string; must_change_password: unknown }>`
    select login_name, must_change_password from app_admin limit 1
  `;
  const row = rows[0];
  if (!row) {
    announceSetupCode();
    return {
      installed: false as const,
      loginName: "admin",
      mustChangePassword: false,
      starts: await startOffers(sql),
    };
  }
  return {
    installed: true as const,
    loginName: row.login_name || "admin",
    mustChangePassword: flag(row.must_change_password),
  };
});

export const createInitialAdmin = createServerFn({ method: "POST" })
  .validator((input: unknown) =>
    z
      .object({
        username: z.string().trim().min(1).max(32),
        password: z.string().min(1).max(128),
        setupCode: z.string().max(64),
        start: z.enum(START_IDS).default(FIRST_START),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    // Without the installation code, whoever reached a new install first would own it.
    if (!sameSetupCode(data.setupCode, setupCode())) {
      return { ok: false as const, error: "El código de instalación no es correcto." };
    }
    if (data.password.length < STRONG_PASSWORD)
      return { ok: false as const, error: "La contraseña necesita al menos 8 caracteres." };
    const email = emailForUsername(data.username);
    if (!email) {
      return {
        ok: false as const,
        error: "El usuario solo admite letras, números, punto, guion y guion bajo.",
      };
    }
    const sql = await sqlClient();
    // One creation at a time: two forms sent together must not both become administrator.
    if (!(await claimJob(sql, "setup-admin", 60_000))) {
      return {
        ok: false as const,
        error: "Ya se está creando el administrador. Espera un momento.",
      };
    }
    const existing = await sql<{ user_id: string }>`select user_id from app_admin limit 1`;
    if (existing.length > 0) {
      return {
        ok: false as const,
        error: "El administrador ya está creado. Entra con ese usuario.",
      };
    }
    await startWith(sql, data.start);
    const auth = await (await import("@/lib/auth/server")).getAuth();
    try {
      await auth.api.signUpEmail({
        body: { name: "Administrador", email, password: data.password },
        headers: await accounts.authHeaders(),
      });
    } catch {
      return { ok: false as const, error: "No se pudo crear el administrador." };
    }
    const created = await sql<{ id: string }>`select id from "user" where email = ${email} limit 1`;
    const id = created[0]?.id;
    if (!id) return { ok: false as const, error: "No se pudo crear el administrador." };
    const login = data.username.trim().toLowerCase();
    await sql`
      insert into app_admin (user_id, must_change_password, login_name, chosen)
      values (${id}, false, ${login}, true)
      on conflict (user_id) do nothing
    `;
    await sql`
      insert into app_user_role (user_id, role_id, login_name)
      values (${id}, 'admin', ${login})
      on conflict (user_id) do update set role_id = 'admin'
    `;
    return { ok: true as const, email };
  });

export const sessionProfile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    return readUserProfile(sql, context.userId);
  });

export const adminState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const light = isLightHub(process.env);
    const empty = {
      light,
      email: profile.email,
      loginName: profile.loginName,
      displayName: profile.displayName,
      contactEmail: profile.contactEmail,
      mustChangePassword: profile.mustChangePassword,
      sessionTtl: await readTtl(sql),
      roles: [],
      permissions: [],
      sources: [],
      plugins: [],
      indexed: 0,
      owner: profile.isAdmin,
      actorPermissions: [] as string[],
      engines: { relational: relationalEngine(), documents: documentEngine(), files: fileEngine() },
      directory: false,
    };
    if (!profile.canAdmin) return { isAdmin: false as const, ...empty };
    await ensureAdminGrants(sql);
    const ceiling = await readCeiling(sql, context.userId);
    const roles = await sql<{
      id: string;
      name: string;
      fixed: unknown;
    }>`select id, name, fixed from app_role order by name`;
    const mode = federationMode(process.env.FEDERATION_MODE);
    const permissions = (
      await sql<{ key: string; label: string; description: string; area: string; sort: number }>`
        select key, label, description, area, sort from app_permission order by sort, label
      `
    ).filter((item) => shownPermission(item.key, mode));
    const grants = await sql<{ role_id: string; permission_key: string }>`
      select role_id, permission_key from app_role_permission
    `;
    const sources = await sql<{ id: string; kind: string; label: string; enabled: unknown }>`
      select id, kind, label, enabled from app_source order by label
    `;
    const plugins = await readExtensions(sql);
    const count = await sql<{
      n: number;
    }>`select count(*)::int as n from doc_index where user_id = ${context.userId}`;
    const byRole = new Map<string, string[]>();
    for (const grant of grants) {
      const list = byRole.get(grant.role_id) ?? [];
      list.push(grant.permission_key);
      byRole.set(grant.role_id, list);
    }
    return {
      isAdmin: true as const,
      light,
      owner: profile.isAdmin,
      email: profile.email || ADMIN_EMAIL,
      loginName: profile.loginName || "admin",
      displayName: profile.displayName,
      contactEmail: profile.contactEmail,
      mustChangePassword: profile.mustChangePassword,
      sessionTtl: empty.sessionTtl,
      actorPermissions: profile.permissions,
      roles: roles.map((role) => ({
        id: role.id,
        name: role.name,
        fixed: flag(role.fixed),
        locked: role.id === "admin",
        // Whether the caller may give this role or change it; see admin-ceiling.ts.
        within: ceiling.role(role.id),
        permissions:
          role.id === "admin" ? permissions.map((item) => item.key) : (byRole.get(role.id) ?? []),
      })),
      permissions,
      sources: sources.map((source) => ({
        id: source.id,
        kind: source.kind,
        label: source.label,
        enabled: flag(source.enabled),
      })),
      plugins,
      indexed: Number(count[0]?.n ?? 0),
      engines: empty.engines,
      // People can be added from the directory before they sign in (directory.functions.ts).
      directory: providerReady(await readProvider(sql, "ldap")),
    };
  });

/** A page of the accounts, for the administration of users. */
export const adminUsers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const actor = await readUserProfile(sql, context.userId);
    if (!["users.create", "users.update", "users.delete"].some((key) => allows(actor, key)))
      return { ok: false as const };
    const { ids, more } = await peoplePage(sql, data);
    const ceiling = await readCeiling(sql, context.userId);
    const rows = await sql<{
      id: string;
      name: string;
      login_name: string | null;
      role_id: string | null;
      role_name: string | null;
      owner: unknown;
      source: string | null;
      first_login_at: unknown;
      last_seen_at: unknown;
      contact_email: string | null;
      access_expires: unknown;
      access_used: unknown;
      second_factor: unknown;
    }>`
      select u.id, u.name, u."twoFactorEnabled" as second_factor, m.login_name, m.role_id, r.name as role_name, m.source,
        exists(select 1 from app_admin a where a.user_id = u.id) as owner,
        p.first_login_at, p.last_seen_at, p.contact_email,
        t.expires_at as access_expires, t.used_at as access_used
      from "user" u
      left join app_user_role m on m.user_id = u.id
      left join app_role r on r.id = m.role_id
      left join app_profile p on p.user_id = u.id
      left join app_temp_access t on t.user_id = u.id
      where u.id = any(string_to_array(${ids.join("\n")}, E'\\n'))
    `;
    return {
      ok: true as const,
      more,
      people: inOrder(ids, rows).map((person) => ({
        id: person.id,
        name: person.name,
        loginName: person.login_name ?? "",
        roleId: person.role_id ?? "",
        roleName: person.role_name ?? "Sin rol",
        owner: flag(person.owner),
        // Whether the caller may act on this account; see admin-ceiling.ts.
        within: ceiling.person({ owner: flag(person.owner), roleId: person.role_id }),
        source: person.source ?? "local",
        secondFactor: flag(person.second_factor),
        firstLoginAt: epoch(person.first_login_at),
        lastSeenAt: epoch(person.last_seen_at),
        email: person.contact_email ?? "",
        // Temporary email access: unused, used but awaiting password change, or expired.
        access:
          person.access_expires == null
            ? null
            : {
                expiresAt: Number(person.access_expires),
                state:
                  person.access_used != null
                    ? ("used" as const)
                    : Number(person.access_expires) <= Date.now()
                      ? ("expired" as const)
                      : ("pending" as const),
              },
      })),
    };
  });

export const markPasswordChanged = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    // User signed in with a temporary emailed password.
    const { clearTempAccess } = await import("@/server/temp-access");
    if (!(await clearTempAccess(sql, context.userId))) return { ok: false as const };
    if (await isAdmin(sql, context.userId)) {
      await sql`update app_admin set must_change_password = false where user_id = ${context.userId}`;
    }
    return { ok: true as const };
  });

export const setRolePermission = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        roleId: z.string().min(1).max(48),
        key: z.string().min(1).max(40),
        granted: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.setPermission(sql, actor, data);
  });

export const setPluginEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().min(1).max(40), enabled: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "plugins.manage"))
      return { ok: false as const, error: "No tienes permiso para esto." };
    const result = await setExtension(sql, data.id, data.enabled);
    if (result.ok)
      await writeLog(
        sql,
        profile.loginName || profile.displayName,
        "Extensiones",
        `${data.enabled ? "Activa" : "Desactiva"} ${data.id}`,
        context.userId,
      );
    return result;
  });

/** The organizations to choose from there. */
export const pluginOrgs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    return allows(profile, "plugins.manage") ? listOrgs(sql) : null;
  });

/** Administración → Extensiones: whether all the organizations have a module, or only some. */
export const setPluginReach = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(40),
        some: z.boolean(),
        orgIds: z.array(z.string().min(1).max(80)).max(10_000),
        withoutOrg: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data: { id, ...reach } }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "plugins.manage"))
      return { ok: false as const, error: "No tienes permiso para esto." };
    if (!(await saveReach(sql, id, reach)))
      return { ok: false as const, error: "Esa extensión no existe." };
    await writeLog(
      sql,
      profile.loginName || profile.displayName,
      "Extensiones",
      reach.some ? `Deja ${id} en ${reach.orgIds.length} organizaciones` : `Deja ${id} en todas`,
      context.userId,
    );
    return { ok: true as const };
  });

export const setSourceEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().min(1).max(40), enabled: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "sources.manage")) return { ok: false as const };
    await sql`update app_source set enabled = ${data.enabled} where id = ${data.id}`;
    return { ok: true as const };
  });

/** Administración → Extensiones → «Comprobar»: every check again, without the 10 s cache. */
export const checkExtensions = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "plugins.manage")) return [];
    return readExtensions(sql, true);
  });

export const listPlugins = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const sql = await sqlClient();
    // Active: turned on and its service answering, so a paused extension hides until it is back.
    const extensions = await readExtensions(sql);
    const [{ sessionUser }, { getRequest }] = await Promise.all([
      import("@/lib/auth/verify.server"),
      import("@tanstack/react-start/server"),
    ]);
    const user = await sessionUser(getRequest().headers).catch(() => null);
    return Object.fromEntries(
      await Promise.all(
        extensions.map(async ({ id, active }) => {
          // What goes by the place of each document is said there (`sharedWithMe`).
          const theirs = !user || isPlaced(id) || (await moduleOnFor(sql, id, user.id));
          return [id, active && theirs] as const;
        }),
      ),
    );
  } catch {
    return {} as Record<string, boolean>;
  }
});

export const probeSources = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "sources.manage")) return { bucket: null, antivirus: null };
    const [bucket, antivirus] = await Promise.all([probeBucket(), probeClamd(sql)]);
    return { bucket, antivirus };
  });

export const syncDocuments = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ docs: z.array(docSchema).max(300) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const sources = await sql<{
      enabled: unknown;
    }>`select enabled from app_source where id = 'documents' limit 1`;
    if (sources[0] && !flag(sources[0].enabled)) return { indexed: 0 };
    // Keep the content index intact; background indexing writes bodies. Update the title early so renames appear immediately.
    for (const doc of data.docs) {
      await sql`
        insert into doc_index (user_id, doc_id, title, kind, portfolio_id, body, links_json, updated_at)
        values (
          ${context.userId},
          ${doc.id},
          ${doc.title},
          ${doc.kind},
          ${doc.portfolioId},
          ${doc.body},
          ${JSON.stringify(doc.links)},
          now()
        )
        on conflict (user_id, doc_id) do update set
          title = excluded.title,
          kind = excluded.kind,
          portfolio_id = excluded.portfolio_id,
          links_json = excluded.links_json,
          updated_at = now()
      `;
    }
    return { indexed: data.docs.length };
  });

export const searchDocuments = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        q: z.string().max(80),
        scope: z
          .object({
            formats: z.array(z.string().max(64)).max(32),
            folder: z.string().max(512),
            root: z.string().max(80),
          })
          .strict()
          .optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const q = data.q.trim();
    const empty = {
      hits: [] as {
        id: string;
        title: string;
        kind: string;
        snippet: string;
        passages: { before: string; match: string; after: string }[];
        more: number;
        /** Set when the document is someone else's, read through this share or workspace. */
        shareId?: string;
      }[],
      engine: documentEngine(),
      unavailable: false,
    };
    if (!q) return empty;
    const hits = await queryContent(sql, context.userId, q, undefined, data.scope);
    // Grafeno is the search engine: without it there is no search, never a scan of the text.
    if (hits === null) return { ...empty, unavailable: true };
    const found = hits.map((hit) => ({
      id: hit.id,
      title: hit.title,
      kind: hit.kind,
      snippet: hit.snippet,
      passages: hit.passages,
      more: hit.more,
    }));
    if (data.scope) return { hits: found, engine: documentEngine(), unavailable: false };
    // Then what others share with the caller and the workspaces they are in.
    const shared = (await searchShared(sql, context.userId, q)).hits.map((hit) => ({
      id: hit.id,
      title: hit.title,
      kind: hit.kind,
      snippet: hit.snippet,
      passages: hit.passages,
      more: hit.more,
      shareId: hit.shareId,
    }));
    return { hits: [...found, ...shared], engine: documentEngine(), unavailable: false };
  });

const userInput = z.object({
  name: z.string().trim().min(1).max(80),
  username: z.string().trim().min(1).max(32),
  email: z.string().trim().min(1).max(120),
  roleId: z.string().min(1).max(48),
});

export const createVaultUser = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => userInput.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    const made = await accounts.createAccount(sql, actor, data);
    return made.ok ? { ok: made.ok, access: made.access } : made;
  });

/** Issue a fresh temporary password and access email after expiry or delivery failure. */
export const resendVaultAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const actor = await readUserProfile(sql, context.userId);
    if (!allows(actor, "users.update"))
      return { ok: false as const, error: "Sin permiso para actualizar usuarios." };
    const rows = await sql<{
      login_name: string | null;
      source: string | null;
      owner: unknown;
      credential: unknown;
    }>`
      select m.login_name, m.source,
        exists(select 1 from app_admin a where a.user_id = u.id) as owner,
        exists(select 1 from "account" c where c."userId" = u.id and c."providerId" = 'credential') as credential
      from "user" u left join app_user_role m on m.user_id = u.id
      where u.id = ${data.userId} limit 1
    `;
    const row = rows[0];
    if (!row) return { ok: false as const, error: "Ese usuario no está." };
    const above = await ceilingError(sql, context.userId, { userId: data.userId });
    if (above) return { ok: false as const, error: above };
    if (flag(row.owner))
      return {
        ok: false as const,
        error: "El administrador inicial cambia su contraseña desde su cuenta.",
      };
    if ((row.source && row.source !== "local") || !flag(row.credential)) {
      return {
        ok: false as const,
        error: "Esa cuenta entra con un proveedor externo: no tiene contraseña de Grafito.",
      };
    }
    const { issueAccess } = await import("@/server/temp-access");
    const access = await issueAccess(sql, data.userId, { resent: true });
    await writeLog(
      sql,
      actor.loginName || actor.displayName,
      "Usuarios",
      `Reenvía el acceso a ${row.login_name ?? data.userId}`,
      context.userId,
    );
    return { ok: true as const, access: accounts.outcome(access) };
  });

/** For whoever lost the app and the recovery codes: the password alone is enough again. */
export const removeSecondFactor = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const actor = await readUserProfile(sql, context.userId);
    if (!allows(actor, "users.update"))
      return { ok: false as const, error: "Sin permiso para actualizar usuarios." };
    const rows = await sql<{ login_name: string | null; owner: unknown }>`
      select m.login_name, exists(select 1 from app_admin a where a.user_id = u.id) as owner
      from "user" u left join app_user_role m on m.user_id = u.id
      where u.id = ${data.userId} limit 1
    `;
    const row = rows[0];
    if (!row) return { ok: false as const, error: "Ese usuario no está." };
    const above = await ceilingError(sql, context.userId, { userId: data.userId });
    if (above) return { ok: false as const, error: above };
    if (flag(row.owner))
      return {
        ok: false as const,
        error: "El administrador inicial quita su segundo factor desde su cuenta.",
      };
    await sql`update "user" set "twoFactorEnabled" = false where id = ${data.userId}`;
    await sql`delete from "twoFactor" where "userId" = ${data.userId}`;
    await writeLog(
      sql,
      actor.loginName || actor.displayName,
      "Usuarios",
      `Quita el segundo factor de ${row.login_name ?? data.userId}`,
      context.userId,
    );
    return { ok: true as const };
  });

export const updateVaultUser = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        userId: z.string().min(1).max(80),
        name: z.string().trim().min(1).max(80),
        roleId: z.string().min(1).max(48),
        email: z.string().trim().max(120),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.updateAccount(sql, actor, data);
  });

export const deleteVaultUser = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.deleteAccount(sql, actor, data);
  });

export const createRole = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ name: z.string().trim().min(2).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.createRole(sql, actor, data);
  });

export const renameRole = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ id: z.string().min(1).max(48), name: z.string().trim().min(2).max(40) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.renameRole(sql, actor, data);
  });

export const deleteRole = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(48) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, actor } = await administrator(context.userId);
    return accounts.deleteRole(sql, actor, data);
  });

export const systemSnapshot = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const actor = await readUserProfile(sql, context.userId);
    if (!allows(actor, "monitor.view")) return { ok: false as const };
    return { ok: true as const, ...(await measureSystem()) };
  });

export const systemLogs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        actor: z.string().max(120).optional(),
        text: z.string().max(200).optional(),
        from: z.string().max(40).optional(),
        to: z.string().max(40).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const actor = await readUserProfile(sql, context.userId);
    if (!allows(actor, "monitor.view")) {
      return {
        ok: false as const,
        rows: [] as { id: string; at: string; actor: string; area: string; message: string }[],
      };
    }
    const who = data.actor?.trim() ?? "";
    const text = data.text?.trim() ?? "";
    const from = filterInstant(data.from);
    const to = filterInstant(data.to);
    const rows = await sql<{
      id: string;
      at: string;
      actor: string;
      area: string;
      message: string;
    }>`
      select id, at::text as at, actor, area, message
      from app_log
      where (${who === ""} or actor ilike ${who ? likePattern(who) : ""})
        and (${text === ""} or message ilike ${text ? likePattern(text) : ""}
          or area ilike ${text ? likePattern(text) : ""})
        and (${from === ""} or at >= ${from || "1970-01-01"}::timestamptz)
        and (${to === ""} or at <= ${to || "1970-01-01"}::timestamptz)
      order by at desc
      limit 200
    `;
    return {
      ok: true as const,
      rows: rows.map((row) => ({
        id: row.id,
        at: String(row.at),
        actor: row.actor,
        area: row.area,
        message: row.message,
      })),
    };
  });
