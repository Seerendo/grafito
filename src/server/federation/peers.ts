import type { Sql } from "@/lib/db";
import type { NoticeTarget } from "../../domain/notices.ts";
import type { ShareKind } from "../../domain/share.ts";
import { GUEST_START, guestRole } from "../../domain/federation/guests.ts";
import { isLightHub } from "../../domain/federation/light.ts";
import { offerSchema, withdrawalSchema } from "../../domain/federation/offers.ts";
import {
  type Card,
  CARD_KEYS,
  cardSchema,
  endedSchema,
  endingSchema,
  instanceAddress,
  LETTERS,
  type PeopleNews,
  type PeopleTold,
  RENEWAL_SECONDS,
  WAITING_DAYS,
} from "../../domain/federation/people.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome, Ready } from "./hub.ts";
import { exchangePeople } from "./introductions.ts";
import { type InstanceKey, keyIdOf } from "./instance-key.ts";
import { readIdentity } from "./identity.ts";
import { sealInvitation, sweepInvitations, tendInvitations } from "./invitations.ts";
import { sealOffer, sweepOffers, tendOffers } from "./offers.ts";
import { dropReference, keepReference, readOffer, sweepReferences } from "./references.ts";
import { sealKeyOf } from "./sealing.ts";
import { followKeys, openStatement, signStatement } from "./signing.ts";

/**
 * The other instances whose people may come here, or where ours may go: what the Hub hands over
 * of each one, what the administrator here decided about it, and what the two tell each other.
 *
 * The Hub introduces and no more. What counts for signing in is the key an administrator of here
 * compared, which is followed when it changes and never replaced by another.
 */

/** What the rest of Grafito does or knows (server/visits.ts). */
export type PeopleEffects = {
  /** A visit ended (server/lease.ts). */
  cut(sql: Sql, userId: string): Promise<void>;
  /** Of each of these, whether it is there and its level lets it out (server/classification.ts). */
  opened(
    sql: Sql,
    items: readonly { ownerId: string; kind: ShareKind; targetId: string }[],
  ): Promise<boolean[]>;
  /** The share that lets that person read a document now, or null (server/share.ts). */
  reads(sql: Sql, userId: string, item: { share: string; doc: string }): Promise<string | null>;
  /** Something for the bell (server/notices.ts). */
  tell(
    sql: Sql,
    notice: {
      kind: "share" | "taken" | "invite" | "joined" | "calendar";
      userId: string;
      actor: string;
      title: string;
      target: NoticeTarget;
    },
  ): Promise<void>;
  /** The conversation of two people of here, made if there was none; null when they may not. */
  talk(sql: Sql, from: string, to: string): Promise<string | null>;
  /** Whether somebody is in a conversation (server/chat.ts). */
  talks(sql: Sql, userId: string, conversationId: string): Promise<boolean>;
  /** Share a calendar with somebody of here, and its name; null when either of them may not. */
  schedule(
    sql: Sql,
    from: string,
    to: string,
    calendar: { id: string; access: "read" | "edit" },
  ): Promise<string | null>;
  /** Whether somebody sees a calendar (server/calendar.ts). */
  schedules(sql: Sql, userId: string, calendarId: string): Promise<boolean>;
  /** Whether they may use the calls of here. */
  calls(sql: Sql, userId: string): Promise<boolean>;
};

/** A letter nobody answered is told again. */
const TELL_AGAIN = "10 minutes";
const LETTER_DAYS = 30;
const AT_ONCE = 500;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const DAY = 86_400;

export type PeerRow = {
  instance_id: string;
  name: string;
  url: string;
  card_key: string;
  card_at: number | string;
  public_key: string | null;
  introduced: boolean;
  renewed_at: Date | string;
  outgoing: boolean;
  incoming: boolean;
  approval: boolean;
  second_factor: boolean;
  agents: boolean;
  ended_at: number | string;
  seal_key: string | null;
  search: boolean;
  news: boolean;
  calendars: boolean;
  projects: boolean;
};

export const peopleOn = async (sql: Sql): Promise<boolean> =>
  (await sql<{ people: boolean }>`select people from federation_self`)[0]?.people === true;

export const readPeer = async (sql: Sql, id: string): Promise<PeerRow | undefined> =>
  (await sql<PeerRow>`select * from federation_peer where instance_id = ${id}`)[0];

/** Introduced, not long ago, and with the key that was compared here. */
export const inTouch = (peer: PeerRow, now = Date.now()): boolean =>
  peer.introduced &&
  peer.public_key === peer.card_key &&
  now - +new Date(peer.renewed_at) < RENEWAL_SECONDS * 1000;

