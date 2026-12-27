import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LEVELS } from "@/domain/classification";
import {
  PERSON_ROLES,
  PURPOSES,
  RELATION_KINDS,
  type RelationKind,
} from "@/domain/projects/package";
import { authMiddleware } from "@/lib/auth/middleware";
import { vaultChoices } from "@/server/vault-choices";
import { audit, door, noteReading, type Context } from "@/server/projects/door";
import {
  movePackage,
  purgePackage,
  restorePackage,
  trashPackage,
} from "@/server/projects/package-moves";
import { tellPeople, tellWork } from "@/server/projects/package-news";
import {
  addComment,
  addDocument,
  addRelation,
  packageChoices,
  packageHistory,
  readPackage,
  redactChange,
  removeDocument,
  removeRelation,
  setComment,
  setPerson,
} from "@/server/projects/package-parts";
import {
  changePackage,
  createPackage,
  findPackages,
  listPackages,
  transition,
} from "@/server/projects/packages";

/** Server functions of the work packages. All of them come in through `door` (server/projects). */

const id = z.string().min(1).max(80);
const day = z.iso.date();
const text = z.string().max(50_000);

const listShape = z.object({
  projectId: id,
  show: z.enum(["open", "all", "trash"]).default("open"),
  query: z.string().max(200).default(""),
});
export const packagesList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async (context, ask) => {
      const found = await listPackages(context.sql, context.actor, ask);
      await noteReading(context, ask.projectId);
      return found;
    }),
  );

const findShape = z.object({
  query: z.string().max(200),
  projectId: id.optional(),
  not: id.optional(),
});
export const packagesFind = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => findShape.parse(input))
  .handler(
    door(findShape, async ({ sql, actor }, ask) => ({
      packages: await findPackages(sql, actor, ask),
    })),
  );

const choicesShape = z.object({ projectId: id });
export const packageForm = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => choicesShape.parse(input))
  .handler(
    door(choicesShape, ({ sql, actor }, { projectId }) => packageChoices(sql, actor, projectId)),
  );

const documentsShape = z.object({ query: z.string().max(200) });
/** What one may cite: with the permission of the projects, whether or not they have the chat. */
export const packageDocuments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => documentsShape.parse(input))
  .handler(door(documentsShape, ({ sql, actor }, { query }) => vaultChoices(sql, actor.id, query)));

const refShape = z.object({ ref: id });
export const packageState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => refShape.parse(input))
  .handler(
    door(refShape, async (context, { ref }) => {
      const found = await readPackage(context.sql, context.actor, ref);
      await noteReading(context, found.projectId);
      return { package: found, me: context.actor.id };
    }),
  );

const historyShape = z.object({ id, before: z.number().int().positive().optional() });
export const packageChanges = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => historyShape.parse(input))
  .handler(
    door(historyShape, async (context, data) => {
      const { projectId, ...found } = await packageHistory(
        context.sql,
        context.actor,
        data.id,
        data.before,
      );
      await noteReading(context, projectId);
      return found;
    }),
  );

// ── Making and changing ──────────────────────────────────────────────────────

const fields = {
  title: z.string().max(1000),
  description: text,
  acceptance: text,
  parentId: id.nullable(),
  priorityId: id.nullable(),
  severityId: id.nullable(),
  resolutionId: id.nullable(),
  assigneeId: id.nullable(),
  responsibleId: id.nullable(),
  teamId: id.nullable(),
  classification: z.enum(LEVELS).nullable(),
  startDate: day.nullable(),
  endDate: day.nullable(),
  deadline: day.nullable(),
  labels: z.array(z.string().max(80)).max(50),
};
const { title, ...others } = fields;
const newShape = z.strictObject({
  projectId: id,
  typeId: id,
  title,
  ...z.strictObject(others).partial().shape,
});
export const packageCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => newShape.parse(input))
  .handler(
    door(newShape, async (context, data) => {
      const made = await createPackage(context.sql, context.actor, data);
      tellWork(data.projectId, made.id, 1);
      await tellPeople(context, made.id, "assigned", [data.assigneeId, data.responsibleId]);
      return made;
    }),
  );

const patch = z.strictObject({ ...fields, typeId: id }).partial();
const patchShape = z.object({ id, version: z.number().int().positive(), patch });
export const packageUpdate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patchShape.parse(input))
  .handler(
    door(patchShape, async (context, data) => {
      const { sql, actor } = context;
      const done = await changePackage(sql, actor, data.id, data.version, data.patch);
      if (done.changes.length) tellWork(done.projectId, done.id, done.version);
      await tellPeople(
        context,
        done.id,
        "assigned",
        done.changes
          .filter(({ field }) => field === "assigneeId" || field === "responsibleId")
          .map(({ to }) => to as string | null),
      );
      if (done.changes.some(({ field }) => field === "classification"))
        await audit(context, data.id, "Cambia la clasificación de un paquete");
      return { version: done.version };
    }),
  );

const stepShape = z.object({
  id,
  version: z.number().int().positive(),
  transition: id,
  comment: text.default(""),
  patch: patch.default({}),
});
export const packageStep = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => stepShape.parse(input))
  .handler(
    door(stepShape, async (context, data) => {
      const done = await transition(context.sql, context.actor, data.id, data);
      tellWork(done.projectId, done.id, done.version);
      await tellPeople(context, done.id, "state");
      return { version: done.version };
    }),
  );

