import type { Sql } from "@/lib/db";
import type { ShareKind } from "../../domain/share.ts";
import {
  OFFER_DAYS,
  OFFERS_WAITING,
  offerLogin,
  offerName,
  type OfferState,
  offerTitle,
  type SealedOffer,
} from "../../domain/federation/offers.ts";
import { recordFederationEvent } from "./events.ts";
import type { Outcome } from "./hub.ts";
import { inTouch, type PeerRow, type PeopleEffects, peopleOn } from "./peers.ts";
import { seal, sealMark } from "./sealing.ts";

/**
 * What is shared here with somebody of another instance (docs/FEDERATION-SHARING-DESIGN.md, 4).
 * The right is the grant of the share, that is looked up on every read. An offer is how their
 * instance hears of it, and, for whoever never came in, what becomes that grant when they do.
 */

const list = (ids: readonly string[]) => ids.join("\n");
const nowSeconds = () => Math.floor(Date.now() / 1000);

type Place = PeerRow & { seal_key: string | null };
const takesFrom = (peer: Place) => peer.incoming && inTouch(peer);

/** The instances to whose people something may be shared. `ready`: whether it knows how to hear it. */
export async function offerPlaces(
  sql: Sql,
): Promise<{ id: string; name: string; ready: boolean; agents: boolean }[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<Place>`
    select * from federation_peer where incoming order by lower(name), instance_id
  `;
  return peers.filter(takesFrom).map((peer) => ({
    id: peer.instance_id,
    name: peer.name,
    ready: peer.seal_key !== null,
    agents: peer.agents,
  }));
}

export type NewOffer = { instanceId: string; login: string };

/** Why these may not be sent, or null. It never says whether somebody exists: here it is not known. */
export async function offersRefused(
  sql: Sql,
  senderId: string,
  offers: readonly NewOffer[],
): Promise<string | null> {
  const places = new Map((await offerPlaces(sql)).map((place) => [place.id, place]));
  for (const { instanceId, login } of offers) {
    if (!offerLogin(login)) return "Escribe el usuario que tiene en su instancia.";
    const place = places.get(instanceId);
    if (!place) return "Esta instancia no recibe ahora a personas de esa otra.";
    if (!place.ready) return "Esa instancia tiene que actualizar Grafito para recibirlo.";
  }
  return tooManyWait(sql, senderId, offers.length);
}

/** Of what somebody sent and nobody took: the shares, and the invitations to talk. */
export async function tooManyWait(
  sql: Sql,
  senderId: string,
  more: number,
): Promise<string | null> {
  const [waiting] = await sql<{ n: number }>`
    select (select count(*) from federation_offer where sent_by = ${senderId} and state = 'sent')::int
      + (select count(*) from federation_invitation
          where sent_by = ${senderId} and state = 'sent')::int as n
  `;
  return Number(waiting?.n) + more > OFFERS_WAITING
    ? `Como mucho ${OFFERS_WAITING} avisos sin recoger. Retira alguno.`
    : null;
}

/** Once the share is there. One already waiting stays as it is. */
export async function sendOffers(
  sql: Sql,
  input: {
    shareId: string;
    sender: { id: string; name: string };
    offers: readonly NewOffer[];
    expiresAt: number | null;
  },
): Promise<void> {
  for (const { instanceId, login } of input.offers) {
    const [made] = await sql<{ id: string }>`
      with made as (
        insert into federation_offer (id, share_id, instance_id, sent_by, login, expires_at, state)
        values (gen_random_uuid(), ${input.shareId}, ${instanceId}, ${input.sender.id},
          ${offerLogin(login)}, ${input.expiresAt}, 'sent')
        on conflict do nothing returning id, instance_id
      ), told as (
        insert into federation_letter (id, to_id, kind, offer_id, at)
        select gen_random_uuid(), instance_id, 'offer', id, ${nowSeconds()} from made
      ) select id from made
    `;
    if (made)
      await recordFederationEvent(sql, {
        correlationId: made.id,
        targetId: instanceId,
        actor: input.sender.name,
        operation: "offer.send",
        outcome: "ok",
      });
  }
  await soon(sql);
}
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

/** The date of those that wait, when the one of the share changes. */
export const dateOffers = (sql: Sql, shareId: string, expiresAt: number | null) =>
  sql`
    update federation_offer set expires_at = ${expiresAt}
    where share_id = ${shareId} and state = 'sent'
  `;

