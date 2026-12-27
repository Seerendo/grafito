import { isUnsigned, type SealedKey, type KeyState, type NewKey } from "../domain/chat-crypto.ts";
import type { Sql } from "@/lib/db";
import { ChatError, conversationFor, note, type Actor } from "./chat.ts";

/**
 * The keys of the encrypted conversations, as the browsers leave them: closed for each person. The
 * server only looks after who may have which, and that what is written goes with the last one.
 */

/** Keys told at once; the rest are asked for afterwards. */
const MANY = 1000;

export type Identity = { publicKey: string; backup: string };

export async function identityOf(sql: Sql, userId: string): Promise<Identity | null> {
  const rows = await sql<{ public_key: string; backup: string }>`
    select public_key, backup from chat_identity where user_id = ${userId}
  `;
  return rows[0] ? { publicKey: rows[0].public_key, backup: rows[0].backup } : null;
}

/** What a person needs to read: their own key and those of their conversations, all closed. */
export async function vaultOf(
  sql: Sql,
  userId: string,
): Promise<{ identity: Identity | null; keys: SealedKey[] }> {
  const [identity, keys] = await Promise.all([
    identityOf(sql, userId),
    sql<{ conversation_id: string; epoch: number; wrapped: string }>`
      select conversation_id, epoch, wrapped from chat_key where user_id = ${userId}
    `,
  ]);
  return {
    identity,
    keys: keys.map((row) => ({
      conversationId: row.conversation_id,
      epoch: Number(row.epoch),
      wrapped: row.wrapped,
    })),
  };
}

/** The first one. False when there is one already, made by another browser. */
export async function createIdentity(sql: Sql, userId: string, it: Identity): Promise<boolean> {
  const rows = await sql`
    insert into chat_identity (user_id, public_key, backup, created_at)
    values (${userId}, ${it.publicKey}, ${it.backup}, ${Date.now()})
    on conflict do nothing returning user_id
  `;
  return rows.length > 0;
}

/** Another recovery code for the same key. */
export async function saveBackup(sql: Sql, userId: string, it: Identity): Promise<void> {
  const rows = await sql`
    update chat_identity set backup = ${it.backup}
    where user_id = ${userId} and public_key = ${it.publicKey} returning user_id
  `;
  if (!rows.length) throw new ChatError("Tu clave cambió en otro navegador.");
}

/**
 * Start again without the old key: what was encrypted with it is not given to the new one, and
 * the others are told in each conversation. Whoever got into the account sees no old message.
 */
export async function resetIdentity(
  sql: Sql,
  actor: Actor,
  it: Identity,
): Promise<Awaited<ReturnType<typeof note>>[]> {
  return sql.transaction(async (tx) => {
    await tx`
      insert into chat_identity (user_id, public_key, backup, created_at)
      values (${actor.id}, ${it.publicKey}, ${it.backup}, ${Date.now()})
      on conflict (user_id) do update set public_key = excluded.public_key,
        backup = excluded.backup, created_at = excluded.created_at
    `;
    await tx`delete from chat_key where user_id = ${actor.id}`;
    const rows = await tx<{ id: string }>`
      with mine as (
        update chat_conversation c set stale = true from chat_member m
        where m.conversation_id = c.id and m.user_id = ${actor.id} and c.epoch > 0
        returning c.id, c.epoch
      )
      update chat_member m set from_epoch = mine.epoch + 1 from mine
      where m.conversation_id = mine.id and m.user_id = ${actor.id} returning mine.id
    `;
    const said = [];
    for (const { id } of rows)
      said.push(await note(tx, id, actor, `${actor.name} cambió su clave de cifrado.`));
    return said;
  });
}

/** How a conversation is encrypted, for somebody in it, and what its other people lack. */
export async function keysOf(sql: Sql, userId: string, id: string): Promise<KeyState> {
  const { kind } = await conversationFor(sql, userId, id);
  if (kind === "space")
    return { epoch: 0, stale: false, keys: [], people: [], waiting: [], missing: [] };
  const [state, keys, people, missing] = await Promise.all([
    sql<{ epoch: number; stale: unknown }>`
      select epoch, stale from chat_conversation where id = ${id}
    `,
    sql<{ epoch: number; wrapped: string }>`
      select epoch, wrapped from chat_key where conversation_id = ${id} and user_id = ${userId}
    `,
    sql<{ user_id: string; name: string; public_key: string | null }>`
      select m.user_id, u.name, i.public_key from chat_member m join "user" u on u.id = m.user_id
      left join chat_identity i on i.user_id = m.user_id
      where m.conversation_id = ${id} order by u.name
    `,
    sql<{ user_id: string; public_key: string; epoch: number }>`
      select m.user_id, i.public_key, e.epoch::int as epoch from chat_conversation c
      join chat_member m on m.conversation_id = c.id
      join chat_identity i on i.user_id = m.user_id
      cross join lateral generate_series(m.from_epoch, c.epoch) e(epoch)
      where c.id = ${id} and not exists (
        select 1 from chat_key k
        where k.conversation_id = c.id and k.epoch = e.epoch and k.user_id = m.user_id
      )
      order by e.epoch desc limit ${MANY}
    `,
  ]);
  const { epoch = 0, stale } = state[0] ?? {};
  return {
    epoch: Number(epoch),
    stale: stale === true || stale === "t",
    keys: keys.map((row) => ({
      conversationId: id,
      epoch: Number(row.epoch),
      wrapped: row.wrapped,
    })),
    people: people.flatMap((row) =>
      row.public_key ? [{ userId: row.user_id, name: row.name, publicKey: row.public_key }] : [],
    ),
    waiting: people.filter((row) => !row.public_key).map((row) => row.name),
    missing: missing.map((row) => ({
      userId: row.user_id,
      publicKey: row.public_key,
      epoch: Number(row.epoch),
    })),
  };
}

