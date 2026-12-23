import { createFileRoute } from "@tanstack/react-router";
import { apiError, failure, json } from "@/server/api";
import { heardFromLivekit } from "@/server/calls";
import { livekitUrl, readHook } from "@/server/livekit";

const MAX_BODY = 256 * 1024;

/** POST /api/calls/hook: LiveKit says who came into a call and who left, signed with its key. */
export const Route = createFileRoute("/api/calls/hook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          if (!livekitUrl()) return apiError(404, "No hay videollamadas.");
          if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY)
            return apiError(413, "Demasiado largo.");
          const hook = readHook(request.headers.get("authorization"), await request.text());
          if (!hook) return apiError(401, "Firma no válida.");
          const { getSql } = await import("@/lib/db");
          await heardFromLivekit(await getSql(), hook);
          return json({ ok: true });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