// What is told ----------------------------------------------------------------------------------

async function ownCard(sql: Sql, self: Ready): Promise<PeopleTold["card"]> {
  const url = instanceAddress(process.env.BETTER_AUTH_URL ?? "");
  if (!url || !self.name.trim() || !(await peopleOn(sql))) return null;
  const [projects] = await sql<{ enabled: boolean }>`
    select enabled from app_plugin where id = 'proyectos'
  `;
  const card: Card = {
    instanceId: self.instanceId,
    name: self.name,
    url,
    publicKey: self.key.publicKey,
    sealKey: sealKeyOf(self.key),
    // A light Hub has neither documents, chat, calendars nor projects.
    ...(isLightHub(process.env)
      ? {}
      : {
          search: true as const,
          news: true as const,
          calendars: true as const,
          ...(projects?.enabled ? { projects: true as const } : {}),
        }),
    at: Math.floor(nowSeconds() / DAY) * DAY,
  };
  const rows = await sql<{ certificate: string }>`
    select certificate from federation_key
    where instance_id = ${self.instanceId} and certificate is not null
    order by created_at desc limit ${CARD_KEYS}
  `;
  return {
    card: await signStatement(self.key, "card", JSON.stringify(card)),
    keys: rows.map((row) => row.certificate).reverse(),
  };
}

/**
 * Those of here who may no longer go where they went: they were deleted, or their role lost the
 * permission. Nobody has to remember to say it.
 */
async function noticeEndings(sql: Sql): Promise<void> {
  await sql`
    with ended as (
      update federation_subject s set ended_at = ${nowSeconds()}
      where s.sub in (
        select x.sub from federation_subject x where x.ended_at is null and not (
          exists (select 1 from app_admin a where a.user_id = x.user_id)
          or exists (select 1 from app_user_role r where r.user_id = x.user_id and (
            r.role_id = 'admin' or exists (select 1 from app_role_permission p
              where p.role_id = r.role_id and p.permission_key = 'federation.travel')))
        ) limit ${AT_ONCE}
      ) returning s.sub, s.instance_id, s.ended_at
    )
    insert into federation_letter (id, to_id, kind, sub, at)
    select gen_random_uuid(), instance_id, 'ending', sub, ended_at from ended
  `;
}

type Letter = {
  id: string;
  to_id: string;
  kind: "ending" | "ended" | "offer" | "withdrawal";
  sub: string | null;
  re: string | null;
  offer_id: string | null;
  at: number | string;
};

/** What a letter says, or null when it cannot be said now. */
async function written(sql: Sql, from: string, letter: Letter): Promise<object | null> {
  const at = Number(letter.at);
  if (letter.kind === "ending") return { sub: letter.sub, at };
  if (letter.kind === "ended") return { re: letter.re };
  if (letter.kind === "withdrawal") return { offer: letter.offer_id, at };
  const sealed =
    (await sealOffer(sql, from, letter.offer_id!)) ??
    (await sealInvitation(sql, from, letter.offer_id!));
  return sealed === null ? null : { offer: letter.offer_id, at, sealed };
}

/** What goes to the Hub, or undefined when this instance takes no part and has nothing to say. */
export async function peopleToTell(
  sql: Sql,
  self: Ready,
  effects: PeopleEffects,
): Promise<PeopleTold | undefined> {
  await noticeEndings(sql);
  await tendOffers(sql, effects);
  await tendInvitations(sql);
  const card = await ownCard(sql, self);
  // An offer waits for the key to write to whom it is for.
  const waiting = await sql<Letter>`
    select id, to_id, kind, sub, re, offer_id, at from federation_letter l
    where (sent_at is null or sent_at < now() - ${TELL_AGAIN}::interval)
      and (kind <> 'offer' or exists (select 1 from federation_peer p
        where p.instance_id = l.to_id and p.seal_key is not null and p.public_key = p.card_key))
    order by created_at limit ${LETTERS}
  `;
  const [link] = await sql<{ peers_digest: string }>`select peers_digest from federation_link`;
  if (!card && !waiting.length && !link?.peers_digest) return undefined;
  // Signed now and not when they were written: a key may have changed.
  const letters: PeopleTold["letters"] = [];
  for (const letter of waiting) {
    const { id, to_id: to, kind } = letter;
    const said = await written(sql, self.instanceId, letter);
    if (!said) continue;
    const whole = JSON.stringify({ iss: self.instanceId, aud: to, id, ...said });
    letters.push({ id, to, token: await signStatement(self.key, kind, whole) });
  }
  return { card, letters, known: link?.peers_digest ?? "" };
}

