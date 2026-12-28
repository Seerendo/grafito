import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { FIELD_TYPES, shownWhenSchema } from "@/domain/projects/fields";
import { authMiddleware } from "@/lib/auth/middleware";
import { COLORS } from "@/server/projects/catalog";
import { audit, configured, door } from "@/server/projects/door";
import {
  dropDraft,
  flowUses,
  moveFlow,
  publishFlow,
  readSetup,
  reviewFlow,
  saveDraft,
  saveType,
  setTypeUse,
} from "@/server/projects/flows";
import { fieldUses, readFields, readFormRows, saveField, saveForm } from "@/server/projects/forms";
import { tellWork } from "@/server/projects/package-news";
import {
  readVersions,
  removeVersion,
  saveVersion,
  VERSION_STATES,
} from "@/server/projects/versions";
import { LEVEL, requireLevel } from "@/server/projects/access";

/**
 * How the packages are set up: their types, fields, forms and workflows, for all the projects by
 * who configures them, and what each project changes, by who manages it.
 */

const id = z.string().min(1).max(80);
const name = z.string().max(200);

const setupShape = z.object({ projectId: id.nullable().default(null) });
/** All of it, for the screens that change it; of a project, also what it uses and changes. */
export const workSetup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => setupShape.parse(input ?? {}))
  .handler(
    door(setupShape, async ({ sql, actor }, { projectId }) => {
      if (projectId) await requireLevel(sql, actor.id, projectId, LEVEL.read);
      const [setup, fields, rows, used, uses] = await Promise.all([
        readSetup(sql),
        readFields(sql),
        readFormRows(sql, projectId),
        projectId
          ? sql<{ typeId: string; flowId: string; number: number }>`
              select type_id as "typeId", flow_id as "flowId", flow_number as number
              from project_type where project_id = ${projectId}
            `
          : [],
        !projectId && actor.configures ? fieldUses(sql, actor) : [],
      ]);
      return { ...setup, fields, rows, used, uses };
    }),
  );

const typeShape = z.object({
  id: id.optional(),
  name,
  description: z.string().max(2000).default(""),
  icon: z.string().max(40),
  color: z.enum(COLORS),
  planning: z.enum(["work", "summary", "milestone"]),
  issue: z.boolean(),
  template: z.string().max(20_000).default(""),
  flowId: id,
  archived: z.boolean().default(false),
  everywhere: z.boolean().default(false),
});
export const workTypeSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => typeShape.parse(input))
  .handler(
    door(typeShape, async (context, data) => {
      const made = await saveType(context.sql, context.actor, data);
      await configured(context, `Tipo de paquete: ${data.name.trim()}`);
      return { id: made };
    }),
  );

const fieldShape = z.object({
  id: id.optional(),
  name,
  type: z.enum(FIELD_TYPES),
  multiple: z.boolean().default(false),
  options: z.unknown(),
  archived: z.boolean().default(false),
});
export const workFieldSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => fieldShape.parse(input))
  .handler(
    door(fieldShape, async (context, data) => {
      const made = await saveField(context.sql, context.actor, {
        ...data,
        options: data.options ?? {},
      });
      await configured(context, `Campo de los paquetes: ${data.name.trim()}`);
      return { id: made };
    }),
  );

const formShape = z.object({
  typeId: id,
  projectId: id.nullable(),
  rows: z
    .array(
      z.object({
        fieldId: id,
        section: z.string().max(200).default(""),
        required: z.boolean().default(false),
        hidden: z.boolean().default(false),
        shownWhen: shownWhenSchema.nullable().default(null),
      }),
    )
    .max(200),
});
export const workFormSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => formShape.parse(input))
  .handler(
    door(formShape, async (context, data) => {
      await saveForm(context.sql, context.actor, data);
      await configured(
        context,
        data.projectId ? "Formulario en un proyecto" : "Formulario de tipo",
      );
      if (data.projectId) tellWork(data.projectId, null);
      return {};
    }),
  );

const useShape = z.object({ projectId: id, typeId: id, on: z.boolean() });
export const projectTypeUse = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => useShape.parse(input))
  .handler(
    door(useShape, async ({ sql, actor }, data) => {
      await setTypeUse(sql, actor, data);
      tellWork(data.projectId, null);
      return {};
    }),
  );

// ── Workflows ────────────────────────────────────────────────────────────────

const draftShape = z.object({
  id: id.optional(),
  name,
  /** Null: only its name or whether it is put away. */
  definition: z.unknown().default(null),
  stamp: z.number().int().nullable().default(null),
  archived: z.boolean().default(false),
});
export const flowSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftShape.parse(input))
  .handler(door(draftShape, ({ sql, actor }, data) => saveDraft(sql, actor, data)));

const reviewShape = z.object({ id, definition: z.unknown() });
export const flowReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reviewShape.parse(input))
  .handler(
    door(reviewShape, ({ sql, actor }, data) => reviewFlow(sql, actor, data.id, data.definition)),
  );

const flowShape = z.object({ id });
export const flowDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => flowShape.parse(input))
  .handler(
    door(flowShape, async ({ sql, actor }, data) => {
      await dropDraft(sql, actor, data.id);
      return {};
    }),
  );

const publishShape = z.object({ id, stamp: z.number().int() });
export const flowPublish = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => publishShape.parse(input))
  .handler(
    door(publishShape, async (context, data) => {
      const { number, name: called, says } = await publishFlow(context.sql, context.actor, data);
      const what = `Publica la versión ${number} del flujo «${called}»`;
      await audit(context, data.id, says ? `${what}: ${says}` : what);
      return { number };
    }),
  );

const usesShape = z.object({ projectId: id.optional() });
export const flowBehind = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => usesShape.parse(input ?? {}))
  .handler(
    door(usesShape, async ({ sql, actor }, { projectId }) => ({
      uses: await flowUses(sql, actor, projectId),
    })),
  );

const moveShape = z.object({
  projectId: id,
  typeId: id,
  flowId: id,
  number: z.number().int().positive(),
  map: z.record(id, id).default({}),
});
export const flowMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(
    door(moveShape, async (context, data) => {
      const { moved } = await moveFlow(context.sql, context.actor, data);
      tellWork(data.projectId, null);
      await audit(
        context,
        data.projectId,
        `Pasa un tipo a la versión ${data.number} de su flujo; ${moved} paquetes cambian de estado`,
      );
      return { moved };
    }),
  );

// ── Versions of a project ────────────────────────────────────────────────────

const versionsShape = z.object({ projectId: id });
export const versionsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => versionsShape.parse(input))
  .handler(
    door(versionsShape, async ({ sql, actor }, { projectId }) => ({
      versions: await readVersions(sql, actor, projectId),
    })),
  );

const versionShape = z.object({
  projectId: id,
  id: id.optional(),
  name,
  state: z.enum(VERSION_STATES),
  dueDate: z.iso.date().nullable(),
});
export const versionSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => versionShape.parse(input))
  .handler(
    door(versionShape, async ({ sql, actor }, data) => {
      const saved = await saveVersion(sql, actor, data);
      tellWork(data.projectId, null);
      return { id: saved };
    }),
  );

const goneShape = z.object({ projectId: id, id });
export const versionRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => goneShape.parse(input))
  .handler(
    door(goneShape, async ({ sql, actor }, data) => {
      await removeVersion(sql, actor, data.projectId, data.id);
      tellWork(data.projectId, null);
      return {};
    }),
  );
