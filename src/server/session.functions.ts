import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { BUILD } from "@/lib/build";
import { DESIGN_IDS } from "@/domain/design";
import { allowedSessionTtl } from "@/domain/session";
import { THEMES, type ThemeId } from "@/app/theme";
import { assertLease, requireLease, revokeAll, revokeUser, writeTtl } from "@/server/lease";
import { measureStores } from "@/server/measure";
import { limitedByHub, policyFloor } from "@/server/policy-floor";
import { readPermissionGrants, readUserProfile, allows } from "@/server/profile";
import { agentsFor } from "@/server/federation/agents";
import { isGuest } from "@/server/guests";
import { federationMode } from "@/domain/federation/mode";
import { stoppingAt } from "@/server/federation/updates";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const sessionPulse = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const lease = await assertLease(sql, context.userId);
    if (!lease.ok) return { ok: false as const };
    const [grants, stopping] = await Promise.all([
      readPermissionGrants(sql, context.userId),
      federationMode(process.env.FEDERATION_MODE) === "node" ? stoppingAt(sql) : null,
    ]);
    return { ok: true as const, expiresAt: lease.expiresAt, stopping, build: BUILD, ...grants };
  });

export const revokeOwnLease = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await revokeUser(sql, context.userId);
    return { ok: true as const };
  });

export const setSessionTtl = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ seconds: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    if (!allowedSessionTtl(data.seconds)) return { ok: false as const };
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "session.manage")) return { ok: false as const };
    const { session } = await policyFloor(sql);
    if (session && data.seconds > session) return limitedByHub;
    await writeTtl(sql, data.seconds);
    await revokeAll(sql);
    return { ok: true as const };
  });

export const accountState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const local = await sql<{ id: string }>`
      select id from "account"
      where "userId" = ${context.userId} and "providerId" = 'credential' and password is not null limit 1
    `;
    const guest = await isGuest(sql, context.userId);
    return {
      ...profile,
      localPassword: local.length > 0,
      guest,
      /** Of another instance, and may read here with an assistant. */
      agents: guest && (await agentsFor(sql, context.userId)),
    };
  });

/** Account interface-language preference. */
/** The person's own theme and design; only what changed is sent. */
export const saveAppearance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        theme: z.enum(THEMES.map((item) => item.id) as [ThemeId, ...ThemeId[]]).optional(),
        design: z.enum(DESIGN_IDS).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const theme = data.theme ?? null;
    const design = data.design ?? null;
    await sql`
      insert into app_profile (user_id, theme, design) values (${context.userId}, ${theme}, ${design})
      on conflict (user_id) do update set
        theme = coalesce(${theme}, app_profile.theme),
        design = coalesce(${design}, app_profile.design)
    `;
    return { ok: true as const };
  });

export const savePreferences = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ locale: z.enum(["es", "en"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await sql`
      insert into app_profile (user_id, locale) values (${context.userId}, ${data.locale})
      on conflict (user_id) do update set locale = ${data.locale}
    `;
    return { ok: true as const };
  });

export const updateAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().trim().min(1).max(80),
        /** Omitting email leaves it unchanged; account email settings manage it. */
        contactEmail: z.string().trim().max(120).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (data.contactEmail && !emailPattern.test(data.contactEmail)) {
      return { ok: false as const, error: "El correo no es válido." };
    }
    const sql = await requireLease(context.userId);
    if (await isGuest(sql, context.userId)) {
      const { displayName } = await readUserProfile(sql, context.userId);
      if (data.name !== displayName)
        return { ok: false as const, error: "Tu nombre es el que tienes en tu instancia." };
    }
    await sql`update "user" set name = ${data.name}, "updatedAt" = now() where id = ${context.userId}`;
    const { externalEmail } = await import("@/lib/auth/provision.server");
    // External providers control email through syncExternalEmail.
    if (data.contactEmail !== undefined && !(await externalEmail(sql, context.userId))) {
      const email = data.contactEmail || null;
      await sql`
        insert into app_profile (user_id, contact_email)
        values (${context.userId}, ${email})
        on conflict (user_id) do update set contact_email = ${email}
      `;
    }
    const rows = await sql<{
      contact_email: string | null;
    }>`select contact_email from app_profile where user_id = ${context.userId}`;
    return {
      ok: true as const,
      displayName: data.name,
      contactEmail: rows[0]?.contact_email ?? "",
    };
  });

export const storageReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "admin.access")) return { ok: false as const, stores: [] };
    return { ok: true as const, stores: await measureStores(sql) };
  });
