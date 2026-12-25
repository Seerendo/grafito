import type { Sql } from "@/lib/db";
import { DEFAULT_SESSION_TTL } from "@/domain/session";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { hangUp } from "@/server/chat-hub";
import { livekitUrl } from "@/server/livekit";
import { policyFloor } from "@/server/policy-floor";
import { redisDropAllLeases, redisDropLease, redisHasLease, redisSetLease } from "@/server/redis";

const MAX_TTL = 30 * 24 * 60 * 60;

/** The setting is read on every request; kept for a short while (writeTtl refreshes it). */
const TTL_CACHE_MS = 30_000;
let ttlCache: { at: number; value: number } | null = null;

export async function readTtl(sql: Sql): Promise<number> {
  if (ttlCache && Date.now() - ttlCache.at < TTL_CACHE_MS) return ttlCache.value;
  const [local, floor] = await Promise.all([readLocalTtl(sql), policyFloor(sql)]);
  const value = Math.min(local, floor.session ?? local);
  ttlCache = { at: Date.now(), value };
  return value;
}

/** The one set here, without what a policy of the Hub asks for. */
export async function readLocalTtl(sql: Sql): Promise<number> {
  const rows = await sql<{
    value: string;
  }>`select value from app_setting where key = 'session_ttl_seconds' limit 1`;
  const parsed = Number(rows[0]?.value);
  if (!Number.isFinite(parsed)) return DEFAULT_SESSION_TTL;
  return Math.min(MAX_TTL, Math.max(60, Math.floor(parsed)));
}

export async function writeTtl(sql: Sql, seconds: number): Promise<void> {
  const value = String(seconds);
  await sql`
    insert into app_setting (key, value)
    values ('session_ttl_seconds', ${value})
    on conflict (key) do update set value = ${value}
  `;
  ttlCache = null;
}

/** A policy shortened it: those already in end no later than it says. */
export async function shortenLeases(sql: Sql, seconds: number): Promise<void> {
  ttlCache = null;
  const latest = new Date(Date.now() + seconds * 1000).toISOString();
  await sql`update app_lease set expires_at = ${latest} where expires_at > ${latest}`;
}

export const forgetTtl = () => {
  ttlCache = null;
};

async function liveSession(sql: Sql, userId: string): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    select id from "session" where "userId" = ${userId} and "expiresAt" > now() limit 1
  `;
  return rows.length > 0;
}

export async function revokeUser(sql: Sql, userId: string): Promise<void> {
  await sql`delete from "session" where "userId" = ${userId}`;
  await sql`delete from app_lease where user_id = ${userId}`;
  await redisDropLease(userId);
  hangUp(userId);
  await leaveCalls(sql, userId);
}

export async function revokeAll(sql: Sql): Promise<void> {
  await sql`delete from "session"`;
  await sql`delete from app_lease`;
  await redisDropAllLeases();
  hangUp(null);
  await leaveCalls(sql, null);
}

/** Whoever has no session is out of their calls too (null: everybody). */
async function leaveCalls(sql: Sql, userId: string | null): Promise<void> {
  if (!livekitUrl()) return;
  const { leaveEverything } = await import("@/server/calls");
  await leaveEverything(sql, userId).catch((error: unknown) => console.error("[calls]", error));
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/** Session created after since represents a fresh sign-in following prior lease expiry. */
async function sessionSince(sql: Sql, userId: string, since: Date): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    select id from "session"
    where "userId" = ${userId} and "createdAt" > ${since.toISOString()} and "expiresAt" > now()
    limit 1
  `;
  return rows.length > 0;
}

async function grantLease(
  sql: Sql,
  userId: string,
  ttl: number,
): Promise<{ ok: true; expiresAt: string }> {
  const expires = new Date(Date.now() + ttl * 1000);
  await sql`
    insert into app_lease (user_id, expires_at)
    values (${userId}, ${expires.toISOString()})
    on conflict (user_id) do update set expires_at = excluded.expires_at
  `;
  await redisSetLease(userId, ttl);
  return { ok: true, expiresAt: expires.toISOString() };
}

/**
 * Whether somebody of another instance is still here: a few hours after they came in through it
 * (federation/visits.ts), however they use the session. Everybody else always is.
 */
export async function visitGoesOn(sql: Sql, userId: string): Promise<boolean> {
  return !(await leaseOf(sql, userId)).over;
}

/** The lease, and whether the visit is over: asked together because every request asks. */
async function leaseOf(
  sql: Sql,
  userId: string,
): Promise<{ expiresAt: Date | null; over: boolean }> {
  const rows = await sql<{ expires_at: unknown; over: boolean }>`
    select (select expires_at from app_lease where user_id = ${userId}) as expires_at,
      exists (
        select 1 from app_user_role r where r.user_id = ${userId} and r.source = 'federation'
          and not exists (
            select 1 from federation_guest g
            where g.user_id = r.user_id and g.state = 'admitted' and g.until > now())
      ) as over
  `;
  return { expiresAt: asDate(rows[0]?.expires_at), over: rows[0]?.over === true };
}

export async function assertLease(
  sql: Sql,
  userId: string,
): Promise<{ ok: true; expiresAt: string } | { ok: false }> {
  const ttl = await readTtl(sql);
  const { expiresAt, over } = await leaseOf(sql, userId);
  if (over) {
    await revokeUser(sql, userId);
    return { ok: false };
  }
  if (!expiresAt) {
    if (!(await liveSession(sql, userId))) return { ok: false };
    return grantLease(sql, userId, ttl);
  }
  if (expiresAt.getTime() <= Date.now()) {
    // An expired lease must not invalidate a later sign-in. Close only sessions preceding expiry and assign the new session a fresh deadline.
    if (await sessionSince(sql, userId, expiresAt)) {
      await sql`delete from "session" where "userId" = ${userId} and "createdAt" <= ${expiresAt.toISOString()}`;
      return grantLease(sql, userId, ttl);
    }
    await revokeUser(sql, userId);
    return { ok: false };
  }
  const remaining = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
  const cached = await redisHasLease(userId);
  if (cached === false) await redisSetLease(userId, remaining);
  return { ok: true, expiresAt: expiresAt.toISOString() };
}

/** Throttle last-seen writes rather than writing on every request. */
const SEEN_EVERY_MS = 60_000;
const seenAt = new Map<string, number>();

/**
 * First sign-in and last activity for administration. Cache write timestamps to reduce database
 * updates.
 */
export async function markSeen(sql: Sql, userId: string): Promise<void> {
  const now = Date.now();
  if (now - (seenAt.get(userId) ?? 0) < SEEN_EVERY_MS) return;
  seenAt.set(userId, now);
  const at = new Date(now).toISOString();
  await sql`
    insert into app_profile (user_id, first_login_at, last_seen_at) values (${userId}, ${at}, ${at})
    on conflict (user_id) do update
      set last_seen_at = excluded.last_seen_at,
        first_login_at = coalesce(app_profile.first_login_at, excluded.first_login_at)
  `;
}

export async function requireLease(userId: string): Promise<Sql> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const lease = await assertLease(sql, userId);
  if (!lease.ok) throw new UnauthorizedError();
  await markSeen(sql, userId).catch(() => undefined);
  return sql;
}
