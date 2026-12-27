import type { Sql } from "@/lib/db";
import { guestName } from "../../domain/federation/guests.ts";
import {
  OFFER_DAYS,
  offerLogin,
  offerName,
  OFFERS_BROUGHT,
  offerTitle,
  type SealedOffer,
  sealedOffer,
  REFERENCES_WAITING,
} from "../../domain/federation/offers.ts";
import type { Outcome } from "./hub.ts";
import type { InstanceKey } from "./instance-key.ts";
import { inTouch, type PeerRow, type PeopleEffects, peopleOn, readPeer } from "./peers.ts";
import { sealMark, unseal } from "./sealing.ts";

/**
 * What people of other instances share with those of here (docs/FEDERATION-SHARING-DESIGN.md, 5):
 * a title and where it is. It is never a right, and nothing of the document comes here.
 */

/** Opened, or null when it was not written for this instance by that one. */
export async function readOffer(
  key: InstanceKey,
  from: string,
  offer: { offer: string; sealed: string },
): Promise<SealedOffer | null> {
  try {
    const inside = sealedOffer.parse(JSON.parse(await unseal(key, offer.sealed)));
    return inside.mark === sealMark(from, offer.offer) ? inside : null;
  } catch {
    return null;
  }
}

/** Somebody of here with that user, or that is `sub` there, who may go to other instances. */
async function addressee(sql: Sql, from: string, to: SealedOffer): Promise<string | null> {
  const login = to.login ? offerLogin(to.login) : "";
  if (!login && !to.sub) return null;
  const found = await sql<{ id: string }>`
    select u.id from "user" u
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where coalesce(r.source, '') <> 'federation'
      and case when ${login} <> ''
        then lower(r.login_name) = ${login} or lower(a.login_name) = ${login}
        else u.id = (select s.user_id from federation_subject s
          where s.instance_id = ${from} and s.sub = ${to.sub ?? null}::uuid) end
      and (a.user_id is not null or r.role_id = 'admin' or exists (
        select 1 from app_role_permission p
        where p.role_id = r.role_id and p.permission_key = 'federation.travel'))
    limit 2
  `;
  return found.length === 1 ? found[0]!.id : null;
}

/**
 * An offer arrived. Says why nobody was told, for the record of here: the other instance hears
 * the same in every case.
 */
export async function keepReference(
  sql: Sql,
  peer: PeerRow,
  offer: { offer: string; at: number },
  inside: SealedOffer,
  effects: PeopleEffects,
): Promise<string> {
  if (!peer.outgoing || !(await peopleOn(sql))) return "not accepted";
  if (offer.at < Date.now() / 1000 - OFFER_DAYS * 86_400) return "old";
  const userId = await addressee(sql, peer.instance_id, inside);
  if (!userId) return "unknown user";
  const [stopped] = await sql`
    select 1 from federation_remote_stop
    where user_id = ${userId} and instance_id = ${peer.instance_id}
  `;
  if (stopped) return "stopped";
  const title = offerTitle(inside.title);
  const by = offerName(inside.by);
  const made = await sql`
    insert into federation_remote_reference
      (instance_id, offer_id, user_id, kind, title, shared_by)
    select ${peer.instance_id}, ${offer.offer}, ${userId}, ${inside.kind}, ${title}, ${by}
    where (select count(*) from federation_remote_reference
      where user_id = ${userId} and instance_id = ${peer.instance_id}
        and opened_at is null and gone_at is null and not hidden) < ${REFERENCES_WAITING}
      or exists (select 1 from federation_remote_reference
        where instance_id = ${peer.instance_id} and offer_id = ${offer.offer})
    on conflict do nothing returning offer_id
  `;
  if (!made.length) {
    const [known] = await sql`
      select 1 from federation_remote_reference
      where instance_id = ${peer.instance_id} and offer_id = ${offer.offer}
    `;
    return known ? "" : "too many";
  }
  const chat = inside.kind === "chat";
  await effects.tell(sql, {
    kind: chat ? "invite" : inside.kind === "calendar" ? "calendar" : "share",
    userId,
    actor: guestName(by, peer.name),
    title: chat ? "" : title || "Sin título",
    target: { href: referencePath(peer.instance_id, offer.offer) },
  });
  return "";
}

/** The page of here that opens it there. */
export const referencePath = (instanceId: string, offerId: string) =>
  `/federation/to?${new URLSearchParams({ instance: instanceId, offer: offerId })}`;

