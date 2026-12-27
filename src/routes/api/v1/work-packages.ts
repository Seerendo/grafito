import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { json } from "@/server/api";
import { makeWork } from "@/server/projects/doing";
import { noteReading } from "@/server/projects/door";
import { readPackage } from "@/server/projects/package-parts";
import { projectId } from "@/server/projects/projects";
import { findWork } from "@/server/projects/query";
import {
  answer,
  bodyOf,
  LIST_PARAMS,
  listAsk,
  openRest,
  paramsOf,
  withVersion,
} from "@/server/projects/rest";
import { day, id, packageFields } from "@/server/projects/shapes";

const { title, ...others } = packageFields;
const newShape = z.strictObject({
  id: z.uuid().optional(),
  projectId: id,
  typeId: id,
  title,
  today: day.optional(),
  ...z.strictObject(others).partial().shape,
});

/**
 * GET /api/v1/work-packages: the work the caller reaches, by the filters of `LIST_PARAMS`, a page
 * at a time (`after`). POST makes one; with the same `id` again it answers the same package.
 */
export const Route = createFileRoute("/api/v1/work-packages")({
  server: {
    handlers: {
      GET: ({ request }) =>
        answer(async () => {
          const context = await openRest(request);
          const params = paramsOf(request, LIST_PARAMS);
          const asked = await listAsk(context.sql, (name) => params.getAll(name));
          const reader = { ...context, today: asked.today };
          const page = await findWork(reader, asked.query, asked);
          for (const project of new Set(asked.query.projects)) await noteReading(context, project);
          return json({ packages: page.packages, next: page.next });
        }),
      POST: ({ request }) =>
        answer(async () => {
          const context = await openRest(request);
          const data = await bodyOf(request, newShape);
          const project = await projectId(context.sql, data.projectId);
          const made = await makeWork(context, { ...data, projectId: project });
          const found = await readPackage(context.sql, context.actor, made.id);
          return withVersion({ package: found }, found.version, made.again ? 200 : 201);
        }),
    },
  },
});
