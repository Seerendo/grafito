import { randomUUID } from "node:crypto";
import {
  DEFAULT_LIMITS,
  JOIN_MS,
  MAX_CALL_NAME,
  MAX_CALL_TEXT,
  MAX_INVITED,
  MAX_RUNG,
  RING_MS,
  refusal,
  runsCall,
  TOP_LIMITS,
  type Call,
  type CallCard,
  type CallEvent,
  type CallLimits,
  type CallMessage,
  type CallPerson,
  type CallRecording,
  type CallRole,
  type CallState,
} from "../domain/calls.ts";
import type { Sql } from "@/lib/db";
import { MODULE_OFF, moduleOn, moduleOnFor } from "./switches.ts";
import { audienceOf, conversationFor, note, requirePosting, type Actor } from "./chat.ts";
import { tell, type Audience } from "./live-hub.ts";
import { livekit, type Hook, type Media } from "./livekit.ts";
import { findable, isGuest } from "./guests.ts";

/**
 * Video calls: who may enter one, who is in it and what is written in it. The media goes through
 * LiveKit (livekit.ts), which only lets in who carries a pass signed here, and says who came in and
 * who left. Every action looks up again what the person may do.
 */

/** Said to the person as it is. */
export class CallError extends Error {}

const GONE = "Esa videollamada ya terminó o no existe.";
/** Ended calls are listed for this long. */
const KEEP_MS = 30 * 86_400_000;
/** A call with nobody in it, and no room in LiveKit, is over after this. */
const EMPTY_MS = 90_000;
/** One that was planned waits longer for the first to enter. */
const PLANNED_EMPTY_MS = 10 * 60_000;
/** Messages kept of one call. */
const MAX_MESSAGES = 1000;

const list = (ids: readonly string[]) => ids.join("\n");
const flag = (value: unknown) => value === true || value === "t";

// ── Limits ───────────────────────────────────────────────────────────────────

const LIMITS_KEY = "call_limits";

/** Limits as they may be: whole, and within what the server admits. */
export function saneLimits(given: Partial<Record<keyof CallLimits, unknown>>): CallLimits {
  const out = { ...DEFAULT_LIMITS };
  for (const name of Object.keys(out) as (keyof CallLimits)[]) {
    const value = Number(given[name]);
    if (
      given[name] !== undefined &&
      Number.isInteger(value) &&
      value >= (name === "recordings" ? 0 : 1)
    )
      out[name] = Math.min(value, TOP_LIMITS[name]);
  }
  return out;
}

export async function readLimits(sql: Sql): Promise<CallLimits> {
  const rows = await sql<{ value: string }>`
    select value from app_setting where key = ${LIMITS_KEY}
  `;
  try {
    return saneLimits(JSON.parse(rows[0]?.value ?? "{}") as Partial<CallLimits>);
  } catch {
    return DEFAULT_LIMITS;
  }
}

export async function writeLimits(sql: Sql, limits: CallLimits): Promise<void> {
  await sql`
    insert into app_setting (key, value)
    values (${LIMITS_KEY}, ${JSON.stringify(saneLimits(limits))})
    on conflict (key) do update set value = excluded.value
  `;
}

// ── Reading ──────────────────────────────────────────────────────────────────

type Room = {
  id: string;
  name: string;
  host_id: string | null;
  conversation_id: string | null;
  created_at: number;
  seen_at: number;
  ended_at: number | null;
};

const cardOf = (room: Room): CallCard => ({
  id: room.id,
  name: room.name,
  conversationId: room.conversation_id,
});

type PersonRow = { user_id: string; name: string; role: CallRole; state: CallState; hand: unknown };

const personOf = (row: PersonRow): CallPerson => ({
  id: row.user_id,
  name: row.name?.trim() || "",
  role: row.role,
  state: row.state,
  hand: flag(row.hand),
});

async function going(sql: Sql, id: string): Promise<Room> {
  const rows = await sql<Room>`select * from call_room where id = ${id} and ended_at is null`;
  if (!rows[0]) throw new CallError(GONE);
  return rows[0];
}

