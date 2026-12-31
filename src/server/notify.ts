import type { Sql } from "@/lib/db";
import type { Locale } from "@/domain/i18n";
import { guestsAmong } from "./guests";
import {
  alertMail,
  changesMail,
  formMail,
  mailReady,
  readMailSettings,
  sendMail,
  shareMail,
  transferMail,
} from "./mail";
import { notice } from "./notices";
import { purgeNotes } from "./secret-note";

/**
 * Notify document owners and authorized shared recipients except the editor. Private edits
 * notify nobody. Queue one mail_notice per recipient/document and batch after QUIET_MS without
 * changes, avoiding autosave spam.
 */

const QUIET_MS = 5 * 60_000;
const TICK_MS = 60_000;

/** Shared recipients who may read the document, excluding its owner. */
async function sharedReaders(sql: Sql, ownerId: string, docId: string): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    with recursive ancestors(id) as (
      select portfolio_id from vault_doc
      where user_id = ${ownerId} and id = ${docId} and portfolio_id is not null
      union
      select p.parent_id from vault_portfolio p
      join ancestors a on p.id = a.id
      where p.user_id = ${ownerId} and p.parent_id is not null
    ),
    items as (
      select id from share_item
      where owner_id = ${ownerId} and visibility = 'shared'
        and ((kind = 'document' and target_id = ${docId}) or (kind = 'portfolio' and target_id in (select id from ancestors)))
    ),
    orgs(id) as (
      select org_id from share_org_grant where share_id in (select id from items)
        and (expires_at is null or expires_at > ${Date.now()})
      union
      select o.id from app_org o join orgs g on o.parent_id = g.id
    )
    select user_id from share_grant where share_id in (select id from items)
      and (expires_at is null or expires_at > ${Date.now()})
    union
    select user_id from app_org_member where org_id in (select id from orgs)
  `;
  const [place] = await sql<{ portfolio_id: string | null }>`
    select portfolio_id from vault_doc where user_id = ${ownerId} and id = ${docId}
  `;
  const { openedTo } = await import("./classification");
  const opened = await openedTo(
    sql,
    ownerId,
    place?.portfolio_id ?? null,
    rows.map((row) => row.user_id),
  );
  const readers = [...opened];
  // A workspace is shared whole, but each person reads only what they were given in it.
  const { workspaceByOwner, workspaceDocumentReaders } = await import("./workspace");
  const workspace = await workspaceByOwner(sql, ownerId);
  if (!workspace) return readers;
  const { systemAdminIds } = await import("./profile");
  const given = new Set([
    ...(await systemAdminIds(sql)),
    ...(await workspaceDocumentReaders(sql, ownerId, docId)),
    ...(
      await sql<{ user_id: string }>`
        select user_id from share_grant
        where share_id = ${workspace.share_id} and access in ('admin', 'edit')
          and (expires_at is null or expires_at > ${Date.now()})
      `
    ).map((row) => row.user_id),
  ]);
  return readers.filter((id) => given.has(id));
}

/**
 * Queue document-change notifications for authorized recipients unless mail is disabled or the
 * document is private.
 */
export async function noteChange(
  sql: Sql,
  change: { ownerId: string; docId: string; actorId: string; actorName: string },
): Promise<void> {
  try {
    if (!mailReady(await readMailSettings(sql))) return;
    const readers = await sharedReaders(sql, change.ownerId, change.docId);
    if (readers.length === 0) return;
    const recipients = [...new Set([change.ownerId, ...readers])].filter(
      (id) => id !== change.actorId,
    );
    const now = Date.now();
    for (const recipient of recipients) {
      const pending = await sql<{ actors: string }>`
        select actors from mail_notice
        where recipient_id = ${recipient} and owner_id = ${change.ownerId} and doc_id = ${change.docId}
      `;
      const names = new Set((pending[0]?.actors ?? "").split("\n").filter(Boolean));
      names.add(change.actorName);
      const actors = [...names].join("\n");
      await sql`
        insert into mail_notice (recipient_id, owner_id, doc_id, actors, first_at, last_at)
        values (${recipient}, ${change.ownerId}, ${change.docId}, ${actors}, ${now}, ${now})
        on conflict (recipient_id, owner_id, doc_id) do update set last_at = excluded.last_at, actors = excluded.actors
      `;
    }
    startNotifier();
  } catch (error) {
    console.error("[notify]", error);
  }
}

/** Send notifications after documents have been idle long enough. */
export async function flushNotices(sql: Sql): Promise<number> {
  const settings = await readMailSettings(sql);
  if (!mailReady(settings)) return 0;
  const ready = await sql<{ recipient_id: string }>`
    select distinct recipient_id from mail_notice n
    where not exists (
      select 1 from mail_notice m where m.recipient_id = n.recipient_id and m.last_at > ${Date.now() - QUIET_MS}
    )
  `;
  let sent = 0;
  for (const { recipient_id: recipient } of ready) {
    const notices = await sql<{
      owner_id: string;
      doc_id: string;
      actors: string;
      title: string | null;
      deleted: unknown;
    }>`
      delete from mail_notice n
      where n.recipient_id = ${recipient}
      returning n.owner_id, n.doc_id, n.actors,
        (select d.title from vault_doc d where d.user_id = n.owner_id and d.id = n.doc_id) as title,
        (select d.deleted from vault_doc d where d.user_id = n.owner_id and d.id = n.doc_id) as deleted
    `;
    const person = await sql<{
      name: string;
      contact_email: string | null;
      locale: string | null;
      notify_changes: unknown;
    }>`
      select u.name, p.contact_email, p.locale, p.notify_changes
      from "user" u left join app_profile p on p.user_id = u.id
      where u.id = ${recipient} limit 1
    `;
    const row = person[0];
    if (!row?.contact_email || row.notify_changes === false || row.notify_changes === "f") continue;
    // Include only content the recipient can still access.
    const items: { title: string; actors: string[] }[] = [];
    for (const notice of notices) {
      if (!notice.title || notice.deleted === true || notice.deleted === "t") continue;
      if (
        notice.owner_id !== recipient &&
        !(await sharedReaders(sql, notice.owner_id, notice.doc_id)).includes(recipient)
      )
        continue;
      items.push({ title: notice.title, actors: notice.actors.split("\n").filter(Boolean) });
    }
    if (items.length === 0) continue;
    const locale: Locale = row.locale === "en" ? "en" : "es";
    try {
      await sendMail(
        sql,
        changesMail(locale, {
          to: row.contact_email,
          name: row.name,
          url: settings.publicUrl,
          items,
        }),
      );
      sent += 1;
    } catch (error) {
      console.error("[notify]", error instanceof Error ? error.message : error);
    }
  }
  return sent;
}

export type MailNoticeResult = {
  missing: string[];
  mailed: number;
  failed: number;
  mailOff: boolean;
};

/** Organization members including descendants. */
async function orgMembers(sql: Sql, orgId: string): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    with recursive orgs(id) as (
      select id from app_org where id = ${orgId}
      union
      select o.id from app_org o join orgs g on o.parent_id = g.id
    )
    select user_id from app_org_member where org_id in (select id from orgs)
  `;
  return rows.map((row) => row.user_id);
}

