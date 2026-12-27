import { stricter, type Level as ClassLevel } from "@/domain/classification";
import { addDays, local } from "@/domain/calendar/time";
import type { NoticeKind } from "@/domain/notices";
import { formatRef } from "@/domain/projects/refs";
import {
  choicesFrom,
  classOf,
  SUMMARY_HOUR,
  type NoticeChoices,
  type WorkNotice,
} from "@/domain/projects/told";
import type { Sql } from "@/lib/db";
import { extensionActive } from "../extensions.ts";
import { claimJob } from "../jobs.ts";
import { mailReady, readMailSettings, sendMail, workMail } from "../mail.ts";
import { notice } from "../notices.ts";
import { daysOfProject } from "./calendars.ts";

/**
 * What a person chose to be told of their work, the mail that goes with it, and the dates that come
 * near or go by. Nothing here opens anything: whether they may see a package is asked again when
 * its mail is sent, and the mail of one that is reserved or confidential has its reference alone.
 */

export async function readChoices(sql: Sql, userId: string): Promise<NoticeChoices> {
  return choicesFrom(
    await sql<{ kind: string; bell: boolean; mail: string }>`
      select kind, bell, mail from work_notice_choice where user_id = ${userId}
    `,
  );
}

export async function saveChoices(
  sql: Sql,
  userId: string,
  choices: Partial<NoticeChoices>,
): Promise<void> {
  await sql.transaction(async (tx) => {
    for (const [kind, { bell, mail }] of Object.entries(choices))
      await tx`
        insert into work_notice_choice (user_id, kind, bell, mail)
        values (${userId}, ${kind}, ${bell}, ${mail})
        on conflict (user_id, kind) do update set bell = excluded.bell, mail = excluded.mail
      `;
  });
}

/** Of these people, who wants the bell for it; and what goes by mail is left waiting. */
export async function sortOut(
  sql: Sql,
  kind: NoticeKind,
  people: readonly string[],
  about: { projectId: string; packageIds: readonly (string | null)[]; actor: string },
): Promise<string[]> {
  const which: WorkNotice | null = classOf(kind);
  if (!which || !people.length) return [...people];
  const rows = await sql<{ user_id: string; bell: boolean; mail: string }>`
    select user_id, bell, mail from work_notice_choice
    where kind = ${which} and user_id = any(string_to_array(${people.join("\n")}, E'\\n'))
  `;
  const chosen = new Map(rows.map((row) => [row.user_id, row]));
  for (const row of rows) {
    if (row.mail === "none") continue;
    for (const packageId of about.packageIds)
      // The same thing said twice is one line.
      await sql`
        insert into work_mail (user_id, package_id, project_id, notice, actor_name, daily, at)
        select ${row.user_id}, ${packageId}, ${about.projectId}, ${kind}, ${about.actor},
          ${row.mail === "daily"}, ${Date.now()}::bigint
        where not exists (select 1 from work_mail m where m.user_id = ${row.user_id}
          and m.package_id is not distinct from ${packageId}::text and m.project_id = ${about.projectId}
          and m.notice = ${kind} and m.actor_name = ${about.actor})
      `;
  }
  return people.filter((id) => chosen.get(id)?.bell !== false);
}

// ── The mail ─────────────────────────────────────────────────────────────────

const MINUTE = 60_000;
const DAY = 86_400_000;
/** What is told at once waits this for whatever comes with it. */
const TOGETHER = 2 * MINUTE;
const LINES = 50;

/** What leaves the installation says no more than this. */
const outside = (level: ClassLevel): boolean => stricter(level, "internal") === "internal";

/** What waits and is due, one mail for each person. */
export async function flushWorkMail(sql: Sql, now = Date.now()): Promise<number> {
  if (!(await claimJob(sql, "work-mail", 50_000, now))) return 0;
  // With the mail off, or the extension, nothing piles up to go out all at once some day.
  await sql`delete from work_mail where at < ${now - 2 * DAY}::bigint`;
  const settings = await readMailSettings(sql);
  if (!mailReady(settings) || !(await extensionActive(sql, "proyectos"))) return 0;
  const [zone] = await sql<{ time_zone: string }>`
    select time_zone from work_calendar where scope = 'instance' limit 1
  `;
  const here = local(now, zone?.time_zone || "UTC");
  const summary = here.minute >= SUMMARY_HOUR * 60;
  const waiting = await sql<{ user_id: string; daily: boolean }>`
    select user_id, daily from work_mail m group by user_id, daily
    having case when daily then ${summary}::boolean and not exists (
        select 1 from work_told t where t.user_id = m.user_id and t.key = ${`daily:${here.date}`})
      else min(at) < ${now - TOGETHER}::bigint end
    limit 200
  `;
  let sent = 0;
  for (const { user_id: userId, daily } of waiting) {
    const lines = await sql<{
      id: number;
      notice: NoticeKind;
      actor_name: string;
      code: string | null;
      number: number | null;
      title: string | null;
      project: string;
      level: ClassLevel;
      project_level: ClassLevel;
      reserved: boolean | null;
      seen: boolean;
    }>`
      select m.id, m.notice, m.actor_name, c.code, w.number, w.title, p.name as project,
        coalesce(w.level, p.level) as level, p.level as project_level, w.reserved,
        exists (select 1 from project_access(m.user_id) a where a.project_id = p.id)
          and (m.package_id is null or (w.deleted_at is null and w.project_id = m.project_id
            and (not w.reserved or work_reserved_for(w.id, m.user_id)))) as seen
      from work_mail m join project p on p.id = m.project_id
      join project_code c on c.project_id = p.id and c.current
      left join work_package w on w.id = m.package_id
      where m.user_id = ${userId} and m.daily = ${daily} order by m.id limit 500
    `;
    const [person] = await sql<{ name: string; email: string | null; locale: string | null }>`
      select u.name, p.contact_email as email, p.locale from "user" u
      left join app_profile p on p.user_id = u.id where u.id = ${userId}
    `;
    const told = lines
      .filter((line) => line.seen)
      .map((line) => {
        const ref = line.number === null ? null : formatRef(line.code!, Number(line.number));
        const open = outside(stricter(line.level, line.project_level)) && !line.reserved;
        return {
          kind: line.notice,
          actor: line.actor_name,
          title: ref ? (open ? `${ref} ${line.title}` : ref) : open ? line.project : line.code!,
          path: ref ? `/projects?work=${ref}` : `/projects?project=${line.code}`,
        };
      });
    if (person?.email?.trim() && told.length)
      try {
        await sendMail(
          sql,
          workMail(person.locale === "en" ? "en" : "es", {
            to: person.email.trim(),
            name: person.name,
            url: settings.publicUrl,
            daily,
            items: told.slice(0, LINES),
            more: Math.max(0, told.length - LINES),
          }),
        );
        sent += 1;
      } catch (error) {
        // They stay for the next minute, two days at most.
        console.error("[work-mail]", error instanceof Error ? error.message : error);
        continue;
      }
    await sql`
      delete from work_mail where user_id = ${userId}
        and id = any(string_to_array(${lines.map((line) => line.id).join(",")}, ',')::bigint[])
    `;
    if (daily) await tellOnce(sql, userId, `daily:${here.date}`, now);
  }
  return sent;
}

