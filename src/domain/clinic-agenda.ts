import type { Patient } from "./clinic.ts";
import type { FirstStep, Stage } from "./clinic-nursing.ts";

/** Citas: when each professional works, and the times that are free (docs/HIS-DESIGN.md). */

/** What is chosen from in Salud: its key, what it is called and what it is for. */
const LISTS = [
  ["service", "Servicios", "Lo que atiende el centro."],
  ["specialty", "Especialidades", "Las de los servicios y los profesionales."],
  ["professional", "Profesionales", "Quién atiende, qué servicios y en qué horario."],
  ["room", "Consultorios", "Dónde se atiende."],
  ["visit", "Tipos de cita", "Para qué es una cita y cuánto dura."],
  ["document", "Tipos de documento", "Con qué se identifica un paciente."],
  ["relation", "Parentescos", "Qué es del paciente un contacto o su representante."],
  ["civil", "Estados civiles", "El estado civil del paciente o de su representante."],
  ["prefix", "Prefijos", "El tratamiento, delante del nombre."],
  ["suffix", "Sufijos", "El título, detrás del nombre."],
  ["nationality", "Nacionalidades", "La nacionalidad de una persona."],
  ["country", "Países", "El país donde vive el paciente."],
  ["province", "Provincias", "De nacimiento y de residencia."],
  ["canton", "Cantones", "Los de cada provincia."],
  ["parish", "Parroquias", "Las de cada cantón."],
  ["stay", "Motivos de residencia", "Por qué vive en el país quien es de otro."],
  ["ethnicity", "Autoidentificación étnica", "Cómo se identifica el paciente."],
  ["people", "Nacionalidades étnicas", "La de quien se identifica como indígena."],
  ["kichwa", "Pueblos kichwa", "El pueblo de quien es de nacionalidad kichwa."],
  ["schooling", "Niveles de educación", "Hasta dónde ha estudiado."],
  ["schooled", "Estados del nivel de educación", "Si ese nivel se cursa o se terminó."],
  ["occupation", "Ocupaciones", "A qué se dedica."],
  ["profession", "Profesiones", "El título profesional."],
  ["employer", "Tipos de empresa", "La empresa donde trabaja."],
  ["insurance", "Seguros de salud", "La cobertura de salud del paciente."],
  ["language", "Idiomas", "Los que habla el paciente."],
  ["religion", "Religiones", "La religión del paciente."],
  ["benefit", "Tipos de bono", "La ayuda social que recibe."],
  ["advice", "Recomendaciones", "Lo que se aconseja a un paciente, sin medicación."],
  ["procedure", "Procedimientos de enfermería", "Lo que hace enfermería."],
  ["contraceptive", "Métodos anticonceptivos", "Los que entrega enfermería."],
  ["place", "Lugares de atención", "Dónde se atiende fuera del centro."],
  ["care", "Motivos de atención", "Para qué se atiende a un paciente en una consulta."],
] as const;
export type CatalogKind = (typeof LISTS)[number][0];
export const CATALOGS = LISTS.map(([id]) => id) as [CatalogKind, ...CatalogKind[]];
export const CATALOG_NAMES = Object.fromEntries(LISTS.map(([id, name]) => [id, name])) as Record<
  CatalogKind,
  string
>;
export const CATALOG_ABOUT = Object.fromEntries(
  LISTS.map(([id, , about]) => [id, about]),
) as Record<CatalogKind, string>;
/** What the work of a centre needs: the rest is of a patient, and only asked for by their form. */
export const WORK_CATALOGS: readonly CatalogKind[] = CATALOGS.slice(0, 7);
/** Those that say something of a patient: the centres of an institution share them. */
export const SHARED_CATALOGS: readonly CatalogKind[] = CATALOGS.slice(5);
/** Those whose lines are each of a line of another. */
export const CATALOG_WITHIN: Partial<Record<CatalogKind, CatalogKind>> = {
  canton: "province",
  parish: "canton",
};

/** Of one day of the week (1 is Monday), from and to in minutes of the day. */
export type Hours = { day: number; from: number; to: number };
export type CatalogDetails = {
  /** Of a canton its province, and of a parish its canton. */
  parentId?: string;
  /** Of a service or a professional. */
  specialtyId?: string;
  /** Of a professional; none is all. */
  serviceIds?: string[];
  /** Of a service: where whoever comes goes first. */
  firstStep?: FirstStep;
  hours?: Hours[];
  /** Where those hours are. */
  zone?: string;
  /** Of a type of visit. */
  minutes?: number;
};
export type CatalogItem = {
  id: string;
  kind: CatalogKind;
  code: string;
  name: string;
  active: boolean;
  details: CatalogDetails;
};

export const usualHours = (): Hours[] =>
  [1, 2, 3, 4, 5].flatMap((day) => [
    { day, from: 8 * 60, to: 12 * 60 },
    { day, from: 14 * 60, to: 17 * 60 },
  ]);
/** Each with its end after its start, and none over another. */
export function validHours(hours: readonly Hours[]): boolean {
  return hours.every(
    (one, index) =>
      one.to > one.from &&
      hours.every(
        (other, at) =>
          at === index || other.day !== one.day || other.to <= one.from || other.from >= one.to,
      ),
  );
}

