import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { apiCaller, apiError, failure, requirePermission } from "@/server/api";
import { BLOCKED, docAllows } from "@/server/classification";
import { noteDownload } from "@/server/download-audit";
import { fileResponse } from "@/server/files";
import { getDoc } from "@/server/vault";

/** GET /api/v1/notes/:id/file downloads the file. */
export const Route = createFileRoute("/api/v1/notes/$id/file")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const { sql, userId, profile } = await apiCaller(request);
          requirePermission(
            profile,
            PERMISSION.filesDownload,
            "Tu rol no puede descargar archivos.",
          );
          const doc = await getDoc(sql, userId, params.id);
          if (doc && !(await docAllows(sql, userId, doc.id, "download")))
            return apiError(403, BLOCKED.download);
          const response = doc?.file ? await fileResponse(sql, doc.file, { download: true }) : null;
          if (response)
            await noteDownload(sql, request, {
              target: params.id,
              detail: "Descarga un archivo",
              actorId: userId,
              area: "API",
            });
          return response ?? apiError(404, "Ese archivo no existe.");
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
