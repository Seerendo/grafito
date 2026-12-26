import type { Sql } from "@/lib/db";
import { LISTENED } from "../../domain/federation/news.ts";
import type { Outcome } from "./hub.ts";
import { inTouch, type PeerRow, peopleOn } from "./peers.ts";

/**
 * Of which instances somebody wants to hear at home (docs/FEDERATION-TOGETHER-DESIGN.md, 4). It
 * is chosen for each one, because that instance then knows when they have Grafito open.
 */

export type ListenPlace = { id: string; name: string; url: string; on: boolean };

/** The instances where they went, still go, and that say what is new. */
export async function listenPlaces(sql: Sql, userId: string): Promise<ListenPlace[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow & { chosen: boolean }>`
    select p.*, l.user_id is not null as chosen from federation_peer p
    join federation_subject s on s.instance_id = p.instance_id
    left join federation_listen l on l.instance_id = p.instance_id and l.user_id = s.user_id
    where s.user_id = ${userId} and s.ended_at is null and p.outgoing and p.search and p.news
    order by lower(p.name), p.instance_id
  `;
  return peers
    .filter((peer) => inTouch(peer))
    .map(({ instance_id: id, name, url, chosen }) => ({ id, name, url, on: chosen === true }));
}

export async function listensTo(sql: Sql, userId: string, id: string): Promise<boolean> {
  return (await listenPlaces(sql, userId)).some((place) => place.id === id && place.on);
}

export async function setListening(
  sql: Sql,
  userId: string,
  id: string,
  on: boolean,
): Promise<Outcome> {
  if (!on) {
    await sql`delete from federation_listen where user_id = ${userId} and instance_id = ${id}`;
    return { ok: true };
  }
  const places = await listenPlaces(sql, userId);
  if (!places.some((place) => place.id === id))
    return { ok: false, error: "Esa instancia no puede avisarte aquí ahora." };
  if (places.filter((place) => place.on && place.id !== id).length >= LISTENED)
    return { ok: false, error: `Como mucho ${LISTENED} instancias a la vez.` };
  await sql`
    insert into federation_listen (user_id, instance_id) values (${userId}, ${id})
    on conflict do nothing
  `;
  return { ok: true };
}

/** Whether it is the first time today, which is what the record says. */
export const firstToday = async (sql: Sql, userId: string, id: string): Promise<boolean> =>
  (
    await sql`
      update federation_listen set told_at = now()
      where user_id = ${userId} and instance_id = ${id}
        and (told_at is null or told_at < now() - interval '1 day') returning user_id
    `
  ).length > 0;

export const guestFirstToday = async (sql: Sql, guestId: string): Promise<boolean> =>
  (
    await sql`
      update federation_guest set listened_at = now()
      where id = ${guestId} and (listened_at is null or listened_at < now() - interval '1 day')
      returning id
    `
  ).length > 0;
