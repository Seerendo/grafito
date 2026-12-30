import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { cleanDesign, MAX_TABLES, packRows } from "@/domain/vault/app";
import type { TableField } from "@/domain/vault/table";
import { PERMISSION } from "@/domain/permissions";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "@/server/lease";
import { allows, inRole, readUserProfile } from "@/server/profile";
import {
  appDocument,
  createApp,
  proposePages,
  readColumns,
  readDesign,
  saveDesign,
} from "@/server/app";
import { isPublished } from "@/server/app-link";
import { sharerFor } from "@/server/share-access";
import { appTables, sharedTables } from "@/server/app-tables";
import { tableAccess } from "@/server/table-access";
import { readFields } from "@/server/table-fields";
import { VaultError } from "@/server/vault";

/**
 * Applications on tables. Whoever opens one sees only the tables they could open themselves:
 * the others are told apart, not shown.
 */

const id = z.string().min(1).max(80);
const where = z.object({ docId: id, shareId: id.optional() });

/** A table, and whose it is when it is not of the vault of the application. */
const source = z.object({ tableId: id, ownerId: id.optional() });

export type AppTable = { title: string; fields: TableField[] };

/** The design, and the columns (not the rows) of the tables it names; null those it cannot open. */
export const appOpen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false, PERMISSION.appsUse);
    if (!ctx || !(await appDocument(ctx.sql, ctx.ownerId, data.docId)))
      return { ok: false as const, error: "No puedes ver esta aplicación." };
    const design = await readDesign(ctx.sql, ctx.ownerId, data.docId);
    const tables: Record<string, AppTable | null> = {};
    const find = appTables(ctx);
    let canPrint = true;
    for (const { tableId, ownerId } of design.tables) {
      const found = await find(tableId, ownerId);
      tables[tableId] = found && {
        title: found.title,
        fields: await readFields(ctx.sql, found.ownerId, tableId),
      };
      if (found && !found.taken) canPrint = false;
    }
    const owner = await sharerFor(context.userId, data.shareId, {
      kind: "document",
      targetId: data.docId,
    });
    const published = owner?.canShare ? await isPublished(ctx.sql, ctx.ownerId, data.docId) : false;
    return {
      ok: true as const,
      canEdit: ctx.canEdit,
      canPrint,
      // What is published can always be withdrawn.
      canPublish: Boolean(owner?.canShare) && (published || ctx.may),
      published,
      design,
      tables,
    };
  });

/** The rows of one of its tables; `columns` null for every column. */
export const appRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .merge(source)
      .extend({ columns: z.array(id).max(300).nullable() })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false, PERMISSION.appsUse);
    const found = ctx && (await appTables(ctx)(data.tableId, data.ownerId));
    if (!ctx || !found) return { ok: false as const, error: "No puedes ver esta tabla." };
    const { rows, ...read } = await readColumns(
      ctx.sql,
      found.ownerId,
      data.tableId,
      data.columns,
      found.viewer,
    );
    const columns = data.columns ?? read.fields.map((field) => field.id);
    return { ok: true as const, title: found.title, ...read, packed: packRows(rows, columns) };
  });

export const appSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        rev: z.number().int().min(0),
        // What is in each page is cleaned by the domain, piece by piece.
        pages: z.array(z.record(z.string(), z.unknown())).max(100),
        tables: z.array(source).max(100),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true, PERMISSION.appsUse);
    if (!ctx || !(await appDocument(ctx.sql, ctx.ownerId, data.docId)))
      return { ok: false as const, error: "No puedes cambiar esta aplicación." };
    const design = cleanDesign(data);
    const saved = await saveDesign(ctx.sql, ctx.ownerId, data.docId, design);
    return saved
      ? { ok: true as const, rev: saved.rev }
      : { ok: false as const, stale: true, error: "Otra persona la cambió mientras tanto." };
  });

/** Pages for some tables, made from their columns, after those the application has. */
export const appPropose = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ tables: z.array(source).min(1).max(MAX_TABLES) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true, PERMISSION.appsUse);
    if (!ctx || !(await appDocument(ctx.sql, ctx.ownerId, data.docId)))
      return { ok: false as const, error: "No puedes cambiar esta aplicación." };
    const find = appTables(ctx);
    const tables = new Map<string, { id: string; title: string; ownerId: string }>();
    for (const { tableId, ownerId } of data.tables) {
      const found = await find(tableId, ownerId);
      if (!found) return { ok: false as const, error: "No puedes ver esta tabla." };
      tables.set(tableId, { id: tableId, title: found.title, ownerId: found.ownerId });
    }
    try {
      return (await proposePages(ctx.sql, ctx.ownerId, data.docId, [...tables.values()]))
        ? { ok: true as const }
        : { ok: false as const, error: "Otra persona la cambió mientras tanto." };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });

/** The tables others share with this person, workspaces included, to choose them. */
export const appSharedTables = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    return allows(profile, PERMISSION.notesRead) && inRole(profile, PERMISSION.appsUse)
      ? sharedTables(sql, context.userId)
      : [];
  });

/**
 * An application of one's own from a table, with its first page made: beside the table when it is
 * one's own, and in the Carpeta Personal when somebody shares it, to read or to edit.
 */
export const appFromTable = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ portfolioId: id.nullable().default(null) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { userId } = context;
    const ctx = await tableAccess(userId, data, false, PERMISSION.appsUse);
    const found = ctx && (await appTables(ctx)(data.docId));
    if (!ctx || !found) return { ok: false as const, error: "No puedes ver esta tabla." };
    const profile = await readUserProfile(ctx.sql, userId);
    const needed = [PERMISSION.filesUpload, PERMISSION.notesEdit, PERMISSION.appsUse];
    if (!needed.every((key) => allows(profile, key)))
      return { ok: false as const, error: "Tu rol no permite crear aplicaciones." };
    try {
      const made = await createApp(ctx.sql, userId, {
        title: found.title,
        portfolioId: data.shareId ? null : data.portfolioId,
        actor: ctx.actor,
      });
      await proposePages(ctx.sql, userId, made.id, [
        { id: data.docId, title: found.title, ownerId: found.ownerId },
      ]);
      return { ok: true as const, id: made.id };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });
