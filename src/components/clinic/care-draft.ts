import {
  ORGANS,
  REGIONS,
  type AllergyAnswer,
  type BackgroundKind,
  type Blood,
  type CareRecord,
  type Diagnosis,
  type Every,
  type Finding,
  type Organ,
  type Priority,
  type Referral,
  type Region,
  type Route,
  type Study,
  type Turn,
} from "@/domain/clinic-care";
import type { Appointment } from "@/domain/clinic-agenda";
import { readNumber } from "@/domain/clinic-nursing";
import { uuid } from "@/lib/uuid";
import type { CareInput } from "@/server/clinic/care";
import type { WhereDraft } from "./attention-parts";
import { takeDraft, timeOf, type TakeDraft } from "./nursing-draft";
import { today } from "./text";
import { dayAt } from "./when";

/** An attention of a physician as it is being written: what a field says, and not yet what it means. */
export type ResultDraft = {
  id: string;
  study: Study;
  name: string;
  /** Null while what is written is not a day. */
  day: string | null;
  text: string;
};
export type PrescribedDraft = {
  id: string;
  medicine: string;
  dose: string;
  unit: string;
  route: Route | "";
  every: Every | "";
  days: string;
  quantity: string;
  note: string;
};
export type OrderDraft = {
  id: string;
  study: Study;
  name: string;
  priority: Priority;
  note: string;
};
export type ReferredDraft = { id: string; kind: Referral; to: string; reason: string };
export type BackgroundDraft = {
  id: string;
  kind: BackgroundKind;
  text: string;
  note: string;
  relativeId: string;
};
/** What is said of the patient, over what was known of them: nursing and physicians write it. */
export type KnownDraft = {
  allergies: AllergyAnswer | "";
  blood: Blood | "";
  add: BackgroundDraft[];
  /** Of those that were there: why it is no longer so. */
  end: Record<string, string>;
};
export const NOTHING_SAID: KnownDraft = { allergies: "", blood: "", add: [], end: {} };
export type CareDraft = WhereDraft &
  KnownDraft & {
    reason: {
      kind: string;
      turn: Turn;
      text: string;
      illness: string;
      companion: string;
      relation: string;
    };
    takes: TakeDraft[];
    organs: Partial<Record<Organ, string>>;
    exam: Partial<Record<Region, { finding: Finding; note: string }>>;
    results: ResultDraft[];
    diagnoses: Diagnosis[];
    prescription: PrescribedDraft[];
    orders: OrderDraft[];
    referrals: ReferredDraft[];
    advice: string[];
    instructions: string;
    alarm: string;
    back: string;
    evolution: string;
  };

export const newResult = (): ResultDraft => ({
  id: uuid(),
  study: "lab",
  name: "",
  day: today(),
  text: "",
});
export const newPrescribed = (): PrescribedDraft => ({
  id: uuid(),
  medicine: "",
  dose: "",
  unit: "",
  route: "mouth",
  every: "",
  days: "",
  quantity: "",
  note: "",
});
export const newOrder = (): OrderDraft => ({
  id: uuid(),
  study: "lab",
  name: "",
  priority: "routine",
  note: "",
});
export const newReferred = (): ReferredDraft => ({
  id: uuid(),
  kind: "inside",
  to: "",
  reason: "",
});
export const newBackground = (kind: BackgroundKind): BackgroundDraft => ({
  id: uuid(),
  kind,
  text: "",
  note: "",
  relativeId: "",
});
export const newDiagnosis = (code: string, name: string, main: boolean): Diagnosis => ({
  code,
  name,
  rank: main ? "main" : "other",
  certainty: "presumptive",
  turn: "first",
  aim: "illness",
  course: "acute",
  note: "",
});

export function careDraftOf(
  record: CareRecord | undefined,
  start: number,
  appointment?: Appointment,
): CareDraft {
  const data = record?.data;
  const from = record?.start ?? start;
  return {
    day: dayAt(from),
    from: timeOf(from),
    to: record?.status === "done" ? timeOf(record.end) : "",
    outside: data?.where.outside ?? false,
    placeId: data?.where.place?.id ?? "",
    reason: {
      kind: data?.reason.kind?.id ?? "",
      turn: data?.reason.turn ?? "first",
      // What was said when the appointment was made is a beginning.
      text: data?.reason.text ?? appointment?.reason ?? "",
      illness: data?.reason.illness ?? "",
      companion: data?.reason.companion ?? "",
      relation: data?.reason.relation?.id ?? "",
    },
    ...NOTHING_SAID,
    takes: data?.takes.map(takeDraft) ?? [],
    organs: Object.fromEntries(data?.organs.map(({ organ, note }) => [organ, note]) ?? []),
    exam: Object.fromEntries(
      data?.exam.map(({ region, finding, note }) => [region, { finding, note }]) ?? [],
    ),
    results: data?.results ?? [],
    diagnoses: data?.diagnoses ?? [],
    prescription:
      data?.prescription.map((one) => ({
        ...one,
        dose: String(one.dose),
        days: one.days === null ? "" : String(one.days),
        quantity: String(one.quantity),
      })) ?? [],
    orders: data?.orders ?? [],
    referrals: data?.referrals ?? [],
    advice: data?.advice.map(({ id }) => id) ?? [],
    instructions: data?.instructions ?? "",
    alarm: data?.alarm ?? "",
    back: data?.back ? String(data.back) : "",
    evolution: data?.evolution ?? "",
  };
}

