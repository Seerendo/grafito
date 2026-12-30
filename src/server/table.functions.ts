import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  AGGREGATES,
  DATE_UNITS,
  MAX_TALL,
  MAX_WIDE,
  MIN_TALL,
  MAX_WIDGETS,
  WIDGET_KINDS,
} from "@/domain/vault/pivot";
import { PERMISSION } from "@/domain/permissions";
import { FIELD_TYPES, MAX_FROZEN, VIEW_MODES } from "@/domain/vault/table";
import { requireLease } from "@/server/lease";
import { tableAccess } from "@/server/table-access";
import { readUserProfile } from "@/server/profile";
import { deliverNotice } from "@/server/notify";
import { peopleQuery, shareCandidates, shareOrgCandidates } from "@/server/share";
import {
  addRows,
  attachFile,
  attachInvitedFile,
  attachPublicFile,
  deleteField,
  deleteRows,
  formActivity,
  invitedFormView,
  publicFormView,
  moveField,
  readTable,
  revokeFormLink,
  rowHistory,
  rowsSince,
  saveField,
  saveForm,
  saveLayout,
  submitInvitedForm,
  submitPublicForm,
  syncFormInvites,
  tableDigests,
  updateCell,
  updateRows,
} from "@/server/table";
import { isGuest } from "@/server/guests";
import { eventChoices, personChoices, rowChoices, shownColumns } from "@/server/table-refs";

/**
 * Table server functions authorize reads with notes.read and mutations with notes.edit plus
 * ownership/shared access, matching note permissions.
 */

const id = z.string().min(1).max(80);
const where = z.object({ docId: id, shareId: id.optional() });

const denied = { ok: false as const, error: "No puedes cambiar esta tabla." };

export const tableOpen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false);
    if (!ctx) return { ok: false as const, error: "No puedes ver esta tabla." };
    const table = await readTable(ctx.sql, ctx.ownerId, data.docId, ctx.viewer);
    // A form that is out can be withdrawn by whoever edits, with their role's tables or without.
    const canRevoke =
      ctx.canEdit ||
      Boolean(
        table.form?.enabled &&
        (await tableAccess(context.userId, data, true, PERMISSION.notesEdit)),
      );
    return { ok: true as const, canEdit: ctx.canEdit, canRevoke, ...table };
  });

/** Changes from other users since the supplied timestamp. */
export const tableChanges = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ since: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false);
    if (!ctx) return { ok: false as const, error: "No puedes ver esta tabla." };
    return {
      ok: true as const,
      ...(await rowsSince(ctx.sql, ctx.ownerId, data.docId, data.since, ctx.viewer)),
    };
  });

export const tableSaveField = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        field: z.object({
          id,
          name: z.string().max(120),
          type: z.enum(FIELD_TYPES),
          choices: z.array(z.string().max(120)).max(100).optional(),
          multiple: z.boolean().optional(),
          position: z.number().optional(),
          width: z.number().int().min(60).max(1200).nullable().optional(),
          relatedTableId: z.string().max(80).nullable().optional(),
          shownFieldId: z.string().max(80).nullable().optional(),
          formula: z.string().max(500).nullable().optional(),
        }),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    return saveField(ctx.sql, ctx.ownerId, data.docId, data.field);
  });

/** Move a column before or after another. */
export const tableMoveField = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ fieldId: id, place: z.object({ id, after: z.boolean() }) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    await moveField(ctx.sql, ctx.ownerId, data.docId, data.fieldId, data.place);
    return { ok: true as const };
  });

export const tableDeleteField = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ fieldId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    await deleteField(ctx.sql, ctx.ownerId, data.docId, data.fieldId);
    return { ok: true as const };
  });

export const tableAddRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        rows: z
          .array(z.object({ cells: z.record(z.string(), z.unknown()) }))
          .min(1)
          .max(1000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    return addRows(ctx.sql, ctx.ownerId, data.docId, data.rows, ctx.actor);
  });

export const tableUpdateCell = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ rowId: id, fieldId: id, value: z.unknown() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    return updateCell(ctx.sql, ctx.ownerId, data.docId, data, ctx.actor);
  });

export const tableUpdateRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({ rowIds: z.array(id).min(1).max(1000), fieldId: id, value: z.unknown() })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    return updateRows(ctx.sql, ctx.ownerId, data.docId, data, ctx.actor);
  });

