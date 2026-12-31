import type { Named, NursingPlace, Take } from "./clinic-nursing.ts";

/** Atención médica: the clinical record of a patient (docs/HIS-DESIGN.md). */

const pairs = <Id extends string>(list: readonly (readonly [Id, string])[]) => ({
  ids: list.map(([id]) => id) as [Id, ...Id[]],
  names: Object.fromEntries(list) as Record<Id, string>,
});

/** What is true of a patient beyond one attention. */
export const { ids: BACKGROUNDS, names: BACKGROUND_NAMES } = pairs([
  ["allergy", "Alergia"],
  ["problem", "Problema de salud"],
  ["illness", "Enfermedad pasada"],
  ["surgery", "Cirugía"],
  ["medicine", "Medicación habitual"],
  ["habit", "Hábito"],
  ["family", "Antecedente familiar"],
  ["reproductive", "Salud sexual y reproductiva"],
  ["other", "Otro"],
]);
export type BackgroundKind = (typeof BACKGROUNDS)[number];
export type BackgroundItem = {
  id: string;
  kind: BackgroundKind;
  text: string;
  note: string;
  /** Of whom in their family. */
  relative: Named | null;
  /** Who said it, and when it was written. */
  actor: string;
  at: number;
  /** It is no longer so, and why. Nothing is taken away. */
  ended?: { why: string; actor: string; at: number };
};
/** «None» is an answer, which is not the same as not having asked. */
export const { ids: ALLERGY_ANSWERS, names: ALLERGY_NAMES } = pairs([
  ["none", "No tiene alergias conocidas"],
  ["unknown", "No se pudo saber"],
]);
export type AllergyAnswer = (typeof ALLERGY_ANSWERS)[number];
export const BLOODS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type Blood = (typeof BLOODS)[number];
export type Background = {
  allergies: AllergyAnswer | null;
  /** Their blood group, with who wrote it. */
  blood: { type: Blood; actor: string; at: number } | null;
  items: BackgroundItem[];
};
export const NO_BACKGROUND: Background = { allergies: null, blood: null, items: [] };
export type BackgroundChange = {
  allergies?: AllergyAnswer;
  blood?: Blood;
  add: { id: string; kind: BackgroundKind; text: string; note: string; relativeId?: string }[];
  end: { id: string; why: string }[];
};
export const allergiesOf = ({ items }: Background): BackgroundItem[] =>
  items.filter((one) => one.kind === "allergy" && !one.ended);
/** Whether somebody has asked about allergies. */
export const allergiesKnown = (background: Background): boolean =>
  background.allergies !== null || allergiesOf(background).length > 0;

/** Applied over what there is by now: two people adding at once both stay. */
export function changeBackground(
  had: Background,
  change: BackgroundChange,
  by: { actor: string; at: number },
  relative: (id: string) => Named,
): Background {
  const known = new Set(had.items.map(({ id }) => id));
  const ends = new Map(change.end.map(({ id, why }) => [id, why]));
  const items: BackgroundItem[] = [
    ...had.items.map((one) => {
      const why = ends.get(one.id);
      return why === undefined || one.ended ? one : { ...one, ended: { why, ...by } };
    }),
    // The same one sent twice is one.
    ...change.add
      .filter(({ id }) => !known.has(id))
      .map(({ id, kind, text, note, relativeId }) => ({
        id,
        kind,
        text,
        note,
        relative: kind === "family" && relativeId ? relative(relativeId) : null,
        ...by,
      })),
  ];
  const next = {
    allergies: change.allergies ?? had.allergies,
    blood:
      change.blood && change.blood !== had.blood?.type ? { type: change.blood, ...by } : had.blood,
    items,
  };
  // With an allergy that was written, «none» is no longer an answer.
  return allergiesOf(next).length ? { ...next, allergies: null } : next;
}

