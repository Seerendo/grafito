import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { goingSchema, randomValue } from "@/domain/federation/people";
import { federationMode } from "@/domain/federation/mode";
import { isLightHub } from "@/domain/federation/light";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { getAuth } from "@/lib/auth/server";
import { ensureIdentity } from "@/server/federation/identity";
import { readOutsideId } from "@/domain/federation/calendars";
import { giveSearchPass, searchPlaces, workPlaces } from "@/server/federation/search";
import {
  hideReference,
  openReference,
  remoteShares,
  stopReferences,
} from "@/server/federation/references";
import {
  depart,
  destination,
  homes,
  openGoing,
  stopTravel,
  travelsOf,
} from "@/server/federation/visits";
import { listenPlaces, setListening } from "@/server/federation/listening";
import { preferences } from "@/server/calendar";
import { isGuest } from "@/server/guests";
import { peopleEffects } from "@/server/visits";
import { requireLease } from "@/server/lease";
import { allows, isSystemAdmin, readUserProfile } from "@/server/profile";

/**
 * What a person does with the other instances (server/federation/visits.ts). Coming in is in
 * lib/auth/federation-plugin.server.ts, and what the administrators decide in
 * federation.functions.ts.
 */

const federated = () => federationMode(process.env.FEDERATION_MODE) !== "standalone";
const NOWHERE = {
  ok: false as const,
  error: "Desde aquí no se puede entrar en esa instancia.",
};

/** Public: the instances whose people may come in here. */
export const guestHomes = createServerFn({ method: "GET" }).handler(async () => {
  if (!federated() || isLightHub(process.env)) return [];
  const { getSql } = await import("@/lib/db");
  return homes(await getSql()).catch(() => []);
});

/** Whoever may go to other instances, or null. */
async function traveller(userId: string) {
  if (!federated()) return null;
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  if (!allows(profile, "federation.travel") && !(await isSystemAdmin(sql, userId))) return null;
  return { sql, profile };
}

export const travelTo = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ to: z.uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    const who = await traveller(context.userId);
    const there = who && (await destination(who.sql, context.userId, data.to));
    return there ? { ok: true as const, ...there, as: who.profile.displayName } : NOWHERE;
  });

const secondFactorOf = async (sql: Sql, userId: string) =>
  (
    await sql<{ on: boolean | null }>`
      select "twoFactorEnabled" as on from "user" where id = ${userId}
    `
  )[0]?.on === true;

/** The person agreed. Gives the address to go to, with who they are for that instance. */
export const travel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ to: z.uuid(), state: randomValue, nonce: randomValue }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const who = await traveller(context.userId);
    if (!who) return NOWHERE;
    const { sql, profile } = who;
    const [self, open] = await Promise.all([
      ensureIdentity(sql),
      getAuth().then((auth) => auth.api.getSession({ headers: getRequest().headers })),
    ]);
    if (self.state !== "ready" || open?.user.id !== context.userId) return NOWHERE;
    return depart(
      sql,
      self,
      {
        id: context.userId,
        name: profile.displayName,
        login: profile.loginName || profile.displayName,
        signedInAt: +new Date(open.session.createdAt),
        secondFactor: await secondFactorOf(sql, context.userId),
      },
      data,
    );
  });

/** The instances where this person may search, besides this one. */
export const placesToSearch = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await traveller(context.userId);
    const places = who ? await searchPlaces(who.sql, context.userId) : [];
    if (!places.length) return [];
    const { instanceId } = await ensureIdentity(who!.sql);
    return places.map((place) => ({ ...place, home: instanceId }));
  });

/** Those where a package may be cited from. */
export const placesToCite = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await traveller(context.userId);
    const places = who ? await workPlaces(who.sql, context.userId) : [];
    if (!places.length) return [];
    const { instanceId } = await ensureIdentity(who!.sql);
    return places.map((place) => ({ ...place, home: instanceId }));
  });

