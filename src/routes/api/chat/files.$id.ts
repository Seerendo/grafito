import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { apiError, failure, requireVisit } from "@/server/api";
import { fileOf } from "@/server/chat-files";
import { requireConversation } from "@/server/chat-items";
import { noteDownload } from "@/server/download-audit";
import { readToken } from "@/server/file-links";
import { fileResponse } from "@/server/files";
import { allows, readPermissionGrants } from "@/server/profile";

/**
 * GET /api/chat/files/:id?t=… serves a file sent in a conversation. The pass says who asks and for
 * which conversation (chat.functions.ts); that they are still in it is looked up every time. With
 * `download` it is always saved, and the role must allow downloading.
 */
export const Route = createFileRoute("/api/chat/files/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const url = new URL(request.url);
          const pass = readToken<{ chat?: string; u?: string }>(url.searchParams.get("t") ?? "");
          if (!pass?.chat || !pass.u)
            return apiError(403, "El enlace caducó. Vuelve a abrir la conversación.");
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          await requireVisit(sql, pass.u);
          const grants = await readPermissionGrants(sql, pass.u);
          if (!allows(grants, PERMISSION.chatUse))
            return apiError(403, "No tienes permiso para usar el chat.");
          const download = url.searchParams.has("download");
          if (download && !allows(grants, PERMISSION.filesDownload))
            return apiError(403, "Tu rol no permite descargar archivos.");
          await requireConversation(sql, pass.u, pass.chat);
          const file = await fileOf(sql, pass.chat, params.id);
          const response = file
            ? await fileResponse(sql, file, { download, range: request.headers.get("range") })
            : null;
          if (!response) return apiError(404, "Ese archivo no existe.");
          if (download)
            await noteDownload(sql, request, {
              target: params.id,
              detail: "Descarga un archivo del chat",
              actorId: pass.u,
              area: "Chat",
            });
          return response;
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
