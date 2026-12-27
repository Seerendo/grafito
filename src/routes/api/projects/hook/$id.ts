import { createFileRoute } from "@tanstack/react-router";
import { apiError } from "@/server/api";
import { boundedText } from "@/server/bounded-body";
import { extensionActive } from "@/server/extensions";
import { isGenuine, isSigned, openHook, takeDelivery } from "@/server/projects/code-hook";
import { tellWork } from "@/server/projects/package-news";

/**
 * POST /api/projects/hook/:id is where GitHub or GitLab tell a project what happens in a repository
 * (docs/PROJECTS-ENGINE.md, 6.7). It answers the same whatever it finds: who sends does not learn
 * which packages there are.
 */

/** GitHub sends up to 25 MB; a push of a few hundred commits is far below this. */
const MAX_BODY = 5 * 1024 * 1024;

export const Route = createFileRoute("/api/projects/hook/$id")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        // Anybody can call here: nothing is read before there is a link and something to check.
        if (!isSigned(request.headers)) return apiError(401, "Firma no válida.");
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        const hook = (await extensionActive(sql, "proyectos"))
          ? await openHook(sql, params.id)
          : null;
        if (!hook) return apiError(404, "Ese enlace no existe.");
        const body = await boundedText(request, MAX_BODY);
        if (body === null) return apiError(413, "El aviso es demasiado grande.");
        if (!isGenuine(hook, request.headers, body)) return apiError(401, "Firma no válida.");
        const event = request.headers.get("x-github-event") ?? "";
        for (const id of await takeDelivery(sql, hook, event, body)) tellWork(hook.projectId, id);
        return new Response(null, { status: 202 });
      },
    },
  },
});
