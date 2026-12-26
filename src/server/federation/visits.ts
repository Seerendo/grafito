import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Sql } from "@/lib/db";
import { guestName } from "../../domain/federation/guests.ts";
import {
  type ArrivalError,
  type Going,
  goingSchema,
  JOURNEY_SECONDS,
  type Person,
  personSchema,
  randomValue,
  SKEW_SECONDS,
  TOKEN_SECONDS,
  VISIT_SECONDS,
  WAITING,
} from "../../domain/federation/people.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome, Ready } from "./hub.ts";
import { keyIdOf } from "./instance-key.ts";
import { openInvitation, takeInvitations } from "./invitations.ts";
import { openOffer, sharedByInstance, takeOffers } from "./offers.ts";
import {
  endVisits,
  inTouch,
  type PeerRow,
  type PeopleEffects,
  peopleOn,
  readPeer,
} from "./peers.ts";
import { offersFor } from "./references.ts";
import { openStatement, signStatement } from "./signing.ts";

/**
 * Signing in here with the account of another instance, and there with that of here: the flow of
 * an ID Token of OpenID Connect, through the browser of the person and without any server calling
 * another one (docs/FEDERATION-PEOPLE-DESIGN.md, 4).
 */

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const same = (one: string, other: string) =>
  one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));
const random = () => randomBytes(32).toString("base64url");
const inSeconds = (ms: number) => Math.floor(ms / 1000);

// At home ---------------------------------------------------------------------------------------

export type Traveller = {
  id: string;
  name: string;
  /** For the record. */
  login: string;
  /** When they signed in here, and whether a second factor was asked. */
  signedInAt: number;
  secondFactor: boolean;
};

const goesThere = async (sql: Sql, id: string): Promise<PeerRow | null> => {
  const peer = await readPeer(sql, id);
  return peer && peer.outgoing && inTouch(peer) && (await peopleOn(sql)) ? peer : null;
};

/** What the page that asks shows. Null when nobody of here goes there. */
export async function destination(
  sql: Sql,
  userId: string,
  id: string,
): Promise<{ name: string; url: string; agreed: boolean } | null> {
  const peer = await goesThere(sql, id);
  if (!peer) return null;
  const [subject] = await sql<{ agreed_name: string }>`
    select agreed_name from federation_subject
    where instance_id = ${id} and user_id = ${userId} and ended_at is null
  `;
  return { name: peer.name, url: peer.url, agreed: subject?.agreed_name === peer.name };
}

/** The person said yes: the address of the other instance, with who they are for it. */
export async function depart(
  sql: Sql,
  self: Ready,
  who: Traveller,
  input: { to: string; state: string; nonce: string },
  now = Date.now(),
): Promise<Outcome<{ url: string }>> {
  const peer = await goesThere(sql, input.to);
  if (!peer) return { ok: false, error: "Desde aquí no se puede entrar en esa instancia." };
  const [subject] = await sql<{ sub: string }>`
    insert into federation_subject (sub, instance_id, user_id, agreed_name)
    values (${crypto.randomUUID()}, ${input.to}, ${who.id}, ${peer.name})
    on conflict (instance_id, user_id) do update set last_at = now(), ended_at = null,
      agreed_name = excluded.agreed_name,
      agreed_at = case when federation_subject.agreed_name = excluded.agreed_name
        and federation_subject.ended_at is null then federation_subject.agreed_at else now() end
    returning sub
  `;
  const iat = inSeconds(now);
  const person: Person = {
    iss: self.instanceId,
    aud: input.to,
    sub: subject!.sub,
    nonce: input.nonce,
    jti: crypto.randomUUID(),
    iat,
    exp: iat + TOKEN_SECONDS,
    auth_time: inSeconds(who.signedInAt),
    amr: who.secondFactor ? ["pwd", "mfa"] : [],
    name: who.name.slice(0, 80),
    offers: await offersFor(sql, who.id, input.to),
  };
  const token = await signStatement(self.key, "person", JSON.stringify(person));
  await recordFederationEvent(sql, {
    correlationId: person.jti,
    targetId: input.to,
    actor: who.login,
    operation: "people.go",
    outcome: "ok",
  });
  // After the #: no server nor proxy on the way writes it down.
  const fragment = new URLSearchParams({ id_token: token, state: input.state });
  return { ok: true, url: `${peer.url}/federation/in#${fragment}` };
}

export type Travel = { id: string; name: string; lastAt: number; ended: boolean };

