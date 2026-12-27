import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { apiError, failure, requireVisit } from "@/server/api";
import { noteDownload } from "@/server/download-audit";
import { extensionActive } from "@/server/extensions";
import { readToken } from "@/server/file-links";
import { fileResponse } from "@/server/files";
import { allows, readPermissionGrants } from "@/server/profile";
import { fileToOpen } from "@/server/projects/files";

/**
 * GET /api/projects/files/:id?t=… serves a file put in a work package. The pass only says who asks
 * (packages.functions.ts); that they see its package is looked up every time. With `download` it is
 * always saved, and both the role and the classification of the package must allow it.
 */
export const Route = createFileRoute("/api/projects/files/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const url = new URL(request.url);
          const pass = readToken<{ work?: string }>(url.searchParams.get("t") ?? "");
          if (!pass?.work) return apiError(403, "El enlace caducó. Vuelve a abrir el paquete.");
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          await requireVisit(sql, pass.work);
          const grants = await readPermissionGrants(sql, pass.work);
          if (!(await extensionActive(sql, "proyectos")) || !allows(grants, PERMISSION.projectsUse))
            return apiError(403, "No tienes permiso para usar los proyectos.");
          const download = url.searchParams.has("download");
          if (download && !allows(grants, PERMISSION.filesDownload))
            return apiError(403, "Tu rol no permite descargar archivos.");
          const file = await fileToOpen(sql, pass.work, params.id);
          if (file && download && !file.download)
            return apiError(403, "La clasificación de este paquete no permite descargar.");
          const response = file
            ? await fileResponse(sql, file, { download, range: request.headers.get("range") })
            : null;
          if (!response) return apiError(404, "Ese archivo no existe.");
          if (download)
            await noteDownload(sql, request, {
              target: params.id,
              detail: "Descarga un archivo de un paquete",
              actorId: pass.work,
              area: "Proyectos",
            });
          return response;
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