export const { ids: ORGANS, names: ORGAN_NAMES } = pairs([
  ["senses", "Órganos de los sentidos"],
  ["respiratory", "Respiratorio"],
  ["heart", "Cardiovascular"],
  ["digestive", "Digestivo"],
  ["genital", "Genital"],
  ["urinary", "Urinario"],
  ["bones", "Óseo y articular"],
  ["muscles", "Muscular"],
  ["nerves", "Nervioso"],
  ["glands", "Endocrino"],
  ["blood", "Sangre y linfático"],
  ["skin", "Piel y anexos"],
]);
export type Organ = (typeof ORGANS)[number];
export const { ids: REGIONS, names: REGION_NAMES } = pairs([
  ["general", "Estado general"],
  ["skin", "Piel"],
  ["head", "Cabeza"],
  ["neck", "Cuello"],
  ["chest", "Tórax"],
  ["breasts", "Mamas"],
  ["abdomen", "Abdomen"],
  ["pelvis", "Pelvis e ingle"],
  ["genitals", "Genitales"],
  ["spine", "Columna"],
  ["arms", "Extremidades superiores"],
  ["legs", "Extremidades inferiores"],
  ["neurological", "Neurológico"],
]);
export type Region = (typeof REGIONS)[number];
export const { ids: FINDINGS, names: FINDING_NAMES } = pairs([
  ["normal", "Normal"],
  ["abnormal", "Con hallazgos"],
]);
export type Finding = (typeof FINDINGS)[number];

/** Whether they come for this for the first time. */
export const { ids: TURNS, names: TURN_NAMES } = pairs([
  ["first", "Primera vez"],
  ["later", "Subsecuente"],
]);
export type Turn = (typeof TURNS)[number];
export const { ids: STUDIES, names: STUDY_NAMES } = pairs([
  ["lab", "Laboratorio"],
  ["image", "Imagen"],
  ["pathology", "Anatomía patológica"],
]);
export type Study = (typeof STUDIES)[number];
export const { ids: PRIORITIES, names: PRIORITY_NAMES } = pairs([
  ["routine", "Rutina"],
  ["control", "Control"],
  ["urgent", "Urgente"],
]);
export type Priority = (typeof PRIORITIES)[number];
export const { ids: REFERRALS, names: REFERRAL_NAMES } = pairs([
  ["inside", "Interconsulta"],
  ["out", "Referencia a otro centro"],
  ["back", "Contrarreferencia"],
]);
export type Referral = (typeof REFERRALS)[number];

export const { ids: RANKS, names: RANK_NAMES } = pairs([
  ["main", "Principal"],
  ["other", "Secundario"],
]);
export type Rank = (typeof RANKS)[number];
export const { ids: CERTAINTIES, names: CERTAINTY_NAMES } = pairs([
  ["presumptive", "Presuntivo"],
  ["definitive", "Definitivo"],
  ["proven", "Definitivo, confirmado por laboratorio"],
]);
export type Certainty = (typeof CERTAINTIES)[number];
export const { ids: AIMS, names: AIM_NAMES } = pairs([
  ["illness", "Morbilidad"],
  ["prevention", "Prevención"],
]);
export type Aim = (typeof AIMS)[number];
export const { ids: COURSES, names: COURSE_NAMES } = pairs([
  ["acute", "Agudo"],
  ["chronic", "Crónico"],
]);
export type Course = (typeof COURSES)[number];
export const MOST_OF: Record<Rank, number> = { main: 3, other: 5 };

export const { ids: ROUTES, names: ROUTE_NAMES } = pairs([
  ["mouth", "Oral"],
  ["tongue", "Sublingual"],
  ["vein", "Intravenosa"],
  ["muscle", "Intramuscular"],
  ["under-skin", "Subcutánea"],
  ["breath", "Inhalada"],
  ["skin", "En la piel"],
  ["eye", "En el ojo"],
  ["ear", "En el oído"],
  ["nose", "Nasal"],
  ["rectum", "Rectal"],
  ["vagina", "Vaginal"],
  ["other", "Otra"],
]);
export type Route = (typeof ROUTES)[number];
export const { ids: EVERY, names: EVERY_NAMES } = pairs([
  ["once", "Una sola vez"],
  ["4h", "Cada 4 horas"],
  ["6h", "Cada 6 horas"],
  ["8h", "Cada 8 horas"],
  ["12h", "Cada 12 horas"],
  ["24h", "Cada 24 horas"],
  ["48h", "Cada 48 horas"],
  ["week", "Una vez por semana"],
  ["month", "Una vez al mes"],
  ["needed", "Si lo necesita"],
]);
export type Every = (typeof EVERY)[number];

