import { randomUUID } from "node:crypto";
import PostalMime, { type Attachment, type Email } from "postal-mime";
import {
  isAutomatic,
  isVerified,
  newText,
  readHeaders,
  refOf,
  senderOf,
  titleOf,
  type Headers,
} from "@/domain/desk/mail";
import { translate } from "@/domain/i18n";
import { storable } from "@/domain/storable";
import { htmlToText, messageIds, riskyAttachment, safeFileName } from "@/domain/mail/message";
import type { Sql } from "@/lib/db";
import { deleteBlob, putBlob } from "@/server/blobs";
import { blockUnsafeBlob } from "@/server/clamav";
import { claimJob } from "@/server/jobs";
import { buildConnector, connectorAccount } from "@/server/mail/accounts";
import { MailError } from "@/server/mail/providers/types";
import { LEVEL, levelIn, ProjectError } from "@/server/projects/access";
import { newWorkKey } from "@/server/projects/file-keys";
import { keepWorkFile } from "@/server/projects/files";
import { addComment } from "@/server/projects/package-parts";
import { tellPeople, tellWork } from "@/server/projects/package-news";
import { extensionChosen } from "@/server/switches";
import { checkSpace } from "@/server/space";
import { queueMail } from "./outbox";
import { intakeActor, openTicket } from "./tickets";

/**
 * Mail that reaches the mailbox of a queue: a ticket, an answer in one, or nothing. The mail
 * service brings the messages, as for anybody's mailbox, and the app looks at them here. Every one
 * is looked at once, and one that cannot be taken is held with its reason instead of lost.
 */

const HOUR = 3_600_000;
/** Messages looked at in one pass; the rest wait for the next. */
const AT_ONCE = 25;
/** From one address, and in all the queue, in an hour: past it they are held. */
const FROM_ONE = 20;
const IN_ALL = 300;
/** And of senders that were not checked, so that they leave room for the others. */
const IN_ALL_UNCHECKED = 200;
const TRIES = 6;
const MAIL_BYTES = 25 * 1024 * 1024;
const FILES = 10;
const FILE_BYTES = 10 * 1024 * 1024;
const ALL_BYTES = 20 * 1024 * 1024;
/** What a queue keeps in a day of what is attached: of anybody, and once a sender is not checked. */
const DAY_BYTES = 2 * 1024 ** 3;
const DAY_BYTES_UNCHECKED = 300 * 1024 ** 2;
const LONGEST = 40_000;
/** An image inside the text this small is the logo of a signature. */
const LOGO_BYTES = 10 * 1024;

export type Queue = {
  id: string;
  account_id: string;
  project_id: string;
  intake_by: string | null;
  authserv_id: string;
  email: string;
  since: number;
  locale: string | null;
};
type Arrived = {
  id: string;
  internetId: string;
  providerId: string;
  uid: number | null;
  folder: string;
};

/** What is in the inbox since the queue has it and was not looked at, or is to be tried again. */
async function arrived(sql: Sql, queue: Queue): Promise<Arrived[]> {
  return sql<Arrived>`
    select m.id, coalesce(nullif(m.internet_message_id, ''), m.id) as "internetId",
      m.provider_message_id as "providerId", min(l.remote_uid)::float8 as uid, min(f.remote_id) as folder
    from mail_message m
    join mail_message_location l on l.message_id = m.id and l.deleted_at is null
    join mail_folder f on f.id = l.folder_id and f.special_use = 'inbox'
    left join desk_mail d on d.queue_id = ${queue.id} and d.direction = 'in'
      and d.internet_message_id = coalesce(nullif(m.internet_message_id, ''), m.id)
    where m.account_id = ${queue.account_id} and m.received_at >= ${queue.since}::bigint
      and (d.id is null or (d.outcome = 'held' and d.next_at <= ${Date.now()}::bigint))
    group by m.id order by m.received_at, m.id limit ${AT_ONCE}
  `;
}

/** Look at the mailboxes of all the queues. One that does not answer does not stop the others. */
export async function tendIntake(sql: Sql): Promise<void> {
  // With Correo off nothing is brought: what was left to try again waits for it.
  if (!(await extensionChosen(sql, "correo"))) return;
  const queues = await sql<Queue>`
    select q.id, q.project_id, q.intake_by, q.authserv_id, a.id as account_id, a.email,
      coalesce(q.mail_since, 0) as since, f.locale
    from desk_queue q join mail_account a on a.id = q.mail_account_id
    join project p on p.id = q.project_id and module_open_org('mesa', p.org_id)
    left join app_profile f on f.user_id = q.intake_by where q.state = 'on' order by q.id
  `;
  for (const queue of queues) {
    const waiting = await arrived(sql, queue);
    // One server at a time in each mailbox; the time to try again, when it does not answer.
    if (!waiting.length || !(await claimJob(sql, `desk:${queue.id}`, 2 * 60_000))) continue;
    try {
      await takeAll(sql, queue, waiting);
      await sql`delete from app_setting where key = ${`job:desk:${queue.id}`}`;
    } catch (error) {
      if (!(error instanceof MailError)) console.error("[desk]", error);
    }
  }
}