/** Tell people and whole organizations in the bell. */
export async function ringPeople(
  sql: Sql,
  {
    userIds,
    orgIds,
    ...input
  }: Omit<Parameters<typeof notice>[1], "people"> & { userIds: string[]; orgIds: string[] },
): Promise<void> {
  const people = [...userIds];
  for (const orgId of orgIds) people.push(...(await orgMembers(sql, orgId)));
  await notice(sql, { ...input, people });
}

/** What is given to people also goes to the bell, with or without email. */
async function ring(sql: Sql, input: Parameters<typeof deliverNotice>[1]): Promise<void> {
  try {
    const shareId = input.kind === "share" ? input.path.split("/").at(-1)! : "";
    const [share] = shareId
      ? await sql<{ kind: "document" | "portfolio"; owner_id: string; target_id: string }>`
          select kind, owner_id, target_id from share_item where id = ${shareId}
        `
      : [];
    await ringPeople(sql, {
      kind: input.kind,
      actorId: input.actorId,
      actor: input.actorName,
      title: input.title,
      userIds: input.userIds,
      orgIds: input.orgIds,
      target: share
        ? { item: { kind: share.kind, ownerId: share.owner_id, id: share.target_id } }
        : input.kind === "transfer"
          ? { view: { kind: "folder", folderId: null } }
          : { href: input.path },
    });
  } catch (error) {
    console.error("[notices]", error);
  }
}

