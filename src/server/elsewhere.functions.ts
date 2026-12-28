import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { itemId } from "@/domain/federation/search";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading } from "./projects/door";
import { cite, readCitations, uncite } from "./projects/elsewhere";
import { tellWork } from "./projects/package-news";
import { id } from "./projects/shapes";

/** The packages of other instances that one of here cites (projects/elsewhere.ts). */

const one = z.object({ id });
export const citationsRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => one.parse(input))
  .handler(
    door(one, async (context, input) => {
      const { projectId, ...found } = await readCitations(context.sql, context.actor, input.id);
      await noteReading(context, projectId);
      return found;
    }),
  );

const added = z.object({ id, instanceId: z.uuid(), projectId: itemId, packageId: itemId });
export const citationAdd = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => added.parse(input))
  .handler(
    door(added, async ({ sql, actor }, { id: packageId, ...what }) => {
      const { projectId } = await cite(sql, actor, packageId, what);
      tellWork(projectId, packageId);
      return {};
    }),
  );

const removed = z.object({ id, instanceId: z.uuid(), packageId: itemId });
export const citationRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => removed.parse(input))
  .handler(
    door(removed, async ({ sql, actor }, { id: packageId, ...what }) => {
      const { projectId } = await uncite(sql, actor, packageId, what);
      tellWork(projectId, packageId);
      return {};
    }),
  );
