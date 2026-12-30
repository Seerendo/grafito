import { randomUUID } from "node:crypto";
import type { ClinicService } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { logActivity } from "@/server/audit";
import { ClinicError, requireCentre, requireKey, type ClinicContext } from "./door";

/** The services of a centre: where people are cared for. */
export async function readServices(context: ClinicContext, orgId: string) {
  await requireCentre(context, orgId);
  const services = await context.sql<ClinicService>`
    select id, name, archived from clinic_service where org_id = ${orgId}
    order by archived, lower(name)`;
  return { services };
}

export type ServiceInput = { id?: string; orgId: string; name: string; archived: boolean };

export async function saveService(context: ClinicContext, input: ServiceInput) {
  requireKey(context, PERMISSION.clinicManage);
  await requireCentre(context, input.orgId);
  const { sql, actor } = context;
  const id = input.id ?? randomUUID();
  try {
    if (!input.id)
      await sql`insert into clinic_service (id, org_id, name, created_at)
        values (${id}, ${input.orgId}, ${input.name}, ${Date.now()}::bigint)`;
    else
      await sql.transaction(async (tx) => {
        const [service] = await tx`
          select 1 from clinic_service where id = ${id} and org_id = ${input.orgId} for update`;
        if (!service) throw new ClinicError("Ese servicio ya no está.");
        if (input.archived) {
          const busy = await tx`
            select 1 from clinic_encounter where service_id = ${id}
              and status in ('arrived', 'triaged', 'in-progress', 'onleave') limit 1`;
          if (busy.length) throw new ClinicError("Ese servicio todavía tiene pacientes.");
        }
        await tx`update clinic_service set name = ${input.name}, archived = ${input.archived}
          where id = ${id}`;
      });
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new ClinicError("Ya hay un servicio con ese nombre.");
    throw error;
  }
  await logActivity(sql, {
    actorId: actor.id,
    actorName: actor.name,
    area: "Salud",
    message: `Guardó el servicio ${input.name}`,
  });
  return { id };
}
