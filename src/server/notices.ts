import { randomUUID } from "node:crypto";
import type { Notice, NoticeKind, NoticeTarget } from "@/domain/notices";
import type { Sql } from "@/lib/db";
import { tell } from "./live-hub.ts";
import { listeners, silentKinds } from "./switches.ts";

/**
 * The notices of the bell (domain/notices.ts). They are kept for whoever is not there and told at
 * once, through the live connection, to whoever has Grafito open. Those of a module that is off are
 * neither made nor shown nor counted; the ones there were are kept, and come back with it.
 */

/** The kinds a query leaves out, as a pattern: `^(chat|work-.*)$`. */
async function silent(sql: Sql, userId: string): Promise<string> {
  const kinds = await silentKinds(sql, userId);
  return kinds.length ? `^(${kinds.map((kind) => kind.replace("*", ".*")).join("|")})$` : "^$";
}

const SHOWN = 50;
const KEEP_MS = 90 * 86_400_000;

type Input = {
  kind: NoticeKind;
  actorId: string;
  actor: string;
  title: string;
  people: readonly string[];
  target: NoticeTarget;
  conversationId?: string;
  when?: number;
  /** Said again within ten minutes and not read yet, it is not said twice. */
  once?: boolean;
};

const AGAIN_MS = 10 * 60_000;

/** Tell some people of something. It never fails: what caused it is done already. */
export async function notice(sql: Sql, input: Input): Promise<void> {
  const told = [...new Set(input.people)].filter((id) => id && id !== input.actorId);
  if (!told.length) return;
  const id = randomUUID();
  const now = Date.now();
  const title = input.title.slice(0, 200);
  const conversationId = input.conversationId ?? null;
  try {
    const people = await listeners(sql, input.kind, told);
    if (!people.length) return;
    const rows = await sql<{ user_id: string }>`
      insert into notice (user_id, id, kind, actor_name, title, target, conversation_id, created_at)
      select u.id, ${id}, ${input.kind}, ${input.actor}, ${title},
        ${JSON.stringify(input.when ? { ...input.target, when: input.when } : input.target)}::jsonb, ${conversationId}, ${now}::bigint
      from "user" u where u.id = any(string_to_array(${people.join("\n")}, E'\\n'))
        and not (${input.once ?? false}::boolean and exists (select 1 from notice n
          where n.user_id = u.id and n.read_at is null and n.kind = ${input.kind}
            and n.actor_name = ${input.actor} and n.title = ${title}
            and n.created_at > ${now - AGAIN_MS}::bigint))
      returning user_id
    `;
    tell(
      { people: rows.map((row) => row.user_id) },
      {
        type: "notice",
        notice: {
          id,
          kind: input.kind,
          actor: input.actor,
          title,
          ...(input.when ? { when: input.when } : {}),
          conversationId,
          at: now,
          read: false,
        },
      },
    );
  } catch (error) {
    console.error("[notices]", error);
  }
}

export async function unreadNotices(sql: Sql, userId: string): Promise<number> {
  const rows = await sql<{ n: number }>`
    select count(*)::int as n from notice
    where user_id = ${userId} and read_at is null and kind !~ ${await silent(sql, userId)}
  `;
  return Number(rows[0]?.n ?? 0);
}

/** As it is kept: some drivers give it as its text. */
type Kept = (NoticeTarget & { when?: number }) | string | null;
const keptOf = (kept: Kept) =>
  typeof kept === "string" ? (JSON.parse(kept) as NoticeTarget & { when?: number }) : kept;
const whenOf = (kept: Kept) => {
  const when = keptOf(kept)?.when;
  return when ? { when } : {};
};

export async function listNotices(sql: Sql, userId: string): Promise<Notice[]> {
  const rows = await sql<{
    id: string;
    kind: NoticeKind;
    actor_name: string;
    title: string;
    conversation_id: string | null;
    created_at: number;
    read_at: number | null;
    target: Kept;
  }>`
    select id, kind, actor_name, title, conversation_id, created_at, read_at, target from notice
    where user_id = ${userId} and kind !~ ${await silent(sql, userId)}
    order by created_at desc, id limit ${SHOWN}
  `;
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    actor: row.actor_name,
    title: row.title,
    ...whenOf(row.target),
    conversationId: row.conversation_id,
    at: Number(row.created_at),
    read: row.read_at !== null,
  }));
}

/** Read all of them, one, or those of a conversation; the person's other windows are told. */
export async function readNotices(
  sql: Sql,
  userId: string,
  only: { id?: string; conversationId?: string } = {},
): Promise<void> {
  const rows = await sql`
    update notice set read_at = ${Date.now()}::bigint
    where user_id = ${userId} and read_at is null and kind !~ ${await silent(sql, userId)}
      and (${only.id ?? null}::text is null or id = ${only.id ?? null})
      and (${only.conversationId ?? null}::text is null
        or conversation_id = ${only.conversationId ?? null})
    returning id
  `;
  if (rows.length)
    tell({ people: [userId] }, { type: "notices", unread: await unreadNotices(sql, userId) });
}

export async function clearNotices(sql: Sql, userId: string): Promise<void> {
  // Only those they saw.
  await sql`delete from notice where user_id = ${userId} and kind !~ ${await silent(sql, userId)}`;
  tell({ people: [userId] }, { type: "notices", unread: 0 });
}

export async function targetOf(sql: Sql, userId: string, id: string): Promise<NoticeTarget | null> {
  const rows = await sql<{ target: Kept }>`
    select target from notice where user_id = ${userId} and id = ${id}
  `;
  return keptOf(rows[0]?.target ?? null);
}

export async function sweepNotices(sql: Sql, now = Date.now()): Promise<void> {
  await sql`delete from notice where created_at < ${now - KEEP_MS}`;
}
