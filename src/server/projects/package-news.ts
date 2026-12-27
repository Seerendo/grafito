import { stricter, type Level as ClassLevel } from "@/domain/classification";
import type { NoticeKind } from "@/domain/notices";
import { formatRef } from "@/domain/projects/refs";
import { tell } from "../chat-hub.ts";
import { notice } from "../notices.ts";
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
    title: string;
    code: string;
    number: number;
    level: ClassLevel | null;
    project_level: ClassLevel;
    reserved: boolean;
    user_id: string;
  }>`
    select w.title, w.reserved, c.code, w.number, w.level, p.level as project_level, u.id as user_id
    from work_package w join project p on p.id = w.project_id
    join project_code c on c.project_id = p.id and c.current
    join "user" u on case when ${asked === null}::boolean
      then u.id in (w.author_id, w.assignee_id, w.responsible_id)
        or u.id in (select user_id from work_person where package_id = w.id)
      else u.id = any(string_to_array(${(asked ?? []).join("\n")}, E'\\n')) end
    where w.id = ${packageId} and w.deleted_at is null
      and exists (select 1 from project_access(u.id) a where a.project_id = w.project_id)
      and (not w.reserved or work_reserved_for(w.id, u.id))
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
    people: rows.map((one) => one.user_id).filter((id) => !except.includes(id)),
    target: { view: { kind: "projects", work: ref } },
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
    people: rows.map((row) => row.user_id),
    target: { view: { kind: "projects", project: projectId } },
  });
}
