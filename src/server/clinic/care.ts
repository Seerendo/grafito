import {
  allergiesKnown,
  careMissing,
  changeBackground,
  sameDiagnosis,
  tooMany,
  type Background,
  type BackgroundChange,
  type CareData,
  type CareRecord,
  type CareStatus,
  type Diagnosis,
} from "@/domain/clinic-care";
import type { Patient } from "@/domain/clinic";
import { DAY_MS, type Appointment, type CatalogKind } from "@/domain/clinic-agenda";
import { shownCode } from "@/domain/clinic-codes";
import { monthsOn, takeRight, type NursingRecord } from "@/domain/clinic-nursing";
import { PERMISSION } from "@/domain/permissions";
import type { Sql } from "@/lib/db";
import { happened, waitingFor } from "./appointments";
import { endOf, namer, notLate, patientIn, shortPatient } from "./attention";
import { keepBackground, readBackground } from "./background";
import { catalogOf } from "./catalog";
import { ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { nursingOf } from "./nursing";
import { matches, patientFor, patientOf, searchFor, type PatientRow } from "./patients";
import { openKey, seal, unseal, type PatientKey } from "./seal";

/** Atención médica: who is to be seen, and the clinical record of each patient. */
const PART = "salud-consulta";
const PAGE = 50;
const GONE = "Esa atención no está.";
const CHANGED = "Otra persona cambió esta atención. Ábrela de nuevo.";

type Row = Omit<PatientRow, "id" | "data" | "version"> & {
  id: string;
  orgId: string;
  centre: string;
  appointmentId: string | null;
  status: CareStatus;
  start: unknown;
  end: unknown;
  actorId: string;
  actor: string;
  written: unknown;
  sealed: string;
  patientId: string;
  data: string;
  version: unknown;
};
const LISTED = `select n.id, n.org_id as "orgId", o.name as centre,
    n.appointment_id as "appointmentId", n.status, n.started_at as start, n.ended_at as end,
    n.actor_id as "actorId", n.actor_name as actor, n.version as written, n.data as sealed,
    p.id as "patientId", p.org_id as org, p.key, p.data, p.number, p.version,
    p.created_at as created, p.updated_at as updated
  from clinic_care n join app_org o on o.id = n.org_id
    join clinic_patient p on p.id = n.patient_id`;
const partOf = (id: string) => `care:${id}`;
const recordOf = (row: Row, { actor }: ClinicContext, key: PatientKey): CareRecord => ({
  id: row.id,
  orgId: row.orgId,
  centre: row.centre,
  appointmentId: row.appointmentId,
  status: row.status,
  start: Number(row.start),
  end: Number(row.end),
  actor: row.actor,
  mine: row.actorId === actor.id,
  version: Number(row.written),
  data: JSON.parse(unseal(key, partOf(row.id), row.sealed)) as CareData,
});

/** In a list: whom, and what it was for. */
export type CareDone = Omit<CareRecord, "data"> & {
  patient: Patient;
  reason: string;
  diagnosis: string;
};
const doneOf = (row: Row, context: ClinicContext): CareDone => {
  const { data, ...record } = recordOf(row, context, openKey(row.patientId, row.key));
  const first = data.diagnoses.find((one) => one.rank === "main");
  return {
    ...record,
    patient: shortPatient({ ...row, id: row.patientId }),
    reason: data.reason.text,
    diagnosis: first ? [shownCode("icd10", first.code), first.name].filter(Boolean).join(" ") : "",
  };
};

/** Who came and is to be seen, and whether somebody has begun with them. */
export async function readCareWaiting(
  context: ClinicContext,
  { orgId }: { orgId: string },
): Promise<{ appointments: (Appointment & { draft: { id: string; actor: string } | null })[] }> {
  requireKey(context, PERMISSION.clinicPractise);
  await requireCentre(context, orgId, PART);
  const { sql, actor } = context;
  const appointments = await waitingFor(sql, orgId, Date.now() - DAY_MS, "care");
  if (!appointments.length) return { appointments: [] };
  await wasSeen(sql, actor, { orgId, action: "list", shown: appointments.length, every: 15 });
  const drafts = await sql<{ id: string; appointment: string; actor: string }>`
    select id, appointment_id as appointment, actor_name as actor from clinic_care
    where org_id = ${orgId} and status = 'draft' and appointment_id is not null`;
  const of = new Map(drafts.map(({ appointment, ...draft }) => [appointment, draft]));
  return { appointments: appointments.map((one) => ({ ...one, draft: of.get(one.id) ?? null })) };
}

/** The attentions of a centre, the last ones first: those that ended, or those that did not. */
export async function findCare(
  context: ClinicContext,
  {
    orgId,
    query,
    status,
    page = 0,
  }: { orgId: string; query: string; status: CareStatus; page?: number },
): Promise<{ records: CareDone[]; more: boolean }> {
  requireKey(context, PERMISSION.clinicPractise);
  const { sql, actor } = context;
  const { institution } = await requireCentre(context, orgId, PART);
  const text = query.trim();
  const wanted = text ? await searchFor(sql, institution, text) : null;
  if (wanted && !wanted.digests.length && !wanted.number) return { records: [], more: false };
  const rows = await sql.query<Row>(
    `${LISTED} where n.org_id = $1 and n.status = $4
       ${wanted ? `and ${matches("$5", "$6", "$7")}` : ""}
     order by n.started_at desc, n.id limit $2::int offset $3::int`,
    [
      orgId,
      PAGE + 1,
      page * PAGE,
      status,
      ...(wanted ? [wanted.number, wanted.digests.length, wanted.digests.join("\n")] : []),
    ],
  );
  const records = rows.slice(0, PAGE).map((row) => doneOf(row, context));
  if (records.length)
    await wasSeen(sql, actor, {
      orgId,
      action: text ? "search" : "list",
      shown: records.length,
      ...(text || page ? {} : { every: 15 }),
    });
  return { records, more: rows.length > PAGE };
}

export type ClinicalRecord = {
  patient: Patient;
  background: Background;
  /** Those that ended, in any centre of the institution, the last one first. */
  records: CareRecord[];
  /** What nursing did, which the vital signs are of. */
  nursing: NursingRecord[];
};
/** The clinical record of a patient. A draft is not of it. */
export async function readRecord(
  context: ClinicContext,
  patientId: string,
): Promise<ClinicalRecord> {
  requireKey(context, PERMISSION.clinicPractise);
  const { sql, actor } = context;
  const { row: patient, key, orgId } = await patientIn(context, patientId, PART);
  await wasSeen(sql, actor, { orgId, patientId, action: "record", every: 15 });
  const [{ background }, rows, nursing] = await Promise.all([
    readBackground(sql, key),
    sql.query<Row>(
      `${LISTED} where n.patient_id = $1 and n.status = 'done'
       order by n.started_at desc, n.id limit 100`,
      [patientId],
    ),
    nursingOf(sql, patientId),
  ]);
  return {
    patient: patientOf(patient),
    background,
    records: rows.map((row) => recordOf(row, context, key)),
    nursing,
  };
}

/** One attention, with the record it is of. */
export async function readCare(
  context: ClinicContext,
  id: string,
): Promise<ClinicalRecord & { record: CareRecord }> {
  requireKey(context, PERMISSION.clinicPractise);
  const [row] = await context.sql.query<Row>(`${LISTED} where n.id = $1`, [id]);
  if (!row) throw new ClinicError(GONE);
  const all = await readRecord(context, row.patientId).catch((error: unknown) => {
    // Not there and not allowed are the same answer.
    throw error instanceof ClinicError ? new ClinicError(GONE) : error;
  });
  return { ...all, record: recordOf(row, context, openKey(row.patientId, row.key)) };
}

type Chosen = { id: string };
export type CareInput = {
  /** Made by who sends it: the same one twice is one attention. */
  id: string;
  /** Of one that is there already, the one that was seen. */
  version?: number;
  orgId: string;
  patientId: string;
  appointmentId?: string;
  /** Without it, it stays as a draft. */
  done: boolean;
  start: number;
  /** Without it, now. */
  end?: number;
  /** The day of the start where it was, which says the age of the patient. */
  day: string;
  background: BackgroundChange;
  data: Omit<CareData, "reason" | "diagnoses" | "advice" | "where"> & {
    reason: Omit<CareData["reason"], "kind" | "relation"> & {
      kind: Chosen | null;
      relation: Chosen | null;
    };
    diagnoses: Diagnosis[];
    advice: string[];
    where: { outside: boolean; placeId?: string };
  };
};
const FROM: readonly CatalogKind[] = ["care", "relation", "advice", "place"];

/** The diagnoses with the name of the list; those that were there keep the one they had. */
async function named(
  sql: Sql,
  diagnoses: readonly Diagnosis[],
  before: readonly Diagnosis[],
): Promise<Diagnosis[]> {
  if (tooMany(diagnoses)) throw new ClinicError("Hay demasiados diagnósticos de esa clase.");
  if (diagnoses.some((one, at) => diagnoses.slice(0, at).some((had) => sameDiagnosis(one, had))))
    throw new ClinicError("Ese diagnóstico ya está en esta atención.");
  const fresh = diagnoses.filter((one) => !before.some((had) => sameDiagnosis(one, had)));
  if (!fresh.length) return [...diagnoses];
  const codes = fresh.map(({ code }) => code).filter(Boolean);
  const rows = codes.length
    ? await sql<{ code: string; name: string }>`
        select code, name from clinic_code where system = 'icd10' and active
          and code = any(string_to_array(${codes.join("\n")}, E'\\n'))`
    : [];
  const names = new Map(rows.map(({ code, name }) => [code, name]));
  if (codes.some((code) => !names.has(code)))
    throw new ClinicError("Ese diagnóstico no está en la lista.");
  if (codes.length < fresh.length) {
    // Written by hand only where there is no list to choose from.
    const [list] = await sql`select 1 from clinic_code where system = 'icd10' and active limit 1`;
    if (list) throw new ClinicError("Elige el diagnóstico de la lista.");
  }
  return diagnoses.map((one) => ({
    ...one,
    name: before.find((had) => sameDiagnosis(one, had))?.name ?? names.get(one.code) ?? one.name,
  }));
}

export async function saveCare(
  context: ClinicContext,
  input: CareInput,
): Promise<{ id: string; version: number; background: Background }> {
  requireKey(context, PERMISSION.clinicPractise);
  const { sql, actor } = context;
  const { id, version, orgId, patientId, appointmentId, done, start, data: given } = input;
  const centre = await requireCentre(context, orgId, PART);
  const { row: patient, key } = await patientFor(context, patientId);
  if (patient.org !== centre.institution)
    throw new ClinicError("Ese paciente es de otra institución.");
  if (patient.number === null)
    throw new ClinicError("Esa persona todavía no es paciente: regístrala primero.");
  const now = Date.now();
  const end = endOf(input, now);
  const months = monthsOn(patientOf(patient).born, input.day);
  if (given.takes.some((one) => !takeRight(one, months) || one.at > now + 5 * 60_000))
    throw new ClinicError("Revisa los signos vitales.");
  const items = await catalogOf(sql, centre, FROM);

  return sql.transaction(async (tx) => {
    // One after another for a patient: what they have is written over what there is.
    await tx`select 1 from clinic_patient where id = ${patientId} for update`;
    const [had] = await tx<{
      org_id: string;
      patient_id: string;
      appointment_id: string | null;
      status: CareStatus;
      started_at: unknown;
      actor_id: string;
      version: unknown;
      data: string;
    }>`select * from clinic_care where id = ${id} for update`;
    if (
      had &&
      (had.org_id !== orgId ||
        had.patient_id !== patientId ||
        had.appointment_id !== (appointmentId ?? null))
    )
      throw new ClinicError(GONE);
    if (!had && version) throw new ClinicError(GONE);
    // The first one may come again when its answer was lost, with more written since.
    const seen = version ?? 1;
    if (had && (Number(had.version) !== seen || (!version && had.actor_id !== actor.id)))
      throw new ClinicError(CHANGED);
    if (had?.status === "done") {
      if (!version)
        return { id, version: seen, background: (await readBackground(tx, key)).background };
      if (had.actor_id !== actor.id)
        throw new ClinicError("Solo la corrige quien hizo la atención.");
      if (!done) throw new ClinicError("Esa atención ya terminó.");
    }
    notLate(start, had && Number(had.started_at), now);
    const before = had ? (JSON.parse(unseal(key, partOf(id), had.data)) as CareData) : undefined;
    const of = namer(items, {
      care: [before?.reason.kind],
      relation: [before?.reason.relation],
      advice: before?.advice,
      place: [before?.where.place],
    });
    const data: CareData = {
      ...given,
      reason: {
        ...given.reason,
        kind: given.reason.kind && of("care", given.reason.kind.id),
        relation: given.reason.relation && of("relation", given.reason.relation.id),
      },
      takes: [...given.takes].sort((one, other) => one.at - other.at),
      diagnoses: await named(tx, given.diagnoses, before?.diagnoses ?? []),
      advice: [...new Set(given.advice)].map((one) => of("advice", one)),
      where: {
        outside: given.where.outside,
        place: given.where.outside && given.where.placeId ? of("place", given.where.placeId) : null,
      },
    };
    const known = await readBackground(tx, key);
    const background = changeBackground(
      known.background,
      input.background,
      { actor: actor.name, at: now },
      (one) => of("relation", one),
    );
    if (done && careMissing(data, allergiesKnown(background)).length)
      throw new ClinicError("Faltan datos obligatorios.");
    await keepBackground(tx, context, key, known, background, now);
    if (appointmentId && (!had || (done && had.status === "draft"))) {
      const [one] = await tx<{ org: string; patient: string; status: string; waits: boolean }>`
        select org_id as org, patient_id as patient, status, stage is not distinct from 'nursing'
          and module_open_org('salud-enfermeria', org_id) as waits
        from clinic_appointment where id = ${appointmentId} for update`;
      if (!one || one.org !== orgId || one.patient !== patientId)
        throw new ClinicError("Esa cita no está.");
      if (!had) {
        const [begun] = await tx`select 1 from clinic_care where appointment_id = ${appointmentId}`;
        if (begun) throw new ClinicError("Otra persona ya atiende esa cita.");
        if (one.status !== "arrived" || one.waits)
          throw new ClinicError("Esa cita no espera a que la atiendan.");
      }
      if (done && one.status === "arrived") {
        await tx`update clinic_appointment set status = 'fulfilled', version = version + 1
          where id = ${appointmentId}`;
        await happened(tx, context, appointmentId, "fulfilled");
      }
    }
    const text = JSON.stringify(data);
    const status: CareStatus = done ? "done" : "draft";
    const next = had ? Number(had.version) + 1 : 1;
    if (had)
      // Whoever ends it is who answers for it.
      await tx`update clinic_care set data = ${seal(key, partOf(id), text)}, version = ${next},
        status = ${status}, started_at = ${start}::bigint, ended_at = ${end}::bigint,
        actor_id = ${actor.id}, actor_name = ${actor.name} where id = ${id}`;
    else
      await tx`insert into clinic_care (id, org_id, patient_id, appointment_id, status,
          started_at, ended_at, data, actor_id, actor_name, created_at)
        values (${id}, ${orgId}, ${patientId}, ${appointmentId ?? null}, ${status},
          ${start}::bigint, ${end}::bigint, ${seal(key, partOf(id), text)}, ${actor.id},
          ${actor.name}, ${now}::bigint)`;
    // With its times, which may be corrected too.
    await tx`insert into clinic_care_version (care_id, version, status, data, actor_id, actor_name, at)
      values (${id}, ${next}, ${status},
        ${seal(key, `care-version:${id}:${next}`, JSON.stringify({ start, end, data }))},
        ${actor.id}, ${actor.name}, ${now}::bigint)`;
    await wasSeen(tx, actor, {
      orgId,
      patientId,
      action: !done ? "draft" : had?.status === "done" ? "repractise" : "practise",
    });
    return { id, version: next, background };
  });
}