/** To ask one of them something from the browser. What is said is not told here. */
export const searchPass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        to: z.uuid(),
        kind: z.enum(["search", "news", "calendar", "work"]).default("search"),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const who = await traveller(context.userId);
    const self = who && (await ensureIdentity(who.sql));
    if (self?.state !== "ready") return NOWHERE;
    const { sql, profile } = who!;
    return giveSearchPass(
      sql,
      self,
      {
        id: context.userId,
        login: profile.loginName || profile.displayName,
        secondFactor: await secondFactorOf(sql, context.userId),
      },
      data.to,
      Date.now(),
      data.kind,
    );
  });

/** The instances that may tell the person here what is new for them there, and whether they do. */
export const placesToHear = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await traveller(context.userId);
    const places = who ? await listenPlaces(who.sql, context.userId) : [];
    if (!places.length) return [];
    const { instanceId } = await ensureIdentity(who!.sql);
    return places.map((place) => ({ ...place, home: instanceId }));
  });

export const hearFrom = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ instance: z.uuid(), on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) =>
    setListening(await requireLease(context.userId), context.userId, data.instance, data.on),
  );

/**
 * The instances whose calendars the person may see here, whether they do, and what they chose of
 * each calendar. What is in them is not known here.
 */
export const placesToLook = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await traveller(context.userId);
    const places = who ? await listenPlaces(who.sql, context.userId, "calendar") : [];
    if (!places.length) return [];
    const { sql } = who!;
    const [{ instanceId }, chosen] = await Promise.all([
      ensureIdentity(sql),
      preferences(sql, context.userId),
    ]);
    return places.map((place) => ({
      ...place,
      home: instanceId,
      chosen: Object.fromEntries(
        [...chosen].flatMap(([key, choice]) => {
          const outside = readOutsideId(key);
          return outside?.instanceId === place.id ? [[outside.calendarId, choice]] : [];
        }),
      ),
    }));
  });

export const lookAt = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ instance: z.uuid(), on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) =>
    setListening(
      await requireLease(context.userId),
      context.userId,
      data.instance,
      data.on,
      "calendar",
    ),
  );

/** What people of other instances share with this one, by instance. */
export const sharedFromOutside = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await traveller(context.userId);
    return who ? remoteShares(who.sql, context.userId) : [];
  });

const reference = z.object({ instance: z.uuid(), offer: z.uuid() });

/** The address where something shared from another instance opens. */
export const openFromOutside = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reference.parse(input))
  .handler(async ({ context, data }) => {
    const who = await traveller(context.userId);
    if (!who) return NOWHERE;
    const self = await ensureIdentity(who.sql);
    return openReference(who.sql, self, context.userId, data.instance, data.offer);
  });

export const hideFromOutside = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reference.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await hideReference(sql, context.userId, data.instance, data.offer);
    return { ok: true as const };
  });

export const stopFromOutside = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ instance: z.uuid(), stop: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await stopReferences(sql, context.userId, data.instance, data.stop);
    return { ok: true as const };
  });

/**
 * Somebody with a session here comes to open what was offered to them, or what they found from
 * their instance: the share, if they have it already. `guest`: their account is of another
 * instance, and not one of here.
 */
export const openOffered = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => goingSchema.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const takes = federated() && !isLightHub(process.env);
    return {
      open: takes ? await openGoing(sql, context.userId, data, peopleEffects) : null,
      // Where nobody of another instance comes in there is no other account to sign in with.
      guest: !takes || (await isGuest(sql, context.userId)),
      as: (await readUserProfile(sql, context.userId)).displayName,
    };
  });

/** For the account: where the person went. */
export const myTravels = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    if (!federated()) return [];
    return travelsOf(await requireLease(context.userId), context.userId);
  });

export const endMyTravel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.uuid() }).parse(input))
  .handler(async ({ context, data }) =>
    stopTravel(await requireLease(context.userId), context.userId, data.id),
  );