const UNREAD = "El buzón no ha dado el mensaje. Se intenta otra vez.";

async function takeAll(sql: Sql, queue: Queue, waiting: readonly Arrived[]): Promise<void> {
  const account = await connectorAccount(sql, queue.account_id);
  // Its owner sees it in Correo.
  if (!account?.secret) return;
  const connector = await buildConnector(sql, account);
  try {
    for (const message of waiting) {
      const chunks: Uint8Array[] = [];
      try {
        await connector.fetchRaw(
          {
            providerMessageId: message.providerId,
            uid: message.uid,
            folderRemoteId: message.folder,
          },
          { write: async (chunk) => void chunks.push(new Uint8Array(chunk)) },
          MAIL_BYTES,
        );
      } catch (error) {
        // Too big, or gone, is so now and later. Not answering is for all, and is tried again: this
        // one after the others, or the same one could stop them all time after time.
        if (!(error instanceof MailError) || error.kind !== "permanent") {
          if (error instanceof MailError && (error.kind === "auth" || error.kind === "expired"))
            throw error;
          const held = await note(sql, queue.id, message.internetId, "held", UNREAD);
          const wait = 5 * 60_000 * 2 ** Math.min(held?.tries ?? 1, TRIES);
          await sql`update desk_mail set next_at = ${Date.now() + wait}::bigint
            where queue_id = ${queue.id} and direction = 'in' and outcome = 'held'
              and internet_message_id = ${message.internetId}`;
          throw error;
        }
        await note(sql, queue.id, message.internetId, "held", error.message);
        continue;
      }
      await takeMail(sql, queue, message.internetId, Buffer.concat(chunks));
    }
  } finally {
    await connector.close();
  }
}

type Outcome = "ticket" | "comment" | "ignored" | "held";

/** Write down what was done with a message. Null: another server is at it, or it was done. */
async function note(
  tx: Sql,
  queueId: string,
  messageId: string,
  outcome: Outcome,
  reason = "",
  more: { packageId?: string; commentId?: string; nextAt?: number; bytes?: number } = {},
): Promise<{ tries: number } | null> {
  const [row] = await tx<{ tries: number }>`
    insert into desk_mail (id, queue_id, direction, kind, internet_message_id, package_id, comment_id,
      outcome, reason, tries, next_at, at, bytes)
    values (${randomUUID()}, ${queueId}, 'in', 'mail', ${messageId}, ${more.packageId ?? null},
      ${more.commentId ?? null}, ${outcome}, ${reason.slice(0, 300)}, 1, ${more.nextAt ?? null}::bigint,
      ${Date.now()}::bigint, ${more.bytes ?? 0}::bigint)
    on conflict (queue_id, direction, internet_message_id) do update
      set outcome = excluded.outcome, reason = excluded.reason, package_id = excluded.package_id,
        comment_id = excluded.comment_id, tries = desk_mail.tries + 1, next_at = excluded.next_at,
        at = excluded.at, bytes = excluded.bytes
      where desk_mail.outcome = 'held'
    returning tries
  `;
  return row ?? null;
}

const problem = (sql: Sql, queueId: string, text: string) =>
  sql`update desk_queue set problem = ${text} where id = ${queueId}`;

