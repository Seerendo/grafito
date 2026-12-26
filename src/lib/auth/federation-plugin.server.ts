import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { GUEST_SOURCE } from "@/domain/federation/guests";
import { isLightHub } from "@/domain/federation/light";
import { federationMode } from "@/domain/federation/mode";
import { ARRIVAL_ERRORS, JOURNEY_SECONDS, randomValue } from "@/domain/federation/people";
import { itemId } from "@/domain/federation/search";
import type { MakeAccount } from "@/server/federation/visits";
import type { Sql } from "../db";
import { getSql } from "../db";
import { provisionExternalUser } from "./provision.server";

/**
 * Signing in with the account of another instance (server/federation/visits.ts):
 *
 * - POST /api/auth/federation/start: the address of their instance, and a cookie that says that
 *   the journey began in this browser.
 * - POST /api/auth/federation/sign-in: what they bring back. If it is good, a session like any
 *   other, that ends some hours later (server/lease.ts).
 */

const JOURNEY_COOKIE = "__Host-grafito-federation";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

/** Each address, a minute. An institution may have one for all its people. */
const TRIES = 60;

const load = async () => {
  const [{ readIdentity }, visits, { guestRoleOf }, { limiter }, { requestIp }, { peopleEffects }] =
    await Promise.all([
      import("@/server/federation/identity"),
      import("@/server/federation/visits"),
      import("@/server/federation/peers"),
      import("@/server/federation/limiter"),
      import("@/server/audit"),
      import("@/server/visits"),
    ]);
  return { readIdentity, visits, guestRoleOf, limiter, requestIp, effects: peopleEffects };
};
let allow: ((name: string) => boolean) | undefined;

/** This instance, when others may come in; and not too often from the same address. */
async function door(sql: Sql, request: Request | undefined) {
  const parts = await load();
  allow ??= parts.limiter(TRIES);
  if (!allow(request ? parts.requestIp(request) : ""))
    throw new APIError("TOO_MANY_REQUESTS", {
      message: "Demasiados intentos. Espera un momento.",
    });
  const receives =
    federationMode(process.env.FEDERATION_MODE) !== "standalone" && !isLightHub(process.env);
  const self = receives ? await parts.readIdentity(sql) : null;
  if (!self) throw new APIError("FORBIDDEN", { message: ARRIVAL_ERRORS.closed_door });
  return { ...parts, self };
}

export function federationPlugin(): BetterAuthPlugin {
  return {
    id: "grafito-federation",
    endpoints: {
      federationStart: createAuthEndpoint(
        "/federation/start",
        {
          method: "POST",
          body: z.object({
            home: z.uuid(),
            offer: z.uuid().optional(),
            item: z.object({ share: itemId, doc: itemId }).optional(),
            conversation: itemId.optional(),
          }),
        },
        async (ctx) => {
          const sql = await getSql();
          const { self, visits } = await door(sql, ctx.request);
          const { home, ...going } = ctx.body;
          const left = await visits.setOut(sql, self, home, undefined, going);
          if (!left.ok) throw new APIError("FORBIDDEN", { message: left.error });
          ctx.setCookie(JOURNEY_COOKIE, left.cookie, {
            ...cookieOptions,
            maxAge: JOURNEY_SECONDS,
          });
          return ctx.json({ url: left.url });
        },
      ),
      federationSignIn: createAuthEndpoint(
        "/federation/sign-in",
        {
          method: "POST",
          body: z.object({ token: z.string().max(4000), state: randomValue }),
        },
        async (ctx) => {
          const sql = await getSql();
          const { self, visits, guestRoleOf, effects } = await door(sql, ctx.request);
          const cookie = ctx.getCookie(JOURNEY_COOKIE) ?? "";
          // Good for one try.
          ctx.setCookie(JOURNEY_COOKIE, "", { ...cookieOptions, maxAge: 0 });
          const adapter = ctx.context.internalAdapter;
          const makeAccount: MakeAccount = async (guest) => {
            // Its own id, so it is never the address of somebody of here.
            const email = `${guest.id}@federation.grafito.app`;
            const user =
              (await adapter.findUserByEmail(email))?.user ??
              (await adapter.createUser(
                { email, name: guest.name, emailVerified: true },
                { method: GUEST_SOURCE },
              ));
            const providerId = `federation:${guest.instanceId}`;
            const accounts = await adapter.findAccounts(user.id);
            if (!accounts.some((account) => account.providerId === providerId))
              await adapter.linkAccount({ userId: user.id, providerId, accountId: guest.sub });
            await provisionExternalUser(sql, {
              userId: user.id,
              source: GUEST_SOURCE,
              login: guest.plainName,
              roleId: await guestRoleOf(sql, {
                instance_id: guest.instanceId,
                name: guest.instance,
              }),
            });
            return user.id;
          };
          const arrival = await visits.arrive(
            sql,
            self,
            { ...ctx.body, cookie },
            { makeAccount, effects },
          );
          if (arrival.state === "refused")
            throw new APIError("FORBIDDEN", { message: ARRIVAL_ERRORS[arrival.error] });
          if (arrival.state === "waiting")
            return ctx.json({ waiting: arrival.instance, token: null });
          const user = await adapter.findUserById(arrival.userId);
          if (!user) throw new APIError("FORBIDDEN", { message: ARRIVAL_ERRORS.invalid });
          const session = await adapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ waiting: null, token: session.token, open: arrival.open });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
