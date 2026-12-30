import { randomUUID } from "node:crypto";
import {
  EVERYBODY,
  MAX_MEMBERS,
  MAX_NAME,
  MAX_TEXT,
  MIN_SEARCH,
  PAGE,
  isEmoji,
  MAX_NAMED,
  MAX_REACTIONS,
  quoteOf,
  type ChatEvent,
  type ChatFile,
  type ChatItem,
  type ChatMention,
  type ChatMessage,
  type Conversation,
  type ConversationKind,
  type Mark,
  type Posting,
  type Quote,
  type Reaction,
} from "../domain/chat.ts";
import { MAX_SEALED } from "../domain/chat-crypto.ts";
import type { Sql } from "@/lib/db";
import { attachFiles, dropFiles, type Erase } from "./chat-files.ts";
import { membersAmong, type Audience } from "./live-hub.ts";
import { notice } from "./notices.ts";
import { findable, isGuest } from "./guests.ts";

/**
 * Conversations, who is in them and their messages. Every call starts from what the person may
 * see (`conversationFor`): nobody reads a conversation they are not in, administrators included.
 * Telling the open browsers is chat.functions.ts's job, with what these functions give back; only
 * the bell (notices.ts) is rung from here.
 */

/** Said to the person as it is. */
export class ChatError extends Error {}

const GONE = "Esa conversación no existe o ya no estás en ella.";
/** Conversations listed; older ones come back when somebody writes in them. */
const MAX_LISTED = 500;
const MAX_HITS = 50;
/** Messages looked at one by one before asking the index. */
const LOOKED = 4000;

export type Actor = { id: string; name: string };

const flag = (value: unknown) => value === true || value === "t";
const conflict = (error: unknown) => (error as { code?: string } | null)?.code === "23505";

/** What a direct conversation is known by, whoever starts it. */
export const directKey = (a: string, b: string) => [a, b].sort().join("\n");

type Row = {
  id: string;
  kind: ConversationKind;
  org_id: string | null;
  name: string;
  org_name: string | null;
  peer_id: string | null;
  peer_name: string | null;
  role: string | null;
  runs: unknown;
  posting: Posting | null;
  read_seq: number | null;
  muted: unknown;
  last_seq: number;
  first_seq: number;
  last_at: number;
  author_id: string | null;
  author_name: string | null;
  message_kind: "text" | "system" | null;
  body: string | null;
  deleted: unknown;
  extras: Extras | null;
  epoch: number | null;
  message_id: string | null;
};

type Extras = { files?: ChatFile[]; items?: ChatItem[]; mentions?: ChatMention[] };

export type Found = Conversation & { orgId: string | null; first: number };

