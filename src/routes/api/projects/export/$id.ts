import { createFileRoute } from "@tanstack/react-router";
import { apiCaller, apiError, failure } from "@/server/api";
import { projectExport } from "@/server/projects/export";

/**
 * GET /api/projects/export/:id?today=YYYY-MM-DD streams a project as JSON, for a person with a
 * session or a personal token. `today` is the reader's day, for what is late.
 */
export const Route = createFileRoute("/api/projects/export/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const today = new URL(request.url).searchParams.get("today") ?? "";
          if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || Number.isNaN(Date.parse(today)))
            return apiError(400, "Falta el día de hoy, como AAAA-MM-DD.");
          return await projectExport(await apiCaller(request), params.id, today);
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
