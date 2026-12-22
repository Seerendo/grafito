import { createFileRoute } from "@tanstack/react-router";
import { apiCaller, apiError, failure } from "@/server/api";
import { marksOf } from "@/server/chat";
import { unreadNotices } from "@/server/notices";
import { allows, readPermissionGrants } from "@/server/profile";
import { closeAll, openStream, type StillAllowed } from "@/server/chat-hub";
import { assertLease } from "@/server/lease";
import { onStop } from "@/server/shutdown";

onStop(closeAll);

/** Asked now and then for each open answer: the session, and whether their role has the chat. */
const stillAllowed: StillAllowed = async (userId) => {
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    if (!(await assertLease(sql, userId)).ok) return { ok: false };
    return { ok: true, chat: allows(await readPermissionGrants(sql, userId), "chat.use") };
  } catch {
    // The database is away: asked again at the next check.
    return { ok: true };
  }
};

/**
 * GET /api/chat/stream is what an open browser hears of the chat (server/chat-hub.ts) and of the
 * bell (server/notices.ts): what is
 * unread first, and then each thing as it happens. Read with fetch, not EventSource, because the
 * session may travel in a header.
 */
export const Route = createFileRoute("/api/chat/stream")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const caller = await apiCaller(request);
          if (caller.via !== "session") return apiError(403, "Solo desde Grafito.");
          const { sql, userId, profile } = caller;
          // Without the chat they still hear of what is shared with them.
          const chat = allows(profile, "chat.use");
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
      },
    },
  },
});