async function readConversations(sql: Sql, userId: string, only: string | null): Promise<Found[]> {
  const read = () => sql<Row>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    ),
    found(id) as (
      select m.conversation_id from chat_member m
        join chat_conversation c on c.id = m.conversation_id
        where m.user_id = ${userId} and c.kind <> 'space'
          and (${only}::text is null or c.id = ${only})
      union all
      select c.id from chat_conversation c join mine m on m.id = c.org_id
        where ${only}::text is null or c.id = ${only}
    )
    select c.id, c.kind, c.org_id, c.name, c.last_seq, c.first_seq, c.last_at,
      o.name as org_name, p.id as peer_id, p.name as peer_name, m.role, m.read_seq, m.muted,
      s.runs, s.posting,
      l.author_id, l.author_name, l.kind as message_kind, l.deleted, l.extras, l.epoch, l.id as message_id,
      case when l.epoch is null then left(l.body, 160) else l.body end as body
    from chat_conversation c
    left join chat_member m on m.conversation_id = c.id and m.user_id = ${userId}
    left join app_org o on o.id = c.org_id
    left join lateral (
      select u.id, u.name from chat_member x join "user" u on u.id = x.user_id
      where c.kind = 'direct' and x.conversation_id = c.id and x.user_id <> ${userId} limit 1
    ) p on true
    left join lateral (
      select
        (
          exists (select 1 from app_admin where user_id = ${userId})
          or exists (select 1 from app_user_role where user_id = ${userId} and role_id = 'admin')
          or exists (
            select 1 from workspace w join share_grant g on g.share_id = w.share_id
            where w.org_id = c.org_id and g.user_id = ${userId} and g.access = 'admin'
              and (g.expires_at is null or g.expires_at > ${Date.now()}::bigint)
          )
        ) as runs,
        (
          select x.posting from chat_posting x
          where x.conversation_id = c.id and x.user_id in ('', ${userId})
          order by x.user_id desc limit 1
        ) as posting
      where c.kind = 'space'
    ) s on true
    left join chat_message l on l.conversation_id = c.id and l.seq = c.last_seq
    where c.id = any(array(select id from found))
    order by c.last_at desc, c.id limit ${MAX_LISTED}
  `;
  let rows = await read();
  // In a workspace's channel since before joining was noted (migration 0079): what was said
  // before they had an account counts as read.
  if (rows.some((row) => row.read_seq === null)) {
    const fresh = rows.filter((row) => row.read_seq === null).map((row) => row.id);
    await sql`
      insert into chat_member (conversation_id, user_id, read_seq, joined_at)
      select c.id, ${userId}, coalesce((
          select max(b.seq) from chat_message b join "user" u on u.id = ${userId}
          where b.conversation_id = c.id and b.created_at < extract(epoch from u."createdAt") * 1000
        ), 0), ${Date.now()}::bigint from chat_conversation c
      where c.id = any(string_to_array(${fresh.join("\n")}, E'\\n'))
      on conflict do nothing
    `;
    rows = await read();
  }
  return rows.map((row) => {
    const last = Number(row.last_seq);
    const first = Number(row.first_seq);
    return {
      id: row.id,
      kind: row.kind,
      orgId: row.org_id,
      name:
        (row.kind === "direct"
          ? row.peer_name?.trim()
          : row.kind === "space"
            ? row.org_name
            : "") || row.name,
      peerId: row.peer_id,
      admin: row.kind === "group" && row.role === "admin",
      runs: flag(row.runs),
      posting: flag(row.runs) ? "all" : (row.posting ?? "all"),
      muted: flag(row.muted),
      last,
      first,
      read: Math.min(last, Math.max(Number(row.read_seq ?? last), first - 1)),
      lastAt: Number(row.last_at),
      preview:
        row.message_kind === null
          ? null
          : {
              id: row.message_id ?? "",
              author: row.author_name ?? "",
              authorId: row.author_id,
              kind: row.message_kind,
              text: row.body ?? "",
              deleted: flag(row.deleted),
              ...(row.epoch === null ? {} : { epoch: Number(row.epoch) }),
              ...row.extras,
            },
    };
  });
}

export const listConversations = (sql: Sql, userId: string) => readConversations(sql, userId, null);

/** A conversation the person is in. */
export async function conversationFor(sql: Sql, userId: string, id: string): Promise<Found> {
  const found = (await readConversations(sql, userId, id))[0];
  if (!found) throw new ChatError(GONE);
  return found;
}

/** Refuse who was only let read, or only let write; see chat-posting.ts. */
export function requirePosting({ posting }: Pick<Found, "posting">, attaching = false): void {
  if (posting === "read") throw new ChatError("En este canal solo puedes leer.");
  if (attaching && posting !== "all")
    throw new ChatError("En este canal no puedes adjuntar archivos.");
}

async function groupFor(sql: Sql, userId: string, id: string): Promise<Found> {
  const found = await conversationFor(sql, userId, id);
  if (found.kind !== "group") throw new ChatError("Eso solo se puede hacer en un grupo.");
  if (!found.admin) throw new ChatError("Solo quien administra el grupo puede cambiarlo.");
  return found;
}

/** What a browser needs to know with the chat closed: what is unread, and what is muted. */
export async function marksOf(sql: Sql, userId: string): Promise<Record<string, Mark>> {
  const marks: Record<string, Mark> = {};
  for (const { id, last, read, muted } of await readConversations(sql, userId, null))
    if (muted || last > read) marks[id] = { last, read, muted };
  return marks;
}

/** Who hears of what happens in a conversation. */
export async function audienceOf(
  sql: Sql,
  conversation: Pick<Found, "id" | "orgId">,
): Promise<Audience> {
  if (conversation.orgId) return { org: conversation.orgId };
  const rows = await sql<{ user_id: string }>`
    select user_id from chat_member where conversation_id = ${conversation.id}
  `;
  return { people: rows.map((row) => row.user_id) };
}

// ── Messages ─────────────────────────────────────────────────────────────────

type MessageRow = {
  conversation_id: string;
  seq: number;
  id: string;
  author_id: string | null;
  author_name: string;
  kind: "text" | "system";
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted: unknown;
  extras: Extras | null;
  reply_to: number | null;
  epoch: number | null;
};

const messageOf = (row: MessageRow): ChatMessage => ({
  conversationId: row.conversation_id,
  seq: Number(row.seq),
  id: row.id,
  authorId: row.author_id,
  author: row.author_name,
  kind: row.kind,
  text: row.body,
  at: Number(row.created_at),
  editedAt: row.edited_at === null ? null : Number(row.edited_at),
  deleted: flag(row.deleted),
  ...(row.epoch === null ? {} : { epoch: Number(row.epoch) }),
  ...row.extras,
});

/** What a message answers, as its reader needs it: a closed text whole, to open it. */
const quoteFor = (row: MessageRow): Quote => {
  const message = messageOf(row);
  if (message.epoch === undefined || message.deleted) return quoteOf(message);
  const { id, authorId, epoch, text } = message;
  return { ...quoteOf(message), text, sealed: { id, authorId, epoch } };
};

/** Put in what these messages answer and how people reacted to them. */
async function complete(sql: Sql, userId: string, rows: MessageRow[]): Promise<ChatMessage[]> {
  const id = rows[0]?.conversation_id;
  if (!id) return [];
  const answered = [
    ...new Set(rows.flatMap((row) => (row.reply_to ? [Number(row.reply_to)] : []))),
  ];
  const [quoted, reacted] = await Promise.all([
    answered.length
      ? sql<MessageRow>`
          select conversation_id, seq, id, author_id, author_name, kind, case when epoch is null then left(body, 160) else body end as body,
            created_at, edited_at, deleted, extras, null::bigint as reply_to, epoch
          from chat_message where conversation_id = ${id}
            and seq = any(string_to_array(${answered.join("\n")}, E'\\n')::bigint[])
        `
      : [],
    reactionsOf(
      sql,
      userId,
      id,
      rows.map((row) => Number(row.seq)),
    ),
  ]);
  const quotes = new Map(quoted.map((row) => [Number(row.seq), quoteFor(row)]));
  return rows.map((row) => {
    const message = messageOf(row);
    const reactions = reacted.get(message.seq);
    // One past the retention is gone: nothing is left to quote.
    const reply = row.reply_to ? quotes.get(Number(row.reply_to)) : undefined;
    return { ...message, ...(reply ? { reply } : {}), ...(reactions ? { reactions } : {}) };
  });
}

async function reactionsOf(
  sql: Sql,
  userId: string,
  conversationId: string,
  seqs: readonly number[],
): Promise<Map<number, Reaction[]>> {
  const rows = await sql<{
    seq: number;
    emoji: string;
    count: number;
    mine: unknown;
    names: string | null;
  }>`
    select r.seq, r.emoji, count(*)::int as count, bool_or(r.user_id = ${userId}) as mine,
      array_to_string((array_agg(u.name order by r.created_at))[1:${MAX_NAMED}::int], E'\n') as names
    from chat_reaction r join "user" u on u.id = r.user_id
    where r.conversation_id = ${conversationId}
      and r.seq = any(string_to_array(${seqs.join("\n")}, E'\\n')::bigint[])
    group by r.seq, r.emoji order by r.seq, min(r.created_at), r.emoji
  `;
  const found = new Map<number, Reaction[]>();
  for (const { seq, emoji, count, mine, names } of rows)
    found.set(Number(seq), [
      ...(found.get(Number(seq)) ?? []),
      { emoji, count: Number(count), mine: flag(mine), names: names?.split("\n") ?? [] },
    ]);
  return found;
}

/** Put one's reaction to a message, or take it away. */
export async function react(
  sql: Sql,
  userId: string,
  conversationId: string,
  seq: number,
  emoji: string,
  on: boolean,
): Promise<{ event: Extract<ChatEvent, { type: "reactions" }>; conversation: Found }> {
  if (!isEmoji(emoji)) throw new ChatError("Esa reacción no existe.");
  const conversation = await conversationFor(sql, userId, conversationId);
  if (on) requirePosting(conversation);
  if (on)
    await sql`
      insert into chat_reaction (conversation_id, seq, user_id, emoji, created_at)
      select conversation_id, seq, ${userId}, ${emoji}, ${Date.now()}::bigint from chat_message
      where conversation_id = ${conversationId} and seq = ${seq} and kind = 'text' and not deleted
        and (
          select count(distinct r.emoji) from chat_reaction r
          where r.conversation_id = ${conversationId} and r.seq = ${seq} and r.emoji <> ${emoji}
        ) < ${MAX_REACTIONS}
      on conflict do nothing
    `;
  else
    await sql`
      delete from chat_reaction where conversation_id = ${conversationId} and seq = ${seq}
        and user_id = ${userId} and emoji = ${emoji}
    `;
  const now = (await reactionsOf(sql, userId, conversationId, [seq])).get(seq) ?? [];
  return {
    conversation,
    event: {
      type: "reactions",
      conversationId,
      seq,
      reactions: now.map(({ emoji: one, count, names }) => ({ emoji: one, count, names })),
      who: userId,
      emojis: now.filter((item) => item.mine).map((item) => item.emoji),
    },
  };
}

export type Hit = { message: ChatMessage; name: string };

/** What was written with these words where the person is, the newest first. */
export async function searchMessages(sql: Sql, userId: string, text: string): Promise<Hit[]> {
  const words = text.replaceAll("\0", "").trim().slice(0, 100);
  if (words.length < MIN_SEARCH) return [];
  const found = await listConversations(sql, userId);
  if (!found.length) return [];
  const names = new Map(found.map((item) => [item.id, item.name]));
  const like = `%${words.replace(/[\\%_]/g, "\\$&")}%`;
  // A word that is everywhere would make the index bring half of what was ever written, to show
  // the last few. So first the latest of each conversation, and the index only if that is not
  // enough: then the word is rare, and the index is quick.
  const select = `
    select conversation_id, seq, id, author_id, author_name, kind,
      case when strpos(chat_plain(body), chat_plain($1)) > 80
        then '…' || substr(body, strpos(chat_plain(body), chat_plain($1)) - 40, 300)
        else left(body, 300) end as body,
      created_at, edited_at, deleted, extras, null::bigint as reply_to, epoch`;
  const where =
    "kind = 'text' and body <> '' and epoch is null and chat_plain(body) like chat_plain($2)";
  const ids = [...names.keys()].join("\n");
  let rows = await sql.query<MessageRow>(
    `${select} from unnest(string_to_array($3, E'\\n')) c(one)
      cross join lateral (
        select * from chat_message where conversation_id = c.one order by seq desc limit $4::int
      ) m
      where ${where} order by created_at desc limit ${MAX_HITS}`,
    [words, like, ids, Math.ceil(LOOKED / found.length)],
  );
  if (rows.length < MAX_HITS)
    rows = await sql.query<MessageRow>(
      `${select} from chat_message
        where ${where} and conversation_id = any(string_to_array($3, E'\\n'))
        order by created_at desc limit ${MAX_HITS}`,
      [words, like, ids],
    );
  return rows.map((row) => ({
    message: messageOf(row),
    name: names.get(row.conversation_id) ?? "",
  }));
}

/** Who else hears that somebody is writing: not in a workspace's channel, which may be everybody. */
export async function othersIn(
  sql: Sql,
  userId: string,
  conversationId: string,
): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select m.user_id from chat_member m join chat_conversation c on c.id = m.conversation_id
    where m.conversation_id = ${conversationId} and c.kind <> 'space'
      and exists (select 1 from chat_member x
        where x.conversation_id = m.conversation_id and x.user_id = ${userId})
  `;
  return rows.map((row) => row.user_id).filter((id) => id !== userId);
}

