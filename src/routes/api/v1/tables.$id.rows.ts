import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import { allows } from "@/server/profile";
import { apiCaller, apiError, failure, json, readJson, requirePermission } from "@/server/api";
import { addNamedRow, describeRow, tableDocument } from "@/server/table";

const bodySchema = z.object({ cells: z.record(z.string(), z.unknown()) });

/** POST /api/v1/tables/:id/rows accepts cells keyed by column name. */
export const Route = createFileRoute("/api/v1/tables/$id/rows")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const { sql, userId, profile } = await apiCaller(request);
          requirePermission(profile, PERMISSION.notesEdit, "Tu rol no puede cambiar esta tabla.");
          requirePermission(profile, PERMISSION.tablesUse, "Tu rol no puede cambiar esta tabla.");
          const doc = await tableDocument(sql, userId, params.id);
          if (!doc) return apiError(404, "Esa tabla no existe.");
          const body = bodySchema.safeParse(await readJson(request));
          if (!body.success) return apiError(400, "Se espera { cells }.");
          const viewer = { userId, calendar: allows(profile, PERMISSION.calendarUse) };
          const created = await addNamedRow(
            sql,
            userId,
            params.id,
            body.data.cells,
            profile.displayName || profile.loginName,
            viewer,
          );
          if (!created.ok) return apiError(400, created.error);
          return json({ row: await describeRow(sql, userId, params.id, created.row, viewer) }, 201);
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
