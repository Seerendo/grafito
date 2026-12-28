import { CITED_MOST, type CitedWork } from "@/domain/federation/work";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";
import { LEVEL, levelIn, ProjectError, writeChange, type Actor } from "./access.ts";
import { holdPackage, missingPackage, packageId, packagesById, requireSeen } from "./packages.ts";

/**
 * Packages of other instances that one of here cites (migrations/0124_project_guests.sql). Here
 * only their ids are kept. What they are called and how they go is told there, to each person.
 */

export type Citation = {
  instanceId: string;
  /** Of the instance, while it is known here. */
  instance: string;
  projectId: string;
  packageId: string;
  by: string;
  at: number;
};

/** What a package cites, for who sees it; and whether they may change it. */
export async function readCitations(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<{ projectId: string; may: boolean; citations: Citation[] }> {
  const [row] = await sql<{ project_id: string; reserved: boolean; open: boolean }>`
    select w.project_id, w.reserved, w.deleted_at is null and p.archived_at is null as open
    from work_package w join project p on p.id = w.project_id where w.id = ${id}
  `;
  const level = row && (await levelIn(sql, actor.id, row.project_id));
  if (!level) throw missingPackage();
  await requireSeen(sql, actor, { id, reserved: row.reserved });
  const rows = await sql<Citation>`
    select c.instance_id as "instanceId", coalesce(f.name, '') as instance,
      c.remote_project_id as "projectId", c.remote_package_id as "packageId",
      c.created_by_name as by, c.created_at as at
    from work_elsewhere c left join federation_peer f on f.instance_id = c.instance_id
    where c.package_id = ${id} order by c.created_at, c.remote_package_id
  `;
  return {
    projectId: row.project_id,
    may: row.open && level >= LEVEL.work,
    citations: rows.map((one) => ({ ...one, at: Number(one.at) })),
  };
}

export async function cite(
  sql: Sql,
  actor: Actor,
  id: string,
  what: { instanceId: string; projectId: string; packageId: string },
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const { project_id: projectId } = await holdPackage(tx, actor, id, LEVEL.work);
    const [peer] = await tx<{ name: string }>`
      select name from federation_peer where instance_id = ${what.instanceId} and projects
    `;
    if (!peer) throw new ProjectError("Esa instancia no dice nada de sus proyectos.");
    const [count] = await tx<{ n: number }>`
      select count(*)::int as n from work_elsewhere where package_id = ${id}
    `;
    if (Number(count!.n) >= CITED_MOST)
      throw new ProjectError("Un paquete cita como mucho 20 de otras instancias.");
    const made = await tx`
      insert into work_elsewhere (package_id, instance_id, remote_project_id, remote_package_id,
        created_by, created_by_name, created_at)
      values (${id}, ${what.instanceId}, ${what.projectId}, ${what.packageId}, ${actor.id},
        ${actor.name}, ${Date.now()}::bigint) on conflict do nothing returning package_id
    `;
    // Only the instance: what it is called there is not for everybody here.
    if (made.length)
      await writeChange(tx, projectId, actor, "cited", [{ field: "instance", to: peer.name }], {
        packageId: id,
      });
    return { projectId };
  });
}

export async function uncite(
  sql: Sql,
  actor: Actor,
  id: string,
  what: { instanceId: string; packageId: string },
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const { project_id: projectId } = await holdPackage(tx, actor, id, LEVEL.work);
    const gone = await tx<{ name: string | null }>`
      delete from work_elsewhere c where package_id = ${id} and instance_id = ${what.instanceId}
        and remote_package_id = ${what.packageId}
      returning (select name from federation_peer f where f.instance_id = c.instance_id) as name
    `;
    if (gone[0])
      await writeChange(
        tx,
        projectId,
        actor,
        "uncited",
        [{ field: "instance", from: gone[0].name ?? "" }],
        { packageId: id },
      );
    return { projectId };
  });
}

/**
 * The packages of here that somebody of another instance asks for, of those they reach. What its
 * level keeps from other instances is not there, whoever they are.
 */
export async function citedFor(
  sql: Sql,
  userId: string,
  names: readonly string[],
): Promise<CitedWork[]> {
  const ids = new Map<string, string>();
  for (const name of new Set(names)) {
    const id = await packageId(sql, name).catch((error: unknown) => {
      if (error instanceof ProjectError) return null;
      throw error;
    });
    if (id) ids.set(name, id);
  }
  const [found, policy] = await Promise.all([
    packagesById(sql, userId, [...new Set(ids.values())]),
    readPolicy(sql),
  ]);
  return [...ids].flatMap(([asked, id]) => {
    const one = found.get(id);
    // What is reserved goes to nobody of another instance, also when their team has it.
    return one && !one.reserved && policy[one.classification].outside
      ? [
          {
            asked,
            projectId: one.projectId,
            id,
            ref: one.ref,
            title: one.title.slice(0, 200),
            state: one.status.name.slice(0, 80),
            closed: one.closed,
            due: one.deadline ?? one.endDate,
          },
        ]
      : [];
  });
}
