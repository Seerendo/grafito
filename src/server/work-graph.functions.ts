import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { AROUND } from "@/domain/projects/around";
import { authMiddleware } from "@/lib/auth/middleware";
import { aroundWork, projectsIn } from "./projects/around";
import { door, noteReading } from "./projects/door";

const shape = z.object({
  kind: z.enum(AROUND),
  id: z.string().min(1).max(80),
  closed: z.boolean().default(false),
});
/** What is around a person, a package, a project or a team, as far as who asks may see. */
export const workAround = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => shape.parse(input))
  .handler(
    door(shape, async (context, { kind, id, closed }) => {
      const found = await aroundWork(context.sql, context.actor, { kind, id }, { closed });
      if (context.actor.passes)
        for (const project of projectsIn(found)) await noteReading(context, project);
      return { found };
    }),
  );
