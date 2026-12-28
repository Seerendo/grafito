import type { Sql } from "@/lib/db";
import {
  WORK_ASKED_A_MINUTE,
  type WorkAnswer,
  workQuestion,
  type WorkQuestion,
} from "../../domain/federation/work.ts";
import { type DoorParts, guestDoor } from "./guest-door.ts";

/**
 * POST /api/federation/work: a browser at another instance reads here the title and the state of
 * some packages, for its person. One they may not see is not in the answer, as one that never was.
 */

/** What the rest of Grafito does (routes/api/federation/work.ts). */
export type WorkParts = DoorParts & {
  packages(
    sql: Sql,
    userId: string,
    names: readonly string[],
  ): Promise<WorkAnswer["packages"] | "unavailable">;
};

export const workDoor = guestDoor<WorkQuestion, WorkParts>("work", {
  perAddress: 1000,
  perPerson: WORK_ASKED_A_MINUTE,
  instanceHeld: 20,
  personHeld: 4,
  bytes: 4096,
  read: (body) => workQuestion.safeParse(body).data,
  answer: async ({ sql, who, question }, parts) => {
    const packages = await parts.packages(sql, who.userId, question.packages);
    return packages === "unavailable" ? packages : { packages };
  },
});