/** The people one has a direct conversation with. */
export async function peersOf(sql: Sql, userId: string): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select o.user_id from chat_member m
      join chat_conversation c on c.id = m.conversation_id and c.kind = 'direct'
      join chat_member o on o.conversation_id = m.conversation_id and o.user_id <> m.user_id
    where m.user_id = ${userId}
  `;
  return rows.map((row) => row.user_id);
}

/** The last messages before `before` (null: the last ones), oldest first. */
export async function readMessages(
  sql: Sql,
  userId: string,
  conversationId: string,
  before: number | null,
): Promise<{ messages: ChatMessage[]; more: boolean }> {
  await conversationFor(sql, userId, conversationId);
  const rows = await sql<MessageRow>`
    select conversation_id, seq, id, author_id, author_name, kind, body, created_at, edited_at, deleted, extras, reply_to, epoch
    from chat_message
    where conversation_id = ${conversationId} and seq < ${before ?? Number.MAX_SAFE_INTEGER}
    order by seq desc limit ${PAGE + 1}
  `;
  return {
    messages: await complete(sql, userId, rows.slice(0, PAGE).reverse()),
    more: rows.length > PAGE,
  };
}

/** The messages after `after`, oldest first: going down from one found far back. */
export async function readLater(
  sql: Sql,
  userId: string,
  conversationId: string,
  after: number,
  size = PAGE,
): Promise<{ messages: ChatMessage[]; later: boolean }> {
  await conversationFor(sql, userId, conversationId);
  const rows = await sql<MessageRow>`
    select conversation_id, seq, id, author_id, author_name, kind, body, created_at, edited_at, deleted, extras, reply_to, epoch
    from chat_message
    where conversation_id = ${conversationId} and seq > ${after} order by seq limit ${size + 1}
  `;
  return {
    messages: await complete(sql, userId, rows.slice(0, size)),
    later: rows.length > size,
  };
}

const clean = (text: string, extras = false) => {
  // Postgres keeps no null characters.
  const body = text.replaceAll("\0", "").trim();
  if (!body && !extras) throw new ChatError("Escribe un mensaje.");
  if (body.length > MAX_TEXT) throw new ChatError(`Como mucho ${MAX_TEXT} caracteres.`);
  return body;
};

/** Its key is not the last one: the browser asks for the keys and tries again. */
export class KeyError extends ChatError {}

/** The text of a message. Once a conversation is encrypted, only what is closed with its last key. */
async function readText(
  sql: Sql,
  { id, kind }: Pick<Found, "id" | "kind">,
  { text, epoch }: { text: string; epoch?: number },
  extras: boolean,
): Promise<{ body: string; epoch: number | null }> {
  const body = epoch ? text : clean(text, extras);
  if (!body || kind === "space") {
    if (epoch) throw new KeyError("Los canales no van cifrados de punto a punto.");
    return { body, epoch: null };
  }
  const rows = await sql<{ epoch: number; stale: unknown }>`
    select epoch, stale from chat_conversation where id = ${id}
  `;
  const now = Number(rows[0]?.epoch ?? 0);
  if ((epoch ?? 0) !== now || (now > 0 && flag(rows[0]!.stale)))
    throw new KeyError("La clave de la conversación cambió. Vuelve a enviarlo.");
  if (epoch && (body.length > MAX_SEALED || !/^[A-Za-z0-9+/]{40,}={0,2}$/.test(body)))
    throw new ChatError("No se pudo enviar el mensaje.");
  return { body, epoch: epoch ?? null };
}

/** A message with what it answers, for whoever is told of it. */
async function whole(sql: Sql, row: MessageRow): Promise<ChatMessage> {
  const message = messageOf(row);
  if (!row.reply_to) return message;
  const quoted = await sql<MessageRow>`
    select conversation_id, seq, id, author_id, author_name, kind, case when epoch is null then left(body, 160) else body end as body,
      created_at, edited_at, deleted, extras, null::bigint as reply_to, epoch
    from chat_message where conversation_id = ${row.conversation_id} and seq = ${Number(row.reply_to)}
  `;
  return quoted[0] ? { ...message, reply: quoteFor(quoted[0]) } : message;
}

/** Number a message and keep it, in one statement: two at once never take the same number. */
async function append(
  sql: Sql,
  conversationId: string,
  /** Without an id it is of nobody, and nobody has read it for that. */
  actor: { id: string | null; name: string },
  message: {
    id: string;
    kind: "text" | "system";
    body: string;
    extras?: Extras | null;
    reply?: number;
    epoch?: number | null;
  },
): Promise<ChatMessage> {
  const now = Date.now();
  const rows = await sql<MessageRow>`
    with numbered as (
      update chat_conversation set last_seq = last_seq + 1, last_at = ${now}
      where id = ${conversationId} returning id, last_seq
    ),
    seen as (
      insert into chat_member (conversation_id, user_id, read_seq, joined_at)
      select id, ${actor.id}::text, last_seq, ${now}::bigint from numbered
      where ${actor.id}::text is not null
      on conflict (conversation_id, user_id) do update set read_seq = excluded.read_seq
    )
    insert into chat_message (conversation_id, seq, id, author_id, author_name, kind, body, created_at,
      extras, reply_to, epoch)
    select id, last_seq, ${message.id}, ${actor.id}, ${actor.name}, ${message.kind}, ${message.body},
      ${now}::bigint, ${message.extras ? JSON.stringify(message.extras) : null}::jsonb,
      ${message.reply ?? null}::bigint, ${message.epoch ?? null}::int
    from numbered
    returning conversation_id, seq, id, author_id, author_name, kind, body, created_at, edited_at, deleted, extras, reply_to, epoch
  `;
  if (!rows[0]) throw new ChatError(GONE);
  return whole(sql, rows[0]);
}

/** Of the people a message says it names, those who are in the conversation, as they are called. */
async function mentioned(
  sql: Sql,
  { id, kind, orgId }: Found,
  asked: readonly ChatMention[] = [],
): Promise<ChatMention[]> {
  if (!asked.length || kind === "direct") return [];
  const all = kind === "group" ? asked.filter((one) => one.id === EVERYBODY).slice(0, 1) : [];
  let ids = asked.map((one) => one.id).filter((one) => one !== EVERYBODY);
  if (orgId) ids = await membersAmong(sql, orgId, ids);
  if (!ids.length) return all;
  const rows = await sql<ChatMention>`
    select u.id, coalesce(nullif(trim(u.name), ''), r.login_name, a.login_name, '') as name
    from "user" u
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where u.id = any(string_to_array(${ids.join("\n")}, E'\\n'))
      and (${orgId !== null} or exists (
        select 1 from chat_member m where m.conversation_id = ${id} and m.user_id = u.id
      ))
  `;
  return [...all, ...rows.filter((row) => row.name).map(({ id, name }) => ({ id, name }))];
}

/** Tell whoever a message names. It does not say what was written. */
export async function noteMentions(
  sql: Sql,
  actor: Actor,
  { id, name }: Pick<Found, "id" | "name">,
  { mentions = [] }: ChatMessage,
): Promise<void> {
  if (!mentions.length) return;
  const people = mentions.some((one) => one.id === EVERYBODY)
    ? (
        await sql<{ user_id: string }>`
          select user_id from chat_member where conversation_id = ${id}
        `
      ).map((row) => row.user_id)
    : mentions.map((one) => one.id);
  await notice(sql, {
    kind: "mention",
    actorId: actor.id,
    actor: actor.name,
    title: name,
    people,
    target: { view: { kind: "chat", conversation: id } },
    conversationId: id,
  });
}

export async function sendMessage(
  sql: Sql,
  actor: Actor,
  conversationId: string,
  input: {
    id: string;
    text: string;
    files?: ChatFile[];
    items?: ChatItem[];
    mentions?: ChatMention[];
    reply?: number;
    epoch?: number;
  },
): Promise<{ message: ChatMessage; conversation: Found; again: boolean }> {
  const { files = [], items = [] } = input;
  const some = files.length + items.length > 0;
  const conversation = await conversationFor(sql, actor.id, conversationId);
  requirePosting(conversation, some);
  const { body, epoch } = await readText(sql, conversation, input, some);
  if (conversation.kind === "direct" && !conversation.peerId)
    throw new ChatError("Esa cuenta ya no existe: solo puedes leer lo que se escribió.");
  const mentions = await mentioned(sql, conversation, input.mentions);
  const extras = {
    ...(files.length ? { files } : {}),
    ...(items.length ? { items } : {}),
    ...(mentions.length ? { mentions } : {}),
  };
  try {
    const row = {
      id: input.id,
      kind: "text" as const,
      body,
      extras: some || mentions.length ? extras : null,
      reply: input.reply,
      epoch,
    };
    const message = files.length
      ? await sql.transaction(async (tx) => {
          const made = await append(tx, conversationId, actor, row);
          await attachFiles(tx, input.id, files);
          return made;
        })
      : await append(sql, conversationId, actor, row);
    return { message, conversation, again: false };
  } catch (error) {
    if (!conflict(error)) throw error;
    // The browser sent it again because it never got the answer.
    const rows = await sql<MessageRow>`
      select conversation_id, seq, id, author_id, author_name, kind, body, created_at, edited_at, deleted, extras, reply_to, epoch
      from chat_message
      where id = ${input.id} and conversation_id = ${conversationId} and author_id = ${actor.id}
    `;
    if (!rows[0]) throw new ChatError("No se pudo enviar el mensaje.");
    return { message: await whole(sql, rows[0]), conversation, again: true };
  }
}

/** Change (or, with null, delete) a message of one's own. Its number stays. */
export async function changeMessage(
  sql: Sql,
  userId: string,
  conversationId: string,
  seq: number,
  text: string | null,
  erase: Erase,
  { mentions: asked, epoch: closed }: { mentions?: readonly ChatMention[]; epoch?: number } = {},
): Promise<{ message: ChatMessage; conversation: Found }> {
  const conversation = await conversationFor(sql, userId, conversationId);
  // Taking away what one wrote is always possible.
  if (text !== null) requirePosting(conversation);
  const { body, epoch } = await readText(
    sql,
    conversation,
    { text: text ?? "", epoch: closed },
    true,
  );
  const mentions = JSON.stringify(await mentioned(sql, conversation, asked));
  const rows = await sql<MessageRow>`
    update chat_message set body = ${body}, epoch = ${epoch}::int, deleted = ${text === null},
      edited_at = ${Date.now()}::bigint, extras = case
        when ${text === null} then null
        when ${mentions} = '[]' then nullif(extras - 'mentions', '{}'::jsonb)
        else coalesce(extras, '{}'::jsonb) || jsonb_build_object('mentions', ${mentions}::jsonb)
      end
    where conversation_id = ${conversationId} and seq = ${seq} and author_id = ${userId}
      and kind = 'text' and not deleted and (${text === null || body !== ""} or extras -> 'files' is not null
        or extras -> 'items' is not null)
    returning conversation_id, seq, id, author_id, author_name, kind, body, created_at, edited_at, deleted, extras, reply_to, epoch
  `;
  if (!rows[0]) throw new ChatError("Solo puedes cambiar tus propios mensajes.");
  if (text === null)
    await sql`
      delete from chat_reaction where conversation_id = ${conversationId} and seq = ${seq}
    `;
  if (text === null) await dropFiles(sql, { messageId: rows[0].id }, erase);
  return { message: await whole(sql, rows[0]), conversation };
}

/** What was read, never backwards nor past the end. Null when it was read already. */
export async function markRead(
  sql: Sql,
  userId: string,
  conversationId: string,
  seq: number,
): Promise<number | null> {
  const rows = await sql<{ read_seq: number }>`
    update chat_member m set read_seq = least(${seq}::bigint, c.last_seq)
    from chat_conversation c
    where c.id = m.conversation_id and m.conversation_id = ${conversationId}
      and m.user_id = ${userId} and m.read_seq < least(${seq}::bigint, c.last_seq)
    returning m.read_seq
  `;
  return rows[0] ? Number(rows[0].read_seq) : null;
}

// ── Conversations ────────────────────────────────────────────────────────────

/** Which of these people may use the chat, of those whom the actor may find. */
async function allowedAmong(sql: Sql, actorId: string, asked: readonly string[]) {
  const ids = await findable(sql, actorId, asked);
  return sql<{ id: string; name: string }>`
    select u.id, u.name from "user" u
    where u.id = any(string_to_array(${ids.join("\n")}, E'\\n')) and (
      exists (select 1 from app_admin a where a.user_id = u.id)
      or exists (select 1 from app_user_role r join app_role_permission p on p.role_id = r.role_id
        where r.user_id = u.id and p.permission_key = 'chat.use'))
      and module_open('chat', u.id)
    order by u.name
  `;
}

/** The conversation with a person: the one there is, or a new one. */
export async function openDirect(sql: Sql, actor: Actor, peerId: string): Promise<string> {
  if (peerId === actor.id) throw new ChatError("Elige a otra persona.");
  const key = directKey(actor.id, peerId);
  const there = await sql<{ id: string }>`
    select id from chat_conversation where direct_key = ${key}
  `;
  if (there[0]) return there[0].id;
  if (!(await allowedAmong(sql, actor.id, [peerId])).length)
    throw new ChatError("Esa persona no puede usar el chat.");
  const now = Date.now();
  return sql.transaction(async (tx) => {
    const rows = await tx<{ id: string }>`
      insert into chat_conversation (id, kind, direct_key, last_at, created_at)
      values (${randomUUID()}, 'direct', ${key}, ${now}, ${now})
      on conflict (direct_key) do update set direct_key = excluded.direct_key
      returning id
    `;
    const id = rows[0]!.id;
    await tx`
      insert into chat_member (conversation_id, user_id, joined_at)
      select ${id}, u.id, ${now}::bigint from "user" u where u.id in (${actor.id}, ${peerId})
      on conflict do nothing
    `;
    return id;
  });
}

const nameOf = (text: string) => {
  const name = text.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  if (!name) throw new ChatError("Escribe un nombre.");
  return name;
};

/** Say in the conversation what happened to it. */
export const note = (sql: Sql, id: string, actor: Actor, body: string) =>
  append(sql, id, actor, { id: randomUUID(), kind: "system", body });

/** The same, of something and not of somebody: a rule of a project. */
export const noteFrom = (sql: Sql, id: string, name: string, body: string) =>
  append(sql, id, { id: null, name }, { id: randomUUID(), kind: "system", body });

const noteGroup = (
  sql: Sql,
  actor: Actor,
  group: { id: string; name: string },
  people: readonly { id: string }[],
) =>
  notice(sql, {
    kind: "group",
    actorId: actor.id,
    actor: actor.name,
    title: group.name,
    people: people.map((person) => person.id),
    target: { view: { kind: "chat", conversation: group.id } },
    conversationId: group.id,
  });

export async function createGroup(
  sql: Sql,
  actor: Actor,
  input: { name: string; people: readonly string[] },
): Promise<{ id: string; message: ChatMessage }> {
  const name = nameOf(input.name);
  if (await isGuest(sql, actor.id))
    throw new ChatError("Las personas de otras instancias no crean grupos aquí.");
  const people = await allowedAmong(
    sql,
    actor.id,
    input.people.filter((id) => id !== actor.id),
  );
  if (!people.length) throw new ChatError("Elige al menos a una persona.");
  if (people.length >= MAX_MEMBERS) throw new ChatError(`Como mucho ${MAX_MEMBERS} personas.`);
  const id = randomUUID();
  const now = Date.now();
  const message = await sql.transaction(async (tx) => {
    await tx`
      insert into chat_conversation (id, kind, name, last_at, created_at)
      values (${id}, 'group', ${name}, ${now}, ${now})
    `;
    await tx`
      insert into chat_member (conversation_id, user_id, role, joined_at)
      select ${id}, u.id, case when u.id = ${actor.id} then 'admin' else 'member' end, ${now}::bigint
      from "user" u
      where u.id = any(string_to_array(${[actor.id, ...people.map((p) => p.id)].join("\n")}, E'\\n'))
    `;
    return note(tx, id, actor, `${actor.name} creó el grupo.`);
  });
  await noteGroup(sql, actor, { id, name }, people);
  return { id, message };
}

export async function renameGroup(
  sql: Sql,
  actor: Actor,
  id: string,
  text: string,
): Promise<ChatMessage> {
  const name = nameOf(text);
  await groupFor(sql, actor.id, id);
  return sql.transaction(async (tx) => {
    await tx`update chat_conversation set name = ${name} where id = ${id}`;
    return note(tx, id, actor, `${actor.name} llamó al grupo «${name}».`);
  });
}

export type Member = {
  id: string;
  name: string;
  loginName: string;
  admin: boolean;
  /** Has Grafito open; chat.functions.ts puts it in. */
  online?: boolean;
};

/** The people of a conversation, by name; of a big channel, only the first ones. */
export async function membersOf(
  sql: Sql,
  userId: string,
  id: string,
  /** Only those whose name has this. The total is still of everybody. */
  query = "",
): Promise<{ members: Member[]; total: number }> {
  const found = await conversationFor(sql, userId, id);
  const like = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`;
  const rows = found.orgId
    ? await sql<{ id: string; name: string; login: string | null; role: string; total: number }>`
        with recursive tree(id) as (
          select id from app_org where id = ${found.orgId}
          union
          select o.id from app_org o join tree t on o.parent_id = t.id
        ),
        everyone(id) as (select distinct m.user_id from app_org_member m join tree t on t.id = m.org_id)
        select u.id, u.name, coalesce(r.login_name, a.login_name) as login, 'member' as role,
          (select count(*)::int from everyone) as total
        from everyone e join "user" u on u.id = e.id
        left join app_user_role r on r.user_id = u.id
        left join app_admin a on a.user_id = u.id
        where concat_ws(' ', u.name, r.login_name, a.login_name) ilike ${like}
        order by u.name, u.id limit ${MAX_MEMBERS}
      `
    : await sql<{ id: string; name: string; login: string | null; role: string; total: number }>`
        select u.id, u.name, coalesce(r.login_name, a.login_name) as login, m.role,
          (select count(*)::int from chat_member where conversation_id = ${id}) as total
        from chat_member m join "user" u on u.id = m.user_id
        left join app_user_role r on r.user_id = u.id
        left join app_admin a on a.user_id = u.id
        where m.conversation_id = ${id}
          and concat_ws(' ', u.name, r.login_name, a.login_name) ilike ${like}
        order by u.name, u.id limit ${MAX_MEMBERS}
      `;
  return {
    members: rows.map((row) => ({
      id: row.id,
      name: row.name.trim() || row.login || "",
      loginName: row.login ?? "",
      admin: row.role === "admin",
    })),
    total: Number(rows[0]?.total ?? 0),
  };
}

