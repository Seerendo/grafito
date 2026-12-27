import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading } from "@/server/projects/door";
import { tellWork } from "@/server/projects/package-news";
import { day, id, text } from "@/server/projects/shapes";
import {
  endSprint,
  readSprint,
  readSprints,
  removeSprint,
  saveSprint,
  startSprint,
  writeRetro,
} from "@/server/projects/sprints";

/** The sprints of a project (server/projects/sprints.ts). */

const version = z.number().int().positive();

const ofShape = z.object({ projectId: id });
export const sprintsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ofShape.parse(input))
  .handler(
    door(ofShape, async (context, { projectId }) => {
      const found = await readSprints(context.sql, context.actor, projectId);
      await noteReading(context, projectId);
      return found;
    }),
  );

const oneShape = z.object({ id });
export const sprintRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async (context, data) => {
      const found = await readSprint(context.sql, context.actor, data.id);
      await noteReading(context, found.projectId);
      return found;
    }),
  );

const saveShape = z.object({
  projectId: id,
  id: id.optional(),
  version: version.optional(),
  name: z.string().max(200),
  goal: z.string().max(5000),
  startDate: day.nullable(),
  endDate: day.nullable(),
  capacityPoints: z.number().int().min(0).max(100_000).nullable(),
});
export const sprintSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async ({ sql, actor }, data) => {
      const saved = await saveSprint(sql, actor, data);
      tellWork(data.projectId, null);
      return { id: saved };
    }),
  );

const startShape = z.object({ id, version });
export const sprintStart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => startShape.parse(input))
  .handler(
    door(startShape, async ({ sql, actor }, data) => {
      tellWork(await startSprint(sql, actor, data.id, data.version), null);
      return {};
    }),
  );

/** `to`: the sprint what is left open goes to; null, to the backlog. */
const endShape = z.object({ id, version, to: id.nullable() });
export const sprintEnd = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => endShape.parse(input))
  .handler(
    door(endShape, async ({ sql, actor }, data) => {
      const { projectId, moved } = await endSprint(sql, actor, data);
      tellWork(projectId, null);
      return { moved };
    }),
  );

export const sprintRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      const { projectId, moved } = await removeSprint(sql, actor, data.id);
      tellWork(projectId, null);
      return { moved };
    }),
  );

const retroShape = z.object({ id, version, text });
export const sprintRetro = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => retroShape.parse(input))
  .handler(
    door(retroShape, async ({ sql, actor }, data) => {
      tellWork(await writeRetro(sql, actor, data), null);
      return {};
    }),
  );