/** Those who can open a document and have to do with it: its owner and who commented before. */
export async function ringComment(
  sql: Sql,
  input: { ownerId: string; docId: string; actorId: string; actor: string },
): Promise<void> {
  try {
    const [before, readers, titles] = await Promise.all([
      sql<{ author_id: string | null }>`
        select distinct author_id from doc_comment
        where owner_id = ${input.ownerId} and doc_id = ${input.docId}
      `,
      sharedReaders(sql, input.ownerId, input.docId),
      sql<{ title: string }>`
        select title from vault_doc where user_id = ${input.ownerId} and id = ${input.docId}
      `,
    ]);
    if (!titles[0]) return;
    const may = new Set(readers);
    await notice(sql, {
      kind: "comment",
      actorId: input.actorId,
      actor: input.actor,
      title: titles[0].title,
      people: [
        input.ownerId,
        ...before.flatMap(({ author_id: id }) => (id && may.has(id) ? [id] : [])),
      ],
      target: { item: { kind: "document", ownerId: input.ownerId, id: input.docId } },
    });
  } catch (error) {
    console.error("[notices]", error);
  }
}

/**
 * Email newly added share/form recipients. Disabled mail is not an error; the caller still
 * reports the saved grant.
 */
export async function deliverNotice(
  sql: Sql,
  input: {
    actorId: string;
    actorName: string;
    title: string;
    path: string;
    userIds: string[];
    orgIds: string[];
    kind: "share" | "form" | "transfer";
  },
): Promise<MailNoticeResult> {
  const quiet = { missing: [] as string[], mailed: 0, failed: 0, mailOff: false };
  await ring(sql, input);
  try {
    const settings = await readMailSettings(sql);
    // Whoever is of another instance is told there of what is shared, and has no mail here.
    const away = input.kind === "share" ? await guestsAmong(sql, input.userIds) : new Set<string>();
    const ids = new Set(input.userIds.filter((id) => id && id !== input.actorId && !away.has(id)));
    if (away.size && !ids.size && !input.orgIds.length) return quiet;
    if (!mailReady(settings)) return { ...quiet, mailOff: true };
    for (const orgId of input.orgIds) {
      for (const member of await orgMembers(sql, orgId)) {
        if (member !== input.actorId) ids.add(member);
      }
    }
    const missing: string[] = [];
    let mailed = 0;
    let failed = 0;
    const url = `${settings.publicUrl.replace(/\/+$/, "")}${input.path}`;
    for (const userId of ids) {
      const person = await sql<{
        name: string;
        contact_email: string | null;
        locale: string | null;
      }>`
        select u.name, p.contact_email, p.locale
        from "user" u left join app_profile p on p.user_id = u.id
        where u.id = ${userId} limit 1
      `;
      const row = person[0];
      if (!row) continue;
      const name = row.name?.trim() || "Sin nombre";
      if (!row.contact_email?.trim()) {
        missing.push(name);
        continue;
      }
      const locale: Locale = row.locale === "en" ? "en" : "es";
      const mailInput = {
        to: row.contact_email.trim(),
        name,
        actor: input.actorName,
        title: input.title,
        url,
      };
      try {
        await sendMail(
          sql,
          { share: shareMail, form: formMail, transfer: transferMail }[input.kind](
            locale,
            mailInput,
          ),
        );
        mailed += 1;
      } catch (error) {
        failed += 1;
        console.error("[notify]", error instanceof Error ? error.message : error);
      }
    }
    return { missing, mailed, failed, mailOff: false };
  } catch (error) {
    console.error("[notify]", error);
    return { ...quiet, failed: 1 };
  }
}