async function personIn(sql: Sql, callId: string, userId: string): Promise<CallPerson | null> {
  const rows = await sql<PersonRow>`
    select p.user_id, u.name, p.role, p.state, p.hand
    from call_person p join "user" u on u.id = p.user_id
    where p.call_id = ${callId} and p.user_id = ${userId}
  `;
  return rows[0] ? personOf(rows[0]) : null;
}

/** Whether they are in the conversation of the call, which lets them in without asking. */
async function inConversation(sql: Sql, room: Room, userId: string): Promise<boolean> {
  if (!room.conversation_id) return false;
  return conversationFor(sql, userId, room.conversation_id).then(
    () => true,
    () => false,
  );
}

/** In the call, or about to be. */
const present = (person: CallPerson | null): person is CallPerson =>
  person?.state === "in" || person?.state === "joining";

/** Somebody who is in the call; with `runs`, who runs it. */
async function insider(sql: Sql, callId: string, userId: string, runs = false) {
  const room = await going(sql, callId);
  const me = await personIn(sql, callId, userId);
  if (!present(me)) throw new CallError("No estás en esa videollamada.");
  if (runs && !runsCall(me.role))
    throw new CallError("Solo quien dirige la videollamada puede hacer eso.");
  return { room, me };
}
export const insiderOf = insider;

/** Who is told of what happens in a call: those in it, or only who runs it. */
async function hearers(sql: Sql, callId: string, runs = false): Promise<Audience> {
  const rows = await sql<{ user_id: string }>`
    select user_id from call_person where call_id = ${callId} and state in ('in', 'joining')
      and (not ${runs}::boolean or role <> 'member')
  `;
  return { people: rows.map((row) => row.user_id) };
}

const say = (to: Audience, call: CallEvent) => tell(to, { type: "call", call });

export async function sayInside(sql: Sql, callId: string, event: CallEvent): Promise<void> {
  say(await hearers(sql, callId), event);
}

async function sayPerson(sql: Sql, callId: string, userId: string, runs = false): Promise<void> {
  const person = await personIn(sql, callId, userId);
  if (person) say(await hearers(sql, callId, runs), { do: "person", callId, person });
}

/** That a conversation has a call, or no longer. */
async function sayOpen(sql: Sql, room: Room, open: boolean): Promise<void> {
  const conversationId = room.conversation_id;
  if (!conversationId) return;
  const rows = await sql<{ org_id: string | null }>`
    select org_id from chat_conversation where id = ${conversationId}
  `;
  if (!rows[0]) return;
  const to = await audienceOf(sql, { id: conversationId, orgId: rows[0].org_id });
  say(to, { do: "open", conversationId, call: open ? cardOf(room) : null });
}

export async function recordingOf(sql: Sql, callId: string): Promise<CallRecording | null> {
  const rows = await sql<{
    id: string;
    state: CallRecording["state"];
    name: string;
    started_at: number;
  }>`
    select r.id, r.state, u.name, r.started_at from call_recording r join "user" u on u.id = r.user_id
    where r.call_id = ${callId} and r.state in ('starting', 'going', 'stopping')
  `;
  const row = rows[0];
  return row
    ? { id: row.id, state: row.state, by: row.name, startedAt: Number(row.started_at) }
    : null;
}

/** A call as whoever is in it sees it. */
export async function readCall(sql: Sql, userId: string, callId: string): Promise<Call> {
  const { room, me } = await insider(sql, callId, userId);
  const [people, messages, recording] = await Promise.all([
    sql<PersonRow>`
      select p.user_id, u.name, p.role, p.state, p.hand
      from call_person p join "user" u on u.id = p.user_id
      where p.call_id = ${callId}
        and (p.state in ('in', 'joining') or (p.state = 'asking' and ${runsCall(me.role)}::boolean))
      order by u.name
    `,
    sql<{ id: string; author_id: string | null; author_name: string; body: string; at: number }>`
      select id, author_id, author_name, body, at from call_message
      where call_id = ${callId} order by at, id limit ${MAX_MESSAGES}
    `,
    recordingOf(sql, callId),
  ]);
  return {
    ...cardOf(room),
    createdAt: Number(room.created_at),
    me: me.role,
    people: people.map(personOf),
    messages: messages.map((row) => ({
      id: row.id,
      authorId: row.author_id,
      author: row.author_name,
      text: row.body,
      at: Number(row.at),
    })),
    recording,
  };
}

