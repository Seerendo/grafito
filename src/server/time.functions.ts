import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading } from "@/server/projects/door";
import { day, id } from "@/server/projects/shapes";
import {
  addTime,
  changeTime,
  decideTime,
  myTime as readMine,
  removeTime,
  timeOf as readTime,
} from "@/server/projects/time";

/** Logged hours (server/projects/time.ts). */

const minutes = z.number().int().min(1).max(1440);
const kind = z.string().max(200);
const note = z.string().max(5000);
const version = z.number().int().positive();

const ofShape = z.object({ packageId: id, page: z.number().int().min(0).max(10_000).default(0) });
export const timeOf = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ofShape.parse(input))
  .handler(
    door(ofShape, async (context, { packageId, page }) => {
      const time = await readTime(context.sql, context.actor, packageId, page);
      await noteReading(context, time.projectId);
      return { time };
    }),
  );

const addShape = z.object({
  id,
  packageId: id,
  day,
  minutes,
  kind: kind.default(""),
  note: note.default(""),
});
export const timeAdd = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => addShape.parse(input))
  .handler(door(addShape, ({ sql, actor }, data) => addTime(sql, actor, data)));

const changeShape = z.object({
  id,
  version,
  patch: z.strictObject({ day, minutes, kind, note }).partial(),
});
export const timeChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeShape.parse(input))
  .handler(door(changeShape, ({ sql, actor }, data) => changeTime(sql, actor, data)));

const removeShape = z.object({ id, version });
export const timeRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => removeShape.parse(input))
  .handler(door(removeShape, ({ sql, actor }, data) => removeTime(sql, actor, data)));

const decideShape = z.object({
  projectId: id,
  approve: z.boolean(),
  items: z.array(z.object({ id, version })).min(1).max(200),
});
export const timeDecide = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => decideShape.parse(input))
  .handler(door(decideShape, ({ sql, actor }, data) => decideTime(sql, actor, data)));

const mineShape = z.object({ from: day, to: day });
/** One's own: nobody else's hours come through here. */
export const myTime = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => mineShape.parse(input))
  .handler(door(mineShape, ({ sql, actor }, range) => readMine(sql, actor, range)));
