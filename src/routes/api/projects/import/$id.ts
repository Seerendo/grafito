import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { apiCaller, apiError, failure, json, requirePermission } from "@/server/api";
import { extensionActive } from "@/server/extensions";
import { FILE_BYTES, guessImport, takeTable } from "@/server/imports/store";
import { ProjectError } from "@/server/projects/access";
import { actorOf } from "@/server/projects/door";

/**
 * POST /api/projects/import/:id?name=tareas.xlsx takes a table (CSV or XLSX) for a project and
 * leaves it ready to say what its columns are. The file is read here and not kept.
 */

/** The body, stopping as soon as it is too long. */
async function bodyOf(request: Request): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > FILE_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export const Route = createFileRoute("/api/projects/import/$id")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const { sql, userId, profile } = await apiCaller(request);
          if (!(await extensionActive(sql, "proyectos")))
            return apiError(403, "Los proyectos no están activados.");
          requirePermission(
            profile,
            PERMISSION.projectsUse,
            "No tienes permiso para usar los proyectos.",
          );
          const query = new URL(request.url).searchParams;
          const bytes = await bodyOf(request);
          if (!bytes) return apiError(413, "El archivo pasa de 20 MB: pártelo en varios.");
          const actor = actorOf(userId, profile);
          const made = await takeTable(sql, actor, params.id, {
            name: query.get("name") ?? "",
            bytes,
            sheet: query.get("sheet") || undefined,
          });
          await guessImport(sql, actor, made.id);
          return json(made);
        } catch (error) {
          if (error instanceof ProjectError)
            return apiError(error.code === "missing" ? 404 : 400, error.message);
          return failure(error);
        }
      },
    },
  },
});
