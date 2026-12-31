import { ageOn } from "./clinic.ts";

/** Enfermería: what is measured and done to a patient before they are seen, or on its own. */

/** Where somebody who came is: with nursing, or through it and to be seen. */
export type Stage = "nursing" | "ready";
/** The first step of a service, for whoever comes to it. */
export const FIRST_STEPS = ["nursing", "care"] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];
export const FIRST_STEP_NAMES: Record<FirstStep, string> = {
  nursing: "Enfermería",
  care: "Directo a la atención",
};

/** Why they are attended: of an appointment, or of somebody who came without one. */
export const NURSING_REASONS = ["visit", "vitals", "procedure", "contraceptive"] as const;
export type NursingReason = (typeof NURSING_REASONS)[number];
export const REASON_NAMES: Record<NursingReason, string> = {
  visit: "Con cita",
  vitals: "Toma de signos vitales",
  procedure: "Procedimiento",
  contraceptive: "Entrega de anticonceptivos",
};

/**
 * Whom a measure is of, by their age in months; without a date of birth, those of an adult. The
 * limits are of what can be written, and not of what is healthy.
 */
const YEAR = 12;
const ELDER = 65 * YEAR;
type Rule = { from?: number; to?: number; needed?: (months: number | null) => boolean };
const always = () => true;
const LISTS = [
  ["systolic", "Presión sistólica", "mmHg", 20, 400, 0, "pressure", { to: ELDER, needed: always }],
  [
    "diastolic",
    "Presión diastólica",
    "mmHg",
    10,
    300,
    0,
    "pressure",
    { to: ELDER, needed: always },
  ],
  [
    "sittingSystolic",
    "Sistólica sentado",
    "mmHg",
    20,
    400,
    0,
    "pressure",
    { from: ELDER, needed: always },
  ],
  [
    "sittingDiastolic",
    "Diastólica sentado",
    "mmHg",
    10,
    300,
    0,
    "pressure",
    { from: ELDER, needed: always },
  ],
  [
    "lyingSystolic",
    "Sistólica acostado",
    "mmHg",
    20,
    400,
    0,
    "pressure",
    { from: ELDER, needed: always },
  ],
  [
    "lyingDiastolic",
    "Diastólica acostado",
    "mmHg",
    10,
    300,
    0,
    "pressure",
    { from: ELDER, needed: always },
  ],
  ["temperature", "Temperatura", "°C", 25, 45, 1, "signs", {}],
  ["breaths", "Frecuencia respiratoria", "resp/min", 3, 120, 0, "signs", {}],
  ["pulse", "Frecuencia cardíaca", "lat/min", 10, 300, 0, "signs", {}],
  ["oxygen", "Saturación de oxígeno", "%", 40, 100, 0, "signs", {}],
  ["pain", "Dolor", "0 a 10", 0, 10, 0, "signs", {}],
  ["weight", "Peso", "kg", 0.3, 500, 2, "body", { needed: always }],
  ["height", "Talla", "cm", 20, 260, 1, "body", { needed: always }],
  [
    "waist",
    "Perímetro abdominal",
    "cm",
    20,
    300,
    1,
    "body",
    { needed: (months: number | null) => months === null || months >= 5 * YEAR },
  ],
  [
    "head",
    "Perímetro cefálico",
    "cm",
    15,
    70,
    1,
    "body",
    { from: 0, to: 5 * YEAR + 1, needed: always },
  ],
  ["arm", "Perímetro braquial", "cm", 5, 80, 1, "body", { from: ELDER, needed: always }],
  ["calf", "Perímetro de pantorrilla", "cm", 5, 90, 1, "body", { from: ELDER, needed: always }],
  ["glucose", "Glucosa capilar", "mg/dl", 10, 900, 0, "blood", {}],
  ["hemoglobin", "Hemoglobina", "g/dl", 1, 30, 1, "blood", {}],
] as const satisfies readonly (readonly [
  string,
  string,
  string,
  number,
  number,
  number,
  string,
  Rule,
])[];
export type VitalId = (typeof LISTS)[number][0];
export type VitalPart = (typeof LISTS)[number][6];
export type Vital = {
  id: VitalId;
  name: string;
  unit: string;
  least: number;
  most: number;
  /** How many decimals it may have. */
  decimals: number;
  part: VitalPart;
} & Rule;
export const VITALS: readonly Vital[] = LISTS.map(
  ([id, name, unit, least, most, decimals, part, rule]) => ({
    id,
    name,
    unit,
    least,
    most,
    decimals,
    part,
    ...rule,
  }),
);
export const VITAL_IDS = LISTS.map(([id]) => id) as [VitalId, ...VitalId[]];
export const PART_NAMES: Record<VitalPart, string> = {
  pressure: "Presión arterial",
  signs: "Signos vitales",
  body: "Datos antropométricos",
  blood: "Mediciones capilares",
};
/** Whole months on a day, or null when nobody knows. */
export function monthsOn(born: string | null, day: string): number | null {
  if (!born || born > day) return null;
  const { count, unit } = ageOn(born, day);
  return unit === "y" ? count * YEAR : unit === "m" ? count : 0;
}
/** What is measured at that age. */
export const vitalsFor = (months: number | null): Vital[] =>
  VITALS.filter(({ from, to }) =>
    months === null ? from === undefined : months >= (from ?? 0) && months < (to ?? Infinity),
  );

