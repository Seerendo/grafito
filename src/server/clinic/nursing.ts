import {
  missingParts,
  monthsOn,
  PARTS_OF,
  canGive,
  takeRight,
  type NursingData,
  type NursingReason,
  type NursingRecord,
  type Take,
} from "@/domain/clinic-nursing";
import { DAY_MS, type Appointment, type CatalogKind } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import type { Patient } from "@/domain/clinic";
import { changeBackground, type BackgroundChange } from "@/domain/clinic-care";
import type { Sql } from "@/lib/db";
import { endOf, namer, notLate, patientIn, shortPatient } from "./attention";
import { waitingFor, happened } from "./appointments";
import { keepBackground, readBackground } from "./background";
import { catalogOf } from "./catalog";
import { centresOf, ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { matches, patientFor, patientOf, searchFor, type PatientRow } from "./patients";
import { openKey, seal, unseal, type PatientKey } from "./seal";

/** Enfermería: who waits for it, and what was measured and done to each patient. */
const PART = "salud-enfermeria";
const PAGE = 50;
const GONE = "Esa atención no está.";
const CHANGED = "Otra persona cambió esta atención. Ábrela de nuevo.";
/** How long somebody who came is waited for. */
const WAITING_MS = DAY_MS;

type Row = Omit<PatientRow, "id" | "data" | "version"> & {
  id: string;
  orgId: string;
  centre: string;
  appointmentId: string | null;
  reason: NursingReason;
  start: unknown;
  end: unknown;
  actor: string;
  written: unknown;
  sealed: string;
  patientId: string;
  data: string;
  version: unknown;
};
const LISTED = `select n.id, n.org_id as "orgId", o.name as centre,
    n.appointment_id as "appointmentId", n.reason, n.started_at as start, n.ended_at as end,
    n.actor_name as actor, n.version as written, n.data as sealed, p.id as "patientId",
    p.org_id as org, p.key, p.data, p.number, p.version, p.created_at as created,
    p.updated_at as updated
  from clinic_nursing n join app_org o on o.id = n.org_id
    join clinic_patient p on p.id = n.patient_id`;
const partOf = (id: string) => `nursing:${id}`;
const recordOf = (row: Row, key: PatientKey = openKey(row.patientId, row.key)): NursingRecord => ({
  id: row.id,
  orgId: row.orgId,
  centre: row.centre,
  appointmentId: row.appointmentId,
  reason: row.reason,
  start: Number(row.start),
  end: Number(row.end),
  actor: row.actor,
  version: Number(row.written),
  data: JSON.parse(unseal(key, partOf(row.id), row.sealed)) as NursingData,
});
export type NursingDone = Omit<NursingRecord, "data"> & { patient: Patient };

/** Who came and is waiting for nursing. Without Citas nobody does: they come without a time. */
export async function readWaiting(
  context: ClinicContext,
  { orgId }: { orgId: string },
): Promise<{ appointments: Appointment[] }> {
  requireKey(context, PERMISSION.clinicNurse);
  await requireCentre(context, orgId, PART);
  const appointments = await waitingFor(context.sql, orgId, Date.now() - WAITING_MS);
  if (appointments.length)
    await wasSeen(context.sql, context.actor, {
      orgId,
      action: "list",
      shown: appointments.length,
      every: 15,
    });
  return { appointments };
}

/** Whom nursing has attended in a centre, the last ones first. */
export async function findNursing(
  context: ClinicContext,
  { orgId, query, page = 0 }: { orgId: string; query: string; page?: number },
): Promise<{ records: NursingDone[]; more: boolean }> {
  requireKey(context, PERMISSION.clinicNurse);
  const { sql, actor } = context;
  const { institution } = await requireCentre(context, orgId, PART);
  const text = query.trim();
  const wanted = text ? await searchFor(sql, institution, text) : null;
  if (wanted && !wanted.digests.length && !wanted.number) return { records: [], more: false };
  const rows = await sql.query<Row>(
    `${LISTED} where n.org_id = $1 ${wanted ? `and ${matches("$4", "$5", "$6")}` : ""}
     order by n.started_at desc, n.id limit $2::int offset $3::int`,
    [
      orgId,
      PAGE + 1,
      page * PAGE,
      ...(wanted ? [wanted.number, wanted.digests.length, wanted.digests.join("\n")] : []),
    ],
  );
  const records = rows.slice(0, PAGE).map((row) => {
    const { data: _, ...record } = recordOf(row);
    return { ...record, patient: shortPatient({ ...row, id: row.patientId }) };
  });
  if (records.length)
    await wasSeen(sql, actor, {
      orgId,
      action: text ? "search" : "list",
      shown: records.length,
      ...(text || page ? {} : { every: 15 }),
    });
  return { records, more: rows.length > PAGE };
}

/** What nursing did with a patient in any centre of their institution, the last ones first. */
export async function nursingOf(sql: Sql, patientId: string): Promise<NursingRecord[]> {
  const rows = await sql.query<Row>(
    `${LISTED} where n.patient_id = $1 order by n.started_at desc, n.id limit 100`,
    [patientId],
  );
  return rows.map((row) => recordOf(row));
}

export async function readNursingHistory(context: ClinicContext, patientId: string) {
  requireKey(context, PERMISSION.clinicNurse);
  // Of a centre where nursing is on, and not of any they work in.
  const { row, key, orgId } = await patientIn(context, patientId, PART);
  await wasSeen(context.sql, context.actor, {
    orgId,
    patientId,
    action: "nursing",
    every: 15,
  });
  return {
    patient: patientOf(row),
    background: (await readBackground(context.sql, key)).background,
    records: await nursingOf(context.sql, patientId),
  };
}

export async function readNursing(context: ClinicContext, id: string) {
  requireKey(context, PERMISSION.clinicNurse);
  const [row] = await context.sql.query<Row>(`${LISTED} where n.id = $1`, [id]);
  if (!row || !(await centresOf(context, PART)).some((one) => one.id === row.orgId))
    throw new ClinicError(GONE);
  return { id, ...(await readNursingHistory(context, row.patientId)) };
}

export type NursingInput = {
  /** Made by who sends it: the same one twice is one attention. */
  id: string;
  /** Of one that is there already, the one that was seen. */
  version?: number;
  orgId: string;
  patientId: string;
  appointmentId?: string;
  reason: NursingReason;
  start: number;
  /** Without it, now. */
  end?: number;
  /** The day of the start where it was, which says the age of the patient. */
  day: string;
  /** What was said of the patient, whatever they came for. */
  background?: BackgroundChange;
  data: {
    takes: Take[];
    advice: string[];
    delivery: { id: string; number: number; quantity: number; note: string } | null;
    procedures: { id: string; note: string; supplies: { name: string; quantity: number }[] }[];
    where: { outside: boolean; placeId?: string };
  };
};

const FROM: readonly CatalogKind[] = ["advice", "contraceptive", "procedure", "place", "relation"];

export async function saveNursing(context: ClinicContext, input: NursingInput) {
  requireKey(context, PERMISSION.clinicNurse);
  const { sql, actor } = context;
  const { id, version, orgId, patientId, appointmentId, reason, start, data: given } = input;
  const centre = await requireCentre(context, orgId, PART);
  const { row: patient, key } = await patientFor(context, patientId);
  if (patient.org !== centre.institution)
    throw new ClinicError("Ese paciente es de otra institución.");
  if (patient.number === null)
    throw new ClinicError("Esa persona todavía no es paciente: regístrala primero.");
  if (reason === "visit" && !appointmentId) throw new ClinicError("Esa cita no está.");
  if (reason !== "visit" && appointmentId) throw new ClinicError("No se pudo completar.");
  const now = Date.now();
  const end = endOf(input, now);
  const months = monthsOn(patientOf(patient).born, input.day);
  if (given.takes.some((one) => !takeRight(one, months) || one.at > now + 5 * 60_000))
    throw new ClinicError("Revisa los signos vitales.");
  if (given.delivery && !canGive(months))
    throw new ClinicError("A esa edad no se entregan anticonceptivos.");
  const items = await catalogOf(sql, centre, FROM);

  await sql.transaction(async (tx) => {
    await tx`select 1 from clinic_patient where id = ${patientId} for update`;
    const [had] = await tx<{
      org_id: string;
      patient_id: string;
      appointment_id: string | null;
      reason: string;
      started_at: unknown;
      version: number;
      data: string;
    }>`select * from clinic_nursing where id = ${id} for update`;
    if (had && (had.org_id !== orgId || had.patient_id !== patientId)) throw new ClinicError(GONE);
    if (had && !version) return;
    if (!had && version) throw new ClinicError(GONE);
    if (had && Number(had.version) !== version) throw new ClinicError(CHANGED);
    if (had && (had.reason !== reason || had.appointment_id !== (appointmentId ?? null)))
      throw new ClinicError(GONE);
    notLate(start, had && Number(had.started_at), now);
    const before = had ? (JSON.parse(unseal(key, partOf(id), had.data)) as NursingData) : undefined;
    const data = named(given, items, before);
    if (missingParts(reason, data).length) throw new ClinicError("Faltan datos obligatorios.");
    const parts = PARTS_OF[reason];
    if (
      (data.takes.length && !parts.includes("takes")) ||
      (data.advice.length && !parts.includes("advice")) ||
      (data.delivery && !parts.includes("delivery")) ||
      (data.procedures.length && !parts.includes("procedures"))
    )
      throw new ClinicError("No se pudo completar.");
    if (appointmentId && !had) {
      const [one] = await tx<{ org: string; patient: string; status: string; stage: string }>`
        select org_id as org, patient_id as patient, status, stage from clinic_appointment
        where id = ${appointmentId} for update`;
      if (!one || one.org !== orgId || one.patient !== patientId)
        throw new ClinicError("Esa cita no está.");
      if (one.status !== "arrived" || one.stage !== "nursing")
        throw new ClinicError("Esa cita ya no espera a enfermería.");
      await tx`update clinic_appointment set stage = 'ready', version = version + 1
        where id = ${appointmentId}`;
      await happened(tx, context, appointmentId, "nursed");
    }
    if (input.background) {
      const known = await readBackground(tx, key);
      const by = { actor: actor.name, at: now };
      const next = changeBackground(known.background, input.background, by, (one) =>
        namer(items, {})("relation", one),
      );
      await keepBackground(tx, context, key, known, next, now);
    }
    const text = JSON.stringify(data);
    const next = had ? Number(had.version) + 1 : 1;
    if (had)
      await tx`update clinic_nursing set data = ${seal(key, partOf(id), text)}, version = ${next},
        started_at = ${start}::bigint, ended_at = ${end}::bigint where id = ${id}`;
    else
      await tx`insert into clinic_nursing (id, org_id, patient_id, appointment_id, reason,
          started_at, ended_at, data, actor_id, actor_name, created_at)
        values (${id}, ${orgId}, ${patientId}, ${appointmentId ?? null}, ${reason},
          ${start}::bigint, ${end}::bigint, ${seal(key, partOf(id), text)}, ${actor.id},
          ${actor.name}, ${now}::bigint)`;
    // With its times, which may be corrected too.
    await tx`insert into clinic_nursing_version (nursing_id, version, data, actor_id, actor_name, at)
      values (${id}, ${next}, ${seal(key, `nursing-version:${id}:${next}`, JSON.stringify({ start, end, data }))},
        ${actor.id}, ${actor.name}, ${now}::bigint)`;
    await wasSeen(tx, actor, { orgId, patientId, action: had ? "renurse" : "nurse" });
  });
  return { id };
}

/** What was chosen, with what it is called now; what was there before keeps what it was called. */
function named(
  { takes, advice, delivery, procedures, where }: NursingInput["data"],
  items: Awaited<ReturnType<typeof catalogOf>>,
  before?: NursingData,
): NursingData {
  const of = namer(items, {
    advice: before?.advice,
    procedure: before?.procedures,
    contraceptive: [before?.delivery],
    place: [before?.where.place],
  });
  if (new Set(procedures.map((one) => one.id)).size !== procedures.length)
    throw new ClinicError("Ese procedimiento ya está en esta atención.");
  return {
    takes: [...takes].sort((one, other) => one.at - other.at),
    advice: [...new Set(advice)].map((id) => of("advice", id)),
    delivery: delivery && { ...delivery, ...of("contraceptive", delivery.id) },
    procedures: procedures.map((one) => ({ ...one, ...of("procedure", one.id) })),
    where: {
      outside: where.outside,
      place: where.outside && where.placeId ? of("place", where.placeId) : null,
    },
  };
}

/** Sends somebody who came to nursing, or to be seen without it. */
export async function stageAppointment(
  context: ClinicContext,
  { id, version, to }: { id: string; version: number; to: "nursing" | "care" },
) {
  const { can } = context.actor;
  if (!can(PERMISSION.clinicAppoint) && !can(PERMISSION.clinicPractise))
    requireKey(context, PERMISSION.clinicNurse);
  const { sql, actor } = context;
  const centres = await centresOf(context, PART);
  return sql.transaction(async (tx) => {
    const [row] = await tx<{
      org: string;
      patientId: string;
      status: string;
      stage: string | null;
      version: number;
    }>`select org_id as org, patient_id as "patientId", status, stage, version
      from clinic_appointment where id = ${id} for update`;
    if (!row || !centres.some((one) => one.id === row.org))
      throw new ClinicError("Esa cita no está.");
    const stage = to === "nursing" ? "nursing" : null;
    if (row.stage === stage) return { id };
    if (Number(row.version) !== version)
      throw new ClinicError("Otra persona cambió esta cita. Mírala de nuevo.");
    if (row.status !== "arrived" || row.stage === "ready")
      throw new ClinicError("Eso no se puede hacer ahora con esa cita.");
    await tx`update clinic_appointment set stage = ${stage}, version = version + 1
      where id = ${id}`;
    await happened(tx, context, id, to === "nursing" ? "to-nursing" : "to-care");
    await wasSeen(tx, actor, { orgId: row.org, patientId: row.patientId, action: "rebook" });
    return { id };
  });
}
