import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { PROVIDERS } from "@/domain/projects/code";
import { authMiddleware } from "@/lib/auth/middleware";
import { changeRepo, linkRepo, readCode, readRepos } from "@/server/projects/code-hook";
import { door } from "@/server/projects/door";
import { id } from "@/server/projects/shapes";

/** Repositories of a project and the code of a package (server/projects/code-hook.ts). */

const listShape = z.object({ projectId: id });
export const reposList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async ({ sql, actor }, { projectId }) => ({
      repos: await readRepos(sql, actor, projectId),
    })),
  );

const linkShape = z.object({
  projectId: id,
  provider: z.enum(PROVIDERS),
  url: z.string().max(500),
});
export const repoLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => linkShape.parse(input))
  .handler(door(linkShape, async ({ sql, actor }, data) => linkRepo(sql, actor, data)));

const changeShape = z.object({
  id,
  change: z.discriminatedUnion("what", [
    z.object({ what: z.enum(["on", "off", "remove", "secret"]) }),
    z.object({ what: z.literal("releases"), on: z.boolean() }),
    z.object({ what: z.literal("signing"), token: z.string().max(300) }),
  ]),
});
export const repoChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeShape.parse(input))
  .handler(
    door(changeShape, async ({ sql, actor }, data) => ({
      secret: (await changeRepo(sql, actor, data.id, data.change)).secret,
    })),
  );

const codeShape = z.object({ packageId: id });
export const packageCode = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => codeShape.parse(input))
  .handler(
    door(codeShape, async ({ sql, actor }, { packageId }) => ({
      code: await readCode(sql, actor, packageId),
    })),
  );