export const offersWait = async (sql: Sql, shareId: string): Promise<boolean> =>
  (await sql`select 1 from federation_offer where share_id = ${shareId} and state = 'sent' limit 1`)
    .length > 0;

export type ShownOffer = { id: string; login: string; instance: string; state: "sent" | "ended" };

/** Those that nobody took. Whoever took one is among the people of the share. */
export async function shownOffers(sql: Sql, shareId: string): Promise<ShownOffer[]> {
  return sql<ShownOffer>`
    select o.id, o.login, coalesce(p.name, left(o.instance_id::text, 8)) as instance, o.state
    from federation_offer o left join federation_peer p on p.instance_id = o.instance_id
    where o.share_id = ${shareId} and o.state in ('sent', 'ended') and o.guest_id is null
    order by o.created_at, o.id
  `;
}

/** Who came in with an offer of this share and still has it: whoever shares did not choose them. */
export async function arrivedBy(sql: Sql, shareId: string): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select distinct g.user_id from federation_offer o
    join federation_guest f on f.id = o.guest_id
    join share_grant g on g.share_id = o.share_id and g.user_id = f.user_id
    where o.share_id = ${shareId} and o.state = 'taken'
      and (g.expires_at is null or g.expires_at > ${Date.now()})
  `;
  return rows.map((row) => row.user_id);
}

/** Whoever shares takes back one that nobody took yet. One that ended only goes from the list. */
export async function withdrawOffer(
  sql: Sql,
  shareId: string,
  id: string,
  actor: string,
): Promise<Outcome> {
  const [offer] = await sql<{ state: OfferState }>`
    select state from federation_offer
    where id = ${id} and share_id = ${shareId} and state in ('sent', 'ended')
  `;
  if (offer?.state === "ended") {
    await sql`delete from federation_offer where id = ${id} and state = 'ended'`;
    return { ok: true };
  }
  if (!offer || !(await close(sql, id, "sent", "withdrawn", actor)))
    return { ok: false, error: "Alguien ya lo recogió o ya no está." };
  await soon(sql);
  return { ok: true };
}

/** The offer is of no use any more, and their instance hears it. */
async function close(
  sql: Sql,
  id: string,
  from: OfferState,
  to: OfferState,
  actor = "",
): Promise<boolean> {
  const [closed] = await sql<{ instance_id: string }>`
    with closed as (
      update federation_offer set state = ${to}, changed_at = now()
      where id = ${id} and state = ${from} returning id, instance_id
    ), unsent as (
      delete from federation_letter where kind = 'offer' and offer_id in (select id from closed)
    ), told as (
      insert into federation_letter (id, to_id, kind, offer_id, at)
      select gen_random_uuid(), instance_id, 'withdrawal', id, ${nowSeconds()} from closed
    ) select instance_id from closed
  `;
  if (!closed) return false;
  await recordFederationEvent(sql, {
    correlationId: id,
    targetId: closed.instance_id,
    actor,
    operation: "offer.withdraw",
    outcome: "ok",
    reason: to === "ended" ? "not taken" : "",
  });
  return true;
}

// Whether they still stand ---------------------------------------------------------------------

type Standing = {
  id: string;
  state: OfferState;
  share_id: string;
  instance_id: string;
  owner_id: string;
  kind: ShareKind;
  target_id: string;
  title: string;
  sent_by: string | null;
  expires_at: number | string | null;
};

/**
 * Of the offers there are, or of some, those whose right is still there: the share, what is
 * shared, its date, its level; for one that waits, that whoever sent it may still share outside;
 * for one that was taken, the grant.
 */
async function standing(
  sql: Sql,
  effects: PeopleEffects,
  only: readonly string[] | null,
): Promise<Standing[]> {
  const now = Date.now();
  const rows = await sql<Standing>`
    select o.id, o.state, o.share_id, o.instance_id, s.owner_id, s.kind, s.target_id, s.title,
      o.sent_by, o.expires_at
    from federation_offer o join share_item s on s.id = o.share_id and s.visibility = 'shared'
    where o.state in ('sent', 'taken')
      and (${only === null} or o.id::text = any(string_to_array(${list(only ?? [])}, E'\\n')))
      and case when o.state = 'taken' then exists (
          select 1 from share_grant g join federation_guest f on f.user_id = g.user_id
          where g.share_id = o.share_id and f.id = o.guest_id
            and (g.expires_at is null or g.expires_at > ${now})
        ) else (o.expires_at is null or o.expires_at > ${now})
          and o.created_at > now() - ${`${OFFER_DAYS} days`}::interval
          and (exists (select 1 from app_admin a where a.user_id = o.sent_by)
            or exists (select 1 from app_user_role r where r.user_id = o.sent_by and (
              r.role_id = 'admin' or (select count(*) from app_role_permission p
                where p.role_id = r.role_id
                  and p.permission_key in ('notes.share', 'federation.share')) = 2)))
        end
  `;
  const open = await effects.opened(sql, rows.map(targetOf));
  return rows.filter((_, index) => open[index]);
}
const targetOf = (row: { owner_id: string; kind: ShareKind; target_id: string }) => ({
  ownerId: row.owner_id,
  kind: row.kind,
  targetId: row.target_id,
});

/**
 * Before each contact: what was given to people of other instances, by whichever way, is told;
 * and what was taken from them, by whichever way, is taken back. Nobody has to remember to say it.
 */
export async function tendOffers(sql: Sql, effects: PeopleEffects): Promise<void> {
  const [any] = await sql`
    select 1 where exists (select 1 from federation_guest)
      or exists (select 1 from federation_offer where state in ('sent', 'taken'))
  `;
  if (!any) return;
  const live = await sql<{ id: string; state: OfferState }>`
    select id, state from federation_offer where state in ('sent', 'taken')
  `;
  const stand = new Set((await standing(sql, effects, null)).map((offer) => offer.id));
  for (const { id, state } of live)
    if (!stand.has(id)) await close(sql, id, state, state === "sent" ? "ended" : "withdrawn");

  const given = await sql<{
    share_id: string;
    owner_id: string;
    kind: ShareKind;
    target_id: string;
    guest_id: string;
    instance_id: string;
  }>`
    select g.share_id, s.owner_id, s.kind, s.target_id, f.id as guest_id, f.instance_id
    from share_grant g
    join federation_guest f on f.user_id = g.user_id and f.state = 'admitted'
    join federation_peer p on p.instance_id = f.instance_id and p.introduced and p.incoming
      and p.seal_key is not null
    join share_item s on s.id = g.share_id and s.visibility = 'shared'
    where (g.expires_at is null or g.expires_at > ${Date.now()}) and not exists (
      select 1 from federation_offer o
      where o.share_id = g.share_id and o.guest_id = f.id and o.state = 'taken')
  `;
  const open = await effects.opened(sql, given.map(targetOf));
  for (const [index, row] of given.entries()) {
    if (!open[index]) continue;
    const [made] = await sql<{ id: string }>`
      with made as (
        insert into federation_offer (id, share_id, instance_id, guest_id, state)
        values (gen_random_uuid(), ${row.share_id}, ${row.instance_id}, ${row.guest_id}, 'taken')
        on conflict do nothing returning id, instance_id
      ), told as (
        insert into federation_letter (id, to_id, kind, offer_id, at)
        select gen_random_uuid(), instance_id, 'offer', id, ${nowSeconds()} from made
      ) select id from made
    `;
    if (made)
      await recordFederationEvent(sql, {
        correlationId: made.id,
        targetId: row.instance_id,
        operation: "offer.send",
        outcome: "ok",
      });
  }
}

/** What goes sealed in the letter of an offer, or null when it cannot go now. */
export async function sealOffer(sql: Sql, from: string, id: string): Promise<string | null> {
  const [offer] = await sql<{
    seal_key: string;
    kind: ShareKind;
    title: string;
    by: string | null;
    login: string;
    sub: string | null;
  }>`
    select p.seal_key, s.kind, s.title, u.name as by, o.login, f.sub
    from federation_offer o
    join share_item s on s.id = o.share_id
    join "user" u on u.id = coalesce(o.sent_by, s.owner_id)
    join federation_peer p on p.instance_id = o.instance_id and p.public_key = p.card_key
    left join federation_guest f on f.id = o.guest_id
    where o.id = ${id} and o.state in ('sent', 'taken') and p.seal_key is not null
  `;
  if (!offer) return null;
  const inside: SealedOffer = {
    mark: sealMark(from, id),
    kind: offer.kind,
    title: offerTitle(offer.title),
    by: offerName(offer.by ?? ""),
    ...(offer.sub ? { sub: offer.sub } : { login: offer.login }),
  };
  return seal(offer.seal_key, JSON.stringify(inside));
}

// Taking them ----------------------------------------------------------------------------------

/**
 * Somebody came in with the offers their instance has for them. Each one is given once, to
 * somebody of the instance it was sent to, and only if it still stands.
 */
export async function takeOffers(
  sql: Sql,
  guest: { id: string; userId: string; name: string; instanceId: string },
  brought: readonly string[],
  effects: PeopleEffects,
): Promise<void> {
  if (!brought.length) return;
  for (const offer of await standing(sql, effects, brought)) {
    if (offer.state !== "sent" || offer.instance_id !== guest.instanceId) continue;
    const taken = await sql.transaction(async (tx) => {
      const rows = await tx`
        update federation_offer set state = 'taken', guest_id = ${guest.id},
          login = '', changed_at = now()
        where id = ${offer.id} and state = 'sent' returning id
      `;
      if (!rows.length) return false;
      await tx`delete from federation_letter where kind = 'offer' and offer_id = ${offer.id}`;
      await tx`
        insert into share_grant (share_id, user_id, access, granted_at, expires_at)
        select id, ${guest.userId}, null, ${Date.now()}, ${offer.expires_at}
        from share_item where id = ${offer.share_id} and visibility = 'shared'
        on conflict (share_id, user_id) do update
          set granted_at = excluded.granted_at, expires_at = excluded.expires_at
          where share_grant.expires_at <= excluded.granted_at
      `;
      return true;
    });
    if (!taken) continue;
    await recordFederationEvent(sql, {
      correlationId: offer.id,
      sourceId: guest.instanceId,
      actor: guest.name,
      operation: "offer.take",
      outcome: "ok",
    });
    await effects.tell(sql, {
      kind: "taken",
      userId: offer.sent_by ?? offer.owner_id,
      actor: guest.name,
      title: offer.title,
      target: { item: { kind: offer.kind, ownerId: offer.owner_id, id: offer.target_id } },
    });
  }
}

/** The share behind an offer, for whoever it was given to and while it stands. */
export async function openOffer(
  sql: Sql,
  userId: string,
  id: string,
  effects: PeopleEffects,
): Promise<string | null> {
  const [offer] = await sql<{ share_id: string }>`
    select g.share_id from federation_offer o
    join federation_guest f on f.id = o.guest_id and f.user_id = ${userId}
    join share_grant g on g.share_id = o.share_id and g.user_id = f.user_id
    where o.id = ${id} and (g.expires_at is null or g.expires_at > ${Date.now()})
  `;
  if (!offer) return null;
  const [share] = await sql<{ owner_id: string; kind: ShareKind; target_id: string }>`
    select owner_id, kind, target_id from share_item
    where id = ${offer.share_id} and visibility = 'shared'
  `;
  if (!share) return null;
  const [open] = await effects.opened(sql, [targetOf(share)]);
  return open ? offer.share_id : null;
}

/** How much is shared with the people of each instance: numbers, and nothing of what it is. */
export async function sharedByInstance(sql: Sql): Promise<Map<string, number>> {
  const rows = await sql<{ id: string; n: number }>`
    select instance_id as id, count(*)::int as n from (
      select distinct f.instance_id, g.share_id from share_grant g
      join federation_guest f on f.user_id = g.user_id
      where g.expires_at is null or g.expires_at > ${Date.now()}
      union select instance_id, share_id from federation_offer where state = 'sent'
      union select f.instance_id, c.calendar_id from calendar_user_grant c
        join federation_guest f on f.user_id = c.user_id
      union select instance_id, calendar_id from federation_invitation
        where state = 'sent' and calendar_id is not null
    ) given group by instance_id
  `;
  return new Map(rows.map((row) => [row.id, Number(row.n)]));
}

export async function sweepOffers(sql: Sql): Promise<void> {
  await sql`
    delete from federation_offer where state in ('withdrawn', 'ended')
      and changed_at < now() - ${`${OFFER_DAYS} days`}::interval
  `;
}
