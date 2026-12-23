import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { isDrawingName } from "@/domain/vault/drawing";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { editableTarget, grantedDocOwner } from "@/server/share";
import { readBlob } from "@/server/blobs";
import { fileMark } from "@/server/file-mark";
import { getDoc } from "@/server/vault";
import { storeDrawing } from "@/server/drawing";

/** Read/save Excalidraw files; see server/drawing.ts. */

const id = z.string().min(1).max(80);

/**
 * Read drawings directly from current server state because grouped saves replace storage
 * objects and invalidate old signed links.
 */
export const readDrawing = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ docId: id, shareId: id.optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, PERMISSION.notesRead))
      return { ok: false as const, error: "Sin permiso." };
    const ownerId = data.shareId
      ? ((await editableTarget(sql, context.userId, data.shareId, data.docId))?.ownerId ??
        (await grantedDocOwner(sql, context.userId, data.shareId, data.docId)))
      : context.userId;
    const doc = ownerId ? await getDoc(sql, ownerId, data.docId) : null;
    if (!doc?.file?.key || !isDrawingName(doc.file.name))
      return { ok: false as const, error: "Ese dibujo no existe." };
    const bytes = await readBlob(sql, doc.file.key);
    if (!bytes) return { ok: false as const, error: "No se pudo abrir el dibujo." };
    return {
      ok: true as const,
      content: new TextDecoder().decode(bytes),
      mark: fileMark(doc.file.key),
    };
  });

export const saveDrawing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        docId: id,
        shareId: id.optional(),
        content: z.string().min(2).max(60_000_000),
        mark: id.optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    return storeDrawing(sql, { id: context.userId, profile }, data);
  });
