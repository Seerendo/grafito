import {
  editingBeat,
  personOf,
  type Beat,
  type Entry,
  type Person,
  type PresenceInput,
} from "./presence.ts";
import type { RedisClientType } from "redis";

const PREFIX = "grafito:lease:";

type Client = RedisClientType;

let connecting: Promise<Client | null> | null = null;
let active: Client | null = null;

export function redisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL?.trim());
}

async function client(): Promise<Client | null> {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  if (active?.isOpen) return active;
  if (!connecting) {
    connecting = (async () => {
      const { createClient } = await import("redis");
      const next = createClient({
        url,
        socket: { connectTimeout: 800, reconnectStrategy: false },
      });
      next.on("error", () => undefined);
      await next.connect();
      active = next;
      return next;
    })().catch(() => {
      active = null;
      return null;
    });
  }
  const current = await connecting;
  connecting = null;
  return current?.isOpen ? current : null;
}

export async function redisSetLease(userId: string, seconds: number): Promise<void> {
  const redis = await client();
  if (!redis) return;
  await redis.set(`${PREFIX}${userId}`, "1", { EX: Math.max(1, Math.floor(seconds)) });
}

export async function redisHasLease(userId: string): Promise<boolean | null> {
  const redis = await client();
  if (!redis) return null;
  const found = await redis.exists(`${PREFIX}${userId}`);
  return found === 1;
}

export async function redisDropLease(userId: string): Promise<void> {
  const redis = await client();
  if (!redis) return;
  await redis.del(`${PREFIX}${userId}`);
}

export async function redisDropAllLeases(): Promise<void> {
  const redis = await client();
  if (!redis) return;
  for await (const keys of redis.scanIterator({ MATCH: `${PREFIX}*`, COUNT: 100 })) {
    if (keys.length > 0) await redis.del(keys);
  }
}

/** How many times a name was counted in these seconds, among all the copies of the app. */
export async function redisCount(name: string, seconds: number): Promise<number | null> {
  const redis = await client();
  if (!redis) return null;
  const key = `grafito:count:${name}:${Math.floor(Date.now() / (seconds * 1000))}`;
  const [count] = await redis.multi().incr(key).expire(key, seconds).exec();
  return Number(count);
}

export async function redisMemoryBytes(): Promise<number | null> {
  const space = await redisSpace();
  return space?.used ?? null;
}

export async function redisSpace(): Promise<{
  total: number;
  available: number;
  used: number;
} | null> {
  if (!redisConfigured()) return null;
  try {
    const redis = await client();
    if (!redis) return null;
    const info = await redis.info("memory");
    const read = (key: string) => {
      const match = info.match(new RegExp(`${key}:(\\d+)`));
      return match ? Number(match[1]) : 0;
    };
    const used = read("used_memory");
    const limit = read("maxmemory");
    const system = read("total_system_memory");
    const total = limit > 0 ? limit : system;
    if (total <= 0) return null;
    return { total, used, available: Math.max(0, total - used) };
  } catch {
    return null;
  }
}

// Secret notes; see server/secret-note.ts.

const NOTE_PREFIX = "grafito:note:";

/** Store an expiring note; report whether Redis accepted it. */
export async function redisPutNote(id: string, sealed: string, seconds: number): Promise<boolean> {
  const redis = await client();
  if (!redis) return false;
  await redis.set(NOTE_PREFIX + id, sealed, { EX: Math.max(1, Math.ceil(seconds)) });
  return true;
}

/** Atomically read and delete a note to guarantee one-time access; null without Redis. */
export async function redisTakeNote(
  id: string,
): Promise<{ found: boolean; sealed: string | null } | null> {
  const redis = await client();
  if (!redis) return null;
  const sealed = await redis.getDel(NOTE_PREFIX + id);
  return { found: sealed !== null, sealed };
}

export async function redisDropNote(id: string): Promise<void> {
  const redis = await client();
  if (redis) await redis.del(NOTE_PREFIX + id);
}

const PRESENCE = "grafito:presence:";

/**
 * Presence across replicas (presence.ts): one hash per list, storing names, carets and heartbeat
 * timestamps. Null without Redis; presence.ts provides the local fallback.
 */
export const redisBeat: Beat = async (key, userId, entry, ttlMs, now) => {
  const redis = await client();
  if (!redis) return null;
  const hash = PRESENCE + key;
  if (entry) await redis.hSet(hash, userId, JSON.stringify(entry));
  else await redis.hDel(hash, userId);
  await redis.pExpire(hash, ttlMs * 2);
  const others: [string, Entry][] = [];
  const stale: string[] = [];
  for (const [id, raw] of Object.entries(await redis.hGetAll(hash))) {
    try {
      const one = JSON.parse(raw) as Entry;
      if (now - one.at > ttlMs) stale.push(id);
      else if (id !== userId) others.push([id, one]);
    } catch {
      stale.push(id);
    }
  }
  if (stale.length > 0) await redis.hDel(hash, stale);
  return others;
};