export async function takeMail(
  sql: Sql,
  queue: Queue,
  messageId: string,
  raw: Uint8Array,
): Promise<Outcome> {
  const hold = async (reason: string, nextAt?: number): Promise<Outcome> => {
    await note(sql, queue.id, messageId, "held", reason, nextAt ? { nextAt } : {});
    return "held";
  };
  let mail: Email;
  try {
    // A null character inside would keep it from being saved, each time it is tried.
    mail = storable(await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" }));
  } catch {
    return hold("No se entiende el mensaje.");
  }
  // From the source: the parser gives one of each, and the order says who wrote them.
  const headers = readHeaders(headOf(raw));
  const from = senderOf(mail.from?.address);
  if (!from) return hold("No dice bien quién lo envía.");
  if (from === queue.email.toLowerCase() || isAutomatic(headers, from)) {
    await note(sql, queue.id, messageId, "ignored", "Lo escribió un programa.");
    return "ignored";
  }
  if (!queue.intake_by || (await levelIn(sql, queue.intake_by, queue.project_id)) < LEVEL.manage) {
    await problem(
      sql,
      queue.id,
      "Quien guardó la cola ya no dirige el proyecto: lo que llega y lo que sale espera a que alguien la guarde otra vez.",
    );
    return hold("Quien guardó la cola ya no dirige el proyecto.");
  }
  const verified = isVerified(headers, queue.authserv_id, from);
  const crowd = await tooMany(sql, queue, from, verified);
  if (crowd) return hold(crowd, Date.now() + HOUR);
  const files: Files = { kept: [], out: [] };
  try {
    await keepFiles(sql, queue, mail, files, verified);
    const done = await write(sql, queue, messageId, { mail, headers, from, verified, files });
    if (!done) await dropFiles(sql, files.kept);
    else {
      const context = { sql, actor: { ...intakeActor(queue.intake_by), id: "" } };
      if (done.outcome === "comment") await tellPeople(context, done.packageId, "comment");
      tellWork(queue.project_id, done.packageId);
    }
    return done?.outcome ?? "ignored";
  } catch (error) {
    await dropFiles(sql, files.kept);
    const known = error instanceof ProjectError;
    if (!known) console.error("[desk]", error);
    const reason = known ? error.message : "No se pudo guardar.";
    const held = await note(sql, queue.id, messageId, "held", reason);
    if (held && held.tries < TRIES) {
      // Longer each time: what is down for a while, an antivirus say, loses no mail.
      await sql`update desk_mail set next_at = ${Date.now() + 5 * 60_000 * 2 ** held.tries}::bigint
        where queue_id = ${queue.id} and direction = 'in' and internet_message_id = ${messageId}`;
    } else if (held) {
      await problem(
        sql,
        queue.id,
        "Hay correos que no se han podido convertir en tickets. Al guardar la cola se intenta otra vez.",
      );
    }
    return "held";
  }
}

/** The head of the source, without what is attached. */
function headOf(raw: Uint8Array): string {
  const text = Buffer.from(raw.subarray(0, 256 * 1024)).toString("latin1");
  const end = /\r?\n\r?\n/.exec(text);
  return end ? text.slice(0, end.index) : text;
}

async function tooMany(
  sql: Sql,
  queue: Queue,
  from: string,
  verified: boolean,
): Promise<string | null> {
  const since = Date.now() - HOUR;
  const [row] = await sql<{ one: number; all: number }>`
    select (select count(*) from desk_mail m where m.queue_id = ${queue.id} and m.direction = 'in'
        and m.outcome in ('ticket', 'comment') and m.at > ${since}::bigint)::int as all,
      (select count(*) from desk_mail m join desk_ticket t on t.package_id = m.package_id
        join desk_requester r on r.id = t.requester_id where m.queue_id = ${queue.id}
        and m.direction = 'in' and r.email = ${from} and m.at > ${since}::bigint)::int as one
  `;
  if (Number(row!.one) >= FROM_ONE) return "Esa dirección ha escrito demasiado en una hora.";
  return Number(row!.all) >= (verified ? IN_ALL : IN_ALL_UNCHECKED)
    ? "Han llegado demasiados correos en una hora."
    : null;
}

type Kept = { key: string; name: string; mime: string; size: number };
type Files = { kept: Kept[]; out: string[] };

/** Store what is attached, checked as any upload. What stays out is said in the ticket. */
async function keepFiles(
  sql: Sql,
  queue: Queue,
  mail: Email,
  { kept, out }: Files,
  verified: boolean,
): Promise<void> {
  if (!mail.attachments.length) return;
  const [today] = await sql<{ bytes: number }>`
    select coalesce(sum(bytes), 0)::float8 as bytes from desk_mail
    where queue_id = ${queue.id} and direction = 'in' and at > ${Date.now() - 24 * HOUR}::bigint
  `;
  const room = (verified ? DAY_BYTES : DAY_BYTES_UNCHECKED) - Number(today!.bytes);
  let total = 0;
  for (const file of mail.attachments) {
    const bytes = bytesOf(file);
    const inside = file.disposition === "inline" || file.related;
    if (inside && file.mimeType.startsWith("image/") && bytes.byteLength < LOGO_BYTES) continue;
    const name = safeFileName(file.filename ?? "", "adjunto");
    total += bytes.byteLength;
    if (
      kept.length >= FILES ||
      bytes.byteLength > FILE_BYTES ||
      total > Math.min(ALL_BYTES, room) ||
      riskyAttachment(name) ||
      (await checkSpace(sql, {
        ownerId: queue.intake_by!,
        portfolioId: null,
        uploaderId: queue.intake_by!,
        bytes: bytes.byteLength,
      }))
    ) {
      out.push(name);
      continue;
    }
    const key = newWorkKey(queue.intake_by!);
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)
      ? file.mimeType
      : "application/octet-stream";
    await putBlob(sql, key, bytes, mime);
    // It takes away what it refuses.
    const blocked = await blockUnsafeBlob(sql, key);
    if (blocked && blocked.status >= 500) throw new ProjectError(blocked.message);
    if (blocked) out.push(name);
    else kept.push({ key, name, mime, size: bytes.byteLength });
  }
}

