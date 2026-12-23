import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { cleanDesign, MAX_TABLES, packRows } from "@/domain/vault/app";
import type { TableField } from "@/domain/vault/table";
import { authMiddleware } from "@/lib/auth/middleware";
import { appDocument, proposePages, readColumns, readDesign, saveDesign } from "@/server/app";
import { isPublished } from "@/server/app-link";
import { sharerFor } from "@/server/share-access";
import { tableDocument } from "@/server/table";
import { tableAccess } from "@/server/table-access";
import { readFields } from "@/server/table-fields";
import { VaultError } from "@/server/vault";

/**
 * Applications on tables. Whoever opens one sees only the tables they could open themselves:
 * the others are told apart, not shown.
 */

const id = z.string().min(1).max(80);
const where = z.object({ docId: id, shareId: id.optional() });

type Access = NonNullable<Awaited<ReturnType<typeof tableAccess>>>;

/** A table this person can open beside the application: of the same vault, or the same share. */
async function openable(ctx: Access, tableId: string): Promise<{ title: string } | null> {
  if (ctx.viewer.reads && !(await ctx.viewer.reads(tableId))) return null;
  return tableDocument(ctx.sql, ctx.ownerId, tableId);
}

export type AppTable = { title: string; fields: TableField[] };

/** The design, and the columns (not the rows) of the tables it names; null those it cannot open. */
export const appOpen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false);
    if (!ctx || !(await appDocument(ctx.sql, ctx.ownerId, data.docId)))
      return { ok: false as const, error: "No puedes ver esta aplicación." };
    const design = await readDesign(ctx.sql, ctx.ownerId, data.docId);
    const tables: Record<string, AppTable | null> = {};
    for (const { tableId } of design.tables) {
      const found = await openable(ctx, tableId);
      tables[tableId] = found && {
        title: found.title,
        fields: await readFields(ctx.sql, ctx.ownerId, tableId),
      };
    }
    const owner = await sharerFor(context.userId, data.shareId, {
      kind: "document",
      targetId: data.docId,
    });
    return {
      ok: true as const,
      canEdit: ctx.canEdit,
      canPublish: Boolean(owner?.canShare),
      published: owner?.canShare ? await isPublished(ctx.sql, ctx.ownerId, data.docId) : false,
      design,
      tables,
    };
  });

/** The rows of one of its tables; `columns` null for every column. */
export const appRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ tableId: id, columns: z.array(id).max(300).nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, false);
    const found = ctx && (await openable(ctx, data.tableId));
    if (!ctx || !found) return { ok: false as const, error: "No puedes ver esta tabla." };
    const { rows, ...read } = await readColumns(
      ctx.sql,
      ctx.ownerId,
      data.tableId,
      data.columns,
      ctx.viewer,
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
        tables: z.array(z.object({ tableId: id })).max(100),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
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
    where.extend({ tables: z.array(id).min(1).max(MAX_TABLES) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await tableAccess(context.userId, data, true);
    if (!ctx || !(await appDocument(ctx.sql, ctx.ownerId, data.docId)))
      return { ok: false as const, error: "No puedes cambiar esta aplicación." };
    const tables: { id: string; title: string }[] = [];
    for (const tableId of new Set(data.tables)) {
      const found = await openable(ctx, tableId);
      if (!found) return { ok: false as const, error: "No puedes ver esta tabla." };
      tables.push({ id: tableId, title: found.title });
    }
    try {
      return (await proposePages(ctx.sql, ctx.ownerId, data.docId, tables))
        ? { ok: true as const }
        : { ok: false as const, error: "Otra persona la cambió mientras tanto." };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });
