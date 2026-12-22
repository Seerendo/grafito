import { createFileRoute } from "@tanstack/react-router";
import { apiCaller, apiError, failure, requirePermission } from "@/server/api";
import { marksOf } from "@/server/chat";
import { closeAll, openStream } from "@/server/chat-hub";
import { onStop } from "@/server/shutdown";

onStop(closeAll);

/**
 * GET /api/chat/stream is what an open browser hears of the chat (server/chat-hub.ts): what is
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
          requirePermission(caller.profile, "chat.use", "No tienes permiso para usar el chat.");
          const { sql, userId } = caller;
          return new Response(
            openStream(userId, async () => ({ type: "hello", marks: await marksOf(sql, userId) })),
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