export async function addMembers(
  sql: Sql,
  actor: Actor,
  id: string,
  ids: readonly string[],
): Promise<ChatMessage | null> {
  const { name } = await groupFor(sql, actor.id, id);
  const people = await allowedAmong(sql, actor.id, ids);
  if (!people.length) throw new ChatError("Elige al menos a una persona.");
  let joined: { id: string; name: string }[] = [];
  const message = await sql.transaction(async (tx) => {
    // Held until the end: two people adding at once do not go past the limit together.
    const rows = await tx<{ last_seq: number }>`
      select last_seq from chat_conversation where id = ${id} for update
    `;
    const now = Date.now();
    const added = await tx<{ user_id: string }>`
      insert into chat_member (conversation_id, user_id, read_seq, joined_at)
      select ${id}, u.id, ${Number(rows[0]?.last_seq ?? 0)}::bigint, ${now}::bigint from "user" u
      where u.id = any(string_to_array(${people.map((p) => p.id).join("\n")}, E'\\n'))
      on conflict do nothing returning user_id
    `;
    if (!added.length) return null;
    const count = await tx<{ n: number }>`
      select count(*)::int as n from chat_member where conversation_id = ${id}
    `;
    if (Number(count[0]?.n) > MAX_MEMBERS)
      throw new ChatError(`Como mucho ${MAX_MEMBERS} personas.`);
    const fresh = new Set(added.map((row) => row.user_id));
    joined = people.filter((person) => fresh.has(person.id));
    const names = joined.map((person) => person.name);
    const said =
      names.length > 5
        ? `${names.slice(0, 5).join(", ")} (+${names.length - 5})`
        : names.join(", ");
    return note(tx, id, actor, `${actor.name} añadió a ${said}.`);
  });
  await noteGroup(sql, actor, { id, name }, joined);
  return message;
}

