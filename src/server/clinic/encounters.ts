import {
  isOpen,
  NEXT,
  type Admission,
  type Encounter,
  type EncounterEvent,
  type EncounterKind,
  type EncounterStatus,
} from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { centresOf, ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { lines, patientFor, patientOf, searchFor, type PatientRow } from "./patients";
import { openKey, seal, unseal } from "./seal";

/** Admisión: who has come, for which service, and where they are in it. */
type Row = Omit<Encounter, "arrivedAt" | "startedAt" | "endedAt"> & {
  patientId: string;
  key: string;
  arrivedAt: unknown;
  startedAt: unknown;
  endedAt: unknown;
};
const GONE = "Esa atención no está.";
const CHANGED = "Otra persona cambió esta atención. Mírala de nuevo.";
const THERE = "Ese paciente ya está en ese servicio.";
const when = (value: unknown) => (value === null ? null : Number(value));
const encounterOf = (row: Row): Encounter => ({
  id: row.id,
  serviceId: row.serviceId,
  service: row.service,
  centre: row.centre,
  kind: row.kind,
  status: row.status,
  reason: row.reason ? unseal(openKey(row.patientId, row.key), `reason:${row.id}`, row.reason) : "",
  arrivedAt: Number(row.arrivedAt),
  startedAt: when(row.startedAt),
  endedAt: when(row.endedAt),
});

const PAGE = 50;
/** An encounter with its patient, whose columns are apart. */
const LISTED = `select e.id, e.patient_id as "patientId", e.service_id as "serviceId", e.kind,
    e.status, e.reason, e.arrived_at as "arrivedAt", e.started_at as "startedAt",
    e.ended_at as "endedAt", e.org_id as "centreId", s.name as service, o.name as centre,
    p.org_id as org, p.key, p.data, p.number, p.version, p.created_at as created,
    p.updated_at as updated
  from clinic_encounter e join clinic_service s on s.id = e.service_id
    join app_org o on o.id = e.org_id join clinic_patient p on p.id = e.patient_id`;
type Listed = Row & Omit<PatientRow, "id"> & { centreId: string };
const admissionOf = (row: Listed): Admission => ({
  ...encounterOf(row),
  patient: patientOf({ ...row, id: row.patientId }),
});

/** Who is here now, emergencies first and each by when they came; or all, the last ones first. */
export async function readBoard(
  context: ClinicContext,
  { orgId, all, query, page }: { orgId: string; all: boolean; query: string; page: number },
) {
  requireKey(context, PERMISSION.clinicRegister);
  const { institution } = await requireCentre(context, orgId, "salud-admision");
  const { sql, actor } = context;
  const text = query.trim();
  const { digests, number } = text
    ? await searchFor(sql, institution, text)
    : { digests: [], number: null };
  if (text && !digests.length && !number) return { waiting: [], more: false };
  const rows = await sql.query<Listed>(
    `${LISTED} where e.org_id = $1
      ${all ? "" : "and e.status in ('arrived', 'triaged', 'in-progress', 'onleave')"}
      ${
        text
          ? `and (p.number = $4::bigint or ($5::int > 0 and p.id in (
               select t.patient_id from clinic_patient_term t
               where t.digest = any(string_to_array($6, E'\\n'))
               group by t.patient_id having count(*) = $5::int)))`
          : ""
      }
     order by ${all ? "e.arrived_at desc" : "e.kind = 'emergency' desc, e.arrived_at"}, e.id
     limit $2::int offset $3::int`,
    [orgId, PAGE + 1, page * PAGE, ...(text ? [number, digests.length, lines(digests)] : [])],
  );
  const waiting = rows.slice(0, PAGE).map(admissionOf);
  if (waiting.length)
    await wasSeen(sql, actor, {
      orgId,
      action: text ? "search" : "list",
      shown: waiting.length,
      // Who is here is read again and again while it is in sight.
      ...(text ? {} : { every: 15 }),
    });
  return { waiting, more: rows.length > PAGE };
}

/** One admission, and what was done in it. */
export async function readEncounter(context: ClinicContext, id: string) {
  requireKey(context, PERMISSION.clinicRegister);
  const { sql, actor } = context;
  const [row] = await sql.query<Listed>(`${LISTED} where e.id = $1`, [id]);
  const centres = await centresOf(context, "salud-admision");
  if (!row || !centres.some((one) => one.id === row.centreId)) throw new ClinicError(GONE);
  await wasSeen(sql, actor, {
    orgId: row.centreId,
    patientId: row.patientId,
    action: "visits",
    every: 15,
  });
  const events = await sql<EncounterEvent>`
    select seq, status, actor_name as actor, at from clinic_encounter_event
    where encounter_id = ${id} order by seq desc limit 100`;
  return {
    admission: admissionOf(row),
    orgId: row.centreId,
    events: events.map((one) => ({ ...one, seq: Number(one.seq), at: Number(one.at) })),
  };
}

export async function readEncounters(context: ClinicContext, patientId: string) {
  requireKey(context, PERMISSION.clinicRegister);
  const { orgId } = await patientFor(context, patientId);
  await wasSeen(context.sql, context.actor, { orgId, patientId, action: "visits", every: 15 });
  const rows = await context.sql<Row>`
    select e.id, e.patient_id as "patientId", e.service_id as "serviceId", e.kind, e.status, e.reason,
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
    if ((error as { code?: string }).code === "23505") throw new ClinicError(THERE);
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
    if (!row || !centres.has(row.org)) throw new ClinicError(GONE);
    if (row.status === status) return;
    if (!NEXT[row.status]?.includes(status)) throw new ClinicError(CHANGED);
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

export type ChangeInput = {
  id: string;
  /** The last thing done in it that whoever changes it saw. */
  seq: number;
  serviceId: string;
  kind: EncounterKind;
  reason: string;
};

/** What an admission says, while it is going on. What it said before is kept. */
export async function changeEncounter(context: ClinicContext, input: ChangeInput) {
  requireKey(context, PERMISSION.clinicRegister);
  const { sql, actor } = context;
  const centres = await centresOf(context, "salud-admision");
  const now = Date.now();
  const { id } = input;
  try {
    await sql.transaction(async (tx) => {
      type Had = Pick<Encounter, "status" | "kind" | "reason" | "serviceId">;
      const [row] = await tx<Had & { org: string; patientId: string; key: string }>`
        select e.org_id as org, e.patient_id as "patientId", e.service_id as "serviceId",
          e.status, e.kind, e.reason, p.key
        from clinic_encounter e join clinic_patient p on p.id = e.patient_id
        where e.id = ${id} for update of e`;
      if (!row || !centres.some((one) => one.id === row.org)) throw new ClinicError(GONE);
      const [last] = await tx<{ seq: unknown }>`
        select max(seq) as seq from clinic_encounter_event where encounter_id = ${id}`;
      if (Number(last?.seq) !== input.seq) throw new ClinicError(CHANGED);
      if (!isOpen(row.status)) throw new ClinicError("Esa atención ya terminó.");
      if (row.serviceId !== input.serviceId) {
        const [service] = await tx<{ archived: boolean }>`
          select archived from clinic_service
          where id = ${input.serviceId} and org_id = ${row.org} for share`;
        if (!service || service.archived)
          throw new ClinicError("Elige un servicio que esté en uso.");
      }
      const key = openKey(row.patientId, row.key);
      const before = JSON.stringify({
        serviceId: row.serviceId,
        kind: row.kind,
        reason: row.reason ? unseal(key, `reason:${id}`, row.reason) : "",
      });
      const reason = input.reason ? seal(key, `reason:${id}`, input.reason) : "";
      await tx`update clinic_encounter set service_id = ${input.serviceId}, kind = ${input.kind},
        reason = ${reason} where id = ${id}`;
      await tx`
        insert into clinic_encounter_event (encounter_id, status, actor_id, actor_name, at, before)
        values (${id}, 'changed', ${actor.id}, ${actor.name}, ${now}::bigint,
          ${seal(key, `before:${id}`, before)})`;
      await wasSeen(tx, actor, { orgId: row.org, patientId: row.patientId, action: "edit" });
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ClinicError(THERE);
    throw error;
  }
  return { id };
}
