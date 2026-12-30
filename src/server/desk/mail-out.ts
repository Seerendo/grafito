import MailComposer from "nodemailer/lib/mail-composer";
import { translate, type Locale } from "@/domain/i18n";
import { CUT } from "@/domain/desk/mail";
import { formatRef } from "@/domain/projects/refs";
import { escapeHtml } from "@/domain/vault/markdown";
import type { Sql } from "@/lib/db";
import { decrypt } from "@/server/crypto";
import { mailReady, readMailSettings, sendMail, type Mail } from "@/server/mail";
import { buildConnector, connectorAccount } from "@/server/mail/accounts";
import { LEVEL, levelIn } from "@/server/projects/access";
import { CLOSED, mayGoOut, newMessageId, publicUrl, type DeskMail } from "./outbox";

/**
 * What the service desk sends to whoever asked. It waits in desk_mail, written with what causes it,
 * and goes out of the mailbox of its queue, or of the mail of the installation for a queue without
 * one. A mail has its own comment and nothing else: neither what is internal nor what was said before.
 */

const MINUTE = 60_000;
/** How long whoever sends one has it for; if they fall, another sends it, with the same id. */
const LEASE = 5 * MINUTE;
const TRIES = 6;
/** How long what nobody answers for waits until it is looked at again. */
const HOUR = 60 * MINUTE;
const AT_ONCE = 10;

type Waiting = {
  id: string;
  kind: DeskMail;
  tries: number;
  message_id: string;
  package_id: string;
  queue_id: string;
  project_id: string;
  intake_by: string | null;
  comment_id: string | null;
  mail_account_id: string | null;
  queue: string;
  code: string;
  number: number;
  title: string;
  trashed: boolean;
  email: string | null;
  link_sealed: string;
  body: string | null;
  author: string | null;
  locale: string | null;
  earlier: string[];
  answers: string | null;
};

const NOBODY =
  "Quien guardó la cola ya no dirige el proyecto: lo que llega y lo que sale espera a que alguien la guarde otra vez.";

/** What never goes, however many times it is tried. */
class Never extends Error {}

/** Send what waits. Several servers may look at once: each takes its own. */
export async function sendDesk(sql: Sql, now = Date.now()): Promise<number> {
  const taken = await sql<{ id: string }>`
    update desk_mail set next_at = ${now + LEASE}::bigint, tries = tries + 1
    where id in (select m.id from desk_mail m join desk_queue q on q.id = m.queue_id
      join project p on p.id = q.project_id and module_open_org('mesa', p.org_id)
      where m.outcome = 'waiting' and m.next_at <= ${now}::bigint
      order by m.next_at limit ${AT_ONCE} for update of m skip locked)
    returning id
  `;
  for (const { id } of taken) await sendOne(sql, id, now);
  return taken.length;
}

async function sendOne(sql: Sql, id: string, now: number): Promise<void> {
  const [row] = await sql<Waiting>`
    select m.id, m.kind, m.tries, m.internet_message_id as message_id, m.package_id, m.comment_id,
      q.mail_account_id, q.name as queue, c.code, w.number,
      coalesce(t.asked_title, w.title) as title, q.id as queue_id, w.project_id, q.intake_by, w.deleted_at is not null as trashed,
      r.email, t.link_sealed, o.author_name as author,
      case when o.public and o.deleted_at is null then o.body end as body, f.locale,
      (select coalesce(array_agg(e.internet_message_id order by e.at), '{}') from (
        select internet_message_id, at from desk_mail where package_id = m.package_id and id <> m.id
          and outcome in ('ticket', 'comment', 'sent') order by at desc limit 10) e) as earlier,
      (select e.internet_message_id from desk_mail e where e.package_id = m.package_id
        and e.direction = 'in' order by e.at desc limit 1) as answers
    from desk_mail m join desk_queue q on q.id = m.queue_id join work_package w on w.id = m.package_id
    join project_code c on c.project_id = w.project_id and c.current
    join desk_ticket t on t.package_id = w.id join desk_requester r on r.id = t.requester_id
    left join work_comment o on o.id = m.comment_id
    left join app_profile f on f.user_id = q.intake_by
    where m.id = ${id} and m.outcome = 'waiting'
  `;
  const end = (outcome: "sent" | "failed", reason: string) => sql`
    update desk_mail set outcome = ${outcome}, reason = ${reason}, next_at = null, at = ${now}::bigint
    where id = ${id} and outcome = 'waiting'
  `;
  if (!row) {
    await end("failed", "El ticket ya no existe.");
    return;
  }
  try {
    if (!row.email) throw new Never("Sus datos se borraron.");
    if (row.trashed) throw new Never("El ticket está en la papelera.");
    if (row.kind === "reply" && row.body === null)
      throw new Never("El comentario se eliminó antes de enviarlo.");
    if (!(await mayGoOut(sql, row.package_id))) throw new Never(CLOSED);
    // It goes out of their mailbox, or in their name: only while they answer for the queue.
    if (!row.intake_by || (await levelIn(sql, row.intake_by, row.project_id)) < LEVEL.manage) {
      await sql`update desk_queue set problem = ${NOBODY} where id = ${row.queue_id}`;
      await sql`
        update desk_mail set reason = ${NOBODY}, tries = tries - 1, next_at = ${now + HOUR}::bigint
        where id = ${id} and outcome = 'waiting'
      `;
      return;
    }
    await deliver(sql, row.mail_account_id, row.queue, row.email, written(row));
    await end("sent", "");
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 300) : "";
    if (error instanceof Never || row.tries >= TRIES) await end("failed", reason);
    else
      await sql`
        update desk_mail set reason = ${reason}, next_at = ${now + MINUTE * 2 ** row.tries}::bigint
        where id = ${id} and outcome = 'waiting'
      `;
  }
}

