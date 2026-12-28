import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { readDifference, takeDifference } from "@/server/imports/reconcile";
import { takeOpenProject } from "@/server/imports/openproject";
import {
  checkImport,
  dropImport,
  listImports,
  meaningsOf,
  pauseImport,
  readImport,
  reportImport,
  saveSettings,
  startImport,
  undoImport,
} from "@/server/imports/store";
import { audit, door } from "@/server/projects/door";
import { tellWork } from "@/server/projects/package-news";
import { id } from "@/server/projects/shapes";

/** What comes from other tools, for who manages the project (server/imports). */

const ofShape = z.object({ projectId: id });
export const importsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ofShape.parse(input))
  .handler(door(ofShape, ({ sql, actor }, data) => listImports(sql, actor, data.projectId)));

const oneShape = z.object({ id });
/** One to be prepared: what its words are, what ours are, and how it would come. */
export const importRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    door(oneShape, async ({ sql, actor }, data) => {
      const row = await readImport(sql, actor, data.id);
      const ours = await meaningsOf(sql, row.project_id);
      return {
        label: row.label,
        source: row.source,
        state: row.state,
        settings: row.settings,
        headers: row.facts.headers ?? [],
        fields: row.facts.fields ?? [],
        missed: row.facts.missed ?? [],
        ours: {
          ...ours,
          fields: ours.fields.map(({ id: field, name, type }) => ({ id: field, name, type })),
        },
        checked: row.state === "draft" ? await checkImport(sql, actor, data.id) : null,
      };
    }),
  );

const words = z.record(z.string().max(500), z.string().max(100));
const settingsShape = z.object({
  id,
  settings: z.object({
    columns: z.array(z.string().max(100)).max(200),
    order: z.enum(["dmy", "mdy"]),
    typeId: z.string().max(100),
    words: z.object({
      type: words,
      status: words,
      priority: words,
      severity: words,
      person: words,
    }),
    fields: words,
    versions: z.boolean(),
    comments: z.boolean(),
    files: z.boolean(),
    times: z.boolean(),
  }),
});
export const importSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => settingsShape.parse(input))
  .handler(
    door(settingsShape, async ({ sql, actor }, data) => {
      await saveSettings(sql, actor, data.id, data.settings);
      return {};
    }),
  );

const serverShape = z.object({
  projectId: id,
  url: z.string().max(500),
  key: z.string().max(500),
  project: z.string().max(500),
  allowPrivate: z.boolean(),
});
export const importOpenProject = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => serverShape.parse(input))
  .handler(
    door(serverShape, async (context, data) => {
      const made = await takeOpenProject(context.sql, context.actor, data);
      await audit(context, data.projectId, "Lee un proyecto de OpenProject para traerlo");
      return made;
    }),
  );

const moveShape = z.object({ id, move: z.enum(["start", "pause", "drop", "undo"]) });
const MOVES = { start: startImport, pause: pauseImport, drop: dropImport, undo: undoImport };
const SAID = {
  start: "Empieza a traer «{0}» a un proyecto",
  pause: "Para la importación de «{0}»",
  drop: "Quita la importación de «{0}» sin traer nada",
  undo: "Deshace la importación de «{0}»",
};
export const importMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(
    door(moveShape, async (context, data) => {
      const { label, project_id: projectId } = await readImport(
        context.sql,
        context.actor,
        data.id,
      );
      await MOVES[data.move](context.sql, context.actor, data.id);
      await audit(context, projectId, SAID[data.move].replace("{0}", label));
      return {};
    }),
  );

const reportShape = z.object({
  id,
  state: z.enum(["noted", "failed", "differs", "kept"]),
  after: z.number().int().min(-1).max(1_000_000),
});
export const importReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reportShape.parse(input))
  .handler(door(reportShape, ({ sql, actor }, data) => reportImport(sql, actor, data.id, data)));

const rowShape = z.object({ id, n: z.number().int().min(0).max(1_000_000) });
export const importDifference = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => rowShape.parse(input))
  .handler(door(rowShape, ({ sql, actor }, data) => readDifference(sql, actor, data.id, data.n)));

const takeShape = rowShape.extend({
  version: z.number().int().min(1),
  fields: z.array(z.string().max(120)).max(200),
});
export const importTake = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => takeShape.parse(input))
  .handler(
    door(takeShape, async ({ sql, actor }, data) => {
      const { projectId, packageId } = await takeDifference(sql, actor, data);
      tellWork(projectId, packageId);
      return {};
    }),
  );
