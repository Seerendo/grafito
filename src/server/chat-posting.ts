import type { Posting } from "@/domain/chat";
import type { Sql } from "@/lib/db";
import { ChatError, type Actor } from "./chat.ts";
import { administeredOrgs } from "./share-admin.ts";

/**
 * Who may write in the channel of a workspace. Whoever runs the workspace says it, and so does a
 * system administrator, who need not be in the channel: for everybody, and for one person apart.
 * It is enforced where messages are written (requirePosting in chat.ts).
 */

const EVERYBODY = "";
const MAX_PEOPLE = 200;

export type PostingPerson = {
  id: string;
  name: string;
  loginName: string;
  /** Runs the workspace: always writes. */
  admin: boolean;
  /** What was said for this person; null, the same as everybody. */
  own: Posting | null;
};
export type PostingState = {
  name: string;
  everybody: Posting;
  people: PostingPerson[];
  total: number;
};
/** The channel by itself, or by the organization whose workspace it is. */
export type PostingPlace = { conversationId: string } | { orgId: string };

async function channelFor(sql: Sql, userId: string, place: PostingPlace) {
  const rows =
    "orgId" in place
      ? await sql<{ id: string; org_id: string; name: string }>`
          select c.id, c.org_id, o.name from chat_conversation c join app_org o on o.id = c.org_id
          where c.kind = 'space' and c.org_id = ${place.orgId}`
      : await sql<{ id: string; org_id: string; name: string }>`
          select c.id, c.org_id, o.name from chat_conversation c join app_org o on o.id = c.org_id
          where c.kind = 'space' and c.id = ${place.conversationId}`;
  const channel = rows[0];
  const system = await sql`
    select 1 from app_admin where user_id = ${userId}
    union all select 1 from app_user_role where user_id = ${userId} and role_id = 'admin'
  `;
  const runs = channel && (await administeredOrgs(sql, userId, system.length > 0));
  if (!channel || !runs?.includes(channel.org_id))
    throw new ChatError("Solo quien administra el espacio de trabajo puede cambiarlo.");
  return { id: channel.id, orgId: channel.org_id, name: channel.name };
}

/** What is said now, and the people of the channel whose name has `query`. */
export async function readPosting(
  sql: Sql,
  userId: string,
  place: PostingPlace,
  query = "",
): Promise<PostingState> {
  const { id, orgId, name } = await channelFor(sql, userId, place);
  const like = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`;
  const [said, rows] = await Promise.all([
    sql<{ posting: Posting }>`
      select posting from chat_posting where conversation_id = ${id} and user_id = ${EVERYBODY}
    `,
    sql<{
      id: string;
      name: string;
      login: string | null;
      admin: unknown;
      own: Posting | null;
      total: number;
    }>`
      with recursive tree(id) as (
        select id from app_org where id = ${orgId}
        union
        select o.id from app_org o join tree t on o.parent_id = t.id
      ),
      everyone(id) as (select distinct m.user_id from app_org_member m join tree t on t.id = m.org_id)
      select u.id, u.name, coalesce(r.login_name, a.login_name) as login, p.posting as own,
        (
          a.user_id is not null or coalesce(r.role_id = 'admin', false) or exists (
            select 1 from workspace w join share_grant g on g.share_id = w.share_id
            where w.org_id = ${orgId} and g.user_id = u.id and g.access = 'admin'
              and (g.expires_at is null or g.expires_at > ${Date.now()}::bigint)
          )
        ) as admin,
        (select count(*)::int from everyone) as total
      from everyone e join "user" u on u.id = e.id
      left join app_user_role r on r.user_id = u.id
      left join app_admin a on a.user_id = u.id
      left join chat_posting p on p.conversation_id = ${id} and p.user_id = u.id
      where concat_ws(' ', u.name, r.login_name, a.login_name) ilike ${like}
      order by (p.posting is null), u.name, u.id limit ${MAX_PEOPLE}
    `,
  ]);
  return {
    name,
    everybody: said[0]?.posting ?? "all",
    people: rows.map((row) => ({
      id: row.id,
      name: row.name.trim() || row.login || "",
      loginName: row.login ?? "",
      admin: row.admin === true || row.admin === "t",
      own: row.own,
    })),
    total: Number(rows[0]?.total ?? 0),
  };
}

const WORDS: Record<Posting, string> = {
  read: "solo leer",
  write: "escribir",
  all: "escribir y adjuntar",
};

/** Say it for a person, or for everybody (null); null takes away what was said for them. */
export async function setPosting(
  sql: Sql,
  actor: Actor,
  place: PostingPlace,
  person: string | null,
  posting: Posting | null,
): Promise<{ id: string; orgId: string; said: string }> {
  const { id, orgId, name } = await channelFor(sql, actor.id, place);
  let whom = "todos";
  if (person !== null) {
    const rows = await sql<{ name: string }>`
      with recursive tree(id) as (
        select id from app_org where id = ${orgId}
        union
        select o.id from app_org o join tree t on o.parent_id = t.id
      )
      select u.name from "user" u where u.id = ${person}
        and exists (select 1 from app_org_member m join tree t on t.id = m.org_id where m.user_id = u.id)
    `;
    if (!rows[0]) throw new ChatError("Esa persona no es de la organización.");
    whom = rows[0].name;
  }
  if (posting === null || (person === null && posting === "all"))
    await sql`
      delete from chat_posting
      where conversation_id = ${id} and user_id = ${person ?? EVERYBODY}
    `;
  else
    await sql`
      insert into chat_posting (conversation_id, user_id, posting)
      values (${id}, ${person ?? EVERYBODY}, ${posting})
      on conflict (conversation_id, user_id) do update set posting = excluded.posting
    `;
  return {
    id,
    orgId,
    said: `En el canal de «${name}», ${whom}: ${posting ? WORDS[posting] : "lo mismo que todos"}`,
  };
}
