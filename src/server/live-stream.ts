import { apiCaller, apiError, failure } from "@/server/api";
import { marksOf } from "@/server/chat";
import { assertLease } from "@/server/lease";
import { closeAll, openStream, type StillAllowed } from "@/server/live-hub";
import { unreadNotices } from "@/server/notices";
import { allows, readPermissionGrants } from "@/server/profile";
import { onStop } from "@/server/shutdown";
import { moduleOn } from "@/server/switches";
import type { Sql } from "@/lib/db";

onStop(closeAll);

/** Whether they hear of the chat: it is on and their role has it. */
const hearsChat = async (sql: Sql, who: Parameters<typeof allows>[0]): Promise<boolean> =>
  allows(who, "chat.use") && (await moduleOn(sql, "chat"));

/** Asked now and then for each open answer: the session, and whether they still have the chat. */
const stillAllowed: StillAllowed = async (userId) => {
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    if (!(await assertLease(sql, userId)).ok) return { ok: false };
    return { ok: true, chat: await hearsChat(sql, await readPermissionGrants(sql, userId)) };
  } catch {
    // The database is away: asked again at the next check.
    return { ok: true };
  }
};

/**
 * GET /api/live is what an open browser hears (server/live-hub.ts): what is unread first, and then
 * each thing as it happens, of the bell, the calls, the projects and the chat. Read with fetch,
 * not EventSource, because the session may travel in a header.
 */
export async function answerLive(request: Request): Promise<Response> {
  try {
    const caller = await apiCaller(request);
    if (caller.via !== "session") return apiError(403, "Solo desde Grafito.");
    const { sql, userId, profile } = caller;
    const chat = await hearsChat(sql, profile);
    return new Response(
      openStream(
        userId,
        async () => {
          const [marks, notices] = await Promise.all([
            chat ? marksOf(sql, userId) : {},
            unreadNotices(sql, userId),
          ]);
          return { type: "hello", marks, notices };
        },
        { chat, still: stillAllowed },
      ),
      {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store, no-transform",
          // A proxy in front of the gateway does not hold it back either.
          "x-accel-buffering": "no",
        },
      },
    );
  } catch (error) {
    return failure(error);
  }
}
