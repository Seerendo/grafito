import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  cardSchema,
  LETTERS,
  type PeopleNews,
  type PeopleTold,
  PEERS,
} from "../../domain/federation/people.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { openStatement } from "./signing.ts";

/**
 * The Hub between two instances whose people visit each other: it hands over the card of each one
 * and what they tell each other, all of it signed by them. It introduces; whether anybody comes
 * in is for the administrators of both (peers.ts).
 */

/** What waits for an instance that does not come, and how long. */
const MOST_WAITING = 1000;
const POST_DAYS = 30;

/** The key each instance is known by here: that of a node, or of this Hub. */
async function keyOf(sql: Sql, instanceId: string): Promise<string | undefined> {
  const [row] = await sql<{ public_key: string }>`
    select public_key from federation_key where instance_id = ${instanceId} and state = 'active'
  `;
  return row?.public_key;
}

/** Only a card of that instance, with the key it speaks with. */
async function keepCard(sql: Sql, instanceId: string, told: PeopleTold["card"]): Promise<void> {
  const key = told && (await keyOf(sql, instanceId));
  const good =
    key &&
    (await openStatement(told.card, "card", key).then(
      (text) => {
        const card = cardSchema.safeParse(JSON.parse(text)).data;
        return card?.instanceId === instanceId && card.publicKey === key;
      },
      () => false,
    ));
  if (!good) {
    await sql`delete from federation_card where instance_id = ${instanceId}`;
    return;
  }
  await sql`
    insert into federation_card (instance_id, card, keys)
    values (${instanceId}, ${told.card}, ${JSON.stringify(told.keys)}::jsonb)
    on conflict (instance_id) do update
      set card = excluded.card, keys = excluded.keys, updated_at = now()
      where (federation_card.card, federation_card.keys) is distinct from (excluded.card, excluded.keys)
  `;
}

/** The others of an instance that are there now, with their cards. Both have to show one. */
async function peersOf(sql: Sql, instanceId: string) {
  return sql<{ id: string; card: string; keys: string[] }>`
    select c.instance_id as id, c.card, c.keys from federation_introduction i
    join federation_card c on c.instance_id = case when i.a = ${instanceId}::uuid then i.b else i.a end
    where ${instanceId}::uuid in (i.a, i.b)
      and exists (select 1 from federation_card mine where mine.instance_id = ${instanceId}::uuid)
      and (exists (select 1 from federation_node n where n.id = c.instance_id and n.trust = 'active')
        or exists (select 1 from federation_self s where s.instance_id = c.instance_id))
    order by c.instance_id limit ${PEERS}
  `;
}

/** An answer has a limit, and the policies go in it too: without the keys, the cards still count. */
const MOST_LENGTH = 100_000;
function fitting<T extends { card: string; keys: string[] }>(peers: T[]): T[] {
  if (JSON.stringify(peers).length <= MOST_LENGTH) return peers;
  let left = MOST_LENGTH;
  return peers
    .map((peer) => ({ ...peer, keys: [] }))
    .filter((peer) => (left -= JSON.stringify(peer).length + 1) >= 0);
}

/** What an instance tells in its heartbeat, and what there is for it. */
export async function exchangePeople(
  sql: Sql,
  instanceId: string,
  told: PeopleTold,
): Promise<PeopleNews> {
  await keepCard(sql, instanceId, told.card);
  for (const letter of told.letters)
    // Withdrawing the card is also told, so it does not need one: that they were introduced does.
    await sql`
      insert into federation_post (id, from_id, to_id, token)
      select ${letter.id}, ${instanceId}, ${letter.to}, ${letter.token}
      where exists (select 1 from federation_introduction
          where a = least(${instanceId}::uuid, ${letter.to}::uuid)
            and b = greatest(${instanceId}::uuid, ${letter.to}::uuid))
        and (select count(*) from federation_post where to_id = ${letter.to}) < ${MOST_WAITING}
      on conflict (from_id, id) do update set token = excluded.token
    `;
  const peers = fitting(await peersOf(sql, instanceId));
  const digest = peers.length
    ? createHash("sha256").update(JSON.stringify(peers)).digest("hex")
    : "";
  // Handed over once: what gets lost is sent again by whoever wrote it, until it is answered.
  const letters = await sql<{ from: string; token: string }>`
    delete from federation_post where (from_id, id) in (
      select from_id, id from federation_post where to_id = ${instanceId}
      order by created_at limit ${LETTERS}
    ) returning from_id as "from", token
  `;
  return { digest, peers: told.known === digest ? null : peers, letters };
}

