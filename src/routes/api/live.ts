import { createFileRoute } from "@tanstack/react-router";
import { answerLive } from "@/server/live-stream";

export const Route = createFileRoute("/api/live")({
  server: { handlers: { GET: ({ request }) => answerLive(request) } },
});