export type Diagnosis = {
  /** Empty only where no list of diagnoses is loaded. */
  code: string;
  name: string;
  rank: Rank;
  certainty: Certainty;
  turn: Turn;
  aim: Aim;
  course: Course;
  note: string;
};
/** Medicine, dose, unit, route, how often and how long, each on its own. */
export type Prescribed = {
  id: string;
  /** What it is, with its strength and its form. */
  medicine: string;
  dose: number;
  unit: string;
  route: Route;
  every: Every;
  /** For how many days; none, when it goes on or is given once. */
  days: number | null;
  /** How much is handed out. */
  quantity: number;
  note: string;
};
export type Result = { id: string; study: Study; name: string; day: string; text: string };
export type Order = { id: string; study: Study; name: string; priority: Priority; note: string };
export type Referred = { id: string; kind: Referral; to: string; reason: string };

export type CareData = {
  reason: {
    kind: Named | null;
    turn: Turn;
    /** In the words of the patient, or of who comes with them. */
    text: string;
    illness: string;
    /** Who came with them, and what they are of theirs. */
    companion: string;
    relation: Named | null;
  };
  takes: Take[];
  organs: { organ: Organ; note: string }[];
  exam: { region: Region; finding: Finding; note: string }[];
  results: Result[];
  diagnoses: Diagnosis[];
  prescription: Prescribed[];
  orders: Order[];
  referrals: Referred[];
  advice: Named[];
  /** What to do, when to come back at once, and in how many days otherwise. */
  instructions: string;
  alarm: string;
  back: number | null;
  evolution: string;
  where: NursingPlace;
};
export type CareStatus = "draft" | "done";
export type CareRecord = {
  id: string;
  orgId: string;
  centre: string;
  appointmentId: string | null;
  status: CareStatus;
  start: number;
  end: number;
  actor: string;
  /** Whether whoever asks wrote it. */
  mine: boolean;
  version: number;
  data: CareData;
};

/** What an attention cannot end without. */
export const CARE_NEEDS = ["reason", "allergies", "diagnoses", "where"] as const;
export type CareNeed = (typeof CARE_NEEDS)[number];
export const CARE_MISSING: Record<CareNeed, string> = {
  reason: "Escribe el motivo de consulta.",
  allergies: "Pregunta por las alergias y anota la respuesta.",
  diagnoses: "Registra al menos un diagnóstico principal.",
  where: "Elige el lugar de atención.",
};
export function careMissing(
  data: {
    reason: { text: string };
    diagnoses: readonly { rank: Rank }[];
    where: { outside: boolean; place: unknown };
  },
  asked: boolean,
): CareNeed[] {
  const has: Record<CareNeed, boolean> = {
    reason: Boolean(data.reason.text.trim()),
    allergies: asked,
    diagnoses: data.diagnoses.some((one) => one.rank === "main"),
    where: !data.where.outside || Boolean(data.where.place),
  };
  return CARE_NEEDS.filter((need) => !has[need]);
}
/** More of a kind of diagnosis than there may be, or the same one twice. */
export const tooMany = (diagnoses: readonly { rank: Rank }[]): Rank | undefined =>
  RANKS.find((rank) => diagnoses.filter((one) => one.rank === rank).length > MOST_OF[rank]);
export const sameDiagnosis = (
  one: { code: string; name: string },
  other: { code: string; name: string },
): boolean =>
  one.code || other.code
    ? one.code === other.code
    : one.name.trim().toLowerCase() === other.name.trim().toLowerCase();
