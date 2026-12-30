import {
  NEXT,
  type Encounter,
  type EncounterKind,
  type EncounterStatus,
  type Patient,
  type PatientData,
} from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { centresOf, ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { patientFor } from "./patients";
import { openKey, seal, unseal } from "./seal";

/** Admisión: who has come, for which service, and where they are in it. */
type Row = Omit<Encounter, "arrivedAt" | "startedAt" | "endedAt"> & {
  patientId: string;
  key: string;
  arrivedAt: unknown;
  startedAt: unknown;
  endedAt: unknown;
};
const when = (value: unknown) => (value === null ? null : Number(value));
const encounterOf = (row: Row): Encounter => ({
  id: row.id,
  service: row.service,
  centre: row.centre,
  kind: row.kind,
  status: row.status,
  reason: row.reason ? unseal(openKey(row.patientId, row.key), `reason:${row.id}`, row.reason) : "",
  arrivedAt: Number(row.arrivedAt),
  startedAt: when(row.startedAt),
  endedAt: when(row.endedAt),
});

/** Emergencies first, and each by when they came. */
export async function readBoard(context: ClinicContext, orgId: string) {
  requireKey(context, PERMISSION.clinicRegister);
  await requireCentre(context, orgId, "salud-admision");
  const { sql, actor } = context;
  const rows = await sql<Row & { number: unknown; version: unknown; data: string }>`
    select e.id, e.patient_id as "patientId", e.kind, e.status, e.reason,
      e.arrived_at as "arrivedAt", e.started_at as "startedAt", e.ended_at as "endedAt",
      s.name as service, o.name as centre, p.key, p.data, p.number, p.version
    from clinic_encounter e join clinic_service s on s.id = e.service_id
      join app_org o on o.id = e.org_id join clinic_patient p on p.id = e.patient_id
    where e.org_id = ${orgId} and e.status in ('arrived', 'triaged', 'in-progress', 'onleave')
    order by e.kind = 'emergency' desc, e.arrived_at, e.id limit 300`;
  if (rows.length)
    await wasSeen(sql, actor, { orgId, action: "list", shown: rows.length, every: 15 });
  return {
    waiting: rows.map((row) => ({
      ...encounterOf(row),
      patient: {
        ...(JSON.parse(unseal(openKey(row.patientId, row.key), "data", row.data)) as PatientData),
        id: row.patientId,
        number: Number(row.number),
        version: Number(row.version),
      } satisfies Patient,
    })),
  };
}

export async function readEncounters(context: ClinicContext, patientId: string) {
  requireKey(context, PERMISSION.clinicRegister);
  const { orgId } = await patientFor(context, patientId);
  await wasSeen(context.sql, context.actor, { orgId, patientId, action: "visits", every: 15 });
  const rows = await context.sql<Row>`
    select e.id, e.patient_id as "patientId", e.kind, e.status, e.reason,
      e.arrived_at as "arrivedAt", e.started_at as "startedAt", e.ended_at as "endedAt",
      s.name as service, o.name as centre, p.key
    from clinic_encounter e join clinic_service s on s.id = e.service_id
      join app_org o on o.id = e.org_id join clinic_patient p on p.id = e.patient_id
    where e.patient_id = ${patientId} order by e.arrived_at desc, e.id limit 100`;
  return { encounters: rows.map(encounterOf) };
}

export type ArrivalInput = {
  /** Made by who sends it: the same one twice is one arrival. */
  id: string;
  orgId: string;
  patientId: string;
  serviceId: string;
  kind: EncounterKind;
  reason: string;
};

export async function recordArrival(context: ClinicContext, input: ArrivalInput) {
  requireKey(context, PERMISSION.clinicRegister);
  const { sql, actor } = context;
  const centre = await requireCentre(context, input.orgId, "salud-admision");
  const { row, key } = await patientFor(context, input.patientId);
  if (row.org !== centre.institution) throw new ClinicError("Ese paciente es de otra institución.");
  const now = Date.now();
  const reason = input.reason ? seal(key, `reason:${input.id}`, input.reason) : "";
  try {
    await sql.transaction(async (tx) => {
      const [done] = await tx<{ patient_id: string }>`
        select patient_id from clinic_encounter where id = ${input.id}`;
      if (done) {
        if (done.patient_id !== input.patientId) throw new ClinicError("No se pudo completar.");
        return;
      }
      const [service] = await tx<{ archived: boolean }>`
        select archived from clinic_service
        where id = ${input.serviceId} and org_id = ${input.orgId} for share`;
      if (!service || service.archived) throw new ClinicError("Elige un servicio que esté en uso.");
      await tx`
        insert into clinic_encounter (id, org_id, patient_id, service_id, kind, status, reason,
          arrived_at)
        values (${input.id}, ${input.orgId}, ${input.patientId}, ${input.serviceId},
          ${input.kind}, 'arrived', ${reason}, ${now}::bigint)`;
      await tx`insert into clinic_encounter_event (encounter_id, status, actor_id, actor_name, at)
        values (${input.id}, 'arrived', ${actor.id}, ${actor.name}, ${now}::bigint)`;
      await wasSeen(tx, actor, {
        orgId: input.orgId,
        patientId: input.patientId,
        action: "arrive",
      });
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new ClinicError("Ese paciente ya está en ese servicio.");
    throw error;
  }
  return { id: input.id };
}

export async function moveEncounter(
  context: ClinicContext,
  { id, status }: { id: string; status: EncounterStatus },
) {
  requireKey(context, PERMISSION.clinicRegister);
  const { sql, actor } = context;
  const centres = new Set((await centresOf(context, "salud-admision")).map((one) => one.id));
  const now = Date.now();
  await sql.transaction(async (tx) => {
    const [row] = await tx<{ org: string; patient: string; status: EncounterStatus }>`
      select org_id as org, patient_id as patient, status from clinic_encounter
      where id = ${id} for update`;
    if (!row || !centres.has(row.org)) throw new ClinicError("Esa atención no está.");
    if (row.status === status) return;
    if (!NEXT[row.status]?.includes(status))
      throw new ClinicError("Otra persona cambió esta atención. Mírala de nuevo.");
    await tx`
      update clinic_encounter set status = ${status},
        started_at = case when ${status} = 'in-progress' then ${now}::bigint else started_at end,
        ended_at = case when ${status} in ('finished', 'cancelled') then ${now}::bigint
          else ended_at end
      where id = ${id}`;
    await tx`insert into clinic_encounter_event (encounter_id, status, actor_id, actor_name, at)
      values (${id}, ${status}, ${actor.id}, ${actor.name}, ${now}::bigint)`;
    await wasSeen(tx, actor, { orgId: row.org, patientId: row.patient, action: "move" });
  });
  return { id };
}
