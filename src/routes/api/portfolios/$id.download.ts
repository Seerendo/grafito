import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { allows } from "@/server/profile";
import { apiCaller, apiError, failure, requireVisit } from "@/server/api";
import { readToken } from "@/server/file-links";
import { noteDownload } from "@/server/download-audit";
import { planExport } from "@/server/export";
import type { ZipTicket } from "@/server/export.functions";
import { zipStream } from "@/server/zip";

/**
 * GET /api/portfolios/:id/download streams a portfolio subtree ZIP; all means the entire vault.
 * Authorize through the signed t token or a personal API token.
 */
export const Route = createFileRoute("/api/portfolios/$id/download")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const url = new URL(request.url);
          const given = url.searchParams.get("t");
          let ownerId: string;
          let allow: { notes: boolean; files: boolean };
          const { getSql } = await import("@/lib/db");
          let sql = await getSql();
          if (given) {
            const ticket = readToken<ZipTicket>(given);
            if (!ticket || ticket.kind !== "zip" || ticket.portfolioId !== params.id) {
              return apiError(403, "El enlace caducó. Vuelve a pedir la descarga.");
            }
            await requireVisit(sql, ticket.ownerId);
            ownerId = ticket.ownerId;
            allow = { notes: ticket.notes, files: ticket.files };
          } else {
            const caller = await apiCaller(request);
            sql = caller.sql;
            ownerId = caller.userId;
            allow = {
              notes: allows(caller.profile, PERMISSION.notesExport),
              files: allows(caller.profile, PERMISSION.filesDownload),
            };
            if (!allow.notes && !allow.files) return apiError(403, "Tu rol no puede descargar.");
          }
          const plan = await planExport(sql, ownerId, params.id, allow);
          await noteDownload(sql, request, {
            target: params.id,
            detail: "Descarga un portafolio",
            actorId: ownerId,
          });
          return new Response(zipStream(plan.entries), {
            headers: {
              "content-type": "application/zip",
              "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${plan.name}.zip`)}`,
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