export async function redisTouchPresence(
  input: PresenceInput,
  ttlMs: number,
  now = Date.now(),
): Promise<Person[] | null> {
  const { key, entry } = editingBeat(input, now);
  const others = await redisBeat(key, input.userId, entry, ttlMs, now);
  return others?.map(([id, one]) => personOf(id, one)) ?? null;
}

const TREE = "grafito:tree:";

/**
 * Shared-tree cache across replicas stores revision/build metadata and compressed base64 body
 * atomically per item/variant. Separate freshness timestamps avoid redundant rebuilding and
 * preserve consistent ETags. Return null without Redis.
 */
export type SharedTreeMeta = { revision: string; at: number };

export async function redisTreeState(
  key: string,
): Promise<{ meta: SharedTreeMeta | null; checkedAt: number | null } | null> {
  const redis = await client();
  if (!redis) return null;
  const [meta, checked] = await Promise.all([
    redis.hGet(`${TREE}${key}`, "meta"),
    redis.get(`${TREE}${key}:checked`),
  ]);
  return {
    meta: meta ? (JSON.parse(meta) as SharedTreeMeta) : null,
    checkedAt: checked ? Number(checked) : null,
  };
}

/** Return the compressed body only if the requested version is still current. */
export async function redisTreeBody(key: string, want: SharedTreeMeta): Promise<Buffer | null> {
  const redis = await client();
  if (!redis) return null;
  const [meta, gz] = await redis.hmGet(`${TREE}${key}`, ["meta", "gz"]);
  if (!meta || !gz) return null;
  const found = JSON.parse(meta) as SharedTreeMeta;
  return found.revision === want.revision && found.at === want.at
    ? Buffer.from(gz, "base64")
    : null;
}

export async function redisPutTree(
  key: string,
  meta: SharedTreeMeta,
  gzip: Buffer,
  ttlMs: number,
): Promise<void> {
  const redis = await client();
  if (!redis) return;
  await redis.hSet(`${TREE}${key}`, { meta: JSON.stringify(meta), gz: gzip.toString("base64") });
  await redis.pExpire(`${TREE}${key}`, ttlMs);
  await redis.set(`${TREE}${key}:checked`, String(meta.at), { PX: ttlMs });
}

export async function redisTreeChecked(key: string, at: number, ttlMs: number): Promise<void> {
  const redis = await client();
  if (!redis) return;
  await redis.set(`${TREE}${key}:checked`, String(at), { PX: ttlMs });
}

// Messages between replicas; see server/chat-hub.ts.

/** Tell every replica; false when Redis is not there. */
export async function redisPublish(channel: string, text: string): Promise<boolean> {
  try {
    const redis = await client();
    if (!redis) return false;
    await redis.publish(channel, text);
    return true;
  } catch {
    return false;
  }
}

const ONLINE = "grafito:chat:online";

/** These people have Grafito open in this replica; the old ones are taken out on the way. */
export async function redisSetOnline(ids: readonly string[], now: number, ttlMs: number) {
  const redis = await client();
  if (!redis || !ids.length) return;
  await redis.zAdd(
    ONLINE,
    ids.map((value) => ({ value, score: now })),
  );
  await redis.zRemRangeByScore(ONLINE, 0, now - ttlMs);
}

/** When each of them was last known to have it open; null without Redis. */
export async function redisOnline(ids: readonly string[]): Promise<(number | null)[] | null> {
  const redis = await client();
  if (!redis) return null;
  return ids.length ? redis.zmScore(ONLINE, [...ids]) : [];
}

/** How long whoever starts listening waits for Redis; it goes on trying afterwards. */
export const LISTEN_WAIT_MS = 1000;

/**
 * Hear a channel for as long as the process lives, on a connection of its own that comes back by
 * itself. `onBack` runs when it does: what was said meanwhile was not heard. Whoever stopped
 * waiting for it the first time finds out when this resolves.
 */
export async function redisListen(
  channel: string,
  onText: (text: string) => void,
  onBack: () => void,
): Promise<void> {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return;
  const { createClient } = await import("redis");
  const listener = createClient({
    url,
    socket: { reconnectStrategy: (tries) => Math.min(10_000, 250 * 2 ** Math.min(tries, 6)) },
  });
  let ready = false;
  listener.on("error", () => undefined);
  listener.on("ready", () => {
    if (ready) onBack();
    ready = true;
  });
  await listener.connect();
  await listener.subscribe(channel, onText);
}
