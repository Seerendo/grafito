import { randomUUID } from "node:crypto";
import { isOfChat, type LiveEvent } from "../domain/live.ts";
import type { Sql } from "@/lib/db";
import {
  LISTEN_WAIT_MS,
  redisConfigured,
  redisListen,
  redisOnline,
  redisPublish,
  redisSetOnline,
} from "./redis.ts";

/**
 * The open browsers of this process and what they are told. Each one holds a single answer that
 * never ends (server-sent events, server/live-stream.ts): nothing is asked while nothing
 * happens. An event goes at once to the browsers here and, through Redis, to those of the other
 * replicas. Nothing is kept: whoever was not listening reads it from the database on coming back.
 */

/** Its name is from when it was only of the chat: replicas of two versions hear each other. */
const CHANNEL = "grafito:chat";
/** Proxies close an answer that says nothing for a minute. */
const BEAT_MS = 25_000;
/** How often an open answer checks that its session and its permission are still there. */
const CHECK_MS = 5 * 60_000;
/** Said to be online for this long after the last beat of whoever holds their stream. */
const ONLINE_MS = 60_000;
/** Events waiting for a browser that does not read them; past this it starts again. */
const MAX_WAITING = 500;

/** Who hears it: these people, everyone in an organization, or whoever reaches a project now. */
export type Audience = { people: readonly string[] } | { org: string } | { project: string };

type Wire = { from: string; to: Audience | "all"; event?: LiveEvent; end?: true };

/** Whether the person may still listen, and still has the chat; undefined: not known now. */
export type StillAllowed = (userId: string) => Promise<{ ok: boolean; chat?: boolean }>;

type Listener = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  checkAt: number;
  /** Whether their role has the chat; without it they only hear of notices and calls. */
  chat: boolean;
  still: StillAllowed;
  /** What arrives before its `hello`, which would undo it with an older count. */
  early: Uint8Array[] | null;
};

type Hub = {
  id: string;
  people: Map<string, Set<Listener>>;
  /** Who waits for something to change, without having Grafito open here (`follow`). */
  following: Map<string, Set<() => void>>;
  beat?: ReturnType<typeof setInterval>;
  listening?: Promise<void>;
};

const globalRef = globalThis as typeof globalThis & { __grafitoChat__?: Hub };
const hub = (): Hub =>
  (globalRef.__grafitoChat__ ??= {
    id: randomUUID(),
    people: new Map(),
    following: new Map(),
  });

