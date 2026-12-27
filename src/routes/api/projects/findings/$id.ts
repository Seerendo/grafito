import { createFileRoute } from "@tanstack/react-router";
import { readReport } from "@/domain/projects/findings";
import { apiError, json } from "@/server/api";
import { boundedText } from "@/server/bounded-body";
import { extensionActive } from "@/server/extensions";
import { ProjectError } from "@/server/projects/access";
import { openSource, takeReport } from "@/server/projects/findings";
import { tellWork } from "@/server/projects/package-news";

/**
 * POST /api/projects/findings/:id?target=… is where a scanner leaves its report, with the token of
 * that source and nothing else (docs/PROJECTS-ENGINE.md, 6.8). The token serves for this alone.
 */

/** What Grype says of a large image. */
const MAX_BODY = 20 * 1024 * 1024;

export const Route = createFileRoute("/api/projects/findings/$id")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const token = /^bearer\s+(gff_\S{1,100})$/i.exec(
          request.headers.get("authorization") ?? "",
        )?.[1];
        if (!token) return apiError(401, "Falta el token del analizador.");
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        const source = (await extensionActive(sql, "proyectos"))
          ? await openSource(sql, params.id, token)
          : null;
        if (!source) return apiError(401, "Ese token no vale.");
        const body = await boundedText(request, MAX_BODY);
        if (body === null) return apiError(413, "El informe es demasiado grande.");
        let raw: unknown;
        try {
          raw = JSON.parse(body);
        } catch {
          return apiError(400, "El informe no es JSON.");
        }
        const target = new URL(request.url).searchParams.get("target")?.trim().slice(0, 200) ?? "";
        const report = readReport(raw, target);
        if (!report)
          return apiError(422, "Formato no reconocido: Grype, Trivy, SARIF o Alertmanager.");
        try {
          const { packages, ...taken } = await takeReport(sql, source, report);
          for (const id of new Set(packages)) tellWork(source.projectId, id);
          if (!packages.length) tellWork(source.projectId, null);
          return json(taken);
        } catch (error) {
          if (error instanceof ProjectError) return apiError(409, error.message);
          throw error;
        }
      },
    },
  },
});