export type ListedCall = CallCard & {
  createdAt: number;
  endedAt: number | null;
  /** How many are in it now. */
  people: number;
  /** Ringing for this person since then. */
  ringing: { from: string; since: number } | null;
};

/** The calls a person may enter now, and those they were in lately. */
export async function listCalls(sql: Sql, userId: string): Promise<ListedCall[]> {
  const rows = await sql<
    Room & { state: CallState | null; state_at: number | null; people: number; host: string | null }
  >`
    select c.*, p.state, p.state_at, h.name as host,
      (select count(*)::int from call_person i where i.call_id = c.id and i.state = 'in') as people
    from call_room c left join call_person p on p.call_id = c.id and p.user_id = ${userId}
    left join "user" h on h.id = c.host_id
    where (p.user_id is not null and p.state not in ('asking', 'removed')
        and (c.ended_at is null or p.state <> 'invited'))
      or (c.ended_at is null and c.conversation_id is not null)
    order by c.ended_at is not null, c.created_at desc limit 200
  `;
  const out: ListedCall[] = [];
  for (const row of rows) {
    if (!row.state && !(await inConversation(sql, row, userId))) continue;
    const since = Number(row.state_at ?? 0);
    out.push({
      ...cardOf(row),
      createdAt: Number(row.created_at),
      endedAt: row.ended_at === null ? null : Number(row.ended_at),
      people: Number(row.people),
      ringing:
        row.ended_at === null && row.state === "invited" && since > Date.now() - RING_MS
          ? { from: row.host ?? "", since }
          : null,
    });
    if (out.length === 50) break;
  }
  return out;
}

/** The calls that ring for somebody, for their browser at another instance (federation/news-door.ts). */
export async function ringingFor(
  sql: Sql,
  userId: string,
  limit: number,
): Promise<{ id: string; name: string; from: string }[]> {
  const rows = await sql<{ id: string; name: string; host: string | null }>`
    select c.id, c.name, h.name as host from call_person p join call_room c on c.id = p.call_id
    left join "user" h on h.id = c.host_id
    where p.user_id = ${userId} and p.state = 'invited' and p.state_at > ${Date.now() - RING_MS}
      and c.ended_at is null
    order by p.state_at desc, c.id limit ${limit}
  `;
  return rows.map(({ id, name, host }) => ({ id, name, from: (host ?? "").slice(0, 200) }));
}

/** The call a conversation has going on. */
export async function callOf(
  sql: Sql,
  userId: string,
  conversationId: string,
): Promise<CallCard | null> {
  await conversationFor(sql, userId, conversationId);
  const rows = await sql<Room>`
    select * from call_room where conversation_id = ${conversationId} and ended_at is null
  `;
  return rows[0] ? cardOf(rows[0]) : null;
}

// ── Starting and entering ────────────────────────────────────────────────────

/** Those of `ids` whose role lets them use calls. */
export async function allowedAmong(sql: Sql, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await sql<{ id: string }>`
    select u.id from "user" u where u.id = any(string_to_array(${list(ids)}, E'\\n')) and (
      exists (select 1 from app_admin a where a.user_id = u.id)
      or exists (select 1 from app_user_role r join app_role_permission p on p.role_id = r.role_id
        where r.user_id = u.id and p.permission_key = 'calls.use'))
      and module_open('videollamadas', u.id)
  `;
  return rows.map((row) => row.id);
}

export const nameOf = (text: string) =>
  text.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, MAX_CALL_NAME);

/** Call some people: those who are not in it already. */
async function ring(sql: Sql, room: Room, actor: Actor, ids: readonly string[]): Promise<number> {
  const others = ids.filter((id) => id !== actor.id);
  const people = await allowedAmong(sql, await findable(sql, actor.id, others));
  if (!people.length) return 0;
  const rows = await sql<{ user_id: string }>`
    insert into call_person (call_id, user_id, state, state_at)
    select ${room.id}, u.id, 'invited', ${Date.now()}::bigint from "user" u
    where u.id = any(string_to_array(${list(people)}, E'\\n'))
    on conflict (call_id, user_id) do update set state = 'invited', state_at = excluded.state_at
      where call_person.state not in ('in', 'joining')
    returning user_id
  `;
  say(
    { people: rows.map((row) => row.user_id) },
    { do: "ring", call: cardOf(room), from: actor.name },
  );
  return rows.length;
}

