import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  PERSON_ROLES,
  PURPOSES,
  RELATION_KINDS,
  type RelationKind,
} from "@/domain/projects/package";
import { authMiddleware } from "@/lib/auth/middleware";
import { vaultChoices } from "@/server/vault-choices";
import { deleteBlob } from "@/server/blobs";
import { signToken } from "@/server/file-links";
import { makeWork, stepped, stepWork, updateWork } from "@/server/projects/doing";
import { askerOf, vote, withdraw } from "@/server/projects/approvals";
import { removeWorkFile } from "@/server/projects/files";
import { sweepWorkFiles } from "@/server/projects/sweeps";
import { day, id, packageFields, packagePatch as patch, text } from "@/server/projects/shapes";
import { audit, door, noteReading, type Context } from "@/server/projects/door";
import {
  movePackage,
  purgePackage,
  restorePackage,
  trashPackage,
} from "@/server/projects/package-moves";
import { tellFreed, tellPeople, tellWaiting, tellWork } from "@/server/projects/package-news";
import {
  addComment,
  addDocument,
  addRelation,
  markDuplicate,
  packageChoices,
  packageHistory,
  readPackage,
  redactChange,
  removeDocument,
  removeRelation,
  setComment,
  setPerson,
} from "@/server/projects/package-parts";
import { findPackages, listPackages } from "@/server/projects/packages";

/** Server functions of the work packages. All of them come in through `door` (server/projects). */

const listShape = z.object({
  projectId: id,
  show: z.enum(["open", "all", "trash"]).default("open"),
  only: z.enum(["all", "issues", "triage"]).default("all"),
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

const PASS_SECONDS = 60 * 60;
const refShape = z.object({ ref: id });
export const packageState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => refShape.parse(input))
  .handler(
    door(refShape, async (context, { ref }) => {
      const found = await readPackage(context.sql, context.actor, ref);
      await noteReading(context, found.projectId);
      // Opens the files of the packages they see: pictures cannot carry the session.
      const { token } = signToken({ work: context.actor.id }, PASS_SECONDS);
      return { package: found, me: context.actor.id, pass: token };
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

const { title, ...others } = packageFields;
const newShape = z.strictObject({
  projectId: id,
  typeId: id,
  title,
  today: day.optional(),
  ...z.strictObject(others).partial().shape,
});
export const packageCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => newShape.parse(input))
  .handler(
    door(newShape, async (context, data) => {
      return makeWork(context, data);
    }),
  );

/** And its own progress and weight (server/projects/progress.ts), only from the interface. */
const ownPatch = patch.extend({
  progress: z.number().int().min(0).max(100).optional(),
  weight: z.number().int().min(0).max(10_000).optional(),
});
const patchShape = z.object({ id, version: z.number().int().positive(), patch: ownPatch });
export const packageUpdate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patchShape.parse(input))
  .handler(
    door(patchShape, async (context, data) => {
      const done = await updateWork(context, data.id, data.version, data.patch);
      return { version: done.version };
    }),
  );

const stepShape = z.object({
  id,
  version: z.number().int().positive(),
  transition: id,
  comment: text.default(""),
  patch: ownPatch.default({}),
});
export const packageStep = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => stepShape.parse(input))
  .handler(
    door(stepShape, async (context, data) => {
      const done = await stepWork(context, data.id, data);
      return { version: done.version, waiting: done.waiting };
    }),
  );

const voteShape = z.object({ id, approvalId: id, approves: z.boolean(), note: text.default("") });
export const packageVote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => voteShape.parse(input))
  .handler(
    door(voteShape, async (context, data) => {
      const done = await vote(context.sql, context.actor, data.id, data);
      tellWork(done.projectId, data.id, done.version);
      if (done.ended === "rejected") await tellPeople(context, data.id, "rejected");
      else if (done.ended) {
        const asker = await askerOf(context.sql, data.id);
        await tellPeople(context, data.id, "approved", [asker]);
        await tellPeople(context, data.id, "state", undefined, asker ? [asker] : []);
        await tellFreed(context, data.id);
      }
      return { ended: done.ended };
    }),
  );

const withdrawShape = z.object({ id, partId: id });
export const packageWithdraw = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => withdrawShape.parse(input))
  .handler(
    door(withdrawShape, async ({ sql, actor }, data) => {
      const { projectId } = await withdraw(sql, actor, data.id, data.partId);
      tellWork(projectId, data.id);
      return {};
    }),
  );

const duplicateShape = z.object({
  id,
  otherId: id,
  transition: id,
  version: z.number().int().positive(),
  comment: text.default(""),
});
export const packageDuplicate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => duplicateShape.parse(input))
  .handler(
    door(duplicateShape, async (context, data) => {
      const done = await markDuplicate(context.sql, context.actor, data.id, data);
      await touched(context, data.otherId);
      await stepped(context, done);
      return { waiting: done.waiting };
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
      if (data.kind === "blocks") {
        const [waits, other] = data.back ? [data.id, data.otherId] : [data.otherId, data.id];
        await tellWaiting(context, waits, other, "blocked");
      }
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
const itemShape = z.object({
  kind: z.enum(["document", "portfolio"]),
  id: z.string().min(1).max(200),
  shareId: z.string().min(1).max(200).nullable(),
});
const commentShape = z.object({
  id,
  body: text,
  replyTo: id.nullable().default(null),
  mentions,
  public: z.boolean().default(false),
  files: z.array(id).max(20).default([]),
  documents: z.array(itemShape).max(20).default([]),
});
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
  pick: itemShape,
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

export const packageFileRemove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => partShape.parse(input))
  .handler(
    door(partShape, async (context, data) => {
      const { sql, actor } = context;
      const { projectId } = await removeWorkFile(sql, actor, data.id, data.partId);
      tellWork(projectId, data.id);
      // If its bytes cannot go now, they go with the other cleanings.
      await sweepWorkFiles(sql, deleteBlob).catch((error) => console.error("[projects]", error));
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