const localeOf = (locale: string | null): Locale => (locale === "en" ? "en" : "es");

function written(row: Waiting): Omit<Mail, "to"> {
  const tr = (text: string, vars?: Record<string, string | number>) =>
    translate(localeOf(row.locale), text, vars);
  const ref = formatRef(row.code, Number(row.number));
  const link = `${publicUrl()}/desk/t/${decrypt(row.link_sealed)}`;
  const answer = row.mail_account_id
    ? tr("Puedes responder a este correo o en el enlace.")
    : tr("Responde en el enlace: a este correo no llega nada.");
  const [text, after] = {
    ack: [
      [tr("Hemos recibido tu solicitud. Te escribiremos por aquí."), row.title].join("\n\n"),
      answer,
    ],
    reply: [[row.body ?? "", `${row.author} · ${row.queue}`].join("\n\n"), answer],
    survey: [
      [tr("Hemos cerrado tu solicitud."), row.title].join("\n\n"),
      tr("En el enlace puedes decirnos qué tal te atendimos, o responder si no está resuelto."),
    ],
  }[row.kind];
  return {
    subject: `[${ref}] ${row.title}`.replace(/\s+/g, " ").slice(0, 250),
    ...letter(text!, after!, link, tr("Ver la solicitud"), Boolean(row.mail_account_id)),
    messageId: row.message_id,
    ...(row.answers ? { inReplyTo: row.answers } : {}),
    ...(row.earlier.length ? { references: row.earlier.join(" ") } : {}),
  };
}

/** The same in text and in HTML, with nothing brought from outside. */
function letter(text: string, after: string, link: string, label: string, cut: boolean) {
  const top = cut ? `${CUT}\n\n` : "";
  return {
    text: `${top}${text}\n\n--\n${after}\n${label}: ${link}\n`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#1d1b18">${
      cut ? `<p style="color:#8a8378;font-size:12px">${escapeHtml(CUT)}</p>` : ""
    }<div style="white-space:pre-wrap">${escapeHtml(text)}</div><p style="color:#6b655c;font-size:13px;border-top:1px solid #e4dfd6;padding-top:12px">${escapeHtml(after)}<br><a href="${escapeHtml(link)}">${escapeHtml(label)}</a></p></div>`,
  };
}

/** A machine wrote it (RFC 3834): no other machine should answer. */
const HEADERS = { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" };

async function deliver(
  sql: Sql,
  accountId: string | null,
  name: string,
  to: string,
  mail: Omit<Mail, "to">,
): Promise<void> {
  const whole = { ...mail, to, headers: HEADERS };
  if (!accountId) {
    if (!mailReady(await readMailSettings(sql)))
      throw new Error("La cola no tiene buzón y el correo de Grafito no está configurado.");
    return sendMail(sql, whole);
  }
  const account = await connectorAccount(sql, accountId);
  if (!account?.secret) throw new Error("El buzón de la cola está desconectado.");
  const raw = await new MailComposer({
    ...whole,
    from: { name, address: account.email },
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build();
  const connector = await buildConnector(sql, account);
  try {
    await connector.send({ raw, from: account.email, recipients: [to] });
  } finally {
    await connector.close();
  }
}

/** The link that confirms an address, sent at once: it is kept nowhere. */
export async function sendConfirm(
  sql: Sql,
  mail: { queueId: string; email: string; link: string },
): Promise<void> {
  const [queue] = await sql<{
    name: string;
    mail_account_id: string | null;
    locale: string | null;
  }>`
    select q.name, q.mail_account_id, f.locale from desk_queue q
    left join app_profile f on f.user_id = q.intake_by where q.id = ${mail.queueId}
  `;
  if (!queue) return;
  const tr = (text: string, vars?: Record<string, string | number>) =>
    translate(localeOf(queue.locale), text, vars);
  await deliver(sql, queue.mail_account_id, queue.name, mail.email, {
    subject: tr("Confirma tu solicitud: {0}", { 0: queue.name }).slice(0, 250),
    ...letter(
      tr("Alguien escribió esta dirección para pedir algo en {0}. Si fuiste tú, confírmalo.", {
        0: queue.name,
      }),
      tr("El enlace vale 24 horas. Si no fuiste tú, no hagas nada: no se guarda."),
      mail.link,
      tr("Confirmar la solicitud"),
      false,
    ),
    messageId: newMessageId(),
  });
}
