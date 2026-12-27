import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading } from "@/server/projects/door";
import {
  progressOfPackage,
  progressOfProject,
  setManualProgress,
} from "@/server/projects/progress";
import { id } from "@/server/projects/shapes";

/** How far a project and a package are (server/projects/progress.ts). */

const projectShape = z.object({ id });
export const projectProgress = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async (context, data) => {
      const progress = await progressOfProject(context.sql, context.actor, data.id);
      await noteReading(context, data.id);
      return { progress };
    }),
  );

const setShape = z.object({ id, percent: z.number().int().min(0).max(100).nullable() });
/** The manual figure, by who runs the project. */
export const projectProgressSet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => setShape.parse(input))
  .handler(
    door(setShape, async ({ sql, actor }, data) => {
      await setManualProgress(sql, actor, data.id, data.percent);
      return {};
    }),
  );

const packageShape = z.object({ packageId: id });
/** What `PackageProgress` needs; it is written with packageUpdate. */
export const packageProgress = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => packageShape.parse(input))
  .handler(
    door(packageShape, async (context, data) => {
      const progress = await progressOfPackage(context.sql, context.actor, data.packageId);
      await noteReading(context, progress.projectId);
      return { progress };
    }),
  );