/** What counts the calls or the places in them goes one at a time. */
export const holdCalls = (tx: Sql) =>
  tx`select pg_advisory_xact_lock(hashtextextended('calls', 0))`;

/** A new room, while there is place for one more, with who runs it. Within holdCalls. */
export async function roomForCall(
  tx: Sql,
  name: string,
  hostId: string,
  conversationId: string | null = null,
): Promise<string> {
  const limits = await readLimits(tx);
  const [count] = await tx<{ n: number }>`
    select count(*)::int as n from call_room where ended_at is null
  `;
  if (Number(count?.n) >= limits.calls)
    throw new CallError(
      "Ahora mismo hay demasiadas videollamadas en curso. Inténtalo dentro de un rato.",
    );
  const id = randomUUID();
  const now = Date.now();
  await tx`
    insert into call_room (id, name, host_id, conversation_id, created_at, seen_at)
    values (${id}, ${name}, ${hostId}, ${conversationId}, ${now}, ${now})
  `;
  await tx`
    insert into call_person (call_id, user_id, role, state, state_at)
    values (${id}, ${hostId}, 'host', 'out', ${now})
  `;
  return id;
}

/** Start a call, or give the one its conversation already has. */
export async function createCall(
  sql: Sql,
  actor: Actor,
  input: { name?: string; conversationId?: string; people?: readonly string[] },
): Promise<{ id: string; started: boolean }> {
  if (input.conversationId && !(await moduleOnFor(sql, "chat", actor.id)))
    throw new CallError(MODULE_OFF);
  const conversation = input.conversationId
    ? await conversationFor(sql, actor.id, input.conversationId)
    : null;
  if (!conversation && (await isGuest(sql, actor.id)))
    throw new CallError(
      "Las personas de otras instancias llaman desde una conversación en la que estén.",
    );
  const name =
    nameOf(input.name ?? "") ||
    // Whom a direct one is with depends on who looks: it goes by who calls.
    (conversation && conversation.kind !== "direct"
      ? nameOf(conversation.name)
      : `Videollamada de ${actor.name}`.slice(0, MAX_CALL_NAME));
  const made = await sql.transaction(async (tx) => {
    await holdCalls(tx);
    if (conversation) {
      const there = await tx<Room>`
        select * from call_room where conversation_id = ${conversation.id} and ended_at is null
      `;
      if (there[0]) return { room: there[0], started: false };
      requirePosting(conversation);
    }
    const id = await roomForCall(tx, name, actor.id, conversation?.id);
    return { room: await going(tx, id), started: true };
  });
  if (!made.started) return { id: made.room.id, started: false };
  if (conversation) {
    await writeNote(sql, conversation, actor, "Videollamada iniciada.");
    await sayOpen(sql, made.room, true);
    if (conversation.kind !== "space") {
      const members = await sql<{ user_id: string }>`
        select user_id from chat_member where conversation_id = ${conversation.id}
          and not muted limit ${MAX_RUNG + 1}
      `;
      if (members.length <= MAX_RUNG)
        await ring(
          sql,
          made.room,
          actor,
          members.map((row) => row.user_id),
        );
    }
  }
  if (input.people?.length) await ring(sql, made.room, actor, input.people.slice(0, MAX_INVITED));
  return { id: made.room.id, started: true };
}

/** In the conversation of a call, that it began or ended; the call goes the same without the chat. */
async function writeNote(
  sql: Sql,
  conversation: { id: string; orgId: string | null; kind: string; name: string },
  actor: Actor,
  text: string,
): Promise<void> {
  if (!(await moduleOn(sql, "chat"))) return;
  const message = await note(sql, conversation.id, actor, text);
  tell(await audienceOf(sql, conversation), {
    type: "message",
    message,
    name: conversation.kind === "direct" ? "" : conversation.name,
  });
}

