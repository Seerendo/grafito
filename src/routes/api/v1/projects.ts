import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { json } from "@/server/api";
import { audit } from "@/server/projects/door";
import { createProject, listProjects, readProject } from "@/server/projects/projects";
import { answer, bodyOf, openRest, paramsOf, withVersion } from "@/server/projects/rest";

const id = z.string().min(1).max(80);
const newShape = z.strictObject({
  name: z.string().max(160),
  code: z.string().trim().toUpperCase().max(10),
  kind: z.enum(["portfolio", "program", "project"]).default("project"),
  orgId: id,
  parentId: id.nullable().default(null),
  templateId: id.nullable().default(null),
  template: z.boolean().default(false),
});

const yes = (value: string | null) => value === "1" || value === "true";

/**
 * GET /api/v1/projects: those the caller reaches (`all=false`, only those they are in; also
 * `archived`, `templates`, `q`). POST makes one, which the caller then manages.
 */
export const Route = createFileRoute("/api/v1/projects")({
  server: {
    handlers: {
      GET: ({ request }) =>
        answer(async () => {
          const { sql, actor } = await openRest(request);
          const params = paramsOf(request, ["q", "archived", "templates", "all"]);
          const found = await listProjects(sql, actor, {
            all: params.get("all") === null ? undefined : yes(params.get("all")),
            archived: yes(params.get("archived")),
            templates: yes(params.get("templates")),
            query: (params.get("q") ?? "").slice(0, 120),
          });
          return json(found);
        }),
      POST: ({ request }) =>
        answer(async () => {
          const context = await openRest(request);
          const data = await bodyOf(request, newShape);
          const made = await createProject(context.sql, context.actor, data);
          await audit(context, made, `Crea ${data.code}`);
          const project = await readProject(context.sql, context.actor, made);
          return withVersion({ project }, project.version, 201);
        }),
    },
  },
});