export async function travelsOf(sql: Sql, userId: string): Promise<Travel[]> {
  const rows = await sql<{ id: string; name: string | null; last_at: Date; ended: boolean }>`
    select s.instance_id as id, p.name, s.last_at, s.ended_at is not null as ended
    from federation_subject s left join federation_peer p on p.instance_id = s.instance_id
    where s.user_id = ${userId} order by s.last_at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name || row.id.slice(0, 8),
    lastAt: +new Date(row.last_at),
    ended: row.ended,
  }));
}

export async function stopTravel(sql: Sql, userId: string, id: string): Promise<Outcome> {
  const at = inSeconds(Date.now());
  const [ended] = await sql<{ sub: string }>`
    update federation_subject set ended_at = ${at}
    where user_id = ${userId} and instance_id = ${id} and ended_at is null returning sub
  `;
  if (!ended) return { ok: false, error: "Ya habías dejado de entrar ahí." };
  await sql`
    insert into federation_letter (id, to_id, kind, sub, at)
    values (${crypto.randomUUID()}, ${id}, 'ending', ${ended.sub}, ${at})
  `;
  await sql`update federation_link set next_at = now()`;
  return { ok: true };
}

// Here ------------------------------------------------------------------------------------------

const receivesFrom = async (sql: Sql, id: string): Promise<PeerRow | null> => {
  const peer = await readPeer(sql, id);
  return peer && peer.incoming && inTouch(peer) && (await peopleOn(sql)) ? peer : null;
};

/** The instances whose people may come in, for the sign-in page. */
export async function homes(sql: Sql): Promise<{ id: string; name: string }[]> {
  if (!(await peopleOn(sql))) return [];
  const rows = await sql<PeerRow>`select * from federation_peer where incoming order by name`;
  return rows
    .filter((peer) => inTouch(peer))
    .map(({ instance_id, name }) => ({ id: instance_id, name }));
}

export type { Going };
/**
 * What opens: a share, and a document of it; a conversation; the calendar, and a day of it; or a
 * call, where it is said whether they enter or wait at the door.
 */
export type Opens =
  | { share: string; doc?: string }
  | { conversation: string }
  | { calendar: string; day?: string }
  | { call: string };

/** What they were going to, if it is theirs. */
export async function openGoing(
  sql: Sql,
  userId: string,
  { offer, item, conversation, calendar, call }: Going,
  effects: PeopleEffects,
): Promise<Opens | null> {
  if (conversation && (await effects.talks(sql, userId, conversation))) return { conversation };
  if (calendar && (await effects.schedules(sql, userId, calendar.id)))
    return { calendar: calendar.id, ...(calendar.day ? { day: calendar.day } : {}) };
  if (call && (await effects.calls(sql, userId))) return { call };
  const invited = offer && !item ? await openInvitation(sql, userId, offer, effects) : null;
  if (invited) return invited;
  const share = item
    ? await effects.reads(sql, userId, item)
    : offer
      ? await openOffer(sql, userId, offer, effects)
      : null;
  return share ? { share, ...(item ? { doc: item.doc } : {}) } : null;
}

/** With what they were opening: only its ids, that are looked for among what is theirs. */
const journeySchema = goingSchema.extend({
  home: z.uuid(),
  state: randomValue,
  nonce: randomValue,
  until: z.number(),
});

/**
 * The person goes to their instance. The cookie keeps from which one they have to come back, and
 * the hash of what they have to bring: whoever reads it cannot make the answer.
 */
export async function setOut(
  sql: Sql,
  self: { instanceId: string },
  home: string,
  now = Date.now(),
  going: Going = {},
): Promise<Outcome<{ url: string; cookie: string }>> {
  const peer = await receivesFrom(sql, home);
  if (!peer) return { ok: false, error: "Esta instancia no recibe ahora a personas de esa otra." };
  const [state, nonce] = [random(), random()];
  const journey = {
    home,
    state: hash(state),
    nonce: hash(nonce),
    until: now + JOURNEY_SECONDS * 1000,
    ...going,
  };
  const query = new URLSearchParams({ to: self.instanceId, state, nonce });
  return {
    ok: true,
    url: `${peer.url}/federation/go?${query}`,
    cookie: Buffer.from(JSON.stringify(journey)).toString("base64url"),
  };
}

function readJourney(cookie: string) {
  try {
    return journeySchema.parse(JSON.parse(Buffer.from(cookie, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/** An account for the first time, by whoever knows how accounts are made (lib/auth). */
export type MakeAccount = (guest: {
  id: string;
  name: string;
  /** The name they bring, for the login they get here. */
  plainName: string;
  instanceId: string;
  instance: string;
  sub: string;
}) => Promise<string>;

export type Arrival =
  /** `open`: what they were opening; null when it is not theirs, or no more. */
  | { state: "in"; userId: string; open?: Opens | null }
  | { state: "waiting"; instance: string }
  | { state: "refused"; error: ArrivalError };

/** Somebody comes back from their instance with a token. All that is false gives the same answer. */
export async function arrive(
  sql: Sql,
  self: { instanceId: string },
  input: { token: string; state: string; cookie: string },
  rest: { makeAccount: MakeAccount; effects: PeopleEffects },
  now = Date.now(),
): Promise<Arrival> {
  const refuse = (error: ArrivalError): Arrival => ({ state: "refused", error });
  const journey = readJourney(input.cookie);
  if (!journey || journey.until < now || !same(hash(input.state), journey.state))
    return refuse("journey");
  const peer = await receivesFrom(sql, journey.home);
  if (!peer?.public_key) return refuse("closed_door");

  let person: Person;
  try {
    person = personSchema.parse(
      JSON.parse(await openStatement(input.token, "person", peer.public_key)),
    );
  } catch {
    return refuse("invalid");
  }
  const at = inSeconds(now);
  if (
    person.iss !== journey.home ||
    person.aud !== self.instanceId ||
    !same(hash(person.nonce), journey.nonce) ||
    person.iat > at + SKEW_SECONDS ||
    person.exp <= at - SKEW_SECONDS ||
    person.exp - person.iat > TOKEN_SECONDS
  )
    return refuse("invalid");

  const denied = async (error: ArrivalError) => {
    await recordFederationEvent(sql, {
      correlationId: person.jti,
      sourceId: person.iss,
      operation: "people.enter",
      resource: person.sub,
      outcome: "denied",
      reason: error,
    });
    return refuse(error);
  };
  // The signature was good, so only that instance fills this table.
  const first = await sql`
    insert into federation_nonce (key_id, message_id, expires_at)
    values (${keyIdOf(peer.public_key)}, ${person.jti},
      ${new Date((person.exp + SKEW_SECONDS) * 1000).toISOString()})
    on conflict do nothing returning message_id
  `;
  if (!first.length) return denied("invalid");
  if (peer.second_factor && !person.amr.includes("mfa")) return denied("second_factor");
  if (person.iat <= Number(peer.ended_at)) return denied("invalid");

  const name = guestName(person.name, peer.name);
  const guest = await sql.transaction(async (tx) => {
    // One at a time for each instance, for the limit of those who wait.
    await tx`select 1 from federation_peer where instance_id = ${person.iss} for update`;
    const [known] = await tx<GuestRow>`
      select * from federation_guest where instance_id = ${person.iss} and sub = ${person.sub}
      for update
    `;
    if (known) {
      if (known.state === "closed") return "closed" as const;
      if (person.iat <= Number(known.ended_at)) return "invalid" as const;
      const state = known.state === "waiting" && !peer.approval ? "admitted" : known.state;
      const [row] = await tx<GuestRow>`
        update federation_guest set name = ${name}, state = ${state},
          token_at = greatest(token_at, ${person.iat}::bigint),
          second_factor = ${person.amr.includes("mfa")}
        where id = ${known.id} returning *
      `;
      return row!;
    }
    if (peer.approval) {
      const [waiting] = await tx<{ n: number }>`
        select count(*)::int as n from federation_guest
        where instance_id = ${person.iss} and state = 'waiting'
      `;
      if (Number(waiting?.n) >= WAITING) return "full" as const;
    }
    const [row] = await tx<GuestRow>`
      insert into federation_guest (id, instance_id, sub, name, state, token_at, second_factor)
      values (${crypto.randomUUID()}, ${person.iss}, ${person.sub}, ${name},
        ${peer.approval ? "waiting" : "admitted"}, ${person.iat}, ${person.amr.includes("mfa")})
      returning *
    `;
    return row!;
  });
  if (typeof guest === "string") return denied(guest);
  if (guest.state === "waiting") {
    await recordFederationEvent(sql, {
      correlationId: person.jti,
      sourceId: person.iss,
      actor: name,
      operation: "people.wait",
      resource: person.sub,
      outcome: "ok",
    });
    return { state: "waiting", instance: peer.name };
  }
  const userId =
    guest.user_id ??
    (await rest.makeAccount({
      id: guest.id,
      name,
      plainName: person.name,
      instanceId: person.iss,
      instance: peer.name,
      sub: person.sub,
    }));
  // The name is the one of their instance, and only from here: they do not change it.
  await sql`update "user" set name = ${name}, "updatedAt" = now() where id = ${userId}`;
  await sql`
    update federation_guest set user_id = ${userId},
      until = ${new Date(now + VISIT_SECONDS * 1000).toISOString()}::timestamptz
    where id = ${guest.id} and state = 'admitted'
  `;
  await recordFederationEvent(sql, {
    correlationId: person.jti,
    sourceId: person.iss,
    actor: name,
    operation: "people.enter",
    resource: person.sub,
    outcome: "ok",
  });
  const arrived = { id: guest.id, userId, name, instanceId: person.iss };
  await takeOffers(sql, arrived, person.offers, rest.effects);
  await takeInvitations(sql, arrived, person.offers, rest.effects);
  return {
    state: "in",
    userId,
    ...(journey.offer || journey.item || journey.conversation || journey.calendar || journey.call
      ? { open: await openGoing(sql, userId, journey, rest.effects) }
      : {}),
  };
}

type GuestRow = {
  id: string;
  instance_id: string;
  name: string;
  user_id: string | null;
  state: "waiting" | "admitted" | "closed";
  until: Date | null;
  ended_at: number | string;
  created_at: Date;
};

/** Admit whoever waits, or whoever was closed; or close them, at once. */
export async function decideGuest(
  sql: Sql,
  actor: Actor,
  id: string,
  to: "admitted" | "closed",
  effects: PeopleEffects,
): Promise<Outcome> {
  const [guest] = await sql<{ instance_id: string; name: string }>`
    update federation_guest set state = ${to}, decided_by = ${actor.name}, until = null
    where id = ${id} and state <> ${to} returning instance_id, name
  `;
  if (!guest) return { ok: false, error: "Ese cambio ya estaba hecho." };
  if (to === "closed") await sql`delete from federation_agent_key where guest_id = ${id}`;
  await endVisits(sql, effects);
  await recordFederationEvent(sql, {
    sourceId: guest.instance_id,
    actor: actor.name,
    operation: to === "closed" ? "people.close" : "people.admit",
    resource: guest.name,
    outcome: "ok",
  });
  return { ok: true };
}

// What the screens show -------------------------------------------------------------------------

export type ShownPeer = {
  id: string;
  name: string;
  url: string;
  keyId: string;
  introduced: boolean;
  /** Without news of the Hub for a day. */
  stale: boolean;
  /** Its key is not the one that was compared, nor follows from it. */
  keyChanged: boolean;
  outgoing: boolean;
  incoming: boolean;
  approval: boolean;
  secondFactor: boolean;
  agents: boolean;
  /** The keys for an assistant that its people have now, and when one was last used. */
  keys: number;
  keyUsedAt: number | null;
  /** How many things of here are shared with its people. */
  shared: number;
};
export type ShownGuest = {
  id: string;
  name: string;
  instanceId: string;
  state: GuestRow["state"];
  here: boolean;
  createdAt: number;
};

export async function peopleState(sql: Sql) {
  const peers = await sql<PeerRow>`
    select * from federation_peer
    where introduced or incoming or outgoing order by lower(name), instance_id
  `;
  const guests = await sql<GuestRow & { here: boolean }>`
    select *, state = 'admitted' and coalesce(until > now(), false) as here from federation_guest
    order by (state <> 'waiting'), lower(name), id limit 300
  `;
  const shared = await sharedByInstance(sql);
  const keys = new Map(
    (
      await sql<{ id: string; n: number; used: Date | string | null }>`
        select g.instance_id as id, count(*)::int as n, max(k.last_used_at) as used
        from federation_agent_key k join federation_guest g on g.id = k.guest_id
        where k.expires_at > now() group by g.instance_id
      `
    ).map((row) => [row.id, row]),
  );
  return {
    on: await peopleOn(sql),
    peers: peers.map((peer): ShownPeer => ({
      id: peer.instance_id,
      name: peer.name,
      url: peer.url,
      keyId: keyIdOf(peer.card_key),
      introduced: peer.introduced,
      stale: peer.introduced && !inTouch({ ...peer, public_key: peer.card_key }),
      keyChanged: peer.public_key !== null && peer.public_key !== peer.card_key,
      outgoing: peer.outgoing,
      incoming: peer.incoming,
      approval: peer.approval,
      secondFactor: peer.second_factor,
      agents: peer.agents,
      keys: Number(keys.get(peer.instance_id)?.n ?? 0),
      keyUsedAt: keys.get(peer.instance_id)?.used
        ? +new Date(keys.get(peer.instance_id)!.used!)
        : null,
      shared: shared.get(peer.instance_id) ?? 0,
    })),
    guests: guests.map((guest): ShownGuest => ({
      id: guest.id,
      name: guest.name,
      instanceId: guest.instance_id,
      state: guest.state,
      here: guest.here === true,
      createdAt: +new Date(guest.created_at),
    })),
  };
}
