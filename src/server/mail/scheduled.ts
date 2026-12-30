import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { backoffMs } from "@/domain/mail/policy";
import { recordAudit } from "@/server/audit";
import { extensionActive } from "@/server/extensions";
import { allows, readUserProfile, type UserProfile } from "@/server/profile";
import { logEvent } from "@/server/telemetry";
import { discardUploads, sendMessage, type SendInput } from "./compose";
import { MailError } from "./providers/types";

/**
 * Mail written now to go out at a time the person chose (mail_scheduled, migration 0071). The
 * mail-sync worker sends it: it takes a message with one statement, so two workers never send it
 * twice and it cannot be cancelled once it is going out. What the person may attach is checked
 * again at that moment. A failure of the network is tried again; when it is not known whether it
 * went out (the worker died in the middle), it is never sent again on its own.
 */

export type ScheduledState = "waiting" | "sending" | "sent" | "failed" | "cancelled";
export type ScheduledView = {
  id: string;
  accountId: string;
  accountEmail: string;
  subject: string;
  recipients: string;
  sendAt: number;
  state: ScheduledState;
  error: string;
};

export const MAX_WAITING = 500;
const MAX_AHEAD_MS = 2 * 366 * 86_400_000;
const MAX_LATE_MS = 86_400_000;
const MAX_ATTEMPTS = 8;
/** A send whose worker stopped saying it was alive for this long is not known to have gone out. */
const LOST_MS = 5 * 60_000;
const ALIVE_MS = 60_000;
const KEEP_MS = 180 * 86_400_000;

function checkedTime(sendAt: number): number {
  const now = Date.now();
  if (!Number.isSafeInteger(sendAt) || sendAt < now + 30_000)
    throw new MailError("permanent", "Elige una hora que aún no haya pasado.");
  if (sendAt > now + MAX_AHEAD_MS)
    throw new MailError("permanent", "Se puede programar como mucho a dos años.");
  return sendAt;
}

/** Keep a message to be sent later. Everything that would stop it is checked now. */
export async function scheduleMessage(
  sql: Sql,
  userId: string,
  profile: UserProfile,
  input: SendInput,
  sendAt: number,
): Promise<string> {
  checkedTime(sendAt);
  await sendMessage(sql, userId, profile, input, { check: true });
  const id = randomUUID();
  const now = Date.now();
  const to = [...input.to, ...input.cc, ...input.bcc].map((item) => item.trim()).filter(Boolean);
  const rows = await sql`
    insert into mail_scheduled (id, user_id, account_id, subject, recipients, payload, message_id,
      send_at, created_at, updated_at)
    select ${id}, ${userId}, ${input.accountId}, ${input.subject.trim().slice(0, 500)},
      ${to.join(", ").slice(0, 2000)}, ${JSON.stringify(input)}, ${`<${randomUUID()}@grafito>`},
      ${sendAt}::bigint, ${now}::bigint, ${now}::bigint
    where (select count(*) from mail_scheduled where user_id = ${userId} and state = 'waiting')
      < ${MAX_WAITING}
    returning id
  `;
  if (!rows.length)
    throw new MailError("permanent", `Como mucho ${MAX_WAITING} correos programados a la vez.`);
  return id;
}

type Row = {
  id: string;
  account_id: string;
  email: string;
  subject: string;
  recipients: string;
  send_at: unknown;
  state: ScheduledState;
  error: string;
};

const view = (row: Row): ScheduledView => ({
  id: row.id,
  accountId: row.account_id,
  accountEmail: row.email,
  subject: row.subject,
  recipients: row.recipients,
  sendAt: Number(row.send_at),
  state: row.state,
  error: row.error,
});

/** What is still to go out, or could not. */
export async function listScheduled(sql: Sql, userId: string): Promise<ScheduledView[]> {
  const rows = await sql<Row>`
    select s.id, s.account_id, a.email, s.subject, s.recipients, s.send_at, s.state, s.error
    from mail_scheduled s join mail_account a on a.id = s.account_id
    where s.user_id = ${userId} and s.payload <> '' and s.state <> 'sent'
    order by s.send_at limit 1000
  `;
  return rows.map(view);
}