// What is heard ---------------------------------------------------------------------------------

export async function receivePeople(
  sql: Sql,
  self: { instanceId: string; key: InstanceKey },
  told: PeopleTold,
  news: PeopleNews,
  effects: PeopleEffects,
): Promise<void> {
  const sent = told.letters.map((letter) => letter.id).join("\n");
  await sql`
    delete from federation_letter
    where kind = 'ended' and id::text = any(string_to_array(${sent}, E'\\n'))
  `;
  await sql`
    update federation_letter set sent_at = now() where id::text = any(string_to_array(${sent}, E'\\n'))
  `;
  if (news.peers) {
    for (const peer of news.peers)
      if (peer.id !== self.instanceId) await takeCard(sql, peer.id, peer.card, peer.keys);
    const ids = news.peers.map((peer) => peer.id).join("\n");
    await sql`
      update federation_peer set introduced = false
      where introduced and instance_id::text <> all(string_to_array(${ids}, E'\\n'))
    `;
  } else await sql`update federation_peer set renewed_at = now() where introduced`;
  await sql`update federation_link set peers_digest = ${news.digest}`;
  for (const letter of news.letters) await takeLetter(sql, self, letter, effects);
  await endVisits(sql, effects);
}

/** A card the Hub hands over. One that is not signed by its own key says nothing. */
async function takeCard(
  sql: Sql,
  id: string,
  token: string,
  keys: readonly string[],
): Promise<void> {
  const known = await readPeer(sql, id);
  let card: Card;
  try {
    // Read before its signature only to know with which key to check it, and that is its own.
    const claimed = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { publicKey?: unknown };
    card = cardSchema.parse(
      JSON.parse(
        await openStatement(token, "card", cardSchema.shape.publicKey.parse(claimed.publicKey)),
      ),
    );
    if (card.instanceId !== id) return;
  } catch {
    return;
  }
  // An older one, that says a name or an address of before.
  if (known && card.publicKey === known.card_key && card.at < Number(known.card_at)) {
    await sql`
      update federation_peer set introduced = true, renewed_at = now() where instance_id = ${id}
    `;
    return;
  }
  const kept = known?.public_key ?? null;
  const follows =
    kept !== null && kept !== card.publicKey
      ? await followKeys(id, { publicKey: kept }, keys).then(
          (steps) => steps.at(-1)?.publicKey === card.publicKey,
          () => false,
        )
      : false;
  await sql`
    insert into federation_peer (instance_id, name, url, card_key, card_at, seal_key,
      search, news, calendars, projects)
    values (${id}, ${card.name}, ${card.url}, ${card.publicKey}, ${card.at},
      ${card.sealKey ?? null}, ${card.search === true}, ${card.news === true},
      ${card.calendars === true}, ${card.projects === true})
    on conflict (instance_id) do update set name = excluded.name, url = excluded.url,
      card_key = excluded.card_key, card_at = excluded.card_at, seal_key = excluded.seal_key,
      search = excluded.search, news = excluded.news, calendars = excluded.calendars,
      projects = excluded.projects,
      introduced = true, renewed_at = now(),
      public_key = case when ${follows} then excluded.card_key else federation_peer.public_key end
  `;
  if (kept !== null && kept !== card.publicKey && known!.card_key !== card.publicKey)
    await recordFederationEvent(sql, {
      sourceId: id,
      operation: "people.key",
      resource: keyIdOf(card.publicKey),
      outcome: follows ? "ok" : "denied",
      reason: follows ? "rotation" : "does not follow",
    });
}

