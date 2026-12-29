import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { ProjectError } from "@/server/projects/access";
import { door, noteReading } from "@/server/projects/door";
import { assignableIn } from "@/server/projects/members";
import { tellWork } from "@/server/projects/package-news";
import { day, id, text } from "@/server/projects/shapes";
import {
  draftVersionNotes,
  readRoadmap,
  readVersion,
  removeVersion,
  VERSION_STATES,
  writeVersion,
} from "@/server/projects/versions";

/** Versions and the roadmap of a project (server/projects/versions.ts). */

const roadmapShape = z.object({ projectId: id, today: day });
/** All of them, with what each holds; to who runs it, also who may answer for one. */
export const versionRoadmap = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => roadmapShape.parse(input))
  .handler(
    door(roadmapShape, async (context, data) => {
      const { sql, actor } = context;
      const roadmap = await readRoadmap(sql, actor, data.projectId, data.today);
      const people = roadmap.may ? await assignableIn(sql, actor, data.projectId) : [];
      await noteReading(context, data.projectId);
      return { ...roadmap, people };
    }),
  );

const oneShape = z.object({ projectId: id, id, today: day });
export const versionRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async (context, data) => {
      const read = await readVersion(
        context.sql,
        context.actor,
        data.projectId,
        data.id,
        data.today,
      );
      await noteReading(context, data.projectId);
      return { read };
    }),
  );

const heading = z.string().trim().min(1).max(80);
const draftShape = z.object({
  projectId: id,
  id,
  /** In the language of who writes them. */
  headings: z.object({ features: heading, fixes: heading, others: heading }),
});
/** Proposed to the editor; nothing is saved. */
export const versionNotesDraft = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftShape.parse(input))
  .handler(
    door(draftShape, async ({ sql, actor }, data) =>
      draftVersionNotes(sql, actor, data.projectId, data.id, data.headings),
    ),
  );

const saveShape = z.object({
  projectId: id,
  id: id.optional(),
  name: z.string().max(200),
  state: z.enum(VERSION_STATES),
  description: text,
  startDate: day.nullable(),
  dueDate: day.nullable(),
  ownerId: id.nullable(),
  notes: text,
  version: z.number().int().positive().optional(),
});
export const versionWrite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async ({ sql, actor }, data) => {
      // Here an edit always says which one it read: nobody overwrites another without knowing.
      if (data.id && data.version === undefined)
        throw new ProjectError("Falta la versión que leíste.", "invalid");
      const saved = await writeVersion(sql, actor, data);
      tellWork(data.projectId, null);
      return saved;
    }),
  );

const goneShape = z.object({ projectId: id, id });
export const versionDelete = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => goneShape.parse(input))
  .handler(
    door(goneShape, async ({ sql, actor }, data) => {
      await removeVersion(sql, actor, data.projectId, data.id);
      tellWork(data.projectId, null);
      return {};
    }),
  );
