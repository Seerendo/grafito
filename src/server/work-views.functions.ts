import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LEVELS } from "@/domain/classification";
import { querySchema, viewSchema } from "@/domain/projects/query";
import { reportSchema } from "@/domain/projects/report-shape";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import { readPolicy } from "@/server/classification";
import { ProjectError, type Actor } from "@/server/projects/access";
import {
  changeMany,
  placePackage,
  possible,
  requireRoom,
  stepWork,
  updateWork,
} from "@/server/projects/doing";
import { door, noteReading, type Context } from "@/server/projects/door";
import { tellWork } from "@/server/projects/package-news";
import {
  boardOf,
  countGroups,
  countWork,
  findWork,
  mayLeave,
  mayProject,
  optionsFor,
  reportOf,
  type Reader,
} from "@/server/projects/query";
import { day, id, packagePatch, text } from "@/server/projects/shapes";
import { readViews, removeView, saveView } from "@/server/projects/views";

/** Server functions of the views of the work: lists, tables, boards, counts and saved views. */

const field = z.string().min(1).max(90);
const fields = z.array(field).max(40).default([]);
const asked = { query: querySchema, today: day };

const readerOf = ({ sql, actor }: Context, today: string): Reader & { actor: Actor } => ({
  sql,
  actor,
  today,
});
/** An administrator who looks into a project that nobody gave them leaves it written. */
async function noteAll(context: Context, projects: readonly string[]): Promise<void> {
  for (const project of projects) await noteReading(context, project);
}

/** To see how it will be on paper: the same is left out, and nothing has gone out yet to write down. */
const draft = z.boolean().default(false);

const findShape = z.object({
  ...asked,
  after: z.string().max(8000).nullish(),
  limit: z.number().int().min(1).max(200).optional(),
  group: field.nullish(),
  fields,
});
export const workFind = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => findShape.parse(input))
  .handler(
    door(findShape, async (context, data) => {
      const page = await findWork(readerOf(context, data.today), data.query, data);
      await noteAll(context, data.query.projects);
      return page;
    }),
  );

const boardShape = z.object({
  ...asked,
  group: field,
  each: z.number().int().min(1).max(200).optional(),
  fields,
});
export const workBoard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => boardShape.parse(input))
  .handler(
    door(boardShape, async (context, data) => {
      const board = await boardOf(readerOf(context, data.today), data.query, data);
      await noteAll(context, data.query.projects);
      return board;
    }),
  );

const countsShape = z.object({ queries: z.array(querySchema).min(1).max(20), today: day });
export const workCounts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => countsShape.parse(input))
  .handler(
    door(countsShape, async (context, data) => {
      const reader = readerOf(context, data.today);
      const counts = await Promise.all(data.queries.map((query) => countWork(reader, query)));
      await noteAll(context, [...new Set(data.queries.flatMap((query) => query.projects))]);
      return { counts };
    }),
  );

const groupsShape = z.object({ ...asked, group: field });
export const workGroups = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => groupsShape.parse(input))
  .handler(
    door(groupsShape, async (context, data) => {
      const groups = await countGroups(readerOf(context, data.today), data.query, data.group);
      await noteAll(context, data.query.projects);
      return { groups };
    }),
  );

const optionsShape = z.object({ projectId: id.nullable() });
export const workOptions = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => optionsShape.parse(input))
  .handler(
    door(optionsShape, ({ sql, actor }, { projectId }) => optionsFor(sql, actor, projectId)),
  );

const exportShape = findShape.extend({ draft });
/** A page of what goes out in a file, without what its classification does not let out. */
export const workExport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => exportShape.parse(input))
  .handler(
    door(exportShape, async (context, data) => {
      const reader = readerOf(context, data.today);
      const policy = await readPolicy(context.sql);
      const levels = LEVELS.filter((level) => policy[level].download);
      const page = await findWork({ ...reader, levels }, data.query, { ...data, limit: 200 });
      if (data.after) return { ...page, total: 0, left: 0 };
      const [all, total] = await Promise.all([
        countWork(reader, data.query),
        countWork({ ...reader, levels }, data.query),
      ]);
      await noteAll(context, data.query.projects);
      if (!data.draft)
        logActivity(context.sql, {
          actorId: context.actor.id,
          actorName: context.actor.loginName,
          area: "Proyectos",
          message: `Exporta ${total} paquetes`,
        });
      return { ...page, total, left: all - total };
    }),
  );