/** A group always has somebody who runs it while there is anybody left; empty, it goes. */
async function settleGroup(sql: Sql, id: string): Promise<boolean> {
  await sql`
    update chat_member set role = 'admin'
    where conversation_id = ${id} and user_id = (
      select user_id from chat_member where conversation_id = ${id} order by joined_at, user_id limit 1
    ) and not exists (select 1 from chat_member where conversation_id = ${id} and role = 'admin')
  `;
  const gone = await sql`
    delete from chat_conversation c where c.id = ${id} and c.kind <> 'space'
      and not exists (select 1 from chat_member m where m.conversation_id = c.id)
    returning id
  `;
  return gone.length > 0;
}

/** Take somebody out, or leave. Null when nobody is left and the group is gone. */
export async function removeMember(
  sql: Sql,
  actor: Actor,
  id: string,
  userId: string,
): Promise<ChatMessage | null> {
  const leaving = userId === actor.id;
  const found = leaving
    ? await conversationFor(sql, actor.id, id)
    : await groupFor(sql, actor.id, id);
  if (found.kind !== "group") throw new ChatError("Eso solo se puede hacer en un grupo.");
  return sql.transaction(async (tx) => {
    await tx`select id from chat_conversation where id = ${id} for update`;
    const rows = await tx<{ name: string }>`
      delete from chat_member m using "user" u
      where m.conversation_id = ${id} and m.user_id = ${userId} and u.id = m.user_id
      returning u.name
    `;
    if (!rows[0]) throw new ChatError("Esa persona ya no está en el grupo.");
    if (await settleGroup(tx, id)) return null;
    const message = await note(
      tx,
      id,
      actor,
      leaving ? `${actor.name} salió del grupo.` : `${actor.name} quitó a ${rows[0].name}.`,
    );
    // Writing it down put whoever leaves back in.
    if (leaving)
      await tx`delete from chat_member where conversation_id = ${id} and user_id = ${userId}`;
    return message;
  });
}

