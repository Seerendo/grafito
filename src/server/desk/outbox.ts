import { randomUUID } from "node:crypto";
import { stricter, type Level } from "@/domain/classification";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";

/** The mails that wait to go out of the service desk: written here, and sent by mail-out.ts. */

export type DeskMail = "ack" | "reply" | "survey";

const MINUTE = 60_000;
/** One acknowledgement for each person in this time: two programs that answer each other stop. */
const ACK_EVERY = 10 * MINUTE;

export const publicUrl = () => (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
export const newMessageId = () =>
  `<desk.${randomUUID()}@${/^https?:\/\/([^/:]+)/.exec(publicUrl())?.[1] ?? "grafito"}>`;

/**
 * Leave a mail to be sent when this is kept. What nobody writes goes only to an address that was
 * checked, or that a person wrote down: Grafito does not write to who did not ask.
 */
export async function queueMail(
  tx: Sql,
  mail: { packageId: string; kind: DeskMail; commentId?: string },
): Promise<void> {
  const now = Date.now();
  await tx`
    insert into desk_mail (id, queue_id, direction, kind, internet_message_id, package_id, comment_id,
      outcome, next_at, at)
    select ${randomUUID()}, t.queue_id, 'out', ${mail.kind}, ${newMessageId()}, t.package_id,
      ${mail.commentId ?? null}, 'waiting', ${now}::bigint, ${now}::bigint
    from desk_ticket t join desk_requester r on r.id = t.requester_id
    where t.package_id = ${mail.packageId} and r.email is not null
      and (${mail.kind} = 'reply' or (t.verified and r.email !~ '^(no-?reply|do-?not-?reply)@'))
      and (${mail.kind} <> 'ack' or not exists (
        select 1 from desk_mail m join desk_ticket o on o.package_id = m.package_id
        where o.requester_id = t.requester_id and m.kind = 'ack' and m.at > ${now - ACK_EVERY}::bigint))
  `;
}

export const CLOSED = "Su clasificación no deja que salga nada: respóndele por otro medio.";

/** Whoever asked has a link and gets mails: what may not have a public link has none of it. */
export async function mayGoOut(sql: Sql, packageId: string): Promise<boolean> {
  const [row] = await sql<{ own: Level | null; project: Level }>`
    select w.level as own, p.level as project from work_package w
    join project p on p.id = w.project_id where w.id = ${packageId}
  `;
  if (!row) return false;
  return (await readPolicy(sql))[stricter(row.own ?? row.project, row.project)].publicLink;
}

/** One mail for each ticket that was closed and whose address was checked: how it went. */
export async function askHowItWent(sql: Sql, now = Date.now()): Promise<void> {
  const rows = await sql<{ id: string }>`
    select w.id from work_package w join desk_ticket t on t.package_id = w.id
    join work_choice s on s.id = w.status_id
    join project p on p.id = w.project_id and module_open_org('mesa', p.org_id)
    where w.closed_at > ${now - 24 * 60 * MINUTE}::bigint and w.closed_at < ${now - 5 * MINUTE}::bigint
      and s.category = 'done' and w.deleted_at is null and t.verified and t.rating is null
      and not exists (select 1 from desk_mail m where m.package_id = w.id and m.kind = 'survey')
    limit 100
  `;
  for (const { id } of rows) await queueMail(sql, { packageId: id, kind: "survey" });
}