const bytesOf = (file: Attachment): Uint8Array =>
  typeof file.content === "string"
    ? new TextEncoder().encode(file.content)
    : new Uint8Array(file.content);

async function dropFiles(sql: Sql, files: readonly Kept[]): Promise<void> {
  for (const { key } of files) await deleteBlob(sql, key).catch(() => undefined);
}

/** The ticket or the comment, its files and the note of its mail, all or nothing. */
async function write(
  sql: Sql,
  queue: Queue,
  messageId: string,
  {
    mail,
    headers,
    from,
    verified,
    files,
  }: {
    mail: Email;
    headers: Headers;
    from: string;
    verified: boolean;
    files: Files;
  },
): Promise<{ outcome: "ticket" | "comment"; packageId: string } | null> {
  const actor = intakeActor(queue.intake_by!);
  const text = textOf(mail);
  const tr = (words: string, vars?: Record<string, string>) =>
    translate(queue.locale === "en" ? "en" : "es", words, vars);
  return sql.transaction(async (tx) => {
    // Two servers with the same message: the second waits here and finds it done.
    await tx`select pg_advisory_xact_lock(hashtext(${`desk ${queue.id} ${messageId}`}))`;
    const [before] = await tx`
      select 1 from desk_mail where queue_id = ${queue.id} and direction = 'in'
        and internet_message_id = ${messageId} and outcome <> 'held'
    `;
    if (before) return null;
    const known = await threadOf(tx, queue, headers, mail.subject ?? "", from, verified);
    const said = (body: string) =>
      files.out.length
        ? `${body}\n\n(${tr("No se guardaron estos adjuntos: {0}", { 0: files.out.join(", ") })})`
        : body;
    let packageId: string;
    let commentId: string | undefined;
    if (known) {
      packageId = known.packageId;
      const body = said(newText(text)) || `(${tr("sin texto")})`;
      const asked = { body, replyTo: null, public: true, requesterId: known.requesterId };
      commentId = (await addComment(tx, actor, packageId, asked)).commentId;
    } else {
      const made = await openTicket(tx, actor, {
        queueId: queue.id,
        email: from,
        name: mail.from?.name ?? "",
        title: titleOf(mail.subject ?? "") || `(${tr("sin asunto")})`,
        description: said(text),
        channel: "mail",
        verified,
      });
      packageId = made.id;
    }
    for (const file of files.kept)
      await keepWorkFile(tx, actor, { ...file, packageId, evidence: false });
    await note(tx, queue.id, messageId, known ? "comment" : "ticket", "", {
      packageId,
      bytes: files.kept.reduce((sum, file) => sum + file.size, 0),
      ...(commentId ? { commentId } : {}),
    });
    if (!known) await queueMail(tx, { packageId, kind: "ack" });
    return { outcome: known ? "comment" : "ticket", packageId };
  });
}

/** Plain text only: neither the HTML of a mail nor what it would bring is kept. */
function textOf(mail: Email): string {
  const text = mail.text?.trim() || htmlToText(mail.html ?? "");
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}\n\n(…)` : text;
}

/**
 * The ticket a mail answers. It names a mail of ours, whose id only who got it knows; or our
 * reference is in its subject, which anybody may write, and then its sender has to be checked. In
 * both cases it has to come from who asked: anybody else opens a ticket of their own.
 */
async function threadOf(
  tx: Sql,
  queue: Queue,
  headers: Headers,
  subject: string,
  from: string,
  verified: boolean,
): Promise<{ packageId: string; requesterId: string } | null> {
  const named = headers
    .filter(({ key }) => key === "in-reply-to" || key === "references")
    .flatMap(({ value }) => messageIds(value))
    .slice(-50);
  const ref = verified ? refOf(subject) : null;
  const [row] = await tx<{ id: string; requester_id: string }>`
    select w.id, t.requester_id from desk_ticket t join work_package w on w.id = t.package_id
    join desk_requester r on r.id = t.requester_id
    where w.project_id = ${queue.project_id} and w.deleted_at is null and r.email = ${from} and (
      exists (select 1 from desk_mail m where m.package_id = w.id and m.direction = 'out'
        and lower(m.internet_message_id) = any(string_to_array(${named.join("\n")}, E'\\n')))
      or (w.number = ${ref?.number ?? null}::bigint and exists (select 1 from project_code c
        where c.project_id = w.project_id and c.code = ${ref?.code ?? null})))
    order by exists (select 1 from desk_mail m where m.package_id = w.id and m.direction = 'out'
      and lower(m.internet_message_id) = any(string_to_array(${named.join("\n")}, E'\\n'))) desc
    limit 1
  `;
  return row ? { packageId: row.id, requesterId: row.requester_id } : null;
}