export const APPOINTMENT_STATUSES = [
  "booked",
  "arrived",
  "fulfilled",
  "noshow",
  "cancelled",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const APPOINTMENT_NAMES: Record<AppointmentStatus, string> = {
  booked: "Programada",
  arrived: "Llegó",
  fulfilled: "Atendida",
  noshow: "No vino",
  cancelled: "Cancelada",
};
export type AppointmentMove = "arrived" | "fulfilled" | "noshow" | "cancelled";
/** What may be done with one now. Who was given for absent may still come, or be given another time. */
export function movesOf(
  { status, start }: { status: AppointmentStatus; start: number },
  now: number,
): (AppointmentMove | "change")[] {
  const near = Math.abs(now - start) < DAY_MS;
  if (status === "booked")
    return [
      ...(near ? (["arrived"] as const) : []),
      ...(now > start ? (["noshow"] as const) : []),
      "change",
      "cancelled",
    ];
  if (status === "arrived") return ["fulfilled"];
  return status === "noshow" ? [...(near ? (["arrived"] as const) : []), "change"] : [];
}
export const EVENT_NAMES: Record<string, string> = {
  booked: "Programada",
  changed: "Cambiada",
  arrived: "Llegó",
  fulfilled: "Atendida",
  noshow: "No vino",
  cancelled: "Cancelada",
  "to-nursing": "Enviada a enfermería",
  "to-care": "Pasó sin enfermería",
  nursed: "Atendida por enfermería",
};
export type Clash = "professional" | "room" | "patient" | "hours" | "past";
export const CLASH_NAMES: Record<Clash, string> = {
  professional: "Ese profesional ya tiene otra cita a esa hora.",
  room: "Ese consultorio está ocupado a esa hora.",
  patient: "El paciente ya tiene otra cita a esa hora.",
  hours: "Ese profesional no atiende a esa hora.",
  past: "Esa hora ya pasó.",
};

const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
const formats = new Map<string, Intl.DateTimeFormat>();
/** The day (YYYY-MM-DD) and the minute of it, there, at a moment. */
export function partsIn(at: number, zone: string): { day: string; minute: number } {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formats.set(zone, format);
  }
  const part = Object.fromEntries(format.formatToParts(at).map((one) => [one.type, one.value]));
  return {
    day: `${part.year}-${part.month}-${part.day}`,
    minute: Number(part.hour) * 60 + Number(part.minute),
  };
}
/** The moment when it is that minute of that day there. */
export function momentIn(day: string, minute: number, zone: string): number {
  const wanted = Date.parse(`${day}T00:00:00Z`) + minute * MINUTE_MS;
  let at = wanted;
  // Twice: the first one may fall on the other side of a change of time.
  for (let turn = 0; turn < 2; turn++) {
    const seen = partsIn(at, zone);
    at += wanted - (Date.parse(`${seen.day}T00:00:00Z`) + seen.minute * MINUTE_MS);
  }
  return at;
}
export const addDays = (day: string, count: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
/** 1 is Monday. */
export const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
export const weekOf = (day: string): string => addDays(day, 1 - weekday(day));
export function validZone(zone: string): boolean {
  try {
    partsIn(0, zone);
    return true;
  } catch {
    return false;
  }
}

export type Span = { start: number; end: number };
export const over = (one: Span, other: Span): boolean =>
  one.start < other.end && other.start < one.end;

const blocks = (day: string, hours: readonly Hours[], zone: string): Span[] =>
  hours
    .filter((one) => one.day === weekday(day))
    .map((one) => ({
      start: momentIn(day, one.from, zone),
      end: momentIn(day, one.to, zone),
    }))
    .sort((one, other) => one.start - other.start);
/** Whether all of it is in the hours they work. */
export const inHours = (span: Span, hours: readonly Hours[], zone: string): boolean =>
  blocks(partsIn(span.start, zone).day, hours, zone).some(
    (one) => one.start <= span.start && span.end <= one.end,
  );

export type Slot = { start: number; professionalId: string };
/** The free times of a day, one after another, going around what is taken. */
export function freeTimes(
  day: string,
  {
    hours,
    zone,
    busy,
    minutes,
    now,
  }: {
    hours: readonly Hours[];
    zone: string;
    busy: readonly Span[];
    minutes: number;
    now: number;
  },
): number[] {
  const long = minutes * MINUTE_MS;
  const round = 5 * MINUTE_MS;
  const found: number[] = [];
  for (const { start, end } of blocks(day, hours, zone))
    for (let at = start; at + long <= end;) {
      const taken = busy.find((one) => over(one, { start: at, end: at + long }));
      if (taken) at = Math.max(at + round, Math.ceil(taken.end / round) * round);
      else {
        if (at >= now) found.push(at);
        at += long;
      }
    }
  return found;
}

export type Appointment = {
  id: string;
  orgId: string;
  centre: string;
  start: number;
  minutes: number;
  status: AppointmentStatus;
  /** Of who came: with nursing, or through it. */
  stage: Stage | null;
  serviceId: string;
  service: string;
  professionalId: string;
  professional: string;
  roomId: string | null;
  room: string;
  visitId: string | null;
  visit: string;
  reason: string;
  notes: string;
  version: number;
  patient: Patient;
};
/** By when it is; with `-`, the last one first. */
export const APPOINTMENT_ORDERS = ["-start", "start"] as const;
export type AppointmentOrder = (typeof APPOINTMENT_ORDERS)[number];
export type AppointmentEvent = { seq: number; action: string; actor: string; at: number };
