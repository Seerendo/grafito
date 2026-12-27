import type { Sql } from "@/lib/db";
import { LISTENED } from "../../domain/federation/news.ts";
import type { Outcome } from "./hub.ts";
import { inTouch, type PeerRow, peopleOn } from "./peers.ts";

/**
 * Of which instances somebody wants to hear at home, and of which ones to see the calendars
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 4 and 6). Each is chosen for each one, because that
 * instance then knows when they have Grafito open.
 */

export type Followed = "news" | "calendar";
export type ListenPlace = { id: string; name: string; url: string; on: boolean };

const KEPT = {
  news: {
    table: "federation_listen",
    column: "news",
    guest: "listened_at",
    refused: "Esa instancia no puede avisarte aquí ahora.",
  },
  calendar: {
    table: "federation_calendar_view",
    column: "calendars",
    guest: "looked_at",
    refused: "Esa instancia no puede mostrar aquí sus calendarios ahora.",
  },
} as const;

/** The instances where they went, still go, and that tell this. */
export async function listenPlaces(
  sql: Sql,
  userId: string,
  what: Followed = "news",
): Promise<ListenPlace[]> {
  if (!(await peopleOn(sql))) return [];
  const { table, column } = KEPT[what];
  const peers = await sql.query<PeerRow & { chosen: boolean }>(
    `select p.*, l.user_id is not null as chosen from federation_peer p
     join federation_subject s on s.instance_id = p.instance_id
     left join ${table} l on l.instance_id = p.instance_id and l.user_id = s.user_id
     where s.user_id = $1 and s.ended_at is null and p.outgoing and p.search and p.${column}
     order by lower(p.name), p.instance_id`,
    [userId],
  );
  return peers
    .filter((peer) => inTouch(peer))
    .map(({ instance_id: id, name, url, chosen }) => ({ id, name, url, on: chosen === true }));
}

export async function listensTo(
  sql: Sql,
  userId: string,
  id: string,
  what: Followed = "news",
): Promise<boolean> {
  return (await listenPlaces(sql, userId, what)).some((place) => place.id === id && place.on);
}

export async function setListening(
  sql: Sql,
  userId: string,
  id: string,
  on: boolean,
  what: Followed = "news",
): Promise<Outcome> {
  const { table, refused } = KEPT[what];
  if (!on) {
    await sql.query(`delete from ${table} where user_id = $1 and instance_id = $2`, [userId, id]);
    return { ok: true };
  }
  const places = await listenPlaces(sql, userId, what);
  if (!places.some((place) => place.id === id)) return { ok: false, error: refused };
  if (places.filter((place) => place.on && place.id !== id).length >= LISTENED)
    return { ok: false, error: `Como mucho ${LISTENED} instancias a la vez.` };
  await sql.query(
    `insert into ${table} (user_id, instance_id) values ($1, $2) on conflict do nothing`,
    [userId, id],
  );
  return { ok: true };
}

/** Whether it is the first time today, which is what the record says. */
export const firstToday = async (
  sql: Sql,
  userId: string,
  id: string,
  what: Followed,
): Promise<boolean> =>
  (
    await sql.query(
      `update ${KEPT[what].table} set told_at = now()
       where user_id = $1 and instance_id = $2
         and (told_at is null or told_at < now() - interval '1 day') returning user_id`,
      [userId, id],
    )
  ).length > 0;

export const guestFirstToday = async (
  sql: Sql,
  guestId: string,
  what: Followed,
): Promise<boolean> => {
  const column = KEPT[what].guest;
  const first = await sql.query(
    `update federation_guest set ${column} = now()
     where id = $1 and (${column} is null or ${column} < now() - interval '1 day') returning id`,
    [guestId],
  );
  return first.length > 0;
};