const reportShape = z.object({
  ...asked,
  report: reportSchema,
  /** It goes to a file or to paper: without what its classification does not let out. */
  file: z.boolean().default(false),
  draft,
});
export const workReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reportShape.parse(input))
  .handler(
    door(reportShape, async (context, { query, today, report, file, draft }) => {
      const reader = readerOf(context, today);
      if (!file) {
        const answer = await reportOf(reader, query, report);
        await noteAll(context, query.projects);
        return { ...answer, left: 0 };
      }
      const policy = await readPolicy(context.sql);
      const levels = LEVELS.filter((level) => policy[level].download);
      const [answer, all, total] = await Promise.all([
        reportOf({ ...reader, levels }, query, report),
        countWork(reader, query),
        countWork({ ...reader, levels }, query),
      ]);
      await noteAll(context, query.projects);
      if (!draft)
        logActivity(context.sql, {
          actorId: context.actor.id,
          actorName: context.actor.loginName,
          area: "Proyectos",
          message: `Exporta un informe de ${total} paquetes`,
        });
      return { ...answer, left: all - total };
    }),
  );

const leaveShape = z.object({
  ids: z.array(id).max(10_000),
  /** What is said of the project itself, that has its own. */
  projectId: id.optional(),
  draft,
});
/** Of what is drawn in time and goes to paper or to a file, what its classification lets out. */
export const workLeave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => leaveShape.parse(input))
  .handler(
    door(leaveShape, async ({ sql, actor }, data) => {
      const policy = await readPolicy(sql);
      const levels = LEVELS.filter((level) => policy[level].download);
      const ids = await mayLeave({ sql, actor, today: "", levels }, data.ids);
      const project = data.projectId ? await mayProject(sql, actor, data.projectId, levels) : true;
      if (!data.draft)
        logActivity(sql, {
          actorId: actor.id,
          actorName: actor.loginName,
          area: "Proyectos",
          message: `Exporta ${ids.length} paquetes`,
        });
      return { ids, project };
    }),
  );

// ── Saved views ──────────────────────────────────────────────────────────────

export const workViews = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => optionsShape.parse(input))
  .handler(
    door(optionsShape, async ({ sql, actor }, { projectId }) => ({
      views: await readViews(sql, actor, projectId),
    })),
  );

const saveShape = z.object({
  id: id.optional(),
  version: z.number().int().positive().optional(),
  projectId: id.nullable(),
  mine: z.boolean(),
  view: viewSchema,
});
export const workViewSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(door(saveShape, ({ sql, actor }, data) => saveView(sql, actor, data)));

const oneShape = z.object({ id });
export const workViewRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      await removeView(sql, actor, data.id);
      return {};
    }),
  );

// ── Changing from a view ─────────────────────────────────────────────────────

const manyShape = z.object({
  items: z
    .array(z.object({ id, version: z.number().int().positive() }))
    .min(1)
    .max(200),
  patch: packagePatch.optional(),
  status: id.optional(),
});
export const workMany = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => manyShape.parse(input))
  .handler(
    door(manyShape, (context, { items, patch, status }) => {
      if (status) return changeMany(context, items, { status });
      if (patch) return changeMany(context, items, { patch });
      throw new ProjectError("No hay nada que cambiar.");
    }),
  );

/** Where a package may be taken from its state: a board asks when one is picked up. */
export const workSteps = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => ({
      steps: (await possible(sql, actor, data.id)).steps,
    })),
  );

const dropShape = z.object({
  id,
  version: z.number().int().positive(),
  projectId: id,
  today: day,
  /** The saved board it is on, for its limits, and the column it goes to if it is another. */
  viewId: id.optional(),
  key: z.string().max(80).optional(),
  transition: id.optional(),
  comment: text.default(""),
  patch: packagePatch.optional(),
  after: id.nullable().default(null),
  before: id.nullable().default(null),
});
export const workDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => dropShape.parse(input))
  .handler(
    door(dropShape, async (context, data) => {
      const { sql, actor } = context;
      let { version } = data;
      let waiting = false;
      if (data.key !== undefined && data.viewId)
        await requireRoom(readerOf(context, data.today), {
          viewId: data.viewId,
          projectId: data.projectId,
          key: data.key,
        });
      if (data.transition)
        ({ version, waiting } = await stepWork(context, data.id, {
          transition: data.transition,
          version,
          comment: data.comment,
          patch: data.patch ?? {},
        }));
      else if (data.patch) ({ version } = await updateWork(context, data.id, version, data.patch));
      if (!waiting && (data.after || data.before)) {
        await placePackage(sql, actor, data.id, data);
        tellWork(data.projectId, data.id, version);
      }
      return { version, waiting };
    }),
  );
