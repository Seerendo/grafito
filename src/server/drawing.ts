import type { Sql } from "@/lib/db";
import { blockUnsafeBlob } from "./clamav";
import { PERMISSION } from "@/domain/permissions";
import { isDrawingName } from "@/domain/vault/drawing";
import type { UserProfile } from "@/server/profile";
import { allows, profileAt } from "@/server/profile";
import { editableTarget } from "@/server/share";
import { maxUploadBytes, putBlob } from "@/server/blobs";
import { fileMark } from "@/server/file-mark";
import { newFileKey } from "@/server/files";
import { getDoc, replaceFile, VaultError } from "@/server/vault";

/**
 * Shared drawing-save logic for server functions and keepalive HTTP saves. Creates grouped
 * autosave file versions like the Office editor.
 */
export async function storeDrawing(
  sql: Sql,
  user: { id: string; profile: UserProfile },
  input: {
    docId: string;
    shareId?: string;
    content: string;
    /** The version it was made from (`fileMark`): another one saved meanwhile is not covered. */
    mark?: string;
  },
): Promise<
  { ok: true; updatedAt: number; mark: string } | { ok: false; error: string; stale?: boolean }
> {
  if (!allows(user.profile, PERMISSION.notesEdit))
    return { ok: false, error: "Tu rol no puede editar." };
  const ownerId = input.shareId
    ? ((await editableTarget(sql, user.id, input.shareId, input.docId))?.ownerId ?? null)
    : user.id;
  if (!ownerId) return { ok: false, error: "Ya no puedes editar este dibujo." };
  if (!allows(await profileAt(sql, user.profile, ownerId), PERMISSION.drawingsUse))
    return { ok: false, error: "Tu rol no puede cambiar dibujos." };
  const doc = await getDoc(sql, ownerId, input.docId);
  if (!doc?.file?.key || !isDrawingName(doc.file.name))
    return { ok: false, error: "Ese dibujo no existe." };
  const stale = {
    ok: false as const,
    stale: true,
    error: "Otra persona lo cambió mientras tanto.",
  };
  if (input.mark && input.mark !== fileMark(doc.file.key)) return stale;
  try {
    const scene = JSON.parse(input.content) as { type?: unknown };
    if (scene.type !== "excalidraw") throw new Error("not a scene");
  } catch {
    return { ok: false, error: "El dibujo no es válido." };
  }
  const bytes = new TextEncoder().encode(input.content);
  if (bytes.byteLength > (await maxUploadBytes(sql)))
    return { ok: false, error: "El dibujo es demasiado grande." };
  const key = newFileKey(ownerId);
  await putBlob(sql, key, bytes, doc.file.mime || "application/vnd.excalidraw+json");
  const blocked = await blockUnsafeBlob(sql, key);
  if (blocked) return { ok: false, error: blocked.message };
  try {
    const saved = await replaceFile(sql, ownerId, input.docId, {
      key,
      size: bytes.byteLength,
      actor: user.profile.displayName || "Alguien",
      actorId: user.id,
      autosave: true,
      ...(input.mark ? { expectedKey: doc.file.key } : {}),
    });
    return { ok: true, updatedAt: saved.updatedAt, mark: fileMark(key) };
  } catch (error) {
    if (input.mark && error instanceof VaultError && error.status === 409) return stale;
    if (error instanceof VaultError) return { ok: false, error: error.message };
    throw error;
  }
}