/** What another instance says, by the key that was compared here: nobody else ends its visits. */
async function takeLetter(
  sql: Sql,
  self: { instanceId: string; key: InstanceKey },
  { from, token }: PeopleNews["letters"][number],
  effects: PeopleEffects,
): Promise<void> {
  const peer = await readPeer(sql, from);
  if (!peer?.public_key) return;
  const read = async (kind: Letter["kind"]): Promise<unknown> => {
    try {
      return JSON.parse(await openStatement(token, kind, peer.public_key!));
    } catch {
      return null;
    }
  };
  const mine = (item: { iss: string; aud: string }) =>
    item.iss === from && item.aud === self.instanceId;
  /** Answers that it is known, and writes it down the first time. */
  const heard = async (operation: string, re: string, id: string, reason = "", resource = "") => {
    const told = await sql`
      insert into federation_letter (id, to_id, kind, re, at)
      select gen_random_uuid(), ${from}, 'ended', ${re}, ${nowSeconds()}
      where not exists (select 1 from federation_letter where re = ${re} and to_id = ${from})
      returning id
    `;
    if (told.length)
      await recordFederationEvent(sql, {
        correlationId: id,
        sourceId: from,
        operation,
        resource,
        outcome: "ok",
        reason,
      });
  };
  const known = endedSchema.safeParse(await read("ended")).data;
  if (known && mine(known)) {
    await sql`delete from federation_letter where id = ${known.re} and to_id = ${from}`;
    return;
  }
  const offer = offerSchema.safeParse(await read("offer")).data;
  if (offer && mine(offer)) {
    const inside = await readOffer(self.key, from, offer);
    // Written with a key of before, or not for here: without an answer it comes again.
    if (!inside) return;
    const reason = await keepReference(sql, peer, offer, inside, effects);
    await heard("offer.receive", offer.id, offer.offer, reason);
    return;
  }
  const withdrawal = withdrawalSchema.safeParse(await read("withdrawal")).data;
  if (withdrawal && mine(withdrawal)) {
    await dropReference(sql, from, withdrawal.offer);
    await heard("offer.gone", withdrawal.id, withdrawal.offer);
    return;
  }
  const ending = endingSchema.safeParse(await read("ending")).data;
  if (!ending || !mine(ending)) return;
  // One of before does not end the visit of somebody who was let out again since.
  if (ending.sub === null)
    await sql`
      update federation_peer set ended_at = greatest(ended_at, ${ending.at}::bigint)
      where instance_id = ${from}
    `;
  await sql`
    update federation_guest set ended_at = greatest(ended_at, ${ending.at}::bigint),
      until = case when token_at <= ${ending.at}::bigint then least(until, now()) else until end
    where instance_id = ${from} and (${ending.sub}::uuid is null or sub = ${ending.sub}::uuid)
  `;
  await sql`
    delete from federation_guest where instance_id = ${from} and state = 'waiting'
      and token_at <= ended_at
  `;
  await heard("people.ended", ending.id, ending.id, "", ending.sub ?? "");
}

// The end of the visits -------------------------------------------------------------------------

/**
 * The visits that are over lose their sessions, chats and calls. Those of an instance that is no
 * longer introduced, or that may no longer send anybody, are over.
 */
export async function endVisits(sql: Sql, effects: PeopleEffects): Promise<void> {
  await sql`
    update federation_guest g set until = now() from federation_peer p
    where p.instance_id = g.instance_id and g.until > now()
      and not (p.introduced and p.incoming and exists (select 1 from federation_self where people))
  `;
  const over = await sql<{ user_id: string }>`
    select g.user_id from federation_guest g
    where g.user_id is not null and (g.state <> 'admitted' or g.until is null or g.until <= now())
      and (exists (select 1 from "session" s where s."userId" = g.user_id)
        or exists (select 1 from app_lease l where l.user_id = g.user_id))
    limit ${AT_ONCE}
  `;
  for (const { user_id } of over) await effects.cut(sql, user_id);
}

/** Without the Hub there are no introductions. Coming back asks for accepting them again. */
export async function dropPeers(sql: Sql): Promise<void> {
  await sql`
    update federation_peer set introduced = false, incoming = false, outgoing = false
  `;
  await sql`update federation_subject set ended_at = ${nowSeconds()} where ended_at is null`;
  await sql`delete from federation_letter`;
  await sql`
    update federation_offer set state = 'ended', changed_at = now() where state = 'sent'
  `;
  await sql`
    update federation_invitation set state = 'ended', changed_at = now() where state = 'sent'
  `;
  await sql`update federation_link set peers_digest = ''`;
}

/** The Hub is an instance too: what a node says and hears in a heartbeat, it does with itself. */
export async function tendOwnPeople(sql: Sql, effects: PeopleEffects, dir?: string): Promise<void> {
  const self = await readIdentity(sql, dir);
  if (self?.state === "ready") {
    const told = await peopleToTell(sql, self, effects);
    if (told) {
      const news = await exchangePeople(sql, self.instanceId, told);
      await receivePeople(sql, self, told, news, effects);
    } else await sql`delete from federation_card where instance_id = ${self.instanceId}`;
  }
  await endVisits(sql, effects);
}

export async function sweepPeople(sql: Sql): Promise<void> {
  await sql`
    delete from federation_guest where state = 'waiting'
      and created_at < now() - ${`${WAITING_DAYS} days`}::interval
  `;
  await sql`
    delete from federation_letter where created_at < now() - ${`${LETTER_DAYS} days`}::interval
  `;
  await sweepOffers(sql);
  await sweepInvitations(sql);
  await sweepReferences(sql);
}

