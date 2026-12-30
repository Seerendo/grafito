import { createFileRoute } from "@tanstack/react-router";
import { answerLive } from "@/server/live-stream";

/** The old name of /api/live, for the tabs that were open when Grafito was updated. */
export const Route = createFileRoute("/api/chat/stream")({
  server: { handlers: { GET: ({ request }) => answerLive(request) } },
});
