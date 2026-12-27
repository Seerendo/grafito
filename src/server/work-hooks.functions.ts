import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { configured, door } from "@/server/projects/door";
import { id } from "@/server/projects/shapes";
import {
  pingHook,
  readDeliveries,
  readHooks,
  saveHook,
  sendAgain,
  setHook,
} from "@/server/projects/work-hooks";

/** The webhooks of the projects (server/projects/work-hooks.ts), for who configures them. */

const nothing = z.object({});
export const hooksList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(door(nothing, async ({ sql, actor }) => ({ hooks: await readHooks(sql, actor) })));

const saveShape = z.object({
  id: id.optional(),
  version: z.number().int().positive().optional(),
  name: z.string().max(200),
  url: z.string().max(2000),
  allowPrivate: z.boolean(),
  caPem: z.string().max(20_000).nullable(),
});
export const hookSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async (context, data) => {
      const saved = await saveHook(context.sql, context.actor, data);
      await configured(context, `Guarda el webhook «${data.name}» de los proyectos`);
      return saved;
    }),
  );

const SAID = {
  on: "Enciende",
  off: "Apaga",
  remove: "Elimina",
  secret: "Cambia el secreto de",
} as const;
const setShape = z.object({ id, what: z.enum(["on", "off", "remove", "secret"]) });
export const hookSet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => setShape.parse(input))
  .handler(
    door(setShape, async (context, data) => {
      const { name, secret } = await setHook(context.sql, context.actor, data.id, data.what);
      await configured(context, `${SAID[data.what]} el webhook «${name}» de los proyectos`);
      return { secret };
    }),
  );

const oneShape = z.object({ id });
export const hookPing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => ({
      delivery: await pingHook(sql, actor, data.id),
    })),
  );

export const hookDeliveries = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => ({
      deliveries: await readDeliveries(sql, actor, data.id),
    })),
  );

export const hookAgain = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      await sendAgain(sql, actor, data.id);
      return {};
    }),
  );