/**
 * Keep keys closed for others: a new one (`fresh`, the next number), or those somebody lacks. A
 * key closed for whoever is not in the conversation, or with a public key that is no longer
 * theirs, is left out. Returns whom it reached.
 */
export async function putKeys(
  sql: Sql,
  userId: string,
  id: string,
  { fresh, keys }: { fresh: number | null; keys: readonly NewKey[] },
): Promise<string[]> {
  const { kind } = await conversationFor(sql, userId, id);
  if (kind === "space") throw new ChatError("Los canales no van cifrados de punto a punto.");
  return sql.transaction(async (tx) => {
    const now = await tx<{ epoch: number; stale: boolean }>`
      select epoch, stale from chat_conversation where id = ${id} for update
    `;
    const epoch = Number(now[0]?.epoch ?? 0);
    if (fresh !== null) {
      if (fresh !== epoch + 1) return [];
      if (epoch > 0 && !now[0]!.stale) {
        // Theirs does not say who gave it: with it there is no number to compare.
        const [mine] = await tx<{ wrapped: string }>`
          select wrapped from chat_key
          where conversation_id = ${id} and epoch = ${epoch} and user_id = ${userId}
        `;
        if (!mine || !isUnsigned(mine.wrapped)) return [];
      }
      if (!keys.some((key) => key.userId === userId && key.epoch === fresh)) return [];
      await tx`update chat_conversation set epoch = ${fresh}, stale = false where id = ${id}`;
    }
    const rows = await tx<{ user_id: string }>`
      insert into chat_key (conversation_id, epoch, user_id, wrapped)
      select ${id}, k.epoch, k."userId", k.wrapped
      from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb)
        as k("userId" text, "publicKey" text, epoch int, wrapped text)
      join chat_member m on m.conversation_id = ${id} and m.user_id = k."userId"
      join chat_identity i on i.user_id = k."userId" and i.public_key = k."publicKey"
      where k.epoch >= m.from_epoch and k.epoch <= ${fresh ?? epoch}
        and (k.epoch = ${fresh ?? -1} or exists (
          select 1 from chat_key mine
          where mine.conversation_id = ${id} and mine.epoch = k.epoch and mine.user_id = ${userId}
        ))
      on conflict do nothing returning user_id
    `;
    return [...new Set(rows.map((row) => row.user_id))];
  });
}

/** Of those who share a conversation with somebody, whoever could give them its key. */
export async function keyHolders(
  sql: Sql,
  userId: string,
): Promise<{ conversationId: string; people: string[] }[]> {
  const rows = await sql<{ id: string; people: string }>`
    select c.id, string_agg(o.user_id, E'\n') as people
    from chat_member m join chat_conversation c on c.id = m.conversation_id
    join chat_member o on o.conversation_id = c.id and o.user_id <> m.user_id
    join chat_identity i on i.user_id = o.user_id
    where m.user_id = ${userId} and c.kind <> 'space'
    group by c.id, c.last_at order by c.last_at desc limit 200
  `;
  return rows.map((row) => ({ conversationId: row.id, people: row.people.split("\n") }));
}

export type SealedMessage = {
  conversationId: string;
  seq: number;
  id: string;
  authorId: string | null;
  author: string;
  at: number;
  text: string;
  epoch: number;
};

/** The encrypted messages of a person, the latest first, for their browser to look for words. */
export async function sealedMessages(
  sql: Sql,
  userId: string,
  before: number | null,
  limit: number,
): Promise<SealedMessage[]> {
  const rows = await sql<{
    conversation_id: string;
    seq: number;
    id: string;
    author_id: string | null;
    author_name: string;
    created_at: number;
    body: string;
    epoch: number;
  }>`
    select l.conversation_id, l.seq, l.id, l.author_id, l.author_name, l.created_at, l.body, l.epoch
    from chat_member m cross join lateral (
      select * from chat_message x where x.conversation_id = m.conversation_id
        and x.epoch is not null and (${before}::bigint is null or x.created_at < ${before})
      order by x.seq desc limit ${limit}
    ) l
    where m.user_id = ${userId} order by l.created_at desc, l.id limit ${limit}
  `;
  return rows.map((row) => ({
    conversationId: row.conversation_id,
    seq: Number(row.seq),
    id: row.id,
    authorId: row.author_id,
    author: row.author_name,
    at: Number(row.created_at),
    text: row.body,
    epoch: Number(row.epoch),
  }));
}