/** The people of one other instance take half of the places there are, at most. */
async function roomForInstance(tx: Sql, userId: string, total: number): Promise<void> {
  const [guest] = await tx<{ instance_id: string }>`
    select instance_id from federation_guest where user_id = ${userId}
  `;
  if (!guest) return;
  const [count] = await tx<{ n: number }>`
    select count(distinct p.user_id)::int as n from call_person p
    join call_room c on c.id = p.call_id join federation_guest g on g.user_id = p.user_id
    where c.ended_at is null and g.instance_id = ${guest.instance_id} and p.user_id <> ${userId}
      and (p.state = 'in' or (p.state = 'joining' and p.state_at > ${Date.now() - JOIN_MS}))
  `;
  if (Number(count?.n) >= Math.max(1, Math.floor(total / 2)))
    throw new CallError(
      "Ya hay muchas personas de tu instancia en videollamadas de aquí. Inténtalo dentro de un rato.",
    );
}

/** Enter a call: with a place in it, or at the door until who runs it says so. */
export async function enterCall(
  sql: Sql,
  actor: Actor,
  callId: string,
  media: Pick<Media, "open"> = livekit,
): Promise<{ in: true } | { in: false; name: string }> {
  const room = await going(sql, callId);
  const mine = await personIn(sql, callId, actor.id);
  const known = mine && !["asking", "removed"].includes(mine.state);
  if (!known && (mine?.state === "removed" || !(await inConversation(sql, room, actor.id)))) {
    await sql`
      insert into call_person (call_id, user_id, state, state_at)
      values (${callId}, ${actor.id}, 'asking', ${Date.now()})
      on conflict (call_id, user_id) do update set state = 'asking', state_at = excluded.state_at
    `;
    await sayPerson(sql, callId, actor.id, true);
    return { in: false, name: room.name };
  }
  const limits = await readLimits(sql);
  await sql.transaction(async (tx) => {
    await holdCalls(tx);
    const now = Date.now();
    const rows = await tx<{ call_id: string; n: number }>`
      select p.call_id, count(*)::int as n from call_person p join call_room c on c.id = p.call_id
      where c.ended_at is null and not (p.call_id = ${callId} and p.user_id = ${actor.id})
        and (p.state = 'in' or (p.state = 'joining' and p.state_at > ${now - JOIN_MS}))
      group by p.call_id
    `;
    const inside = Number(rows.find((row) => row.call_id === callId)?.n ?? 0);
    const others = rows.filter((row) => row.call_id !== callId).map((row) => Number(row.n));
    const why = refusal(limits, inside, others);
    if (why) throw new CallError(why);
    await roomForInstance(tx, actor.id, limits.total);
    await tx`
      insert into call_person (call_id, user_id, state, state_at)
      values (${callId}, ${actor.id}, 'joining', ${now})
      on conflict (call_id, user_id) do update set state_at = excluded.state_at, hand = false,
        state = case when call_person.state = 'in' then 'in' else 'joining' end
    `;
  });
  // Also when it was there: LiveKit may have started again since.
  await media.open(callId);
  say({ people: [actor.id] }, { do: "quiet", callId });
  return { in: true };
}

/** It rings and they will not come. */
export async function declineCall(sql: Sql, userId: string, callId: string): Promise<void> {
  const rows = await sql`
    update call_person set state = 'declined', state_at = ${Date.now()}
    where call_id = ${callId} and user_id = ${userId} and state = 'invited' returning user_id
  `;
  say({ people: [userId] }, { do: "quiet", callId });
  if (rows.length) await sayPerson(sql, callId, userId);
}

/**
 * Hung up, or no longer waiting at the door. LiveKit says it too, a moment later. The call ends with
 * the last one who hangs up; whoever only lost the connection has a minute to come back.
 */
