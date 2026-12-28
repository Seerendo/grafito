import { stricter, type Level as ClassLevel } from "@/domain/classification";
import type { NoticeKind } from "@/domain/notices";
import { formatRef } from "@/domain/projects/refs";
import { tell } from "../chat-hub.ts";
import { notice } from "../notices.ts";
import { sortOut } from "./work-notices.ts";
import type { Context } from "./door.ts";

/** What others are told of a package, once it is done: the open windows, and the bell. */

/** Only which one it is, or null for several, and its version: whoever shows it reads it again, with their own access. */
export function tellWork(projectId: string, packageId: string | null, version?: number): void {
  tell({ project: projectId }, { type: "work", projectId, packageId, version: version ?? null });
}

const KIND = {
  assigned: "work-assigned",
  state: "work-state",
  comment: "comment",
  mention: "mention",
  approval: "work-approval",
  approved: "work-approved",
  rejected: "work-rejected",
  dates: "work-dates",
  blocked: "work-blocked",
  free: "work-free",
  rule: "work-rule",
} as const satisfies Record<string, NoticeKind>;

/**
 * Tell some people, or with no list all those who are in the package. Only those who still reach
 * it, and of one that is restricted, only its reference.
 */
export async function tellPeople(
  { sql, actor }: Context,
  packageId: string,
  why: keyof typeof KIND,
  people?: readonly (string | null | undefined)[],
  except: readonly string[] = [],
): Promise<void> {
  const asked = people?.filter((id) => id) ?? null;
  if (asked && !asked.length) return;
  const rows = await sql<{
    project_id: string;
    title: string;
    code: string;
    number: number;
    level: ClassLevel | null;
    project_level: ClassLevel;
    reserved: boolean;
    user_id: string;
  }>`
    select w.project_id, w.title, w.reserved, c.code, w.number, w.level, p.level as project_level, u.id as user_id
    from work_package w join project p on p.id = w.project_id
    join project_code c on c.project_id = p.id and c.current
    join "user" u on case when ${asked === null}::boolean
      then u.id in (w.author_id, w.assignee_id, w.responsible_id)
        or u.id in (select user_id from work_person where package_id = w.id)
      else u.id = any(string_to_array(${(asked ?? []).join("\n")}, E'\\n')) end
    where w.id = ${packageId} and w.deleted_at is null
      and exists (select 1 from project_access(u.id) a where a.project_id = w.project_id)
      and work_seen(w.id, u.id)
      -- Whoever is of another instance does not enter the projects here.
      and not exists (select 1 from app_user_role r where r.user_id = u.id and r.role_id like 'guest:%')
  `;
  const row = rows[0];
  if (!row) return;
  const ref = formatRef(row.code, Number(row.number));
  const hidden =
    row.reserved || stricter(row.level ?? row.project_level, row.project_level) === "restricted";
  await notice(sql, {
    kind: KIND[why],
    actorId: actor.id,
    actor: actor.name,
    title: hidden ? ref : `${ref} ${row.title}`,
    people: await sortOut(
      sql,
      KIND[why],
      rows.map((one) => one.user_id).filter((id) => id !== actor.id && !except.includes(id)),
      { projectId: row.project_id, packageIds: [packageId], actor: actor.name },
    ),
    target: {
      view: {
        kind: "projects",
        work: ref,
        ...(why === "comment" || why === "mention" ? { tab: "actividad" } : {}),
      },
    },
    once: true,
  });
}

/** The plan moved some packages: one notice for each person who has any of them, however many. */
export async function tellPlanned(
  { sql, actor }: Context,
  projectId: string,
  moved: readonly string[],
): Promise<void> {
  if (!moved.length) return;
  const rows = await sql<{ user_id: string; name: string }>`
    select distinct u.id as user_id, p.name from work_package w join project p on p.id = w.project_id
    join "user" u on u.id in (w.assignee_id, w.responsible_id)
    where w.project_id = ${projectId} and w.id = any(string_to_array(${moved.join("\n")}, E'\\n'))
      and w.closed_at is null and exists (select 1 from project_access(u.id) a where a.project_id = p.id)
  `;
  if (!rows[0]) return;
  await notice(sql, {
    kind: "work-planned",
    actorId: actor.id,
    actor: actor.name,
    title: rows[0].name,
    people: await sortOut(
      sql,
      "work-planned",
      rows.map((row) => row.user_id).filter((id) => id !== actor.id),
      { projectId, packageIds: [null], actor: actor.name },
    ),
    target: { view: { kind: "projects", project: projectId } },
    once: true,
  });
}

/**
 * One package keeps another waiting, or does no longer. Told to who has the one that waits, if they
 * may know of the other: what they cannot see is not given away by what stopped.
 */
export async function tellWaiting(
  context: Context,
  waits: string,
  other: string,
  why: "blocked" | "free",
): Promise<void> {
  const rows = await context.sql<{ user_id: string }>`
    select distinct u.id as user_id from work_package w, work_package b, "user" u
    where w.id = ${waits} and b.id = ${other} and w.closed_at is null
      and u.id in (w.assignee_id, w.responsible_id)
      and exists (select 1 from project_access(u.id) a where a.project_id = b.project_id)
      and work_seen(b.id, u.id)
  `;
  await tellPeople(
    context,
    waits,
    why,
    rows.map((row) => row.user_id),
  );
}

/** One that was finished: those it kept waiting and that nothing else keeps. */
export async function tellFreed(context: Context, closed: string): Promise<void> {
  const rows = await context.sql<{ id: string }>`
    select l.to_id as id from work_relation l join work_package c on c.id = l.from_id
    where l.from_id = ${closed} and l.kind = 'blocks' and c.closed_at is not null
      and not exists (select 1 from work_relation o join work_package b on b.id = o.from_id
        where o.to_id = l.to_id and o.kind = 'blocks' and b.closed_at is null and b.deleted_at is null)
    limit 100
  `;
  for (const { id } of rows) await tellWaiting(context, id, closed, "free");
}
