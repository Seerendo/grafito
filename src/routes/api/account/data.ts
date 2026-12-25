import { createFileRoute } from "@tanstack/react-router";
import { apiError, failure, requireVisit } from "@/server/api";
import { noteDownload } from "@/server/download-audit";
import { readToken } from "@/server/file-links";
import { planPersonalData } from "@/server/personal-data";
import type { PersonalTicket } from "@/server/personal-data.functions";
import { zipStream } from "@/server/zip";

/** GET /api/account/data streams a person's own data, with the link their session asked for. */
export const Route = createFileRoute("/api/account/data")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ticket = readToken<PersonalTicket>(
            new URL(request.url).searchParams.get("t") ?? "",
          );
          if (!ticket || ticket.kind !== "personal")
            return apiError(403, "El enlace caducó. Vuelve a pedir la descarga.");
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          await requireVisit(sql, ticket.userId);
          const entries = await planPersonalData(sql, ticket.userId, ticket.allow);
          await noteDownload(sql, request, {
            target: ticket.userId,
            detail: "Descarga sus datos personales",
            actorId: ticket.userId,
            area: "Cuenta",
          });
          return new Response(zipStream(entries), {
            headers: {
              "content-type": "application/zip",
              "content-disposition": `attachment; filename="Grafito-mis-datos.zip"`,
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
