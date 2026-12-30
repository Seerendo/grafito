import type { Sql } from "@/lib/db";
import { ProjectError } from "@/server/projects/access";
import { MODULE_OFF, moduleOnOrg } from "@/server/switches";

type Where = { projectId: string } | { queueId: string } | { packageId: string };

/** Whether the organization of a project has the service desk. What is not there says so later. */
export async function deskAt(sql: Sql, where: Where): Promise<boolean> {
  const [row] =
    "projectId" in where
      ? await sql<{ org_id: string }>`select org_id from project where id = ${where.projectId}`
      : "queueId" in where
        ? await sql<{ org_id: string }>`
            select p.org_id from desk_queue q join project p on p.id = q.project_id
            where q.id = ${where.queueId}`
        : await sql<{ org_id: string }>`
            select p.org_id from work_package w join project p on p.id = w.project_id
            where w.id = ${where.packageId}`;
  return !row || moduleOnOrg(sql, "mesa", row.org_id);
}

export async function requireDesk(sql: Sql, where: Where): Promise<void> {
  if (!(await deskAt(sql, where))) throw new ProjectError(MODULE_OFF, "forbidden");
}
