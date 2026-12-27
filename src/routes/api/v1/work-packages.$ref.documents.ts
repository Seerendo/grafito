import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PURPOSES } from "@/domain/projects/package";
import { json } from "@/server/api";
import { ProjectError } from "@/server/projects/access";
import { addDocument, removeDocument } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import { answer, bodyOf, openRest, paramsOf, touched } from "@/server/projects/rest";

const name = z.string().min(1).max(200);
const documentShape = z.strictObject({
  kind: z.enum(["document", "portfolio"]),
  /** The document or folder, one's own or of a share (`shareId`). */
  id: name,
  shareId: name.nullable().default(null),
  purpose: z.enum(PURPOSES).default("reference"),
});

/**
 * POST /api/v1/work-packages/:ref/documents cites a document or a folder the caller can open; it
 * opens it to nobody. DELETE with `?id=` takes the link away.
 */
export const Route = createFileRoute("/api/v1/work-packages/$ref/documents")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const { purpose, ...pick } = await bodyOf(request, documentShape);
          const id = await packageId(context.sql, params.ref);
          await addDocument(context.sql, context.actor, id, { pick, purpose });
          await touched(context.sql, id);
          return json({ ok: true }, 201);
        }),
      DELETE: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const part = paramsOf(request, ["id"]).get("id");
          if (!part)
            throw new ProjectError("Falta el id del enlace.", "invalid", [
              { field: "id", message: "Falta el id del enlace." },
            ]);
          const id = await packageId(context.sql, params.ref);
          await removeDocument(context.sql, context.actor, id, part);
          await touched(context.sql, id);
          return new Response(null, { status: 204 });
        }),
    },
  },
});