export const forgetPeople = (sql: Sql, instanceId: string) =>
  sql`delete from federation_card where instance_id = ${instanceId}`;

export async function sweepPost(sql: Sql): Promise<void> {
  await sql`
    delete from federation_post where created_at < now() - ${`${POST_DAYS} days`}::interval
  `;
}

// What the administrators of the Hub decide -----------------------------------------------------

const pair = (one: string, other: string): [string, string] =>
  one < other ? [one, other] : [other, one];

export async function introduce(
  sql: Sql,
  actor: Actor,
  one: string,
  other: string,
): Promise<Outcome> {
  const [a, b] = pair(one, other);
  if (a === b) return { ok: false, error: "Elige dos instancias distintas." };
  const cards = await sql`
    select 1 from federation_card where instance_id in (${a}, ${b})
  `;
  if (cards.length < 2)
    return {
      ok: false,
      error: "Las dos tienen que haber activado las personas de otras instancias.",
    };
  const full = await sql<{ n: number }>`
    select greatest(count(*) filter (where ${a}::uuid in (a, b)),
      count(*) filter (where ${b}::uuid in (a, b)))::int as n from federation_introduction
  `;
  if (Number(full[0]?.n) >= PEERS)
    return { ok: false, error: `Como mucho ${PEERS} presentaciones por instancia.` };
  await sql`
    insert into federation_introduction (a, b, created_by) values (${a}, ${b}, ${actor.name})
    on conflict do nothing
  `;
  await recordFederationEvent(sql, {
    sourceId: a,
    targetId: b,
    actor: actor.name,
    operation: "people.introduce",
    outcome: "ok",
  });
  return { ok: true };
}

export async function separate(
  sql: Sql,
  actor: Actor,
  one: string,
  other: string,
): Promise<Outcome> {
  const [a, b] = pair(one, other);
  const rows = await sql`
    delete from federation_introduction where a = ${a} and b = ${b} returning a
  `;
  if (!rows.length) return { ok: false, error: "Esa presentación ya no está." };
  await recordFederationEvent(sql, {
    sourceId: a,
    targetId: b,
    actor: actor.name,
    operation: "people.separate",
    outcome: "ok",
  });
  return { ok: true };
}

export type Introductions = {
  /** Those that take part, this Hub among them. */
  instances: { id: string; name: string }[];
  pairs: { a: string; b: string; aName: string; bName: string }[];
};

export async function listIntroductions(sql: Sql): Promise<Introductions> {
  const named = sql<{ id: string; name: string }>`
    select id, name from federation_node union all select instance_id, name from federation_self
  `;
  const names = new Map((await named).map((row) => [row.id, row.name || row.id.slice(0, 8)]));
  const cards = await sql<{ id: string }>`
    select c.instance_id as id from federation_card c
    where exists (select 1 from federation_node n where n.id = c.instance_id and n.trust = 'active')
      or exists (select 1 from federation_self s where s.instance_id = c.instance_id)
  `;
  const pairs = await sql<{ a: string; b: string }>`select a, b from federation_introduction`;
  const nameOf = (id: string) => names.get(id) ?? id.slice(0, 8);
  const byName = (one: string, other: string) => one.localeCompare(other, "es");
  return {
    instances: cards
      .map(({ id }) => ({ id, name: nameOf(id) }))
      .sort((one, other) => byName(one.name, other.name)),
    pairs: pairs
      .map(({ a, b }) => ({ a, b, aName: nameOf(a), bName: nameOf(b) }))
      .sort((one, other) => byName(one.aName + one.bName, other.aName + other.bName)),
  };
}