export const tableDeleteRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ rowIds: z.array(id).min(1).max(1000) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    await deleteRows(ctx.sql, ctx.ownerId, data.docId, data.rowIds, ctx.actor);
    return { ok: true as const };
  });

export const tableSaveLayout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        layout: z.object({
          mode: z.enum(VIEW_MODES),
          kanbanFieldId: z.string().max(80).nullable(),
          calendarFieldId: z.string().max(80).nullable(),
          widgets: z
            .array(
              z.object({
                id,
                title: z.string().max(120),
                kind: z.enum(WIDGET_KINDS),
                rowFieldId: id.nullable(),
                columnFieldId: id.nullable(),
                valueFieldId: id.nullable(),
                aggregate: z.enum(AGGREGATES),
                unit: z.enum(DATE_UNITS),
                wide: z.number().int().min(1).max(MAX_WIDE).nullable().optional(),
                tall: z.number().int().min(MIN_TALL).max(MAX_TALL).nullable().optional(),
              }),
            )
            .max(MAX_WIDGETS)
            .optional(),
          frozen: z.array(id).max(MAX_FROZEN).optional(),
        }),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    return saveLayout(ctx.sql, ctx.ownerId, data.docId, data.layout);
  });

export const tableRowHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ rowId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false);
    if (!ctx) return { ok: false as const, error: "No puedes ver esta tabla." };
    return {
      ok: true as const,
      history: await rowHistory(ctx.sql, ctx.ownerId, data.docId, data.rowId, ctx.viewer),
    };
  });

export const tableSaveForm = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        title: z.string().max(160),
        description: z.string().max(4000),
        publish: z.boolean(),
        expiresAt: z.number().int().nullable().optional(),
        fields: z.array(z.object({ id, required: z.boolean() })).max(100),
        userIds: z.array(id).max(200).optional(),
        orgIds: z.array(id).max(200).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    // Being able to edit is enough for this, but it gives something to people outside.
    if (await isGuest(ctx.sql, context.userId))
      return {
        ok: false as const,
        error: "Las personas de otras instancias no publican formularios.",
      };
    const saved = await saveForm(ctx.sql, ctx.ownerId, data.docId, data, ctx.actor);
    if (!saved.ok || (data.userIds === undefined && data.orgIds === undefined)) return saved;
    const synced = await syncFormInvites(ctx.sql, ctx.ownerId, data.docId, {
      userIds: data.userIds ?? [],
      orgIds: data.orgIds ?? [],
    });
    if (!synced) return saved;
    const quiet = { missing: [] as string[], mailed: 0, failed: 0, mailOff: false };
    const notice =
      synced.form.inviteToken && (synced.addedUserIds.length > 0 || synced.addedOrgIds.length > 0)
        ? await deliverNotice(ctx.sql, {
            actorId: context.userId,
            actorName: ctx.actor,
            title: synced.form.title,
            path: `/forms/${synced.form.inviteToken}`,
            userIds: synced.addedUserIds,
            orgIds: synced.addedOrgIds,
            kind: "form",
          })
        : quiet;
    return { ok: true as const, form: synced.form, notice };
  });

/** Available user and organization form recipients. */
export const tableFormPeople = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend(peopleQuery.shape).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return { users: [], orgs: [] };
    return {
      users: await shareCandidates(ctx.sql, context.userId, data.query, data.keep),
      // They came with the first list.
      orgs: data.query ? [] : await shareOrgCandidates(ctx.sql, context.userId),
    };
  });

export const tableRevokeForm = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    // Withdrawing what is out asks for no more than editing.
    const ctx = await tableAccess(context.userId, data, true, PERMISSION.notesEdit);
    if (!ctx) return denied;
    const form = await revokeFormLink(ctx.sql, ctx.ownerId, data.docId, ctx.actor);
    if (!form) return { ok: false as const, error: "No hay un enlace que revocar." };
    return { ok: true as const, form };
  });

export const tableFormActivity = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return { periods: [], events: [] };
    return formActivity(ctx.sql, ctx.ownerId, data.docId);
  });

