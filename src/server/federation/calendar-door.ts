import type { Sql } from "@/lib/db";
import {
  type CalendarAnswer,
  calendarQuestion,
  type CalendarQuestion,
  LOOKS_A_MINUTE,
  LOOKS_AT_ONCE,
} from "../../domain/federation/calendars.ts";
import { type DoorParts, guestDoor } from "./guest-door.ts";

/**
 * POST /api/federation/calendar: a browser at another instance reads here the calendars of its
 * person, for some days (docs/FEDERATION-TOGETHER-DESIGN.md, 6.3). It only reads.
 */

/** What the rest of Grafito does (routes/api/federation/calendar.ts). */
export type CalendarParts = DoorParts & {
  look(
    sql: Sql,
    userId: string,
    days: CalendarQuestion,
  ): Promise<CalendarAnswer | "refused" | "unavailable">;
};

export const calendarDoor = guestDoor<CalendarQuestion, CalendarParts>("calendar", {
  perAddress: 1000,
  perPerson: LOOKS_A_MINUTE,
  instanceHeld: LOOKS_AT_ONCE,
  personHeld: 4,
  bytes: 1024,
  read: (body) => calendarQuestion.safeParse(body).data,
  answer: ({ sql, who, question }, parts) => parts.look(sql, who.userId, question),
});