const said = (text: string) => text.trim() !== "";
/** Those that were added and never written are not there. */
export const written = {
  add: (list: readonly BackgroundDraft[]) => list.filter((one) => said(one.text) || said(one.note)),
  results: (list: readonly ResultDraft[]) => list.filter((one) => said(one.name) || said(one.text)),
  prescription: (list: readonly PrescribedDraft[]) =>
    list.filter(
      (one) => said(one.medicine) || said(one.dose) || said(one.quantity) || said(one.note),
    ),
  orders: (list: readonly OrderDraft[]) => list.filter((one) => said(one.name) || said(one.note)),
  referrals: (list: readonly ReferredDraft[]) =>
    list.filter((one) => said(one.to) || said(one.reason)),
};
/** What a number of a prescription is; null while it is none. */
export const amountOf = (text: string): number | null => {
  const value = readNumber(text);
  return value && value > 0 && value < 10_000 ? value : null;
};
/** Whole days; undefined for none, null while it is not a number of them. */
export const daysOf = (text: string): number | null | undefined => {
  const value = readNumber(text);
  return value === undefined
    ? undefined
    : value !== null && Number.isInteger(value) && value > 0 && value < 1_000
      ? value
      : null;
};
export const lineRight = {
  add: (one: BackgroundDraft) => said(one.text),
  results: (one: ResultDraft) =>
    said(one.name) && said(one.text) && Boolean(one.day) && one.day! <= today(),
  prescription: (one: PrescribedDraft) =>
    said(one.medicine) &&
    said(one.unit) &&
    amountOf(one.dose) !== null &&
    amountOf(one.quantity) !== null &&
    one.route !== "" &&
    one.every !== "" &&
    daysOf(one.days) !== null,
  orders: (one: OrderDraft) => said(one.name),
  referrals: (one: ReferredDraft) => said(one.to) && said(one.reason),
};

export const knownWrong = ({ add, end }: KnownDraft): boolean =>
  written.add(add).some((one) => !lineRight.add(one)) ||
  Object.values(end).some((why) => !why.trim());
export const knownInput = ({
  allergies,
  blood,
  add,
  end,
}: KnownDraft): CareInput["background"] => ({
  ...(allergies ? { allergies } : {}),
  ...(blood ? { blood } : {}),
  add: written.add(add).map(({ relativeId, ...one }) => ({
    ...one,
    ...(one.kind === "family" && relativeId ? { relativeId } : {}),
  })),
  end: Object.entries(end).map(([id, why]) => ({ id, why })),
});

/** What it means, once nothing in it is wrong. */
export function careInput(
  draft: CareDraft,
  takes: CareInput["data"]["takes"],
): Pick<CareInput, "background" | "data" | "day"> {
  return {
    day: draft.day,
    background: knownInput(draft),
    data: {
      reason: {
        ...draft.reason,
        kind: draft.reason.kind ? { id: draft.reason.kind } : null,
        relation: draft.reason.relation ? { id: draft.reason.relation } : null,
      },
      takes,
      organs: ORGANS.flatMap((organ) =>
        draft.organs[organ] === undefined ? [] : [{ organ, note: draft.organs[organ] }],
      ),
      exam: REGIONS.flatMap((region) =>
        draft.exam[region] ? [{ region, ...draft.exam[region] }] : [],
      ),
      results: written.results(draft.results).map((one) => ({ ...one, day: one.day! })),
      diagnoses: draft.diagnoses,
      prescription: written.prescription(draft.prescription).map((one) => ({
        ...one,
        dose: amountOf(one.dose)!,
        quantity: amountOf(one.quantity)!,
        days: daysOf(one.days) ?? null,
        route: one.route as Route,
        every: one.every as Every,
      })),
      orders: written.orders(draft.orders),
      referrals: written.referrals(draft.referrals),
      advice: draft.advice,
      instructions: draft.instructions,
      alarm: draft.alarm,
      back: daysOf(draft.back) ?? null,
      evolution: draft.evolution,
      where: {
        outside: draft.outside,
        ...(draft.outside && draft.placeId ? { placeId: draft.placeId } : {}),
      },
    },
  };
}
