import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { cleanName } from "./catalog.ts";

/** The versions of a project: in which one something was found, and in which one it will be. */

export const VERSION_STATES = ["open", "released", "closed"] as const;
export type VersionState = (typeof VERSION_STATES)[number];
export type ProjectVersion = {
  id: string;
  name: string;
  state: VersionState;
  dueDate: string | null;
  releasedAt: number | null;
  /** Packages for it that whoever asks sees, and how many of them are closed. */
  packages: number;
  closed: number;
};

export async function readVersions(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
): Promise<ProjectVersion[]> {
  const manages = (await requireLevel(sql, actor.id, projectId, LEVEL.read)) >= LEVEL.manage;
  const rows = await sql<ProjectVersion>`
    select v.id, v.name, v.state, v.due_date as "dueDate", v.released_at as "releasedAt",
      count(w.id)::int as packages, count(w.closed_at)::int as closed
    from project_version v left join work_package w on w.target_version_id = v.id
      and w.deleted_at is null and (not w.reserved or ${manages}::boolean or work_reserved_for(w.id, ${actor.id}))
    where v.project_id = ${projectId} group by v.id
    order by v.state <> 'open', v.due_date nulls last, v.created_at, v.id limit 500
  `;
  return rows.map((row) => ({
    ...row,
    releasedAt: row.releasedAt === null ? null : Number(row.releasedAt),
    packages: Number(row.packages),
    closed: Number(row.closed),
  }));
}

export function saveVersion(
  sql: Sql,
  actor: Actor,
  input: {
    projectId: string;
    id?: string;
    name: string;
    state: VersionState;
    dueDate: string | null;
  },
): Promise<string> {
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const taken = await tx`
      select 1 from project_version where project_id = ${input.projectId}
        and lower(name) = lower(${name}) and id <> ${input.id ?? ""}
    `;
    if (taken[0]) throw new ProjectError("Ya hay una versión con ese nombre.");
    const now = Date.now();
    const id = input.id ?? randomUUID();
    const rows = input.id
      ? await tx`
          update project_version set name = ${name}, state = ${input.state},
            due_date = ${input.dueDate}::date, released_at = case when ${input.state} = 'open'
              then null else coalesce(released_at, ${now}::bigint) end
          where id = ${id} and project_id = ${input.projectId} returning id
        `
      : await tx`
          insert into project_version (id, project_id, name, state, due_date, released_at, created_at)
          values (${id}, ${input.projectId}, ${name}, ${input.state}, ${input.dueDate}::date,
            case when ${input.state} = 'open' then null else ${now}::bigint end, ${now}::bigint)
          returning id
        `;
    if (!rows[0]) throw new ProjectError("Eso ya no existe.", "missing");
    await writeChange(tx, input.projectId, actor, "version-saved", [
      { field: "name", to: name },
      { field: "versionState", to: input.state },
    ]);
    return id;
  });
}

/** Take out one that nothing names; one in use is closed instead. */
export function removeVersion(
  sql: Sql,
  actor: Actor,
  projectId: string,
  id: string,
): Promise<void> {
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const used = await tx`
      select 1 from work_package where ${id} in (found_version_id, target_version_id) limit 1
    `;
    if (used[0])
      throw new ProjectError("Hay paquetes con esa versión: ciérrala en vez de quitarla.");
    const [gone] = await tx<{ name: string }>`
      delete from project_version where id = ${id} and project_id = ${projectId} returning name
    `;
    if (!gone) throw new ProjectError("Eso ya no existe.", "missing");
    await writeChange(tx, projectId, actor, "version-removed", [
      { field: "name", from: gone.name, to: null },
    ]);
  });
}