const encoder = new TextEncoder();
const BEAT = encoder.encode(": \n\n");
const lineOf = (event: LiveEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

function drop(userId: string, listener: Listener): void {
  const { people } = hub();
  const mine = people.get(userId);
  if (!mine?.delete(listener)) return;
  if (!mine.size) people.delete(userId);
  try {
    listener.controller.close();
  } catch {
    // The browser had gone already.
  }
}

function write(userId: string, listener: Listener, bytes: Uint8Array): void {
  if (listener.early) {
    listener.early.push(bytes);
    return;
  }
  if ((listener.controller.desiredSize ?? 0) < -MAX_WAITING) return drop(userId, listener);
  try {
    listener.controller.enqueue(bytes);
  } catch {
    drop(userId, listener);
  }
}

/** Those of `org` who have Grafito open here. */
async function openMembers(org: string): Promise<string[]> {
  const open = [...new Set([...hub().people.keys(), ...hub().following.keys()])];
  if (!open.length) return [];
  const { getSql } = await import("@/lib/db");
  return membersAmong(await getSql(), org, open);
}

/** Who reaches each project, kept a moment: a busy one tells several things in a second. */
const reaching = new Map<string, { at: number; people: Map<string, boolean> }>();
const REACHING_MS = 5000;

/** Those with Grafito open here who reach a project. */
async function openReaching(project: string): Promise<string[]> {
  const open = [...hub().people.keys()];
  const now = Date.now();
  for (const [id, one] of reaching) if (now - one.at > REACHING_MS) reaching.delete(id);
  const known = reaching.get(project)?.people ?? new Map<string, boolean>();
  const asked = open.filter((id) => !known.has(id));
  if (asked.length) {
    const { getSql } = await import("@/lib/db");
    const rows = await (await getSql())<{ id: string }>`
      select u.id from "user" u where u.id = any(string_to_array(${asked.join("\n")}, E'\\n'))
        and exists (select 1 from project_access(u.id) a where a.project_id = ${project})
    `;
    const found = new Set(rows.map((row) => row.id));
    for (const id of asked) known.set(id, found.has(id));
    if (!reaching.has(project)) reaching.set(project, { at: now, people: known });
  }
  return open.filter((id) => known.get(id));
}

/** Which of `people` are in an organization or in one below it. */
export async function membersAmong(
  sql: Sql,
  org: string,
  people: readonly string[],
): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    with recursive tree(id) as (
      select id from app_org where id = ${org}
      union
      select o.id from app_org o join tree t on o.parent_id = t.id
    )
    select distinct m.user_id from app_org_member m join tree t on t.id = m.org_id
    where m.user_id = any(string_to_array(${people.join("\n")}, E'\\n'))
  `;
  return rows.map((row) => row.user_id);
}

/** Of the calls, that one rings or no longer does: what happens inside does not. */
const RINGS = new Set(["ring", "quiet", "ended"]);
/** What may change what somebody has unread. */
const STIRS = new Set<LiveEvent["type"]>(["message", "read", "conversation", "gone", "resync"]);

async function deliver({ to, event, end }: Wire): Promise<void> {
  const { people, following } = hub();
  if (!people.size && !following.size) return;
  const ids =
    to === "all"
      ? [...new Set([...people.keys(), ...following.keys()])]
      : "people" in to
        ? to.people
        : "org" in to
          ? await openMembers(to.org)
          : await openReaching(to.project);
  if (!event || STIRS.has(event.type) || (event.type === "call" && RINGS.has(event.call.do)))
    for (const id of ids) for (const stir of [...(following.get(id) ?? [])]) stir();
  const bytes = event ? lineOf(event) : null;
  const ofChat = event ? isOfChat(event) : false;
  for (const id of ids)
    for (const listener of [...(people.get(id) ?? [])])
      if (bytes) {
        if (listener.chat || !ofChat) write(id, listener, bytes);
      } else if (end) drop(id, listener);
}

/** Once more after a moment if Redis did not answer. When it was down, coming back resyncs all. */
async function publish(text: string): Promise<void> {
  if (!redisConfigured() || (await redisPublish(CHANNEL, text))) return;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (!(await redisPublish(CHANNEL, text))) console.error("[live] Redis did not take a message");
}

async function send(wire: Omit<Wire, "from">): Promise<void> {
  const full: Wire = { from: hub().id, ...wire };
  await Promise.all([
    deliver(full).catch((error) => console.error("[live]", error)),
    publish(JSON.stringify(full)),
  ]);
}

/** Tell something to whoever has Grafito open. It never fails nor holds what caused it. */
export function tell(to: Audience, event: LiveEvent): void {
  void send({ to, event });
}

/** Close what a person has open (null: everybody): their session was ended. */
export function hangUp(userId: string | null): void {
  void send({ to: userId === null ? "all" : { people: [userId] }, end: true });
}

function listen(): Promise<void> {
  const state = hub();
  state.listening ??= redisListen(
    CHANNEL,
    (text) => {
      try {
        const wire = JSON.parse(text) as Wire;
        if (wire.from !== state.id)
          void deliver(wire).catch((error) => console.error("[live]", error));
      } catch {
        // Not ours.
      }
    },
    () => void deliver({ from: state.id, to: "all", event: { type: "resync" } }),
  ).catch(() => {
    // Without Redis at the start: the next browser that opens tries again.
    state.listening = undefined;
  });
  return state.listening;
}

const noteOnline = (ids: string[]) =>
  void redisSetOnline(ids, Date.now(), ONLINE_MS).catch(() => undefined);

/**
 * Which of these people have Grafito open, here or in another replica. It is asked for, not
 * announced: telling everybody of everyone who comes and goes would grow with the square of them.
 */
export async function onlineAmong(ids: readonly string[]): Promise<string[]> {
  const { people } = hub();
  const seen = await redisOnline(ids).catch(() => null);
  const since = Date.now() - ONLINE_MS;
  return ids.filter((id, index) => people.has(id) || (seen?.[index] ?? 0) > since);
}

function startBeat(): void {
  const state = hub();
  state.beat ??= setInterval(() => {
    if (!state.people.size) {
      clearInterval(state.beat);
      state.beat = undefined;
      return;
    }
    const now = Date.now();
    noteOnline([...state.people.keys()]);
    for (const [id, mine] of state.people)
      for (const listener of [...mine]) {
        write(id, listener, BEAT);
        if (listener.checkAt > now) continue;
        listener.checkAt = now + CHECK_MS;
        void listener.still(id).then(({ ok, chat }) => {
          if (!ok) drop(id, listener);
          else listener.chat = chat ?? listener.chat;
        });
      }
  }, BEAT_MS);
  state.beat.unref?.();
}

/**
 * The answer for a browser. It hears from before `hello` is read, so nothing falls in between:
 * what arrives twice is told apart by its number.
 */
export function openStream(
  userId: string,
  hello: () => Promise<LiveEvent>,
  {
    chat = true,
    still = async () => ({ ok: true }),
  }: { chat?: boolean; still?: StillAllowed } = {},
): ReadableStream<Uint8Array> {
  const state = hub();
  let listener: Listener | undefined;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      listener = {
        controller,
        // Spread, so a restart does not make everybody check at the same time.
        checkAt: Date.now() + CHECK_MS * (0.5 + Math.random() / 2),
        early: [],
        chat,
        still,
      };
      const mine = state.people.get(userId) ?? new Set();
      mine.add(listener);
      state.people.set(userId, mine);
      startBeat();
      if (mine.size === 1) noteOnline([userId]);
      const hearing = listen().then(() => true);
      const inTime = await Promise.race([
        hearing,
        new Promise<false>((resolve) => setTimeout(resolve, LISTEN_WAIT_MS, false)),
      ]);
      // Greeted without hearing the other replicas yet: it starts again once they are heard.
      if (!inTime) {
        const late = listener;
        void hearing.then(() => write(userId, late, lineOf({ type: "resync" })));
      }
      try {
        const first = lineOf(await hello());
        const early = listener.early ?? [];
        listener.early = null;
        for (const bytes of [first, ...early]) write(userId, listener, bytes);
      } catch (error) {
        console.error("[live]", error);
        drop(userId, listener);
      }
    },
    cancel() {
      if (listener) drop(userId, listener);
    },
  });
}

/**
 * To wait until something may have changed for a person. It gives them no session here, and does
 * not show them as connected: it is for whoever hears from another instance (federation/news-door.ts).
 */
export async function follow(userId: string): Promise<{
  /** True when something happened since the last time; false when the time was over. */
  next(ms: number, signal?: AbortSignal): Promise<boolean>;
  stop(): void;
}> {
  const { following } = hub();
  let stirred = false;
  let wake: (() => void) | undefined;
  const stir = () => {
    stirred = true;
    wake?.();
  };
  const mine = following.get(userId) ?? new Set();
  mine.add(stir);
  following.set(userId, mine);
  await Promise.race([listen(), new Promise((resolve) => setTimeout(resolve, LISTEN_WAIT_MS))]);
  return {
    next: (ms, signal) =>
      new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          wake = undefined;
          resolve(stirred);
          stirred = false;
        };
        const timer = setTimeout(done, ms);
        wake = done;
        signal?.addEventListener("abort", done);
        if (stirred || signal?.aborted) done();
      }),
    stop() {
      mine.delete(stir);
      if (!mine.size && following.get(userId) === mine) following.delete(userId);
    },
  };
}

/** The server is stopping: let go of every browser, which comes back by itself. */
export function closeAll(): void {
  for (const [id, mine] of hub().people) for (const listener of [...mine]) drop(id, listener);
}
