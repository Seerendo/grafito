import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { blockedMessage, uploadBlocked } from "@/domain/file-extensions";
import { MAX_FILE_NAME } from "@/domain/vault/upload-names";
import { PERMISSION } from "@/domain/permissions";
import { apiCaller, apiError, failure, json, readJson, requirePermission } from "@/server/api";
import { maxUploadBytes, PART_SIZE, startUpload } from "@/server/blobs";
import { scanTooLarge } from "@/domain/clamav";
import { tooLargeToScan } from "@/server/clamav";
import { readExtensionRules } from "@/server/file-rules";
import { newChatKey } from "@/server/chat-files";
import { requireConversation } from "@/server/chat-door";
import { workFileDoor } from "@/server/projects/file-door";
import { newWorkKey } from "@/server/projects/file-keys";
import { newFileKey } from "@/server/files";
import { checkSpace } from "@/server/space";
import { importIdOf, logEvent } from "@/server/telemetry";
import { claimUpload, uploadTarget } from "@/server/upload-target";

/**
 * Multipart protocol: POST uploads with name/mime/size returns key/uploadId/partSize; PUT part
 * bytes returns etag; POST complete with parts finalizes or abort=true cancels. Synchronization
 * later supplies the referencing document. shareId selects an editable shared destination;
 * portfolioId enables quota checks through upload-target.ts and space.ts. chat names the
 * conversation of a file sent in the chat (server/chat-files.ts) and work the package one is put in
 * (server/projects/files.ts), both charged to who sends it.
 */

const start = z.object({
  name: z.string().min(1).max(MAX_FILE_NAME),
  mime: z.string().max(120),
  size: z.number().int().min(0),
  portfolioId: z.string().min(1).max(80).nullable().optional(),
  shareId: z.string().min(1).max(80).nullable().optional(),
  chat: z.string().min(1).max(80).optional(),
  work: z.string().min(1).max(80).optional(),
  /** The file of a package goes with a comment. */
  talk: z.boolean().optional(),
});

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export const Route = createFileRoute("/api/files/uploads")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const { sql, userId, profile } = await apiCaller(request);
          requirePermission(profile, PERMISSION.filesUpload, "Tu rol no permite subir archivos.");
          const raw: unknown = await readJson(request);
          const body = start.safeParse(raw);
          if (!body.success) {
            const name = (raw as { name?: unknown } | null)?.name;
            if (typeof name === "string" && name.length > MAX_FILE_NAME)
              return apiError(
                400,
                `El nombre del archivo tiene ${name.length} caracteres; el máximo es ${MAX_FILE_NAME}.`,
              );
            return apiError(400, "Se espera { name, mime, size }.");
          }
          if (uploadBlocked(body.data.name, await readExtensionRules(sql)))
            return apiError(415, blockedMessage(body.data.name));
          const max = await maxUploadBytes(sql);
          if (body.data.size > max)
            return apiError(413, `«${body.data.name}» supera el límite de ${megabytes(max)}.`);
          if (await tooLargeToScan(sql, body.data.size))
            return apiError(413, scanTooLarge(body.data.name));
          const { chat, work } = body.data;
          if (chat && work) return apiError(400, "Un archivo va a un solo sitio.");
          if (work) await workFileDoor(userId, work, body.data.talk);
          if (chat) {
            requirePermission(profile, PERMISSION.chatUse, "No tienes permiso para usar el chat.");
            await requireConversation(sql, userId, chat, true);
          }
          const target = await uploadTarget(sql, userId, chat || work ? {} : body.data);
          if (typeof target === "string") return apiError(403, target);
          const full = await checkSpace(sql, {
            ...target,
            uploaderId: userId,
            bytes: body.data.size,
          });
          if (full) return apiError(413, full);
          const key = chat
            ? newChatKey(userId)
            : work
              ? newWorkKey(userId)
              : newFileKey(target.ownerId);
          if (target.shared && body.data.shareId)
            await claimUpload(sql, {
              key,
              userId,
              shareId: body.data.shareId,
              portfolioId: target.portfolioId,
            });
          const uploadId = await startUpload(
            sql,
            key,
            body.data.mime || "application/octet-stream",
          );
          return json({ key, uploadId, partSize: PART_SIZE });
        } catch (error) {
          if (!(error instanceof Response))
            logEvent("upload.start.failed", {
              importId: importIdOf(request),
              error: error instanceof Error ? error.name : "error",
            });
          return failure(error);
        }
      },
    },
  },
});