export async function leaveCall(
  sql: Sql,
  userId: string,
  callId: string,
  media: Pick<Media, "close"> = livekit,
): Promise<void> {
  const rows = await sql<{ before: CallState }>`
    update call_person p set state = 'out', state_at = ${Date.now()}, hand = false, sid = null
    from (select state from call_person where call_id = ${callId} and user_id = ${userId} for update) old
    where p.call_id = ${callId} and p.user_id = ${userId}
      -- Out already when LiveKit said it first.
      and p.state in ('asking', 'joining', 'in', 'out')
    returning old.state as before
  `;
  if (!rows[0]) return;
  if (rows[0].before !== "asking") {
    const left = await sql<Room>`
      select * from call_room c where c.id = ${callId} and c.ended_at is null and not exists (
        select 1 from call_person p where p.call_id = c.id and (p.state = 'in'
          or (p.state = 'joining' and p.state_at > ${Date.now() - JOIN_MS})))
    `;
    if (left[0]) {
      await finish(sql, left[0]);
      await media.close(callId);
    } else {
      if (rows[0].before === "in") await sayPerson(sql, callId, userId);
      await keepSomebodyInCharge(sql, callId);
    }
  }
  if (rows[0].before === "asking") {
    // They were not let in: the next time they ask again.
    await sql`
      update call_person set state = 'removed' where call_id = ${callId} and user_id = ${userId}
    `;
    await sayPerson(sql, callId, userId, true);
  }
}

// ── Inside ───────────────────────────────────────────────────────────────────

export async function inviteTo(
  sql: Sql,
  actor: Actor,
  callId: string,
  people: readonly string[],
): Promise<number> {
  const { room } = await insider(sql, callId, actor.id);
  return ring(sql, room, actor, people.slice(0, MAX_INVITED));
}

/** Let in, or not, who is at the door. */
export async function answerDoor(
  sql: Sql,
  userId: string,
  callId: string,
  personId: string,
  admitted: boolean,
): Promise<void> {
  await insider(sql, callId, userId, true);
  const rows = await sql`
    update call_person set state = ${admitted ? "out" : "removed"}, state_at = ${Date.now()}
    where call_id = ${callId} and user_id = ${personId} and state = 'asking' returning user_id
  `;
  if (!rows.length) return;
  say({ people: [personId] }, { do: "answer", callId, admitted });
  await sayPerson(sql, callId, personId, true);
}

/** Somebody else also runs it, or no longer. Who started it always does. */
export async function setRole(
  sql: Sql,
  userId: string,
  callId: string,
  personId: string,
  role: "cohost" | "member",
): Promise<void> {
  await insider(sql, callId, userId, true);
  await sql`
    update call_person set role = ${role}
    where call_id = ${callId} and user_id = ${personId} and role <> 'host'
  `;
  await sayPerson(sql, callId, personId);
}

export async function raiseHand(
  sql: Sql,
  userId: string,
  callId: string,
  personId: string,
  up: boolean,
): Promise<void> {
  // One's own; who runs it may lower anybody's.
  await insider(sql, callId, userId, personId !== userId);
  if (personId !== userId && up) return;
  await sql`
    update call_person set hand = ${up} where call_id = ${callId} and user_id = ${personId}
  `;
  await sayPerson(sql, callId, personId);
}

export async function silence(
  sql: Sql,
  userId: string,
  callId: string,
  personId: string,
  media: Pick<Media, "mute"> = livekit,
): Promise<void> {
  await insider(sql, callId, userId, true);
  await media.mute(callId, personId);
}

export async function putOut(
  sql: Sql,
  userId: string,
  callId: string,
  personId: string,
  media: Pick<Media, "remove"> = livekit,
): Promise<void> {
  await insider(sql, callId, userId, true);
  const person = await personIn(sql, callId, personId);
  if (!person || person.role === "host")
    throw new CallError("Quien inició la videollamada no se puede sacar.");
  await sql`
    update call_person set state = 'removed', state_at = ${Date.now()}, role = 'member', hand = false
    where call_id = ${callId} and user_id = ${personId}
  `;
  await media.remove(callId, personId);
}

