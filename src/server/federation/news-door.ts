import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  HOLD_MS,
  NEWS_A_MINUTE,
  NEWS_HELD,
  NEWS_INSTANCE_HELD,
  newsQuestion,
  type Talk,
} from "../../domain/federation/news.ts";
import { type DoorParts, guestDoor } from "./guest-door.ts";

/**
 * POST /api/federation/news: a browser at another instance hears what is new here for its person
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 4.2). The answer is held while there is nothing. The
 * database is asked when something happened, and not every so often.
 */

/** What the rest of Grafito does (routes/api/federation/news.ts). */
export type NewsParts = DoorParts & {
  talks(sql: Sql, userId: string): Promise<Talk[]>;
  /** Server/chat-hub.ts. */
  follow(userId: string): Promise<{
    next(ms: number, signal?: AbortSignal): Promise<boolean>;
    stop(): void;
  }>;
  holdMs?: number;
};

const markOf = (talks: readonly Talk[]) =>
  createHash("sha256").update(JSON.stringify(talks)).digest("base64url").slice(0, 22);

export const newsDoor = guestDoor<{ seen: string }, NewsParts>("news", {
  perAddress: 3000,
  perPerson: NEWS_A_MINUTE,
  instanceHeld: NEWS_INSTANCE_HELD,
  personHeld: NEWS_HELD,
  bytes: 1024,
  read: (body) => newsQuestion.safeParse(body).data,
  async answer({ sql, who, question, signal, still }, parts) {
    const until = Date.now() + (parts.holdMs ?? HOLD_MS);
    // From before looking, so that nothing falls in between.
    const news = await parts.follow(who.userId);
    try {
      for (;;) {
        const talks = await parts.talks(sql, who.userId);
        const answer = { mark: markOf(talks), talks };
        const left = until - Date.now();
        if (answer.mark !== question.seen || left <= 0 || signal.aborted) return answer;
        if (!(await news.next(left, signal))) return answer;
        // Something happened, and it may be that they were closed.
        if (!(await still())) return "refused";
      }
    } finally {
      news.stop();
    }
  },
});
