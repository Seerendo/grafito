import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  HOLD_MS,
  NEWS_A_MINUTE,
  NEWS_HELD,
  NEWS_INSTANCE_HELD,
  newsQuestion,
  type Ring,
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
  /** The calls that ring for them now. */
  rings(sql: Sql, userId: string): Promise<Ring[]>;
  decline(sql: Sql, userId: string, callId: string): Promise<void>;
  /** Server/chat-hub.ts. */
  follow(userId: string): Promise<{
    next(ms: number, signal?: AbortSignal): Promise<boolean>;
    stop(): void;
  }>;
  holdMs?: number;
};

const markOf = (news: object) =>
  createHash("sha256").update(JSON.stringify(news)).digest("base64url").slice(0, 22);

export const newsDoor = guestDoor<{ seen: string; decline?: string }, NewsParts>("news", {
  perAddress: 3000,
  perPerson: NEWS_A_MINUTE,
  instanceHeld: NEWS_INSTANCE_HELD,
  personHeld: NEWS_HELD,
  bytes: 1024,
  read: (body) => newsQuestion.safeParse(body).data,
  async answer({ sql, who, question, signal, still }, parts) {
    // Whoever says no is answered at once: another question is held already.
    const until = Date.now() + (question.decline ? 0 : (parts.holdMs ?? HOLD_MS));
    if (question.decline) await parts.decline(sql, who.userId, question.decline);
    // From before looking, so that nothing falls in between.
    const news = await parts.follow(who.userId);
    try {
      for (;;) {
        const [talks, rings] = await Promise.all([
          parts.talks(sql, who.userId),
          parts.rings(sql, who.userId),
        ]);
        const answer = { mark: markOf({ talks, rings }), talks, rings };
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