/** For the calendar: what goes out between two times, and what already went. */
export async function scheduledBetween(
  sql: Sql,
  userId: string,
  from: number,
  to: number,
): Promise<ScheduledView[]> {
  const rows = await sql<Row>`
    select s.id, s.account_id, a.email, s.subject, s.recipients, s.send_at, s.state, s.error
    from mail_scheduled s join mail_account a on a.id = s.account_id
    where s.user_id = ${userId} and s.send_at >= ${from} and s.send_at < ${to}
      and s.state <> 'cancelled'
    order by s.send_at limit 1000
  `;
  return rows.map(view);
}

/** Those that could not go out and the person has not been told about; told once. */
export async function takeFailures(sql: Sql, userId: string): Promise<ScheduledView[]> {
  const rows = await sql<Row>`
    update mail_scheduled s set seen = true from mail_account a
    where a.id = s.account_id and s.user_id = ${userId} and s.state = 'failed' and not s.seen
    returning s.id, s.account_id, a.email, s.subject, s.recipients, s.send_at, s.state, s.error
  `;
  return rows.map(view);
}

const GOING = "Ese correo ya salió o está saliendo.";

/**
 * Stop a message that has not gone out. It stays in the account's Drafts; if the account does
 * not answer, it stays here, to schedule it again or delete it.
 */
export async function cancelScheduled(
  sql: Sql,
  userId: string,
  profile: UserProfile,
  id: string,
): Promise<{ draft: boolean }> {
  const rows = await sql<{ payload: string }>`
    update mail_scheduled set state = 'cancelled', error = '', updated_at = ${Date.now()}
    where id = ${id} and user_id = ${userId} and state = 'waiting' returning payload
  `;
  if (!rows[0]) throw new MailError("permanent", GOING);
  try {
    const input = JSON.parse(rows[0].payload) as SendInput;
    await sendMessage(sql, userId, profile, input, { draft: true });
  } catch (error) {
    logEvent("mail.scheduled.draft", {
      error: error instanceof Error ? error.message.slice(0, 200) : "?",
    });
    return { draft: false };
  }
  await sql`update mail_scheduled set payload = '' where id = ${id} and state = 'cancelled'`;
  return { draft: true };
}

/** Another time for a message still here; null: now. */
export async function rescheduleMessage(
  sql: Sql,
  userId: string,
  id: string,
  sendAt: number | null,
): Promise<void> {
  const at = sendAt === null ? Date.now() : checkedTime(sendAt);
  const rows = await sql`
    update mail_scheduled set state = 'waiting', send_at = ${at}, retry_at = null, attempts = 0,
      error = '', seen = false, updated_at = ${Date.now()}
    where id = ${id} and user_id = ${userId} and payload <> ''
      and state in ('waiting', 'failed', 'cancelled')
    returning id
  `;
  if (!rows.length) throw new MailError("permanent", GOING);
  if (sendAt === null) await sql`select pg_notify('mail_job', 'scheduled')`.catch(() => undefined);
}

/** Forget a message that failed or was cancelled, and the files that were only for it. */
export async function removeScheduled(sql: Sql, userId: string, id: string): Promise<void> {
  const rows = await sql<{ payload: string }>`
    delete from mail_scheduled
    where id = ${id} and user_id = ${userId} and state in ('failed', 'cancelled')
    returning payload
  `;
  if (!rows[0]) throw new MailError("permanent", GOING);
  if (!rows[0].payload) return;
  const input = JSON.parse(rows[0].payload) as SendInput;
  await discardUploads(
    sql,
    userId,
    input.uploads.map((item) => item.key),
  );
}

// ── The worker's side ────────────────────────────────────────────────────────────

export type DueMessage = {
  id: string;
  user_id: string;
  account_id: string;
  payload: string;
  message_id: string;
  send_at: unknown;
  attempts: number;
};

