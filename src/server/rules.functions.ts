import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ruleSchema } from "@/domain/projects/rules";
import { authMiddleware } from "@/lib/auth/middleware";
import { door } from "@/server/projects/door";
import { tellWork } from "@/server/projects/package-news";
import {
  readRules,
  readRuns,
  removeRule,
  saveRule,
  statesIn,
  switchRule,
  tryRule,
} from "@/server/projects/rules";
import { id } from "@/server/projects/shapes";
import { offeredHooks } from "@/server/projects/work-hooks";

/** The rules of a project (server/projects/rules.ts), for who manages it. */

const listShape = z.object({ projectId: id });
export const rulesList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async ({ sql, actor }, { projectId }) => ({
      rules: await readRules(sql, actor, projectId),
      states: await statesIn(sql, projectId),
      hooks: await offeredHooks(sql),
    })),
  );

const saveShape = z.object({
  projectId: id,
  id: id.optional(),
  number: z.number().int().positive().optional(),
  name: z.string().max(200),
  rule: ruleSchema,
});
export const ruleSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async ({ sql, actor }, data) => {
      const saved = await saveRule(sql, actor, data);
      tellWork(data.projectId, null);
      return { id: saved };
    }),
  );

const switchShape = z.object({ id, on: z.boolean() });
export const ruleSwitch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => switchShape.parse(input))
  .handler(
    door(switchShape, async ({ sql, actor }, data) => {
      const { projectId } = await switchRule(sql, actor, data.id, data.on);
      tellWork(projectId, null);
      return {};
    }),
  );

const oneShape = z.object({ id });
export const ruleRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      const { projectId } = await removeRule(sql, actor, data.id);
      tellWork(projectId, null);
      return {};
    }),
  );

export const ruleRuns = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => ({ runs: await readRuns(sql, actor, data.id) })),
  );

const tryShape = z.object({ projectId: id, name: z.string().max(200), rule: ruleSchema });
/** It writes nothing: what it does is undone. */
export const ruleTry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => tryShape.parse(input))
  .handler(door(tryShape, async ({ sql, actor }, data) => tryRule(sql, actor, data)));
