import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { apiError, failure, requireVisit } from "@/server/api";
import { noteDownload } from "@/server/download-audit";
import { planShared } from "@/server/export";
import { sharedItems, type SharedZipTicket } from "@/server/export.functions";
import { readToken } from "@/server/file-links";
import { allows, readUserProfile } from "@/server/profile";
import { zipStream } from "@/server/zip";

/**
 * POST /api/shared/:id/download (a form: t, the signed link, and items) streams what somebody
 * chose of a share or a workspace: a .zip, or the document itself when it is one alone.
 */
export const Route = createFileRoute("/api/shared/$id/download")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const form = await request.formData();
          const ticket = readToken<SharedZipTicket>(String(form.get("t") ?? ""));
          if (ticket?.kind !== "shared-zip" || ticket.shareId !== params.id)
            return apiError(403, "El enlace caducó. Vuelve a pedir la descarga.");
          let given: unknown;
          try {
            given = JSON.parse(String(form.get("items") ?? ""));
          } catch {
            given = null;
          }
          const items = sharedItems.safeParse(given);
          if (!items.success) return apiError(400, "No se entiende qué descargar.");
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          await requireVisit(sql, ticket.userId);
          const profile = await readUserProfile(sql, ticket.userId);
          const plan = await planShared(sql, ticket.userId, params.id, items.data, {
            notes: allows(profile, PERMISSION.notesExport),
            files: allows(profile, PERMISSION.filesDownload),
          });
          if (plan.entries.length === 0) return apiError(403, "No hay nada que puedas descargar.");
          await noteDownload(sql, request, {
            target: params.id,
            detail: `Descarga ${plan.entries.length} documentos compartidos`,
            actorId: ticket.userId,
          });
          const headers = (name: string, type: string) => ({
            "content-type": type,
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          });
          const only = items.data.portfolios.length === 0 ? plan.entries : [];
          if (only.length === 1 && items.data.documents.length === 1) {
            const body = await only[0]!.read();
            if (!body) return apiError(404, "Ese archivo no existe.");
            return new Response(body as BodyInit, {
              headers: headers(only[0]!.path, "application/octet-stream"),
            });
          }
          return new Response(zipStream(plan.entries), {
            headers: headers(`${plan.name}.zip`, "application/zip"),
          });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