const moveShape = z.object({ id, projectId: id });
export const packageMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(
    door(moveShape, async (context, data) => {
      const { from, ...moved } = await movePackage(
        context.sql,
        context.actor,
        data.id,
        data.projectId,
      );
      for (const project of [from, moved.projectId]) tellWork(project, null);
      await audit(context, data.id, `Lleva un paquete a otro proyecto: ahora es ${moved.ref}`);
      return moved;
    }),
  );

const trashShape = z.object({ id, inside: z.enum(["with", "up"]).default("with") });
export const packageTrash = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => trashShape.parse(input))
  .handler(
    door(trashShape, async ({ sql, actor }, data) => {
      const { projectId } = await trashPackage(sql, actor, data.id, data.inside);
      tellWork(projectId, null);
      return {};
    }),
  );

const idShape = z.object({ id });
export const packageRestore = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => idShape.parse(input))
  .handler(
    door(idShape, async ({ sql, actor }, data) => {
      const { projectId } = await restorePackage(sql, actor, data.id);
      tellWork(projectId, null);
      return {};
    }),
  );

export const packagePurge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => idShape.parse(input))
  .handler(
    door(idShape, async (context, data) => {
      const { projectId, ref } = await purgePackage(context.sql, context.actor, data.id);
      tellWork(projectId, null);
      await audit(context, projectId, `Elimina para siempre ${ref}`);
      return {};
    }),
  );

// ── What hangs from it ───────────────────────────────────────────────────────

/** What is added to a package changes nothing of its own: it is told without a version. */
async function touched({ sql }: Context, packageId: string): Promise<void> {
  const rows = await sql<{ project_id: string }>`
    select project_id from work_package where id = ${packageId}
  `;
  if (rows[0]) tellWork(rows[0].project_id, packageId);
}

const personShape = z.object({ id, userId: id, role: z.enum(PERSON_ROLES), on: z.boolean() });
export const packagePerson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => personShape.parse(input))
  .handler(
    door(personShape, async (context, data) => {
      await setPerson(context.sql, context.actor, data.id, data);
      await touched(context, data.id);
      if (data.on && data.role !== "watcher")
        await tellPeople(context, data.id, "assigned", [data.userId]);
      return {};
    }),
  );

const kinds = RELATION_KINDS as [RelationKind, ...RelationKind[]];
const relationShape = z.object({ id, kind: z.enum(kinds), back: z.boolean(), otherId: id });
export const packageRelate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => relationShape.parse(input))
  .handler(
    door(relationShape, async (context, data) => {
      await addRelation(context.sql, context.actor, data.id, data);
      await touched(context, data.id);
      await touched(context, data.otherId);
      return {};
    }),
  );

const partShape = z.object({ id, partId: id });
export const packageUnrelate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => partShape.parse(input))
  .handler(
    door(partShape, async (context, data) => {
      const { otherId } = await removeRelation(context.sql, context.actor, data.id, data.partId);
      await touched(context, data.id);
      await touched(context, otherId);
      return {};
    }),
  );

const mentions = z.array(id).max(50).default([]);
const commentShape = z.object({ id, body: text, replyTo: id.nullable().default(null), mentions });
export const packageComment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => commentShape.parse(input))
  .handler(
    door(commentShape, async (context, data) => {
      const { projectId } = await addComment(context.sql, context.actor, data.id, data);
      tellWork(projectId, data.id);
      await tellPeople(context, data.id, "mention", data.mentions);
      await tellPeople(context, data.id, "comment", undefined, data.mentions);
      return {};
    }),
  );

const editShape = z.object({ id, partId: id, body: text.nullable() });
/** Correct a comment, or with no text take it out. */
export const packageCommentSet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => editShape.parse(input))
  .handler(
    door(editShape, async ({ sql, actor }, data) => {
      const { projectId } = await setComment(sql, actor, data.id, data.partId, data.body);
      tellWork(projectId, data.id);
      return {};
    }),
  );

const documentShape = z.object({
  id,
  pick: z.object({
    kind: z.enum(["document", "portfolio"]),
    id: z.string().min(1).max(200),
    shareId: z.string().min(1).max(200).nullable(),
  }),
  purpose: z.enum(PURPOSES).default("reference"),
});
export const packageDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => documentShape.parse(input))
  .handler(
    door(documentShape, async (context, data) => {
      await addDocument(context.sql, context.actor, data.id, data);
      await touched(context, data.id);
      return {};
    }),
  );

export const packageDocumentRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => partShape.parse(input))
  .handler(
    door(partShape, async (context, data) => {
      await removeDocument(context.sql, context.actor, data.id, data.partId);
      await touched(context, data.id);
      return {};
    }),
  );

const redactShape = z.object({ id, changeId: z.number().int().positive() });
export const packageRedact = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => redactShape.parse(input))
  .handler(
    door(redactShape, async (context, data) => {
      await redactChange(context.sql, context.actor, data.id, data.changeId);
      await audit(context, data.id, "Vacía una entrada del historial de un paquete");
      return {};
    }),
  );
