import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { federationMode } from "@/domain/federation/mode";
import { operation, type OutputOf } from "@/domain/federation/operations";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Sql } from "@/lib/db";
import { explainRefusal } from "@/server/federation/asking";
import { Refused } from "@/server/federation/inbox";
import { LEVEL, requireLevel } from "@/server/projects/access";
import { door } from "@/server/projects/door";
import { projectsGrant, showProject, shownState, unshowProject } from "@/server/projects/figures";
import { id } from "@/server/projects/shapes";
import { remoteEffects } from "@/server/remote";

/**
 * Showing a project to the Hub of this node (server/projects/figures.ts): only who runs it, and
 * only on a node linked to a Hub. The Hub reads its figures when it asks; nothing is sent from here.
 */

/** A node whose Hub is there: without one, nothing of this is shown. */
async function linked(sql: Sql): Promise<boolean> {
  if (federationMode(process.env.FEDERATION_MODE) !== "node") return false;
  const rows = await sql`select 1 from federation_link where state = 'active'`;
  return rows.length > 0;
}

const projectShape = z.object({ projectId: id });

export const projectShown = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async ({ sql, actor }, { projectId }) => ({
      linked: await linked(sql),
      ...(await shownState(sql, actor, projectId)),
    })),
  );

const showShape = z.object({
  projectId: id,
  titles: z.boolean(),
  program: z.string().trim().max(80),
});
export const projectShow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => showShape.parse(input))
  .handler(
    door(showShape, async ({ sql, actor }, { projectId, ...choice }) => {
      await showProject(sql, actor, projectId, choice);
      return {};
    }),
  );

export const projectUnshow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async ({ sql, actor }, { projectId }) => {
      await unshowProject(sql, actor, projectId, true);
      return {};
    }),
  );

type Preview = { figures: OutputOf<"projects.figures"> | null; refused: string };

/** What the Hub would get now, by the very function that answers it, with what was delegated. */
export const projectShownPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async ({ sql, actor }, { projectId }) => {
      await requireLevel(sql, actor.id, projectId, LEVEL.manage);
      const grant = await projectsGrant(sql);
      return { delegated: grant.delegated, ...(await preview(sql, projectId, grant.orgIds)) };
    }),
  );

async function preview(sql: Sql, projectId: string, orgIds: string[] | null): Promise<Preview> {
  try {
    const answer = await remoteEffects.query(sql, "projects.figures", { projectId }, orgIds);
    const figures = operation("projects.figures")!.output.parse(answer);
    return { figures: figures as OutputOf<"projects.figures">, refused: "" };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const said = error.message === error.code ? "" : error.message;
    return { figures: null, refused: said || explainRefusal(error.code) };
  }
}
