import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  baselineDates,
  compareBaseline,
  listBaselines,
  makeBaseline,
  removeBaseline,
} from "@/server/projects/baselines";
import { audit, door, noteReading } from "@/server/projects/door";
import { id } from "@/server/projects/shapes";

/** The baselines of a project (server/projects/baselines.ts). */

const listShape = z.object({ projectId: id });
export const baselineList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async (context, { projectId }) => {
      const baselines = await listBaselines(context.sql, context.actor, projectId);
      await noteReading(context, projectId);
      return { baselines };
    }),
  );

const makeShape = z.object({
  projectId: id,
  name: z.string().max(200),
  reason: z.string().max(2000),
});
export const baselineMake = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => makeShape.parse(input))
  .handler(
    door(makeShape, async (context, { projectId, ...input }) => {
      const made = await makeBaseline(context.sql, context.actor, projectId, input);
      return { id: made.id };
    }),
  );

const compareShape = z.object({ projectId: id, id });
export const baselineCompare = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => compareShape.parse(input))
  .handler(
    door(compareShape, async (context, { projectId, id: baselineId }) => {
      const comparison = await compareBaseline(context.sql, context.actor, projectId, baselineId);
      await noteReading(context, projectId);
      return { comparison };
    }),
  );

/** Where each package was then, to draw it under where it is. */
export const baselineDrawn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => compareShape.parse(input))
  .handler(
    door(compareShape, async (context, { projectId, id: baselineId }) => {
      const dates = await baselineDates(context.sql, context.actor, projectId, baselineId);
      await noteReading(context, projectId);
      return { dates: [...dates].map(([id, span]) => ({ id, ...span })) };
    }),
  );

const removeShape = z.object({ projectId: id, id, reason: z.string().max(2000) });
export const baselineRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => removeShape.parse(input))
  .handler(
    door(removeShape, async (context, { projectId, ...input }) => {
      const gone = await removeBaseline(context.sql, context.actor, projectId, input);
      await audit(context, projectId, `Elimina la línea base «${gone.name}»: ${gone.reason}`);
      return {};
    }),
  );