export const TEMPERATURE_WAYS = ["armpit", "ear", "forehead", "mouth", "rectum"] as const;
export type TemperatureWay = (typeof TEMPERATURE_WAYS)[number];
export const WAY_NAMES: Record<TemperatureWay, string> = {
  armpit: "Axilar",
  ear: "Ótica",
  forehead: "Frontal",
  mouth: "Oral",
  rectum: "Rectal",
};
export const POSITIONS = ["lying", "standing"] as const;
export type Position = (typeof POSITIONS)[number];
export const POSITION_NAMES: Record<Position, string> = { lying: "Acostado", standing: "De pie" };
/** The scale of consciousness of NEWS2 (Royal College of Physicians). */
export const AWARENESS = ["alert", "confused", "voice", "pain", "none"] as const;
export type Awareness = (typeof AWARENESS)[number];
export const AWARENESS_NAMES: Record<Awareness, string> = {
  alert: "Alerta",
  confused: "Confusión nueva",
  voice: "Responde a la voz",
  pain: "Responde al dolor",
  none: "No responde",
};
/** What they breathed while the oxygen was measured. */
export const AIRS = ["room", "oxygen"] as const;
export type Air = (typeof AIRS)[number];
export const AIR_NAMES: Record<Air, string> = {
  room: "Aire ambiente",
  oxygen: "Con oxígeno suplementario",
};
/** Below it they are always measured lying down; from five years on, standing. */
export const asksPosition = (months: number | null): boolean =>
  months !== null && months >= 18 && months < 5 * YEAR;
export const asksWay = (months: number | null): boolean => months !== null && months < 10 * YEAR;

/** What was measured at one time. */
export type Take = {
  id: string;
  /** When it was measured, which is not when it was written. */
  at: number;
  values: Partial<Record<VitalId, number>>;
  way?: TemperatureWay;
  position?: Position;
  awareness?: Awareness;
  air?: Air;
  /** Why something that is always measured was not. */
  missing?: string;
  note?: string;
};

const round = (value: number, decimals: number) => {
  const by = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * by) / by;
};
/** A number as it is written, with a comma or a point; undefined for nothing, null for no number. */
export function readNumber(text: string): number | null | undefined {
  const said = text.trim().replace(",", ".");
  if (!said) return undefined;
  return /^\d+(\.\d+)?$/.test(said) ? Number(said) : null;
}
export const fits = ({ least, most, decimals }: Vital, value: number): boolean =>
  value >= least && value <= most && round(value, decimals) === value;

/** Mean arterial pressure. */
export const meanPressure = (systolic?: number, diastolic?: number): number | null =>
  systolic && diastolic ? round((2 * diastolic + systolic) / 3, 2) : null;
/**
 * Growth standards are lying down below two years and standing from then on: 0.7 cm is the
 * difference between both (WHO Child Growth Standards).
 */
export function trueHeight(
  { values: { height }, position }: Pick<Take, "values" | "position">,
  months: number | null,
): number | null {
  if (!height) return null;
  if (months === null || !asksPosition(months)) return height;
  if (months < 24) return position === "standing" ? round(height + 0.7, 1) : height;
  return position === "lying" ? round(height - 0.7, 1) : height;
}
/** Body mass index, of kilograms and centimetres. */
export function bodyMass(
  take: Pick<Take, "values" | "position">,
  months: number | null,
): number | null {
  const height = trueHeight(take, months);
  const { weight } = take.values;
  return weight && height ? round(weight / (height / 100) ** 2, 2) : null;
}

