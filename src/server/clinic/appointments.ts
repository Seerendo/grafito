import {
  addDays,
  DAY_MS,
  freeTimes,
  inHours,
  movesOf,
  over,
  partsIn,
  type Appointment,
  type AppointmentEvent,
  type AppointmentMove,
  type AppointmentStatus,
  type CatalogItem,
  type Clash,
  type Slot,
} from "@/domain/clinic-agenda";
import type { ClinicCentre } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import type { Sql } from "@/lib/db";
import { moduleOn } from "@/server/switches";
import { catalogOf } from "./catalog";
import { centresOf, ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { patientFor, patientOf, type PatientRow } from "./patients";
import { openKey, seal, unseal, type PatientKey } from "./seal";

/** Citas: who comes, when, to whom and where. */
const GONE = "Esa cita no está.";
const CHANGED = "Otra persona cambió esta cita. Mírala de nuevo.";
const MOST = 500;

/** Whether they were seen is said by the encounter that began when they came. */
const STATUS = `case when a.status = 'arrived' and e.status = 'finished' then 'fulfilled'
  else a.status end`;
const LISTED = `select a.id, a.org_id as "orgId", o.name as centre, a.starts_at as start, a.minutes,
    ${STATUS} as status, a.service_id as "serviceId", s.name as service,
    a.professional_id as "professionalId", w.name as professional,
    a.room_id as "roomId", coalesce(r.name, '') as room, a.visit_id as "visitId",
    coalesce(v.name, '') as visit, a.reason, a.notes, a.encounter_id as "encounterId",
    a.version as "appointmentVersion", p.id as "patientId", p.org_id as org, p.key, p.data,
    p.number, p.version, p.created_at as created, p.updated_at as updated
  from clinic_appointment a join app_org o on o.id = a.org_id
    join clinic_service s on s.id = a.service_id
    join clinic_catalog w on w.org_id = a.org_id and w.id = a.professional_id
    left join clinic_catalog r on r.org_id = a.org_id and r.id = a.room_id
    left join clinic_catalog v on v.org_id = a.org_id and v.id = a.visit_id
    left join clinic_encounter e on e.id = a.encounter_id
    join clinic_patient p on p.id = a.patient_id`;
type Row = Omit<Appointment, "patient" | "version" | "start"> &
  Omit<PatientRow, "id"> & { start: unknown; patientId: string; appointmentVersion: number };
const open = (key: PatientKey, part: string, text: string) => (text ? unseal(key, part, text) : "");
const close = (key: PatientKey, part: string, text: string) => (text ? seal(key, part, text) : "");
const appointmentOf = (row: Row): Appointment => {
  const key = openKey(row.patientId, row.key);
  return {
    id: row.id,
    orgId: row.orgId,
    centre: row.centre,
    start: Number(row.start),
    minutes: Number(row.minutes),
    status: row.status,
    serviceId: row.serviceId,
    service: row.service,
    professionalId: row.professionalId,
    professional: row.professional,
    roomId: row.roomId,
    room: row.room,
    visitId: row.visitId,
    visit: row.visit,
    reason: open(key, `appointment-reason:${row.id}`, row.reason),
    notes: open(key, `appointment-notes:${row.id}`, row.notes),
    encounterId: row.encounterId,
    version: Number(row.appointmentVersion),
    patient: patientOf({ ...row, id: row.patientId }),
  };
};

export type AgendaAsk = {
  orgId: string;
  from: number;
  to: number;
  professionalId?: string;
  serviceId?: string;
  status?: AppointmentStatus;
};
export async function readAgenda(context: ClinicContext, ask: AgendaAsk) {
  requireKey(context, PERMISSION.clinicAppoint);
  await requireCentre(context, ask.orgId, "salud-citas");
  const rows = await context.sql.query<Row>(
    `${LISTED} where a.org_id = $1 and a.starts_at >= $2::bigint and a.starts_at < $3::bigint
      and ($4 = '' or a.professional_id = $4) and ($5 = '' or a.service_id = $5)
      and ($6 = '' or ${STATUS} = $6)
     order by a.starts_at, a.id limit ${MOST + 1}`,
    [ask.orgId, ask.from, ask.to, ask.professionalId ?? "", ask.serviceId ?? "", ask.status ?? ""],
  );
  const appointments = rows.slice(0, MOST).map(appointmentOf);
  if (appointments.length)
    await wasSeen(context.sql, context.actor, {
      orgId: ask.orgId,
      action: "list",
      shown: appointments.length,
      every: 15,
    });
  return { appointments, more: rows.length > MOST };
}

/** Those of a patient, the next ones first and then the past ones. */
export async function readPatientAppointments(context: ClinicContext, patientId: string) {
  requireKey(context, PERMISSION.clinicAppoint);
  const { orgId } = await patientFor(context, patientId);
  await wasSeen(context.sql, context.actor, { orgId, patientId, action: "agenda", every: 15 });
  const rows = await context.sql.query<Row>(
    `${LISTED} where a.patient_id = $1 order by a.starts_at desc, a.id limit 100`,
    [patientId],
  );
  return { appointments: rows.map(appointmentOf) };
}

export async function readAppointment(context: ClinicContext, id: string) {
  requireKey(context, PERMISSION.clinicAppoint);
  const { sql, actor } = context;
  const [row] = await sql.query<Row>(`${LISTED} where a.id = $1`, [id]);
  const centres = await centresOf(context, "salud-citas");
  if (!row || !centres.some((one) => one.id === row.orgId)) throw new ClinicError(GONE);
  await wasSeen(sql, actor, {
    orgId: row.orgId,
    patientId: row.patientId,
    action: "agenda",
    every: 15,
  });
  const events = await sql<AppointmentEvent>`
    select seq, action, actor_name as actor, at from clinic_appointment_event
    where appointment_id = ${id} order by seq desc limit 100`;
  return {
    appointment: appointmentOf(row),
    events: events.map((one) => ({ ...one, seq: Number(one.seq), at: Number(one.at) })),
  };
}

type Taken = {
  professionalId: string;
  roomId: string | null;
  patientId: string;
  start: number;
  end: number;
};
/** What takes somebody, a room or the patient, in some time. The patient, in any centre. */
async function takenIn(
  sql: Sql,
  { orgId, patientId, except }: { orgId: string; patientId?: string; except?: string },
  from: number,
  to: number,
): Promise<Taken[]> {
  const rows = await sql<Taken & { org: string }>`
    select org_id as org, professional_id as "professionalId", room_id as "roomId",
      patient_id as "patientId", starts_at as start, starts_at + minutes * 60000 as end
    from clinic_appointment
    where status in ('booked', 'arrived') and starts_at < ${to}::bigint
      and starts_at > ${from - DAY_MS}::bigint and id <> ${except ?? ""}
      and (org_id = ${orgId} or patient_id = ${patientId ?? ""})`;
  return rows.map((one) => ({
    // What is of another centre only takes the patient.
    professionalId: one.org === orgId ? one.professionalId : "",
    roomId: one.org === orgId ? one.roomId : null,
    patientId: one.patientId,
    start: Number(one.start),
    end: Number(one.end),
  }));
}

export type SlotsAsk = {
  orgId: string;
  serviceId: string;
  /** Without it, whoever is of the service. */
  professionalId?: string;
  roomId?: string;
  patientId?: string;
  minutes: number;
  /** The first day, and how many. */
  day: string;
  days: number;
  /** The appointment that is given another time: its own does not count. */
  except?: string;
};
const worksIn = (one: CatalogItem, serviceId: string) =>
  one.kind === "professional" &&
  one.active &&
  (!one.details.serviceIds?.length || one.details.serviceIds.includes(serviceId));

async function slotsFor(sql: Sql, centre: ClinicCentre, ask: SlotsAsk): Promise<Slot[]> {
  const people = (await catalogOf(sql, centre)).filter(
    (one) => worksIn(one, ask.serviceId) && (!ask.professionalId || one.id === ask.professionalId),
  );
  const now = Date.now();
  // A day more on each side: theirs may begin before, or end after, the one here.
  const from = Date.parse(`${ask.day}T00:00:00Z`) - DAY_MS;
  const taken = await takenIn(sql, ask, from, from + (ask.days + 2) * DAY_MS);
  const slots: Slot[] = [];
  for (const { id, details } of people) {
    const busy = taken.filter(
      (one) =>
        one.professionalId === id ||
        (ask.roomId && one.roomId === ask.roomId) ||
        (ask.patientId && one.patientId === ask.patientId),
    );
    for (let count = 0; count < ask.days; count++)
      for (const start of freeTimes(addDays(ask.day, count), {
        hours: details.hours ?? [],
        zone: details.zone ?? "UTC",
        busy,
        minutes: ask.minutes,
        now,
      }))
        slots.push({ start, professionalId: id });
  }
  return slots.sort((one, other) => one.start - other.start);
}

export async function readSlots(context: ClinicContext, ask: SlotsAsk) {
  requireKey(context, PERMISSION.clinicAppoint);
  const centre = await requireCentre(context, ask.orgId, "salud-citas");
  return { slots: (await slotsFor(context.sql, centre, ask)).slice(0, 2_000) };
}

export type AppointmentInput = {
  /** Made by who sends it: the same one twice is one appointment. */
  id: string;
  /** Of one that is there already, the one that was seen. */
  version?: number;
  orgId: string;
  patientId: string;
  serviceId: string;
  professionalId: string;
  roomId?: string;
  visitId?: string;
  start: number;
  minutes: number;
  reason: string;
  notes: string;
};

/** Gives one, or changes one that is still to come. What clashes is told, with other times. */
export async function saveAppointment(context: ClinicContext, input: AppointmentInput) {
  requireKey(context, PERMISSION.clinicAppoint);
  const { sql, actor } = context;
  const centre = await requireCentre(context, input.orgId, "salud-citas");
  const { row: patient, key } = await patientFor(context, input.patientId);
  if (patient.org !== centre.institution)
    throw new ClinicError("Ese paciente es de otra institución.");
  const { id, version, orgId, serviceId, professionalId, roomId, visitId, minutes, start } = input;
  const items = await catalogOf(sql, centre);
  const chosen = (kind: CatalogItem["kind"], wanted: string | undefined) =>
    items.find((one) => one.kind === kind && one.id === wanted);
  const now = Date.now();
  const span = { start, end: start + minutes * 60_000 };
  const clash = await sql.transaction(async (tx): Promise<Clash | null> => {
    // Two that want the same person, room or patient go one after the other.
    await tx`select 1 from clinic_patient where id = ${input.patientId} for update`;
    await tx`select 1 from clinic_catalog
      where org_id = ${orgId} and id in (${professionalId}, ${roomId ?? ""})
      order by id for update`;
    const [had] = await tx<{
      org_id: string;
      patient_id: string;
      service_id: string;
      professional_id: string;
      room_id: string | null;
      visit_id: string | null;
      starts_at: unknown;
      minutes: number;
      status: AppointmentStatus;
      reason: string;
      notes: string;
      version: number;
    }>`select * from clinic_appointment where id = ${id} for update`;
    if (had && (had.org_id !== orgId || had.patient_id !== input.patientId))
      throw new ClinicError(GONE);
    if (had && !version) return null;
    if (!had && version) throw new ClinicError(GONE);
    if (had && Number(had.version) !== version) throw new ClinicError(CHANGED);
    if (had && had.status !== "booked" && had.status !== "noshow")
      throw new ClinicError("Esa cita ya no se puede cambiar.");
    const inUse = (
      kind: CatalogItem["kind"],
      wanted: string | undefined,
      before?: string | null,
    ) => {
      const item = chosen(kind, wanted);
      return Boolean(item && (item.active || item.id === before));
    };
    if (!inUse("service", serviceId, had?.service_id))
      throw new ClinicError("Elige un servicio que esté en uso.");
    if (!inUse("professional", professionalId, had?.professional_id))
      throw new ClinicError("Elige un profesional que esté en uso.");
    if (roomId && !inUse("room", roomId, had?.room_id))
      throw new ClinicError("Elige un consultorio que esté en uso.");
    if (visitId && !inUse("visit", visitId, had?.visit_id))
      throw new ClinicError("Elige un tipo de cita que esté en uso.");
    const professional = chosen("professional", professionalId)!;
    if (professional.active && !worksIn(professional, serviceId))
      throw new ClinicError("Ese profesional no es de ese servicio.");
    const moved =
      !had ||
      Number(had.starts_at) !== start ||
      Number(had.minutes) !== minutes ||
      had.professional_id !== professionalId;
    if (moved || had?.status === "noshow") {
      if (start < now) return "past";
      const { hours = [], zone = "UTC" } = professional.details;
      if (!inHours(span, hours, zone)) return "hours";
    }
    const taken = (
      await takenIn(tx, { orgId, patientId: input.patientId, except: id }, start, span.end)
    ).filter((one) => over(one, span));
    if (taken.some((one) => one.professionalId === professionalId)) return "professional";
    if (roomId && taken.some((one) => one.roomId === roomId)) return "room";
    if (taken.some((one) => one.patientId === input.patientId)) return "patient";
    const reason = close(key, `appointment-reason:${id}`, input.reason);
    const notes = close(key, `appointment-notes:${id}`, input.notes);
    if (had)
      await tx`update clinic_appointment set service_id = ${serviceId},
        professional_id = ${professionalId}, room_id = ${roomId ?? null},
        visit_id = ${visitId ?? null}, starts_at = ${start}::bigint, minutes = ${minutes},
        reason = ${reason}, notes = ${notes}, status = 'booked', version = version + 1
        where id = ${id}`;
    else
      await tx`insert into clinic_appointment (id, org_id, patient_id, service_id, professional_id,
          room_id, visit_id, starts_at, minutes, status, reason, notes, created_at)
        values (${id}, ${orgId}, ${input.patientId}, ${serviceId}, ${professionalId},
          ${roomId ?? null}, ${visitId ?? null}, ${start}::bigint, ${minutes}, 'booked', ${reason},
          ${notes}, ${now}::bigint)`;
    const before = had
      ? seal(
          key,
          `appointment-before:${id}`,
          JSON.stringify({
            serviceId: had.service_id,
            professionalId: had.professional_id,
            roomId: had.room_id,
            visitId: had.visit_id,
            start: Number(had.starts_at),
            minutes: Number(had.minutes),
            status: had.status,
            reason: open(key, `appointment-reason:${id}`, had.reason),
            notes: open(key, `appointment-notes:${id}`, had.notes),
          }),
        )
      : "";
    await happened(tx, context, id, had ? "changed" : "booked", before);
    await wasSeen(tx, actor, {
      orgId,
      patientId: input.patientId,
      action: had ? "rebook" : "book",
    });
    return null;
  });
  if (!clash) return { id, clash: null, slots: [] as Slot[] };
  return { id: "", clash, slots: await nearest(sql, centre, input) };
}

/** The free times nearest to the one that could not be, with the same person and then with others. */
async function nearest(sql: Sql, centre: ClinicCentre, input: AppointmentInput): Promise<Slot[]> {
  const wanted = Math.max(input.start, Date.now());
  const day = addDays(partsIn(wanted, "UTC").day, -1);
  const ask = { ...input, except: input.id, day, days: 15 };
  const near = (slots: Slot[]) =>
    slots
      .map((slot) => ({ slot, away: Math.abs(slot.start - wanted) }))
      .sort((one, other) => one.away - other.away)
      .map((one) => one.slot);
  const same = near(await slotsFor(sql, centre, ask)).slice(0, 4);
  const others = near(await slotsFor(sql, centre, { ...ask, professionalId: undefined }))
    .filter((one) => one.professionalId !== input.professionalId)
    .slice(0, 6 - same.length);
  return [...same, ...others].sort((one, other) => one.start - other.start);
}

const happened = (
  tx: Sql,
  { actor }: ClinicContext,
  id: string,
  action: string,
  before = "",
): Promise<unknown> => tx`
  insert into clinic_appointment_event (appointment_id, action, before, actor_id, actor_name, at)
  values (${id}, ${action}, ${before}, ${actor.id}, ${actor.name}, ${Date.now()}::bigint)`;

/** They came, did not come, or it is cancelled. Whoever comes is admitted, where Admisión is. */
export async function moveAppointment(
  context: ClinicContext,
  { id, version, to }: { id: string; version: number; to: AppointmentMove },
) {
  requireKey(context, PERMISSION.clinicAppoint);
  const { sql, actor } = context;
  const centres = await centresOf(context, "salud-citas");
  const admits =
    to === "arrived" &&
    actor.can(PERMISSION.clinicRegister) &&
    (await moduleOn(sql, "salud-admision"))
      ? new Set((await centresOf(context, "salud-admision")).map((one) => one.id))
      : new Set<string>();
  const now = Date.now();
  return sql.transaction(async (tx) => {
    const [row] = await tx<{
      org: string;
      patientId: string;
      serviceId: string;
      status: AppointmentStatus;
      start: unknown;
      reason: string;
      version: number;
      key: string;
    }>`
      select a.org_id as org, a.patient_id as "patientId", a.service_id as "serviceId", a.status,
        a.starts_at as start, a.reason, a.version, p.key
      from clinic_appointment a join clinic_patient p on p.id = a.patient_id
      where a.id = ${id} for update of a`;
    if (!row || !centres.some((one) => one.id === row.org)) throw new ClinicError(GONE);
    if (row.status === to) return { id };
    if (Number(row.version) !== version) throw new ClinicError(CHANGED);
    if (!movesOf({ status: row.status, start: Number(row.start) }, now).includes(to))
      throw new ClinicError("Eso no se puede hacer ahora con esa cita.");
    let encounterId: string | null = null;
    if (admits.has(row.org)) {
      const [there] = await tx<{ id: string }>`
        select id from clinic_encounter where patient_id = ${row.patientId}
          and service_id = ${row.serviceId}
          and status in ('arrived', 'triaged', 'in-progress', 'onleave')`;
      encounterId = there?.id ?? crypto.randomUUID();
      if (!there) {
        const key = openKey(row.patientId, row.key);
        const reason = open(key, `appointment-reason:${id}`, row.reason);
        await tx`
          insert into clinic_encounter (id, org_id, patient_id, service_id, kind, status, reason,
            arrived_at)
          values (${encounterId}, ${row.org}, ${row.patientId}, ${row.serviceId}, 'ambulatory',
            'arrived', ${close(key, `reason:${encounterId}`, reason)}, ${now}::bigint)`;
        await tx`insert into clinic_encounter_event (encounter_id, status, actor_id, actor_name, at)
          values (${encounterId}, 'arrived', ${actor.id}, ${actor.name}, ${now}::bigint)`;
        await wasSeen(tx, actor, { orgId: row.org, patientId: row.patientId, action: "arrive" });
      }
    }
    await tx`update clinic_appointment set status = ${to}, version = version + 1,
      encounter_id = ${encounterId} where id = ${id}`;
    await happened(tx, context, id, to);
    await wasSeen(tx, actor, { orgId: row.org, patientId: row.patientId, action: "rebook" });
    return { id };
  });
}