export async function setAdmin(
  sql: Sql,
  actor: Actor,
  id: string,
  userId: string,
  admin: boolean,
): Promise<void> {
  await groupFor(sql, actor.id, id);
  await sql.transaction(async (tx) => {
    await tx`select id from chat_conversation where id = ${id} for update`;
    await tx`
      update chat_member set role = ${admin ? "admin" : "member"}
      where conversation_id = ${id} and user_id = ${userId}
    `;
    const left = await tx`
      select 1 from chat_member where conversation_id = ${id} and role = 'admin' limit 1
    `;
    if (!left.length) throw new ChatError("El grupo necesita a alguien que lo administre.");
  });
}

export async function setMuted(
  sql: Sql,
  userId: string,
  id: string,
  muted: boolean,
): Promise<Mark> {
  const { last, read } = await conversationFor(sql, userId, id);
  await sql`
    update chat_member set muted = ${muted} where conversation_id = ${id} and user_id = ${userId}
  `;
  return { last, read, muted };
}

/**
 * Before an account is deleted: whoever they wrote to still sees with whom, and the groups they
 * ran get somebody else. Their messages stay with their name, as in a conversation on paper.
 */
export async function forgetPerson(sql: Sql, userId: string): Promise<void> {
  await sql`delete from chat_posting where user_id = ${userId}`;
  await sql.transaction(async (tx) => {
    const rows = await tx<{ id: string; kind: string }>`
      select c.id, c.kind from chat_member m join chat_conversation c on c.id = m.conversation_id
      where m.user_id = ${userId}
    `;
    await tx`
      update chat_conversation c set name = u.name from chat_member m, "user" u
      where m.conversation_id = c.id and m.user_id = ${userId} and u.id = ${userId}
        and c.kind = 'direct'
    `;
    await tx`delete from chat_member where user_id = ${userId}`;
    for (const { id, kind } of rows) if (kind !== "space") await settleGroup(tx, id);
  });
}