// What the administrators of here decide --------------------------------------------------------

/** Everybody of here, in another instance or in all of them, comes back. */
async function callBack(sql: Sql, only: string | null): Promise<void> {
  const at = nowSeconds();
  const places = await sql<{ instance_id: string }>`
    update federation_subject set ended_at = ${at}
    where ended_at is null and (${only}::uuid is null or instance_id = ${only}::uuid)
    returning instance_id
  `;
  for (const id of new Set(places.map((row) => row.instance_id)))
    await sql`
      insert into federation_letter (id, to_id, kind, at)
      values (gen_random_uuid(), ${id}, 'ending', ${at})
    `;
}

const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

export async function turnPeople(
  sql: Sql,
  actor: Actor,
  on: boolean,
  effects: PeopleEffects,
): Promise<Outcome> {
  if (on && !instanceAddress(process.env.BETTER_AUTH_URL ?? ""))
    return {
      ok: false,
      error: "Hace falta la dirección https:// de esta instancia en BETTER_AUTH_URL.",
    };
  // Without a name the Hub gets no card of this instance, and never introduces it.
  const [self] = await sql<{ name: string }>`select name from federation_self`;
  if (on && !self?.name.trim())
    return { ok: false, error: "Escribe antes el nombre que ven las demás y guárdalo." };
  await sql`update federation_self set people = ${on}`;
  if (!on) {
    await callBack(sql, null);
    await endVisits(sql, effects);
  }
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: on ? "people.on" : "people.off",
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

export type PeerChoice = {
  outgoing: boolean;
  incoming: boolean;
  approval: boolean;
  secondFactor: boolean;
  /** They may read here with an assistant (federation/agents.ts). */
  agents: boolean;
};

/** `keyId`: the fingerprint that was on the screen, so that no other key is accepted with it. */
export async function savePeer(
  sql: Sql,
  actor: Actor,
  input: PeerChoice & { id: string; keyId: string },
  effects: PeopleEffects,
): Promise<Outcome> {
  const peer = await readPeer(sql, input.id);
  if (!peer) return { ok: false, error: "Esa instancia ya no está." };
  const opens = input.outgoing || input.incoming;
  if (opens && keyIdOf(peer.card_key) !== input.keyId)
    return { ok: false, error: "Su huella cambió. Compárala otra vez." };
  if (opens && !peer.introduced)
    return { ok: false, error: "El Hub ya no presenta a esa instancia." };
  if (input.incoming) await guestRoleOf(sql, peer);
  const agents = input.incoming && input.agents;
  await sql`
    update federation_peer set outgoing = ${input.outgoing}, incoming = ${input.incoming},
      approval = ${input.approval}, second_factor = ${input.secondFactor},
      agents = ${agents},
      public_key = case when ${opens} then card_key else public_key end,
      accepted_by = ${actor.name}
    where instance_id = ${input.id} and card_key = ${peer.card_key}
  `;
  if (!input.outgoing) await callBack(sql, input.id);
  // Turned on again, those of before are not good.
  if (!agents)
    await sql`
      delete from federation_agent_key where guest_id in (
        select id from federation_guest where instance_id = ${input.id})
    `;
  await endVisits(sql, effects);
  await recordFederationEvent(sql, {
    targetId: input.id,
    actor: actor.name,
    operation: "people.accept",
    resource: [input.outgoing && "outgoing", input.incoming && "incoming", agents && "agents"]
      .filter(Boolean)
      .join(" "),
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

/** The role of the people of an instance, made with the least. Its permissions are for the screen. */
export async function guestRoleOf(
  sql: Sql,
  peer: { instance_id: string; name: string },
): Promise<string> {
  const id = guestRole(peer.instance_id);
  const [there] = await sql`select 1 from app_role where id = ${id}`;
  if (there) return id;
  const name = `Personas de ${peer.name}`.slice(0, 80);
  const [taken] = await sql`select 1 from app_role where lower(name) = lower(${name})`;
  const made = await sql`
    insert into app_role (id, name, fixed)
    values (${id}, ${taken ? `${name} (${peer.instance_id.slice(0, 8)})` : name}, false)
    on conflict do nothing returning id
  `;
  if (made.length)
    await sql`
      insert into app_role_permission (role_id, permission_key)
      select ${id}, key from app_permission
      where key = any(string_to_array(${GUEST_START.join("\n")}, E'\\n'))
      on conflict do nothing
    `;
  return id;
}
