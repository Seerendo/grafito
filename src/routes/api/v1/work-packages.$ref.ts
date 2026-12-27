import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { updateWork } from "@/server/projects/doing";
import { noteReading } from "@/server/projects/door";
import { readPackage } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import {
  answer,
  bodyOf,
  openRest,
  paramsOf,
  version,
  versionOf,
  withVersion,
} from "@/server/projects/rest";
import { packagePatch } from "@/server/projects/shapes";

/** State, number, project and author are not here: an unknown field is a 400. */
const patchShape = z.strictObject({ ...packagePatch.shape, version: version.optional() });

/**
 * GET /api/v1/work-packages/:ref, by id or reference (WEB-0042): with its relations, documents and
 * the transitions the caller may make. PATCH changes some fields, on its version.
 */
export const Route = createFileRoute("/api/v1/work-packages/$ref")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          paramsOf(request, []);
          const found = await readPackage(context.sql, context.actor, params.ref);
          await noteReading(context, found.projectId);
          return withVersion({ package: found }, found.version);
        }),
      PATCH: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const { version: inBody, ...patch } = await bodyOf(request, patchShape);
          const on = versionOf(request, inBody);
          const id = await packageId(context.sql, params.ref);
          await updateWork(context, id, on, patch);
          const found = await readPackage(context.sql, context.actor, id);
          return withVersion({ package: found }, found.version);
        }),
    },
  },
});