// ── How long it is kept ──────────────────────────────────────────────────────

const DAYS = "chat_retention_days";
const MOST = "chat_max_messages";
const BATCH = 5000;

/** How long messages are kept, and how many in each conversation; 0: without a limit. */
export type Keep = { days: number; messages: number };

export async function readKeep(sql: Sql): Promise<Keep> {
  const rows = await sql<{ key: string; value: string }>`
    select key, value from app_setting where key in (${DAYS}, ${MOST})
  `;
  const of = (key: string) => {
    const value = Number(rows.find((row) => row.key === key)?.value);
    return Number.isInteger(value) && value > 0 ? value : 0;
  };
  return { days: of(DAYS), messages: of(MOST) };
}

export async function writeKeep(sql: Sql, keep: Keep): Promise<void> {
  await sql`
    insert into app_setting (key, value)
    values (${DAYS}, ${String(keep.days)}), (${MOST}, ${String(keep.messages)})
    on conflict (key) do update set value = excluded.value
  `;
}

/** Delete for good the messages past their time or past how many are kept, some at a time. */
export async function sweepMessages(sql: Sql, now = Date.now()): Promise<number> {
  const { days, messages } = await readKeep(sql);
  let total = 0;
  if (days)
    total += await sweep(
      sql,
      `select conversation_id, seq from chat_message where created_at < $1
       order by created_at limit ${BATCH}`,
      now - days * 86_400_000,
    );
  // They are numbered without gaps, so how many there are is known without counting them.
  if (messages)
    total += await sweep(
      sql,
      `select m.conversation_id, m.seq from chat_conversation c
         join chat_message m on m.conversation_id = c.id and m.seq <= c.last_seq - $1
       where c.last_seq - c.first_seq >= $1
       order by m.conversation_id, m.seq limit ${BATCH}`,
      messages,
    );
  return total;
}

async function sweep(sql: Sql, old: string, value: number): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await sql.query<{ n: number }>(
      `with old as (${old}),
      gone as (
        delete from chat_message m using old
        where m.conversation_id = old.conversation_id and m.seq = old.seq
        returning m.conversation_id, m.seq
      ),
      moved as (
        update chat_conversation c set first_seq = greatest(c.first_seq, g.seq + 1)
        from (select conversation_id, max(seq) as seq from gone group by conversation_id) g
        where c.id = g.conversation_id
      )
      select count(*)::int as n from gone`,
      [value],
    );
    const n = Number(rows[0]?.n ?? 0);
    total += n;
    if (n < BATCH) return total;
  }
}