/** Take the next message whose time has come. Only one worker gets each. */
export async function claimScheduled(sql: Sql, now = Date.now()): Promise<DueMessage | null> {
  const rows = await sql<DueMessage>`
    update mail_scheduled set state = 'sending', attempts = attempts + 1, updated_at = ${now}
    where id = (
      select id from mail_scheduled
      where state = 'waiting' and coalesce(retry_at, send_at) <= ${now}
        and module_open('correo', user_id)
      order by coalesce(retry_at, send_at) limit 1 for update skip locked
    )
    returning id, user_id, account_id, payload, message_id, send_at, attempts
  `;
  return rows[0] ?? null;
}

/** The kinds of failure that may pass on their own. */
const PASSING = new Set(["connection", "rate_limited", "temporary"]);

export async function sendScheduled(
  sql: Sql,
  due: DueMessage,
  send: typeof sendMessage = sendMessage,
): Promise<ScheduledState> {
  const alive = setInterval(
    () =>
      void sql`update mail_scheduled set updated_at = ${Date.now()}
        where id = ${due.id} and state = 'sending'`.catch(() => undefined),
    ALIVE_MS,
  );
  let gone = false;
  try {
    if (Date.now() - Number(due.send_at) > MAX_LATE_MS)
      throw new MailError(
        "permanent",
        "No salió a su hora: el servicio de correo estuvo detenido más de un día.",
      );
    const profile = await readUserProfile(sql, due.user_id);
    if (!allows(profile, "mailbox.use"))
      throw new MailError("permanent", "Tu rol ya no permite usar el correo.");
    if (!(await extensionActive(sql, "correo")))
      throw new MailError("temporary", "El correo no está disponible.");
    const input = JSON.parse(due.payload) as SendInput;
    const sent = await send(sql, due.user_id, profile, input, {
      messageId: due.message_id,
      // From here on it is out: nothing that fails later may send it again.
      onSent: async () => {
        gone = true;
        await markSent(sql, due.id);
      },
    });
    await recordAudit(sql, {
      actorId: due.user_id,
      actorName: profile.loginName,
      action: "mail.send",
      outcome: "ok",
      area: "Correo",
      target: due.account_id,
      detail: `Envía un correo programado a ${sent.recipients} destinatarios`,
    });
    return "sent";
  } catch (error) {
    if (gone) {
      logEvent("mail.scheduled.after", { error: error instanceof Error ? error.message : "?" });
      await markSent(sql, due.id).catch(() => undefined);
      return "sent";
    }
    const mail =
      error instanceof MailError ? error : new MailError("temporary", "Error inesperado.");
    const now = Date.now();
    const again = PASSING.has(mail.kind) && due.attempts < MAX_ATTEMPTS;
    logEvent("mail.scheduled.error", { id: due.id, error: mail.kind, attempt: due.attempts });
    await sql`
      update mail_scheduled set state = ${again ? "waiting" : "failed"},
        error = ${mail.message.slice(0, 500)}, updated_at = ${now},
        retry_at = ${
          again
            ? now + backoffMs(due.attempts, Math.random(), mail.retryAfterMs, 20_000, 1_800_000)
            : null
        }
      where id = ${due.id} and state = 'sending'
    `;
    return again ? "waiting" : "failed";
  } finally {
    clearInterval(alive);
  }
}

/** Sent: its content is in the account's Sent folder, so it is not kept here too. */
async function markSent(sql: Sql, id: string): Promise<void> {
  await sql`
    update mail_scheduled set state = 'sent', payload = '', error = '', retry_at = null,
      updated_at = ${Date.now()}
    where id = ${id}
  `;
}

/** Sends cut in the middle, and old ones that are over. */
export async function sweepScheduled(sql: Sql, now = Date.now()): Promise<void> {
  await sql`
    update mail_scheduled set state = 'failed', updated_at = ${now},
      error = 'El envío se interrumpió y no se sabe si llegó a salir. Revisa Enviados.'
    where state = 'sending' and updated_at < ${now - LOST_MS}
  `;
  await sql`
    delete from mail_scheduled where id in (
      select id from mail_scheduled
      where payload = '' and send_at < ${now - KEEP_MS} and state in ('sent', 'cancelled')
      limit 5000
    )
  `;
}
