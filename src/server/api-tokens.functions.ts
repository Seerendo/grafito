import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { createToken, listTokens, revokeToken } from "@/server/api-tokens";
import { makesTokens, SURFACE_KEY, TOKEN_DAYS, TOKEN_SURFACES } from "@/domain/token-scope";
import { noteAccess, requestIp } from "@/server/audit";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";

/** Account personal REST API tokens. */

async function owner(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return {
    sql,
    profile,
    ok: makesTokens((key) => allows(profile, key) || Boolean(profile.off?.includes(key))),
  };
}

async function noteToken(
  sql: Awaited<ReturnType<typeof requireLease>>,
  userId: string,
  target: string,
  detail: string,
): Promise<void> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const ip = requestIp(getRequest());
  noteAccess(sql, {
    actorId: userId,
    action: "token",
    outcome: "ok",
    area: "API",
    target,
    detail,
    ip,
  });
}

export const myApiTokens = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, ok } = await owner(context.userId);
    if (!ok) return { ok: false as const, tokens: [] };
    return { ok: true as const, tokens: await listTokens(sql, context.userId) };
  });

export const createApiToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().max(60),
        days: z
          .number()
          .int()
          .refine((days) => (TOKEN_DAYS as readonly number[]).includes(days))
          .default(0),
        readOnly: z.boolean().default(false),
        surfaces: z
          .array(z.enum(TOKEN_SURFACES))
          .min(1)
          .default([...TOKEN_SURFACES]),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, ok, profile } = await owner(context.userId);
    if (!ok) return { ok: false as const, error: "Tu rol no puede usar la API." };
    // Never for more than what they have now.
    const surfaces = data.surfaces.filter((one) => allows(profile, SURFACE_KEY[one]));
    if (!surfaces.length)
      return { ok: false as const, error: "Este token no sirve para este acceso." };
    const created = await createToken(sql, context.userId, data.name, { ...data, surfaces });
    await noteToken(sql, context.userId, created.row.name, "Crea un token");
    return { ok: true as const, ...created };
  });

export const revokeApiToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await owner(context.userId);
    if (!ok) return { ok: false as const };
    const name = await revokeToken(sql, context.userId, data.id);
    if (name !== null) await noteToken(sql, context.userId, name, "Revoca un token");
    return { ok: true as const };
  });
