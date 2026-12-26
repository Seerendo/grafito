import { z } from "zod";
import { ANSWER_BYTES, itemId } from "./search.ts";

/**
 * The calendars that somebody has at another instance, seen from their own
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 6): their browser asks there for the days on screen. The
 * description of an event does not come: it is read there.
 */

export const CALENDAR_PATH = "/api/federation/calendar";
export const CALENDAR_WAIT_MS = 10_000;

const DAY_MS = 86_400_000;
/** In one question: two months. A year is asked in parts. */
export const DAYS_ASKED = 62;
export const CALENDARS_SHOWN = 50;
export const EVENTS_SHOWN = 500;
/** Of one person, a minute; and at once for all the people of an instance. */
export const LOOKS_A_MINUTE = 60;
export const LOOKS_AT_ONCE = 20;
const TEXT = 200;

const moment = z.number().int().min(-8.64e15).max(8.64e15);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const calendarQuestion = z
  .object({ from: moment, to: moment })
  .refine(({ from, to }) => to > from && to - from <= (DAYS_ASKED + 1) * DAY_MS);
export type CalendarQuestion = z.infer<typeof calendarQuestion>;

const calendar = z.object({
  id: itemId,
  name: z.string().max(TEXT),
  /** Whose it is, when it is not of the person nor of an organization. */
  owner: z.string().max(TEXT),
  color: z.union([z.literal(""), z.string().regex(/^#[0-9a-f]{6}$/i)]),
});
export type RemoteCalendar = z.infer<typeof calendar>;

const event = z.object({
  id: itemId,
  occurrence: day.nullable(),
  calendar: itemId,
  kind: z.enum(["event", "reminder"]),
  title: z.string().max(TEXT),
  location: z.string().max(TEXT),
  allDay: z.boolean(),
  start: moment,
  end: moment,
  /** Its days as written, the end not included. */
  startDate: day,
  endDate: day,
  repeats: z.boolean(),
  done: z.boolean(),
});
export type RemoteEvent = z.infer<typeof event>;

/** What comes from another instance is checked with this before it is shown. */
export const calendarAnswer = z.object({
  calendars: z.array(calendar).max(CALENDARS_SHOWN),
  events: z.array(event).max(EVENTS_SHOWN),
  /** There are more than those that fit. */
  more: z.boolean(),
});
export type CalendarAnswer = z.infer<typeof calendarAnswer>;

type Found = Omit<RemoteEvent, "calendar" | "repeats"> & {
  calendarId: string;
  rule: string | null;
  changed: boolean;
};

/** The first ones that fit, and only what is told of each. */
export function calendarAnswerOf(
  calendars: readonly { id: string; name: string; ownerName: string; color: string }[],
  events: readonly Found[],
  more: boolean,
): CalendarAnswer {
  const answer: CalendarAnswer = {
    calendars: calendars.slice(0, CALENDARS_SHOWN).map(({ id, name, ownerName, color }) => ({
      id,
      name: name.slice(0, TEXT),
      owner: ownerName.slice(0, TEXT),
      color,
    })),
    events: [],
    more,
  };
  const told = new Set(answer.calendars.map((one) => one.id));
  const bytes = (value: object) => new TextEncoder().encode(JSON.stringify(value)).length + 1;
  let size = bytes(answer) + 10;
  for (const one of events) {
    if (!told.has(one.calendarId)) continue;
    const next: RemoteEvent = {
      id: one.id,
      occurrence: one.occurrence,
      calendar: one.calendarId,
      kind: one.kind,
      title: one.title.slice(0, TEXT),
      location: one.location.slice(0, TEXT),
      allDay: one.allDay,
      start: one.start,
      end: one.end,
      startDate: one.startDate,
      endDate: one.endDate,
      repeats: one.rule !== null || one.changed,
      done: one.done,
    };
    size += bytes(next);
    if (answer.events.length === EVENTS_SHOWN || size > ANSWER_BYTES)
      return { ...answer, more: true };
    answer.events.push(next);
  }
  return answer;
}

/** The questions that cover those days. */
export function asksFor(from: number, to: number): CalendarQuestion[] {
  const asks: CalendarQuestion[] = [];
  for (let at = from; at < to; at += DAYS_ASKED * DAY_MS)
    asks.push({ from: at, to: Math.min(to, at + DAYS_ASKED * DAY_MS) });
  return asks;
}

/** How the choices of a person about what is there are kept here: hidden or not, and its color. */
export const outsideId = (instanceId: string, calendarId: string) =>
  `out:${instanceId}:${calendarId}`;
export function readOutsideId(id: string): { instanceId: string; calendarId: string } | null {
  const [, instanceId, calendarId] = /^out:([0-9a-f-]{36}):(.{1,80})$/.exec(id) ?? [];
  return instanceId && calendarId ? { instanceId, calendarId } : null;
}
