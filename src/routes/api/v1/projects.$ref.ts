import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { LEVELS } from "@/domain/classification";
import { audit, notePassing } from "@/server/projects/door";
import { projectId, readProject, updateProject } from "@/server/projects/projects";
import {
  answer,
  bodyOf,
  openRest,
  paramsOf,
  version,
  versionOf,
  withVersion,
} from "@/server/projects/rest";

const id = z.string().min(1).max(80);
const day = z.iso.date();
const long = z.string().max(50_000);
const patchShape = z
  .strictObject({
    name: z.string().max(160),
    code: z.string().trim().toUpperCase().max(10),
    kind: z.enum(["portfolio", "program", "project"]),
    orgId: id,
    parentId: id.nullable(),
    description: long,
    goals: long,
    scope: long,
    stateId: id,
    priorityId: id.nullable(),
    leadId: id.nullable(),
    visibility: z.enum(["members", "org"]),
    classification: z.enum(LEVELS),
    startDate: day.nullable(),
    endDate: day.nullable(),
    labels: z.array(z.string().max(80)).max(50),
    version,
  })
  .partial();

/** Those that change who sees it, or how it is treated: the administration hears of them. */
const WATCHED = new Set(["code", "orgId", "visibility", "classification"]);

/** GET /api/v1/projects/:ref, by id or code; PATCH changes it, on its version. */
export const Route = createFileRoute("/api/v1/projects/$ref")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          paramsOf(request, []);
          const project = await readProject(context.sql, context.actor, params.ref);
          if (project.passing) notePassing(context, project.id);
          const { passing: _, ...shown } = project;
          return withVersion({ project: shown }, project.version);
        }),
      PATCH: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const { version: inBody, ...patch } = await bodyOf(request, patchShape);
          const on = versionOf(request, inBody);
          const id = await projectId(context.sql, params.ref);
          const done = await updateProject(context.sql, context.actor, id, on, patch);
          const watched = done.changes.filter((change) => WATCHED.has(change.field));
          if (watched.length)
            await audit(context, id, `Cambia ${watched.map((one) => one.field).join(", ")}`);
          const { passing: _, ...project } = await readProject(context.sql, context.actor, id);
          return withVersion({ project }, project.version);
        }),
    },
  },
});
