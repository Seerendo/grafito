import type { Sql } from "@/lib/db";
import { GUEST_SOURCE } from "../domain/federation/guests.ts";

/**
 * What an account of somebody of another instance may not do, besides what its role allows
 * (domain/federation/guests.ts): finding people who share nothing with them.
 */

export async function isGuest(sql: Sql, userId: string): Promise<boolean> {
  const rows = await sql`
    select 1 from app_user_role where user_id = ${userId} and source = ${GUEST_SOURCE}
  `;
  return rows.length > 0;
}

/** Of these people, those of another instance. */
export async function guestsAmong(sql: Sql, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await sql<{ user_id: string }>`
    select user_id from app_user_role
    where source = ${GUEST_SOURCE} and user_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
  `;
  return new Set(rows.map((row) => row.user_id));
}

export type Sight = { people: Set<string>; orgs: Set<string> };

/**
 * Whom a guest may find: who shares something with them, who is in their organizations, and who
 * is in their conversations. Null for anybody else, who finds everybody.
 */
export async function sightOf(sql: Sql, userId: string): Promise<Sight | null> {
  if (!(await isGuest(sql, userId))) return null;
  const orgs = await sql<{ id: string }>`
    select org_id as id from app_org_member where user_id = ${userId}
  `;
  const people = await sql<{ id: string }>`
    select s.owner_id as id from share_grant g join share_item s on s.id = g.share_id
      where g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()})
    union
    select b.user_id from app_org_member a join app_org_member b on b.org_id = a.org_id
      where a.user_id = ${userId}
    union
    select b.user_id from chat_member a join chat_member b on b.conversation_id = a.conversation_id
      where a.user_id = ${userId}
    union
    select c.owner_id from calendar_user_grant g join calendar c on c.id = g.calendar_id
      where g.user_id = ${userId} and c.owner_id is not null
  `;
  return {
    people: new Set(people.map((row) => row.id)),
    orgs: new Set(orgs.map((row) => row.id)),
  };
}

/** Of these people, those whom this one may find. */
export async function findable(
  sql: Sql,
  userId: string,
  ids: readonly string[],
): Promise<readonly string[]> {
  const sight = ids.length ? await sightOf(sql, userId) : null;
  return sight ? ids.filter((id) => sight.people.has(id)) : ids;
}
