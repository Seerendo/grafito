import type { Sql } from "@/lib/db";
import { ChatError, conversationFor, readLater, type Actor, type Found } from "./chat.ts";
import { notice } from "./notices.ts";
import { administeredOrgs } from "./share-admin.ts";

/**
 * Copies of the conversations, that each person keeps in their Carpeta Personal. The browser
 * writes them, as only it can open what is encrypted. Of a direct conversation anybody in it may;
 * of a group or a workspace's channel, whoever runs it, and those they authorize.
 */

/** An authorization lasts this long. */
const GIVEN_MS = 7 * 86_400_000;
const PAGE = 500;

export type BackupState = {
  /** May save it now. */
  may: boolean;
  /** Runs the conversation: answers the requests. */
  runs: boolean;
  asked: boolean;
  /** When the authorization ends, for whoever was given one. */
  until: number | null;
  requests: { userId: string; name: string; at: number }[];
};

const isSystemAdmin = async (sql: Sql, userId: string) =>
  (await sql`select 1 from app_admin where user_id = ${userId}`).length > 0;

async function runs(sql: Sql, userId: string, { kind, admin, orgId }: Found): Promise<boolean> {
  if (kind === "direct") return true;
  if (kind === "group") return admin;
  const orgs = await administeredOrgs(sql, userId, await isSystemAdmin(sql, userId));
  return orgs.includes(orgId!);
}

/** Those who can answer a request. Of a workspace nobody runs, the administrators of Grafito. */
async function runners(sql: Sql, { id, kind, orgId }: Found): Promise<string[]> {
  const rows =
    kind === "group"
      ? await sql<{ user_id: string }>`
          select user_id from chat_member where conversation_id = ${id} and role = 'admin'`
      : await sql<{ user_id: string }>`
          select g.user_id from workspace w join share_grant g on g.share_id = w.share_id
          where w.org_id = ${orgId} and g.access = 'admin'
            and (g.expires_at is null or g.expires_at > ${Date.now()})`;
  const found = rows.length ? rows : await sql<{ user_id: string }>`select user_id from app_admin`;
  return found.map((row) => row.user_id);
}

export async function backupState(sql: Sql, userId: string, id: string): Promise<BackupState> {
  const found = await conversationFor(sql, userId, id);
  const mine = await runs(sql, userId, found);
  const rows = await sql<{ user_id: string; name: string; asked_at: number; until: number | null }>`
    select r.user_id, u.name, r.asked_at, r.until from chat_backup_request r
    join "user" u on u.id = r.user_id
    where r.conversation_id = ${id} and (r.user_id = ${userId} or (${mine} and r.until is null))
    order by r.asked_at
  `;
  const own = rows.find((row) => row.user_id === userId);
  const until = own?.until ? Number(own.until) : null;
  const given = until !== null && until > Date.now();
  return {
    may: mine || given,
    runs: mine && found.kind !== "direct",
    asked: Boolean(own && own.until === null),
    until: given ? until : null,
    requests: mine
      ? rows
          .filter((row) => row.user_id !== userId && row.until === null)
          .map((row) => ({ userId: row.user_id, name: row.name, at: Number(row.asked_at) }))
      : [],
  };
}

export async function askBackup(sql: Sql, actor: Actor, id: string): Promise<void> {
  const found = await conversationFor(sql, actor.id, id);
  if (await runs(sql, actor.id, found)) return;
  const rows = await sql`
    insert into chat_backup_request (conversation_id, user_id, asked_at)
    values (${id}, ${actor.id}, ${Date.now()})
    on conflict (conversation_id, user_id) do update set asked_at = excluded.asked_at, until = null
      where chat_backup_request.until < ${Date.now()}
    returning user_id
  `;
  if (!rows.length) return;
  await notice(sql, {
    kind: "backup",
    actorId: actor.id,
    actor: actor.name,
    title: found.name,
    people: await runners(sql, found),
    target: { view: { kind: "chat", conversation: id } },
  });
}

export async function answerBackup(
  sql: Sql,
  actor: Actor,
  id: string,
  userId: string,
  yes: boolean,
): Promise<string> {
  const found = await conversationFor(sql, actor.id, id);
  if (!(await runs(sql, actor.id, found)))
    throw new ChatError("Solo quien administra la conversación puede autorizarlo.");
  const rows = yes
    ? await sql<{ name: string }>`
        update chat_backup_request r set until = ${Date.now() + GIVEN_MS} from "user" u
        where r.conversation_id = ${id} and r.user_id = ${userId} and u.id = r.user_id
        returning u.name`
    : await sql<{ name: string }>`
        delete from chat_backup_request r using "user" u
        where r.conversation_id = ${id} and r.user_id = ${userId} and u.id = r.user_id
        returning u.name`;
  if (!rows[0]) throw new ChatError("Esa petición ya no está.");
  if (yes)
    await notice(sql, {
      kind: "backup-given",
      actorId: actor.id,
      actor: actor.name,
      title: found.name,
      people: [userId],
      target: { view: { kind: "chat", conversation: id } },
    });
  return `${yes ? "Autoriza" : "Rechaza"} una copia de «${found.name}» a ${rows[0].name}`;
}

/** The messages to be saved, from the first one on. */
export async function backupPage(sql: Sql, userId: string, id: string, after: number) {
  const { may } = await backupState(sql, userId, id);
  if (!may)
    throw new ChatError("Para guardar una copia hace falta que lo autorice quien la administra.");
  return readLater(sql, userId, id, after, PAGE);
}
