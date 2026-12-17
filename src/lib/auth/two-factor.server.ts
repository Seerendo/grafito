import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { parseSetCookieHeader, setRequestCookie } from "better-auth/cookies";
import { getSql } from "../db";
import type { Sql } from "../db";

/**
 * What Better Auth's two-factor plugin needs around it here: a way to carry the pending sign-in
 * without cookies, and the audit.
 */

/** The pending sign-in: the signed value of the plugin's own cookie, good for ten minutes. */
export const PENDING_HEADER = "x-two-factor-pending";
const COOKIE = "two_factor";
const VERIFY = "/two-factor/verify-";

/**
 * Browsers drop Secure cookies over plain http, so the step between the password and the code
 * also travels in a header, as bearer() does with the session.
 */
export function twoFactorBridge(): BetterAuthPlugin {
  return {
    id: "grafito-two-factor-bridge",
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            Boolean(ctx.path?.startsWith(VERIFY) && ctx.headers?.get(PENDING_HEADER)),
          handler: createAuthMiddleware(async (ctx) => {
            const pending = ctx.headers?.get(PENDING_HEADER);
            if (!pending) return;
            const headers = new Headers(ctx.headers);
            setRequestCookie(
              headers,
              ctx.context.createAuthCookie(COOKIE).name,
              decodeURIComponent(pending),
            );
            return { context: { headers } };
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const cookies = ctx.context.responseHeaders?.get("set-cookie");
            if (!cookies) return;
            const pending = parseSetCookieHeader(cookies).get(
              ctx.context.createAuthCookie(COOKIE).name,
            )?.value;
            if (pending) ctx.setHeader(PENDING_HEADER, encodeURIComponent(pending));
          }),
        },
      ],
    },
  };
}

/** Whose sign-in a refused code belonged to; null when the pending sign-in is not valid. */
export async function pendingUser(ctx: GenericEndpointContext): Promise<string | null> {
  try {
    const cookie = ctx.context.createAuthCookie(COOKIE);
    const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (!identifier) return null;
    return (await ctx.context.internalAdapter.findVerificationValue(identifier))?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * The second factor was turned on or off. Turning it on closes the other sessions: they were
 * opened without it.
 */
export async function secondFactorChanged(
  userId: string,
  enabled: boolean,
  context: GenericEndpointContext,
): Promise<void> {
  const sql = await getSql();
  const { noteAccess, requestIp } = await import("@/server/audit");
  if (enabled) {
    const { session, newSession } = context.context;
    await sql`
      delete from "session" where "userId" = ${userId}
        and token not in (${session?.session.token ?? ""}, ${newSession?.session.token ?? ""})
    `;
  }
  noteAccess(sql, {
    actorId: userId,
    action: "password",
    outcome: "ok",
    area: "Sesión",
    detail: enabled ? "Activa el segundo factor" : "Desactiva el segundo factor",
    ip: context.request ? requestIp(context.request) : "",
  });
}

/** Whether a password alone is not enough for this person. */
export async function hasSecondFactor(sql: Sql, userId: string): Promise<boolean> {
  const rows = await sql<{ on: unknown }>`
    select coalesce("twoFactorEnabled", false) as on from "user" where id = ${userId} limit 1
  `;
  return rows[0]?.on === true || rows[0]?.on === "t";
}
