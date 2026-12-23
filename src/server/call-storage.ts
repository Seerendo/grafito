import type { Sql } from "@/lib/db";
import {
  deleteBlob,
  getBlob,
  finishUpload,
  PART_SIZE,
  startUpload,
  uploadPart,
} from "@/server/blobs";
import { RECORDING_MIME, type Vault } from "@/server/call-recordings";
import { newFileKey } from "@/server/files";
import { checkSpace } from "@/server/space";
import { uploadTarget } from "@/server/upload-target";
import { registerImportedDoc, VaultError } from "@/server/vault";

/** The recordings in the vault or in the workspace: where, whether they fit, and the document. */
export const callVault: Vault = {
  newKey: newFileKey,
  place: async (sql, userId, to) => {
    const target = await uploadTarget(sql, userId, to);
    return typeof target === "string"
      ? target
      : { ownerId: target.ownerId, portfolioId: target.portfolioId };
  },
  room: (sql, place, userId, bytes) => checkSpace(sql, { ...place, uploaderId: userId, bytes }),
  register: async (sql, place, userId, file) => {
    const rows = await sql<{ name: string }>`select name from "user" where id = ${userId}`;
    const actor = rows[0]?.name?.trim() || "Grafito";
    const now = Date.now();
    const write = (portfolioId: string | null) =>
      registerImportedDoc(sql, place.ownerId, {
        id: file.id,
        title: file.title,
        kind: "file",
        portfolioId,
        content: "",
        file: {
          name: `${file.title}.webm`,
          mime: RECORDING_MIME,
          key: file.key,
          size: file.size,
        },
        links: [],
        pinned: false,
        createdAt: now,
        updatedAt: now,
        createdBy: actor,
        updatedBy: actor,
      });
    try {
      await write(place.portfolioId);
    } catch (error) {
      // The folder went away while it was being recorded.
      if (!(error instanceof VaultError) || !place.portfolioId || place.ownerId !== userId)
        throw error;
      await write(null);
    }
    // It takes the space of whoever recorded it, not of the owner of the folder.
    if (place.ownerId !== userId)
      await sql`
        update vault_doc set uploaded_by = ${userId}
        where user_id = ${place.ownerId} and id = ${file.id}
      `;
  },
  copy: copyFor,
};

async function copyFor(sql: Sql, key: string, userId: string): Promise<string> {
  const mine = newFileKey(userId);
  const uploadId = await startUpload(sql, mine, RECORDING_MIME);
  const parts: { part: number; etag: string }[] = [];
  for (let part = 1; ; part += 1) {
    const from = (part - 1) * PART_SIZE;
    const piece = await getBlob(sql, key, `bytes=${from}-${from + PART_SIZE - 1}`);
    if (!piece || piece.status !== 206) break;
    const bytes = new Uint8Array(await new Response(piece.body as BodyInit).arrayBuffer());
    parts.push({ part, etag: await uploadPart(sql, mine, uploadId, part, bytes) });
    if (bytes.byteLength < PART_SIZE) break;
  }
  await finishUpload(sql, mine, uploadId, parts);
  await deleteBlob(sql, key);
  return mine;
}