/** What a relation, people or event column can point to. */
export const tableRefChoices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        type: z.enum(["relation", "user", "event"]),
        tableId: z.string().max(80).nullable(),
        shownFieldId: z.string().max(80).nullable(),
        query: z.string().max(120),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    if (data.type === "user")
      return {
        ok: true as const,
        choices: await personChoices(ctx.sql, context.userId, data.query),
      };
    if (data.type === "event") {
      if (!ctx.viewer.calendar)
        return { ok: false as const, error: "Tu rol no puede usar el calendario." };
      return {
        ok: true as const,
        choices: await eventChoices(ctx.sql, context.userId, data.query),
      };
    }
    const { tableId, shownFieldId, query } = data;
    if (!tableId || (ctx.viewer.reads && !(await ctx.viewer.reads(tableId))))
      return { ok: false as const, error: "No puedes ver esta tabla." };
    const choices = await rowChoices(ctx.sql, ctx.ownerId, tableId, shownFieldId, query);
    return { ok: true as const, choices };
  });

/** Columns of another table that a relation can show. */
export const tableShownColumns = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ tableId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx || (ctx.viewer.reads && !(await ctx.viewer.reads(data.tableId)))) return [];
    return shownColumns(ctx.sql, ctx.ownerId, data.tableId);
  });

export const tableAttach = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        name: z.string().min(1).max(200),
        mime: z.string().max(120),
        key: z.string().min(1).max(300),
        size: z.number().int().min(0),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx) return denied;
    const { mayUpload } = await import("@/server/upload-target");
    if (!(await mayUpload(ctx.sql, context.userId, data.key, data.shareId ?? null)))
      return { ok: false as const, error: "Ese archivo no es de esta bóveda." };
    return attachFile(ctx.sql, ctx.ownerId, data.docId, {
      name: data.name,
      mime: data.mime,
      key: data.key,
      size: data.size,
      actor: ctx.actor,
    });
  });

export const tableSearchTexts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    return { ok: true as const, text: await tableDigests(sql, context.userId) };
  });

const TOO_MANY = "Demasiados envíos seguidos. Espera un minuto y vuelve a intentarlo.";

/** Unauthenticated submission limits; see form-limit.ts. */
async function allowed(kind: "submit" | "file", token: string): Promise<boolean> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { allowPublicForm, clientAddress } = await import("@/server/form-limit");
  const request = getRequest();
  return allowPublicForm(kind, token, request ? clientAddress(request.headers) : "desconocida");
}

export const publicFormOpen = createServerFn({ method: "GET" })
  .validator((input: unknown) => z.object({ token: z.string().min(16).max(64) }).parse(input))
  .handler(async ({ data }) => {
    const { getSql } = await import("@/lib/db");
    return publicFormView(await getSql(), data.token);
  });

export const publicFormSubmit = createServerFn({ method: "POST" })
  .validator((input: unknown) =>
    z
      .object({ token: z.string().min(16).max(64), cells: z.record(z.string(), z.unknown()) })
      .parse(input),
  )
  .handler(async ({ data }) => {
    if (!(await allowed("submit", data.token))) return { ok: false as const, error: TOO_MANY };
    const { getSql } = await import("@/lib/db");
    return submitPublicForm(await getSql(), data.token, data.cells);
  });

export const publicFormFile = createServerFn({ method: "POST" })
  .validator((input: unknown) =>
    z
      .object({
        token: z.string().min(16).max(64),
        name: z.string().min(1).max(200),
        mime: z.string().max(120),
        base64: z.string().max(8_000_000),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    if (!(await allowed("file", data.token))) return { ok: false as const, error: TOO_MANY };
    const { getSql } = await import("@/lib/db");
    return attachPublicFile(await getSql(), data.token, data);
  });

const inviteToken = z.object({ token: z.string().min(16).max(64) });

export const invitedFormOpen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => inviteToken.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    return invitedFormView(sql, data.token, context.userId);
  });

export const invitedFormSubmit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    inviteToken.extend({ cells: z.record(z.string(), z.unknown()) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!(await allowed("submit", data.token))) return { ok: false as const, error: TOO_MANY };
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    return submitInvitedForm(
      sql,
      data.token,
      context.userId,
      profile.displayName || profile.loginName || "Alguien",
      data.cells,
    );
  });

export const invitedFormFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    inviteToken
      .extend({
        name: z.string().min(1).max(200),
        mime: z.string().max(120),
        base64: z.string().max(8_000_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!(await allowed("file", data.token))) return { ok: false as const, error: TOO_MANY };
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    return attachInvitedFile(
      sql,
      data.token,
      context.userId,
      profile.displayName || profile.loginName || "Alguien",
      data,
    );
  });