/** It was taken back: nothing of it stays but its number. */
export const dropReference = (sql: Sql, instanceId: string, offerId: string) =>
  sql`
    update federation_remote_reference set gone_at = now(), title = '', shared_by = ''
    where instance_id = ${instanceId} and offer_id = ${offerId} and gone_at is null
  `;

/** What somebody brings when they go there: the last one they opened goes first. */
export async function offersFor(sql: Sql, userId: string, instanceId: string): Promise<string[]> {
  const rows = await sql<{ offer_id: string }>`
    select offer_id from federation_remote_reference
    where user_id = ${userId} and instance_id = ${instanceId} and gone_at is null and not hidden
    order by opened_at desc nulls last, created_at desc, offer_id limit ${OFFERS_BROUGHT}
  `;
  return rows.map((row) => row.offer_id);
}

export type RemoteItem = {
  id: string;
  kind: "document" | "portfolio" | "chat" | "calendar";
  title: string;
  by: string;
  at: number;
  opened: boolean;
};
export type RemotePlace = {
  id: string;
  name: string;
  /** Nothing more is wanted from there. */
  stopped: boolean;
  items: RemoteItem[];
};

/** By instance, for whoever may go there. */
export async function remoteShares(sql: Sql, userId: string): Promise<RemotePlace[]> {
  if (!(await peopleOn(sql))) return [];
  const places = await sql<{ id: string; name: string; stopped: boolean }>`
    select p.instance_id as id, p.name, exists (select 1 from federation_remote_stop s
      where s.user_id = ${userId} and s.instance_id = p.instance_id) as stopped
    from federation_peer p where p.outgoing order by lower(p.name), p.instance_id
  `;
  const rows = await sql<{
    instance_id: string;
    offer_id: string;
    kind: RemoteItem["kind"];
    title: string;
    shared_by: string;
    created_at: Date | string;
    opened_at: Date | string | null;
  }>`
    select * from federation_remote_reference
    where user_id = ${userId} and gone_at is null and not hidden
    order by created_at desc, offer_id
  `;
  return places
    .map((place) => ({
      ...place,
      items: rows
        .filter((row) => row.instance_id === place.id)
        .map((row) => ({
          id: row.offer_id,
          kind: row.kind,
          title: row.title,
          by: row.shared_by,
          at: +new Date(row.created_at),
          opened: row.opened_at !== null,
        })),
    }))
    .filter((place) => place.items.length || place.stopped);
}

/** The address at the other instance, with only two ids in it. */
export async function openReference(
  sql: Sql,
  self: { instanceId: string },
  userId: string,
  instanceId: string,
  offerId: string,
): Promise<Outcome<{ url: string }>> {
  const peer = await readPeer(sql, instanceId);
  if (!peer?.outgoing || !inTouch(peer) || !(await peopleOn(sql)))
    return { ok: false, error: "Desde aquí no se puede entrar en esa instancia." };
  const [there] = await sql`
    update federation_remote_reference set opened_at = now()
    where user_id = ${userId} and instance_id = ${instanceId} and offer_id = ${offerId}
      and gone_at is null and not hidden returning offer_id
  `;
  if (!there) return { ok: false, error: "Eso ya no está compartido contigo." };
  const query = new URLSearchParams({ home: self.instanceId, offer: offerId });
  return { ok: true, url: `${peer.url}/federation/open?${query}` };
}

export const hideReference = (sql: Sql, userId: string, instanceId: string, offerId: string) =>
  sql`
    update federation_remote_reference set hidden = true
    where user_id = ${userId} and instance_id = ${instanceId} and offer_id = ${offerId}
  `;

/** Nothing more from that instance, or again. The other one is not told. */
export const stopReferences = (sql: Sql, userId: string, instanceId: string, stop: boolean) =>
  stop
    ? sql`
        insert into federation_remote_stop (user_id, instance_id)
        select ${userId}, instance_id from federation_peer where instance_id = ${instanceId}
        on conflict do nothing
      `
    : sql`
        delete from federation_remote_stop
        where user_id = ${userId} and instance_id = ${instanceId}
      `;

/** A letter of before is not believed after OFFER_DAYS: a day more, for two clocks. */
export const sweepReferences = (sql: Sql) =>
  sql`
    delete from federation_remote_reference
    where gone_at < now() - ${`${OFFER_DAYS + 1} days`}::interval
  `;
