import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCaller, apiError, failure, readJson } from "@/server/api";
import { storeDrawing } from "@/server/drawing";

const body = z.object({
  shareId: z.string().min(1).max(80).optional(),
  content: z.string().min(2).max(60_000_000),
  mark: z.string().max(80).optional(),
});

/**
 * POST /api/drawings/:id accepts content and optional shareId and mark, matching saveDrawing. This
 * endpoint enables keepalive saves on unload, which server functions cannot provide.
 */
export const Route = createFileRoute("/api/drawings/$id")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const caller = await apiCaller(request);
          const parsed = body.safeParse(await readJson(request));
          if (!parsed.success) return apiError(400, "Se espera { content, shareId? }.");
          const result = await storeDrawing(
            caller.sql,
            { id: caller.userId, profile: caller.profile },
            {
              docId: params.id,
              ...parsed.data,
            },
          );
          return Response.json(result, { status: result.ok ? 200 : 400 });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
