import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { normalizeExtensions } from "@/domain/file-extensions";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import {
  blobBackend,
  configuredUploadBytes,
  defaultUploadBytes,
  setConfiguredUploadBytes,
} from "@/server/blobs";
import { tooLargeToScan } from "@/server/clamav";
import { readExtensionRules, writeExtensionRules } from "@/server/file-rules";
import { requestReindex } from "@/server/index/run";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";

/** Uploaders read the rules to skip blocked files early; security.manage changes them. */
export const extensionRules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    return readExtensionRules(sql);
  });

export const saveExtensionRules = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        upload: z.array(z.string().max(20)).max(500),
        index: z.array(z.string().max(20)).max(500),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "security.manage")) return { ok: false as const, error: "Sin permiso." };
    const before = await readExtensionRules(sql);
    const rules = {
      upload: normalizeExtensions(data.upload),
      index: normalizeExtensions(data.index),
    };
    await writeExtensionRules(sql, rules);
    // Index rules apply to stored documents too: reindex so they drop out or come back.
    if (before.index.join(",") !== rules.index.join(",")) await requestReindex(sql);
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message: `Extensiones bloqueadas: subida ${rules.upload.join(", ") || "ninguna"}; indexación ${rules.index.join(", ") || "ninguna"}`,
    });
    return { ok: true as const, rules };
  });

const MB = 1024 * 1024;

/** The largest file anyone can upload: the administrator's limit, or the server's default. */
export const uploadLimit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const configured = await configuredUploadBytes(sql);
    return { bytes: configured ?? defaultUploadBytes(), configured: configured !== null };
  });

/** security.manage sets the per-file limit; null goes back to the default. */
export const saveUploadLimit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        bytes: z
          .number()
          .int()
          .min(MB)
          .max(5 * 1024 * 1024 * MB)
          .nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "security.manage")) return { ok: false as const, error: "Sin permiso." };
    // Files kept in Postgres are read whole into memory: past 1 GB a row cannot hold them.
    if (data.bytes !== null && blobBackend() === "postgres" && data.bytes > 1024 * MB)
      return {
        ok: false as const,
        error: "Con los archivos guardados en Postgres el tope es 1 GB.",
      };
    if (data.bytes !== null && (await tooLargeToScan(sql, data.bytes)))
      return {
        ok: false as const,
        error: "El antivirus puede analizar archivos de hasta 2000 MB.",
      };
    await setConfiguredUploadBytes(sql, data.bytes);
    const bytes = data.bytes ?? defaultUploadBytes();
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message: `Tamaño máximo por archivo: ${Math.round(bytes / MB)} MB${data.bytes === null ? " (por defecto)" : ""}`,
    });
    return { ok: true as const, bytes };
  });
