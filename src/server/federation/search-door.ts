import type { Sql } from "@/lib/db";
import {
  answerOf,
  INSTANCE_AT_ONCE,
  PERSON_A_MINUTE,
  QUESTION_BYTES,
  questionSchema,
} from "../../domain/federation/search.ts";
import { type DoorParts, guestDoor } from "./guest-door.ts";

/** POST /api/federation/search: a browser at another instance searches here for its person. */

type Found = Parameters<typeof answerOf>[0];
/** What the rest of Grafito does (routes/api/federation/search.ts). */
export type SearchParts = DoorParts & {
  /** Only among what that person may read now. Null: they may not read, or it does not answer. */
  search(
    sql: Sql,
    userId: string,
    q: string,
  ): Promise<{ hits: Found; partial: boolean } | "refused" | "unavailable">;
};

export const searchDoor = guestDoor<{ q: string }, SearchParts>("search", {
  perAddress: 300,
  perPerson: PERSON_A_MINUTE,
  instanceHeld: INSTANCE_AT_ONCE,
  bytes: QUESTION_BYTES,
  read: (body) => questionSchema.safeParse(body).data,
  async answer({ sql, who, question }, parts) {
    const found = await parts.search(sql, who.userId, question.q);
    return typeof found === "string" ? found : answerOf(found.hits, found.partial);
  },
});