/** Alerts of the calendar by mail; one replica does each pass. */
export async function mailAlerts(sql: Sql): Promise<void> {
  const settings = await readMailSettings(sql);
  if (!mailReady(settings)) return;
  const { claimJob } = await import("./jobs");
  if (!(await claimJob(sql, "calendar-alerts", 50_000))) return;
  const { flushAlerts } = await import("./calendar-alerts");
  // With the calendar off they go by unsent, and are not sent all at once when it is back.
  const { moduleOn } = await import("./switches");
  if (!(await moduleOn(sql, "calendario"))) return void (await flushAlerts(sql, async () => {}));
  const url = `${settings.publicUrl.replace(/\/+$/, "")}/calendar`;
  await flushAlerts(sql, ({ to, name, locale, event, calendar }) =>
    sendMail(
      sql,
      alertMail(locale, {
        to,
        name,
        url,
        calendar,
        title: event.title,
        start: event.start,
        allDay: event.allDay,
        timeZone: event.timeZone,
        location: event.location,
      }),
    ),
  );
}

const TIDY_MS = 10 * 60_000;

/** Chat messages past what is kept (days, or how many); one replica looks every minute. */
async function sweepChat(sql: Sql): Promise<void> {
  const { claimJob } = await import("./jobs");
  if (!(await claimJob(sql, "chat-retention", 60_000))) return;
  const { sweepMessages } = await import("./chat");
  await sweepMessages(sql);
  if (!(await claimJob(sql, "chat-files", TIDY_MS))) return;
  const { sweepFiles } = await import("./chat-files");
  const { deleteBlob } = await import("./blobs");
  await sweepFiles(sql, deleteBlob);
}

/** Old notices of the bell. */
async function tidyNotices(sql: Sql): Promise<void> {
  const { claimJob } = await import("./jobs");
  if (!(await claimJob(sql, "notices-tidy", TIDY_MS))) return;
  await (await import("./notices")).sweepNotices(sql);
}

/** What the projects leave behind, and the days of the sprints. */
async function tidyWork(sql: Sql): Promise<void> {
  const { claimJob } = await import("./jobs");
  if (!(await claimJob(sql, "work-tidy", TIDY_MS))) return;
  const { sweepAbsences, sweepPackages, sweepProposals, sweepWorkFiles } =
    await import("./projects/sweeps");
  await sweepPackages(sql);
  await sweepAbsences(sql);
  await (await import("./graph/work-sync")).sweepWorkGraph(sql);
  await sweepProposals(sql);
  await (await import("./projects/sprint-days")).keepSprintDays(sql);
  await sweepWorkFiles(sql, (await import("./blobs")).deleteBlob);
}

/** What is thrown away with time. Each by itself: one that fails does not hold the others. */
export async function tidy(sql: Sql): Promise<void> {
  await sweepChat(sql).catch((error) => console.error("[chat]", error));
  await tidyNotices(sql).catch((error) => console.error("[notices]", error));
  await tidyWork(sql).catch((error) => console.error("[work]", error));
}

const globalRef = globalThis as typeof globalThis & {
  __grafitoNotifier__?: ReturnType<typeof setInterval>;
};

/** Start periodic notification delivery once per process. */
export function startNotifier(): void {
  if (globalRef.__grafitoNotifier__) return;
  globalRef.__grafitoNotifier__ = setInterval(() => {
    void (async () => {
      try {
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        await flushNotices(sql);
        await mailAlerts(sql).catch((error) => console.error("[calendar]", error));
        const { moduleOn } = await import("./switches");
        if (await moduleOn(sql, "proyectos")) {
          const { flushWorkMail, tellDates } = await import("./projects/work-notices");
          await tellDates(sql).catch((error) => console.error("[work]", error));
          await flushWorkMail(sql).catch((error) => console.error("[work]", error));
        }
        await purgeNotes(sql);
        // File retention (Administración → Seguridad), throttled by its own period.
        const { sweepRetention } = await import("./retention");
        await sweepRetention(sql);
        await tidy(sql);
        const { tendFiles } = await import("./blob-migration");
        await tendFiles(sql);
      } catch (error) {
        console.error("[notify]", error);
      }
    })();
  }, TICK_MS);
  globalRef.__grafitoNotifier__.unref?.();
}

/** A light Hub has no documents to tell about: passwords sent by email and old notices. */
export function startTidying(): void {
  if (globalRef.__grafitoNotifier__) return;
  globalRef.__grafitoNotifier__ = setInterval(() => {
    void (async () => {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      await purgeNotes(sql);
      await (await import("./notices")).sweepNotices(sql);
    })().catch((error: unknown) => console.error("[notify]", error));
  }, TICK_MS);
  globalRef.__grafitoNotifier__.unref?.();
}