/** True the first time. */
async function tellOnce(sql: Sql, userId: string, key: string, now: number): Promise<boolean> {
  const rows = await sql`
    insert into work_told (user_id, key, at) values (${userId}, ${key}, ${now}::bigint)
    on conflict do nothing returning user_id
  `;
  return rows.length > 0;
}

// ── The dates ────────────────────────────────────────────────────────────────

/** Days it looks back when the server was off. */
const BACK = 3;

/** Tomorrow it is due, or it was due and is not done: once each, to who has it. */
export async function tellDates(sql: Sql, now = Date.now()): Promise<void> {
  if (!(await claimJob(sql, "work-dates", 30 * MINUTE, now))) return;
  if (!(await extensionActive(sql, "proyectos"))) return;
  const near = addDays(new Date(now).toISOString().slice(0, 10), -BACK - 2);
  const far = addDays(near, BACK + 5);
  const projects = await sql<{ id: string }>`
    select distinct w.project_id as id from work_package w join project p on p.id = w.project_id
    where p.archived_at is null and not p.template and w.closed_at is null and w.deleted_at is null
      and coalesce(w.deadline, w.end_date) between ${near}::date and ${far}::date
  `;
  type Found = { packageId: string; projectId: string; title: string; ref: string };
  const all = { "work-due": new Map<string, Found[]>(), "work-late": new Map<string, Found[]>() };
  for (const { id } of projects) {
    const { today } = await daysOfProject(sql, id);
    const rows = await sql<{
      id: string;
      user_id: string;
      code: string;
      number: number;
      title: string;
      day: string;
      hidden: boolean;
    }>`
      select w.id, u.id as user_id, c.code, w.number, w.title,
        coalesce(w.deadline, w.end_date)::text as day,
        w.reserved or 'restricted' in (w.level, p.level) as hidden
      from work_package w join project p on p.id = w.project_id
      join project_code c on c.project_id = p.id and c.current
      join "user" u on u.id in (w.assignee_id, w.responsible_id)
      where w.project_id = ${id} and w.closed_at is null and w.deleted_at is null
        and coalesce(w.deadline, w.end_date) between ${addDays(today, -BACK)}::date
          and ${addDays(today, 1)}::date
        and coalesce(w.deadline, w.end_date) <> ${today}::date
        and exists (select 1 from project_access(u.id) a where a.project_id = p.id)
        and (not w.reserved or work_reserved_for(w.id, u.id))
      order by w.number
    `;
    for (const row of rows) {
      const kind = row.day > today ? "work-due" : "work-late";
      if (!(await tellOnce(sql, row.user_id, `${kind}:${row.id}:${row.day}`, now))) continue;
      const ref = formatRef(row.code, Number(row.number));
      const list = all[kind].get(row.user_id) ?? [];
      list.push({
        packageId: row.id,
        projectId: id,
        ref,
        title: row.hidden ? ref : `${ref} ${row.title}`,
      });
      all[kind].set(row.user_id, list);
    }
  }
  for (const kind of ["work-due", "work-late"] as const)
    for (const [userId, found] of all[kind]) {
      let rings = false;
      for (const projectId of new Set(found.map((one) => one.projectId))) {
        const packageIds = found
          .filter((one) => one.projectId === projectId)
          .map((one) => one.packageId);
        rings =
          (await sortOut(sql, kind, [userId], { projectId, packageIds, actor: "" })).length > 0;
      }
      if (!rings) continue;
      const [one] = found;
      // Many of them are one notice.
      await notice(sql, {
        kind: found.length === 1 ? kind : `${kind}-many`,
        actorId: "",
        actor: "Grafito",
        title: found.length === 1 ? one!.title : String(found.length),
        people: [userId],
        target: {
          view: {
            kind: "projects",
            ...(found.length === 1 ? { work: one!.ref } : { tab: "tareas" }),
          },
        },
      });
    }
  await sql`delete from work_told where at < ${now - 60 * DAY}::bigint`;
}
