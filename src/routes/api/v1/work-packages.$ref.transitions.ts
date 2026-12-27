import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { stepWork } from "@/server/projects/doing";
import { readPackage } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import { answer, bodyOf, openRest, version, versionOf, withVersion } from "@/server/projects/rest";
import { id, packagePatch, text } from "@/server/projects/shapes";

const stepShape = z.strictObject({
  transition: id,
  version: version.optional(),
  comment: text.default(""),
  patch: packagePatch.default({}),
});

/**
 * POST /api/v1/work-packages/:ref/transitions: one of the `steps` of the package, on its version.
 * If it waits for an approval, `waiting` says so and the state does not change yet.
 */
export const Route = createFileRoute("/api/v1/work-packages/$ref/transitions")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const data = await bodyOf(request, stepShape);
          const on = versionOf(request, data.version);
          const id = await packageId(context.sql, params.ref);
          const done = await stepWork(context, id, { ...data, version: on });
          const found = await readPackage(context.sql, context.actor, id);
          return withVersion({ package: found, waiting: done.waiting }, found.version);
        }),
    },
  },
});