export async function writeInCall(
  sql: Sql,
  actor: Actor,
  callId: string,
  given: string,
): Promise<CallMessage> {
  await insider(sql, callId, actor.id);
  const text = given.replaceAll("\0", "").trim().slice(0, MAX_CALL_TEXT);
  if (!text) throw new CallError("Escribe un mensaje.");
  const message = {
    id: randomUUID(),
    authorId: actor.id,
    author: actor.name,
    text,
    at: Date.now(),
  };
  const rows = await sql`
    insert into call_message (id, call_id, author_id, author_name, body, at)
    select ${message.id}, ${callId}, ${actor.id}, ${actor.name}, ${text}, ${message.at}::bigint
    where (select count(*) from call_message where call_id = ${callId}) < ${MAX_MESSAGES}
    returning id
  `;
  if (!rows.length) throw new CallError("Esta videollamada ya no admite más mensajes.");
  await sayInside(sql, callId, { do: "say", callId, message });
  return message;
}

// ── Ending ───────────────────────────────────────────────────────────────────

/** It is over: what was written in it goes, and everybody is told. */
async function finish(sql: Sql, room: Room): Promise<void> {
  const now = Date.now();
  const ended = await sql`
    update call_room set ended_at = ${now} where id = ${room.id} and ended_at is null returning id
  `;
  if (!ended.length) return;
  const people = await sql<{ user_id: string }>`
    select user_id from call_person
    where call_id = ${room.id} and state in ('in', 'joining', 'asking', 'invited')
  `;
  await sql`
    update call_person set state = 'out', state_at = ${now}, hand = false, sid = null
    where call_id = ${room.id} and state in ('in', 'joining')
  `;
  await sql`delete from call_message where call_id = ${room.id}`;
  say({ people: people.map((row) => row.user_id) }, { do: "ended", callId: room.id });
  if (!room.conversation_id) return;
  await sayOpen(sql, room, false);
  const rows = await sql<{
    org_id: string | null;
    kind: string;
    name: string;
    host: string | null;
  }>`
    select c.org_id, c.kind, coalesce(nullif(c.name, ''), o.name, '') as name, u.name as host
    from chat_conversation c left join app_org o on o.id = c.org_id
    left join "user" u on u.id = ${room.host_id} where c.id = ${room.conversation_id}
  `;
  const row = rows[0];
  if (row && room.host_id && row.host !== null)
    await writeNote(
      sql,
      { id: room.conversation_id, orgId: row.org_id, kind: row.kind, name: row.name },
      { id: room.host_id, name: row.host },
      "Videollamada terminada.",
    );
}

export async function endCall(
  sql: Sql,
  userId: string,
  callId: string,
  media: Pick<Media, "close"> = livekit,
): Promise<void> {
  const { room } = await insider(sql, callId, userId, true);
  await media.close(callId);
  await finish(sql, room);
}

/** A person's session was closed or their account is going: out of every call. */
export async function leaveEverything(
  sql: Sql,
  userId: string | null,
  media: Pick<Media, "remove"> = livekit,
): Promise<void> {
  const rows = await sql<{ call_id: string; user_id: string }>`
    update call_person p set state = 'out', state_at = ${Date.now()}, hand = false, sid = null
    from call_room c where c.id = p.call_id and c.ended_at is null
      and p.state in ('in', 'joining') and (${userId}::text is null or p.user_id = ${userId})
    returning p.call_id, p.user_id
  `;
  await Promise.all(
    rows.map((row) =>
      media
        .remove(row.call_id, row.user_id)
        .catch((error: unknown) => console.error("[calls]", error)),
    ),
  );
}

/** Whoever ran it left: the one who has been in it the longest takes over, or nobody could. */
async function keepSomebodyInCharge(sql: Sql, callId: string): Promise<void> {
  const rows = await sql<{ user_id: string }>`
    update call_person set role = 'cohost' where call_id = ${callId} and user_id = (
      select user_id from call_person p where p.call_id = ${callId} and p.state = 'in'
        and not exists (select 1 from call_person r where r.call_id = ${callId}
          and r.role <> 'member' and r.state in ('in', 'joining'))
      order by p.state_at, p.user_id limit 1)
    returning user_id
  `;
  if (rows[0]) await sayPerson(sql, callId, rows[0].user_id);
}

// ── What LiveKit says ────────────────────────────────────────────────────────

