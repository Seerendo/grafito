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
