import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import { tendFiles } from "@/server/blob-migration";
import { InvalidRecoveryCode } from "@/server/file-crypto/master-key-file";
import {
  confirmRecoveryCode,
  fileEncryptionState,
  offerRecoveryCode,
  startExisting,
} from "@/server/file-encryption";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";

/** Turning on the encryption of files requires security.manage. */

async function manager(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const note = (message: string) =>
    logActivity(sql, {
      actorId: userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message,
    });
  return { sql, allowed: allows(profile, "security.manage"), note };
}

export const fileEncryptionAdminState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, allowed } = await manager(context.userId);
    if (!allowed) return { ok: false as const };
    return { ok: true as const, ...(await fileEncryptionState(sql)) };
  });

export const showRecoveryCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, allowed, note } = await manager(context.userId);
    if (!allowed) return { ok: false as const, error: "Sin permiso." };
    const code = await offerRecoveryCode(sql);
    if (!code) return { ok: false as const, error: "El cifrado ya está activado." };
    await note("Muestra el código de recuperación de los archivos.");
    return { ok: true as const, code };
  });

export const enterRecoveryCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ code: z.string().max(400) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, allowed, note } = await manager(context.userId);
    if (!allowed) return { ok: false as const, error: "Sin permiso." };
    const before = await fileEncryptionState(sql);
    try {
      if (!(await confirmRecoveryCode(sql, data.code)))
        return { ok: false as const, error: "Ese código es de otra clave." };
    } catch (error) {
      if (error instanceof InvalidRecoveryCode) return { ok: false as const, error: error.message };
      throw error;
    }
    await note(
      before.state === "off"
        ? "Activa el cifrado de los archivos."
        : "Recupera la clave maestra de los archivos.",
    );
    return { ok: true as const };
  });

export const encryptExistingFiles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, allowed, note } = await manager(context.userId);
    if (!allowed) return { ok: false as const, error: "Sin permiso." };
    const before = await fileEncryptionState(sql);
    if (before.state !== "on" || !(await startExisting(sql)))
      return { ok: false as const, error: "No se pudo guardar." };
    if (!before.existing) await note("Empieza a cifrar los archivos anteriores.");
    // It goes on by itself, and every minute if it is cut.
    void tendFiles(sql).catch((error: unknown) => console.error("[blobs]", error));
    return { ok: true as const };
  });
