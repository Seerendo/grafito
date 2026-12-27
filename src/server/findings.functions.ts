import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LEAST } from "@/domain/projects/findings";
import { authMiddleware } from "@/lib/auth/middleware";
import { door } from "@/server/projects/door";
import {
  changeSource,
  findingsOf,
  makeFinding,
  readFindings,
  saveSource,
} from "@/server/projects/findings";
import { tellWork } from "@/server/projects/package-news";
import { id } from "@/server/projects/shapes";

/** What the security and monitoring tools find (server/projects/findings.ts). */

const listShape = z.object({ projectId: id });
export const findingsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async ({ sql, actor }, { projectId }) => readFindings(sql, actor, projectId)),
  );

const saveShape = z.object({
  projectId: id,
  id: id.optional(),
  name: z.string().max(200),
  repoId: id.nullable(),
  typeId: id,
  least: z.enum(LEAST),
});
export const sourceSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(door(saveShape, async ({ sql, actor }, data) => saveSource(sql, actor, data)));

const changeShape = z.object({ id, what: z.enum(["on", "off", "remove", "token"]) });
export const sourceChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeShape.parse(input))
  .handler(
    door(changeShape, async ({ sql, actor }, data) => changeSource(sql, actor, data.id, data.what)),
  );

const oneShape = z.object({ id });
export const findingMake = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      const { id, ref, projectId } = await makeFinding(sql, actor, data.id);
      tellWork(projectId, id);
      return { ref };
    }),
  );

const ofShape = z.object({ packageId: id });
export const packageFindings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ofShape.parse(input))
  .handler(
    door(ofShape, async ({ sql, actor }, { packageId }) => ({
      findings: await findingsOf(sql, actor, packageId),
    })),
  );
