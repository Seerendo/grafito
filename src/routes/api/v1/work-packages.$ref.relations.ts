import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { RELATION_KINDS, type RelationKind } from "@/domain/projects/package";
import { json } from "@/server/api";
import { ProjectError } from "@/server/projects/access";
import { addRelation, removeRelation } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import { answer, bodyOf, openRest, paramsOf, touched } from "@/server/projects/rest";
import { id } from "@/server/projects/shapes";

const kinds = RELATION_KINDS as [RelationKind, ...RelationKind[]];
const relationShape = z.strictObject({
  kind: z.enum(kinds),
  /** By id or reference. */
  other: id,
  /** The other one is who blocks, duplicates or causes this one. */
  back: z.boolean().default(false),
});

/**
 * POST /api/v1/work-packages/:ref/relations relates it to another package; DELETE with `?id=`
 * takes a relation away. One out of reach answers as one that is not there.
 */
export const Route = createFileRoute("/api/v1/work-packages/$ref/relations")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const data = await bodyOf(request, relationShape);
          const [one, other] = [
            await packageId(context.sql, params.ref),
            await packageId(context.sql, data.other),
          ];
          await addRelation(context.sql, context.actor, one, { ...data, otherId: other });
          await touched(context.sql, one);
          await touched(context.sql, other);
          return json({ ok: true }, 201);
        }),
      DELETE: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const part = paramsOf(request, ["id"]).get("id");
          if (!part)
            throw new ProjectError("Falta el id de la relación.", "invalid", [
              { field: "id", message: "Falta el id de la relación." },
            ]);
          const one = await packageId(context.sql, params.ref);
          const { otherId } = await removeRelation(context.sql, context.actor, one, part);
          await touched(context.sql, one);
          await touched(context.sql, otherId);
          return new Response(null, { status: 204 });
        }),
    },
  },
});