async function cameIn(sql: Sql, callId: string, userId: string, sid: string): Promise<void> {
  const now = Date.now();
  await sql`update call_room set seen_at = ${now} where id = ${callId}`;
  const rows = await sql<{ before: CallState }>`
    update call_person p set sid = ${sid}, state = 'in',
      state_at = case when p.state = 'in' then p.state_at else ${now}::bigint end
    from (select state from call_person where call_id = ${callId} and user_id = ${userId} for update) old
    where p.call_id = ${callId} and p.user_id = ${userId} and p.state in ('joining', 'in', 'out')
    returning old.state as before
  `;
  // The others have them in their list from now on.
  if (rows[0] && rows[0].before !== "in") await sayPerson(sql, callId, userId);
}

export async function heardFromLivekit(sql: Sql, hook: Hook): Promise<void> {
  const callId = hook.room?.name;
  if (!callId) return;
  const person = hook.participant;
  if (hook.event === "room_finished") {
    const rows = await sql<Room>`select * from call_room where id = ${callId} and ended_at is null`;
    if (rows[0]) await finish(sql, rows[0]);
  } else if (hook.event === "participant_joined" && person) {
    await cameIn(sql, callId, person.identity, person.sid);
  } else if (
    (hook.event === "participant_left" || hook.event === "participant_connection_aborted") &&
    person
  ) {
    await sql`update call_room set seen_at = ${Date.now()} where id = ${callId} and ended_at is null`;
    const left = await sql`
      update call_person set state = 'out', state_at = ${Date.now()}, hand = false, sid = null
      where call_id = ${callId} and user_id = ${person.identity} and state = 'in' and sid = ${person.sid}
      returning user_id
    `;
    if (left.length) await sayPerson(sql, callId, person.identity);
    await keepSomebodyInCharge(sql, callId);
  }
}

/**
 * Now and then, what is written here is put right with who LiveKit says is in each call, in case a
 * word of it was lost; and whoever lost their session or the permission is taken out.
 */
export async function tendCalls(
  sql: Sql,
  media: Pick<Media, "rooms" | "inside" | "remove"> = livekit,
): Promise<void> {
  const now = Date.now();
  await sql`delete from call_room where ended_at < ${now - KEEP_MS}`;
  const calls = await sql<Room & { planned: unknown }>`
    select r.*, exists (select 1 from call_plan c where c.call_id = r.id) as planned
    from call_room r where r.ended_at is null
  `;
  if (!calls.length) return;
  const rooms = await media.rooms();
  for (const call of calls) {
    if (!rooms.has(call.id)) {
      const wait = flag(call.planned) ? PLANNED_EMPTY_MS : EMPTY_MS;
      if (Number(call.seen_at) < now - wait) await finish(sql, call);
      continue;
    }
    const inside = await media.inside(call.id);
    for (const person of inside) await cameIn(sql, call.id, person.identity, person.sid);
    const listed = list(inside.map((item) => item.identity));
    // Put out, and LiveKit did not hear it.
    const strays = await sql<{ user_id: string }>`
      select user_id from call_person where call_id = ${call.id} and state in ('removed', 'asking')
        and user_id = any(string_to_array(${listed}, E'\\n'))
    `;
    for (const { user_id } of strays) await media.remove(call.id, user_id);
    await sql`
      update call_person set state = 'out', hand = false, sid = null
      where call_id = ${call.id} and state_at < ${now - JOIN_MS} and state in ('in', 'joining')
        and user_id <> all(string_to_array(${listed}, E'\\n'))
    `;
    await keepSomebodyInCharge(sql, call.id);
  }
  const people = await sql<{ call_id: string; user_id: string; leased: unknown }>`
    select p.call_id, p.user_id,
      exists (select 1 from app_lease l where l.user_id = p.user_id and l.expires_at > now()) as leased
    from call_person p join call_room c on c.id = p.call_id
    where c.ended_at is null and p.state = 'in'
  `;
  const allowed = new Set(
    await allowedAmong(
      sql,
      people.map((row) => row.user_id),
    ),
  );
  for (const row of people)
    if (!flag(row.leased) || !allowed.has(row.user_id))
      await leaveEverything(sql, row.user_id, media);
}
