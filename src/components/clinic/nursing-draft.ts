import {
  asksPosition,
  asksWay,
  nextDelivery,
  readNumber,
  takeFaults,
  vitalsFor,
  type Air,
  type Awareness,
  type Delivery,
  type NursingData,
  type NursingRecord,
  type Position,
  type Take,
  type TemperatureWay,
  type VitalId,
} from "@/domain/clinic-nursing";
import { momentIn } from "@/domain/clinic-agenda";
import { uuid } from "@/lib/uuid";
import { NOTHING_SAID, type KnownDraft } from "./care-draft";
import { minuteAt, dayAt } from "./when";
import { ZONE } from "./use-catalog";

/** An attention as it is being written: what a field says, and not yet what it means. */
export type TakeDraft = {
  id: string;
  time: string;
  values: Partial<Record<VitalId, string>>;
  way: TemperatureWay | "";
  position: Position | "";
  awareness: Awareness | "";
  air: Air | "";
  missing: string;
  note: string;
};
export type ProcedureDraft = {
  key: string;
  id: string;
  note: string;
  supplies: { key: string; name: string; quantity: string }[];
};
export type DeliveryDraft = { id: string; number: string; quantity: string; note: string };
export type NursingDraft = KnownDraft & {
  day: string;
  from: string;
  /** Empty while it is not over. */
  to: string;
  takes: TakeDraft[];
  advice: string[];
  delivery: DeliveryDraft;
  procedures: ProcedureDraft[];
  outside: boolean;
  placeId: string;
};

const pad = (value: number) => String(value).padStart(2, "0");
export const timeOf = (at: number): string => {
  const minute = minuteAt(at);
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
};
/** The moment of a time of a day here; null while it is none. */
export function momentOf(day: string, time: string): number | null {
  const [hour, minute] = time.split(":").map(Number);
  return !day || hour === undefined || minute === undefined || Number.isNaN(hour + minute)
    ? null
    : momentIn(day, hour * 60 + minute, ZONE);
}

export const newTake = (at = Date.now()): TakeDraft => ({
  id: uuid(),
  time: timeOf(at),
  values: {},
  way: "",
  position: "",
  awareness: "",
  air: "",
  missing: "",
  note: "",
});
export const takeDraft = (one: Take): TakeDraft => ({
  id: one.id,
  time: timeOf(one.at),
  values: Object.fromEntries(Object.entries(one.values).map(([id, value]) => [id, String(value)])),
  way: one.way ?? "",
  position: one.position ?? "",
  awareness: one.awareness ?? "",
  air: one.air ?? "",
  missing: one.missing ?? "",
  note: one.note ?? "",
});
export const newProcedure = (): ProcedureDraft => ({
  key: uuid(),
  id: "",
  note: "",
  supplies: [],
});
const deliveryOf = (one: Delivery | null | undefined, last?: Delivery | null): DeliveryDraft =>
  one
    ? { id: one.id, number: String(one.number), quantity: String(one.quantity), note: one.note }
    : { id: "", number: String(nextDelivery(last)), quantity: "1", note: "" };

export function draftOf(
  record: NursingRecord | undefined,
  start: number,
  last: Delivery | null,
  { takes }: { takes: boolean },
): NursingDraft {
  const data: NursingData | undefined = record?.data;
  const from = record?.start ?? start;
  return {
    day: dayAt(from),
    from: timeOf(from),
    to: record ? timeOf(record.end) : "",
    takes: data ? data.takes.map(takeDraft) : takes ? [newTake(start)] : [],
    advice: data?.advice.map((one) => one.id) ?? [],
    delivery: deliveryOf(data?.delivery, last),
    procedures:
      data?.procedures.map(({ id, note, supplies }) => ({
        key: uuid(),
        id,
        note,
        supplies: supplies.map((one) => ({
          key: uuid(),
          name: one.name,
          quantity: String(one.quantity),
        })),
      })) ?? [],
    ...NOTHING_SAID,
    outside: data?.where.outside ?? false,
    placeId: data?.where.place?.id ?? "",
  };
}

/** What a take means, and the fields that are not a number. */
export function takeOf(draft: TakeDraft, day: string, months: number | null) {
  const values: Take["values"] = {};
  const broken: VitalId[] = [];
  for (const { id } of vitalsFor(months)) {
    const value = readNumber(draft.values[id] ?? "");
    if (value === null) broken.push(id);
    else if (value !== undefined) values[id] = value;
  }
  const take: Take = {
    id: draft.id,
    at: momentOf(day, draft.time) ?? 0,
    values,
    ...(draft.way && asksWay(months) ? { way: draft.way } : {}),
    ...(draft.position && asksPosition(months) ? { position: draft.position } : {}),
    ...(draft.awareness ? { awareness: draft.awareness } : {}),
    ...(draft.air ? { air: draft.air } : {}),
    ...(draft.missing.trim() ? { missing: draft.missing.trim() } : {}),
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
  };
  const faults = takeFaults(take, months);
  return {
    take,
    broken,
    faults,
    right:
      take.at > 0 &&
      !broken.length &&
      !faults.wrong.length &&
      !faults.over &&
      !faults.empty &&
      !faults.way &&
      !faults.position &&
      (!faults.missing.length || Boolean(take.missing)),
  };
}
/** Nothing was written in it. */
export const blankTake = (draft: TakeDraft): boolean =>
  !draft.note &&
  !draft.missing &&
  !draft.awareness &&
  !draft.air &&
  !Object.values(draft.values).some(Boolean);
