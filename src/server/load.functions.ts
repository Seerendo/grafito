import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading, type Context } from "@/server/projects/door";
import { readBehind, readLoad, type LoadScope } from "@/server/projects/load";
import { day, id } from "@/server/projects/shapes";

/** How much work falls on each person (server/projects/load.ts). */

const scope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("me") }),
  z.object({ kind: z.literal("project"), projectId: id }),
  z.object({ kind: z.literal("people"), query: z.string().trim().max(100).default("") }),
]);
const moves = z
  .array(z.object({ packageId: id, to: id }))
  .max(50)
  .default([]);
const note = async (context: Context, of: LoadScope) => {
  if (of.kind === "project") await noteReading(context, of.projectId);
};

const loadShape = z.object({
  scope,
  from: day.nullable().default(null),
  unit: z.enum(["day", "week", "month"]).default("week"),
  count: z.number().int().min(1).max(31).default(8),
  page: z.number().int().min(0).max(1000).default(0),
  moves,
});
export const loadRead = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => loadShape.parse(input))
  .handler(
    door(loadShape, async (context, data) => {
      const load = await readLoad(context.sql, context.actor, data);
      await note(context, data.scope);
      return { load };
    }),
  );

const behindShape = z.object({
  scope,
  personId: id,
  period: z.object({ from: day, to: day }).nullable().default(null),
  moves,
});
export const loadBehind = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => behindShape.parse(input))
  .handler(
    door(behindShape, async (context, data) => {
      const behind = await readBehind(context.sql, context.actor, data);
      await note(context, data.scope);
      return { behind };
    }),
  );