/** What is wrong with a take: by field, and what was not measured and needs its reason. */
export function takeFaults(take: Take, months: number | null) {
  const asked = vitalsFor(months);
  const known = new Set<string>(asked.map(({ id }) => id));
  const wrong = asked.filter(({ id }) => {
    const value = take.values[id];
    return (
      value !== undefined &&
      !fits(
        VITALS.find((one) => one.id === id)!,
        value,
      )
    );
  });
  const missing = asked.filter(
    ({ id, needed }) => needed?.(months) && take.values[id] === undefined,
  );
  const over = (["", "sitting", "lying"] as const).some((way) => {
    const [high, low] = (
      way ? [`${way}Systolic`, `${way}Diastolic`] : ["systolic", "diastolic"]
    ) as [VitalId, VitalId];
    const [top, bottom] = [take.values[high], take.values[low]];
    return top !== undefined && bottom !== undefined && bottom >= top;
  });
  return {
    wrong: wrong.map(({ id }) => id),
    missing: missing.map(({ id }) => id),
    /** The diastolic is not below the systolic. */
    over,
    strange: Object.keys(take.values).some((id) => !known.has(id)),
    empty: !Object.values(take.values).some((value) => value !== undefined),
    way: asksWay(months) && take.values.temperature !== undefined && !take.way,
    position: asksPosition(months) && take.values.height !== undefined && !take.position,
  };
}
export const takeRight = (take: Take, months: number | null): boolean => {
  const { wrong, missing, over, strange, empty, way, position } = takeFaults(take, months);
  return (
    !wrong.length &&
    !over &&
    !strange &&
    !empty &&
    !way &&
    !position &&
    (!missing.length || Boolean(take.missing))
  );
};

/** One of a catalogue, with what it was called then. */
export type Named = { id: string; name: string };
export type Supply = { name: string; quantity: number };
export type Procedure = Named & { note: string; supplies: Supply[] };
export type Delivery = Named & { number: number; quantity: number; note: string };
export const DELIVERIES = 12;
/** From how old on contraceptives are given. */
export const canGive = (months: number | null): boolean => months === null || months >= 9 * YEAR;
export const MOST_ADVICE = 3;
export type NursingPlace = { outside: boolean; place: Named | null };
export type NursingData = {
  takes: Take[];
  advice: Named[];
  delivery: Delivery | null;
  procedures: Procedure[];
  where: NursingPlace;
};
/** What is said in each reason, and what it cannot go without. */
export const PARTS_OF: Record<NursingReason, readonly NursingPart[]> = {
  visit: ["takes", "background", "advice", "delivery", "procedures", "where"],
  vitals: ["takes", "background", "where"],
  procedure: ["procedures", "takes", "background", "where"],
  contraceptive: ["delivery", "takes", "background", "where"],
};
export type NursingPart = "takes" | "background" | "advice" | "delivery" | "procedures" | "where";
export const NEEDED_OF: Record<NursingReason, readonly Exclude<NursingPart, "background">[]> = {
  visit: ["takes", "advice", "where"],
  vitals: ["takes", "where"],
  procedure: ["procedures", "where"],
  contraceptive: ["delivery", "where"],
};
export const MISSING_PARTS: Record<Exclude<NursingPart, "background">, string> = {
  takes: "Registra los signos vitales.",
  advice: "Elige al menos una recomendación.",
  delivery: "Registra la entrega.",
  procedures: "Registra al menos un procedimiento.",
  where: "Elige el lugar de atención.",
};
export function missingParts(
  reason: NursingReason,
  data: {
    takes: unknown[];
    advice: unknown[];
    delivery: unknown;
    procedures: unknown[];
    where: { outside: boolean; place: unknown };
  },
): Exclude<NursingPart, "background">[] {
  const has: Record<Exclude<NursingPart, "background">, boolean> = {
    takes: data.takes.length > 0,
    advice: data.advice.length > 0,
    delivery: Boolean(data.delivery),
    procedures: data.procedures.length > 0,
    where: !data.where.outside || Boolean(data.where.place),
  };
  return NEEDED_OF[reason].filter((part) => !has[part]);
}

export type NursingRecord = {
  id: string;
  orgId: string;
  centre: string;
  appointmentId: string | null;
  reason: NursingReason;
  start: number;
  end: number;
  actor: string;
  version: number;
  data: NursingData;
};
/** The delivery after the ones there are: a year of them, and then another. */
export const nextDelivery = (last?: Pick<Delivery, "number"> | null): number =>
  last && last.number < DELIVERIES ? last.number + 1 : 1;
/** How late an attention may be written. */
export const LATE_MS = 3 * 86_400_000;
