import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LEVELS, parsePolicy } from "@/domain/classification";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import {
  BLOCKED,
  classifyFolder,
  docAllows,
  folderClass,
  levelLabel,
  readPolicy,
  writePolicy,
} from "@/server/classification";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { portfolioContext } from "@/server/space.functions";

const id = z.string().min(1).max(80);
const where = z.object({ portfolioId: id, shareId: id.optional() });

/** A folder's level; only who manages the folder may change it. */
export const folderClassState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const folder = await portfolioContext(context.userId, data);
    if (!folder) return { ok: false as const };
    return {
      ok: true as const,
      canManage: folder.canManage,
      ...(await folderClass(folder.sql, folder.ownerId, folder.portfolioId)),
    };
  });

export const setFolderClass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ level: z.enum(LEVELS).nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const folder = await portfolioContext(context.userId, data);
    if (!folder?.canManage) return { ok: false as const, error: "Sin permiso." };
    const { sql, ownerId, portfolioId } = folder;
    const before = await folderClass(sql, ownerId, portfolioId);
    if (before.own !== data.level) {
      await classifyFolder(sql, {
        ownerId,
        portfolioId,
        level: data.level,
        actorId: context.userId,
      });
      const profile = await readUserProfile(sql, context.userId);
      await logActivity(sql, {
        actorId: context.userId,
        actorName: profile.loginName || profile.displayName,
        area: "Seguridad",
        message: `Clasificación de la carpeta ${portfolioId}: de ${levelLabel(before.own)} a ${levelLabel(data.level)}.`,
      });
    }
    return { ok: true as const, ...(await folderClass(sql, ownerId, portfolioId)) };
  });

export const classPolicyState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "security.manage")) return { ok: false as const };
    return { ok: true as const, policy: await readPolicy(sql) };
  });

export const saveClassPolicy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => parsePolicy(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!data || !allows(profile, "security.manage"))
      return { ok: false as const, error: "Sin permiso." };
    await writePolicy(sql, data);
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message: "Cambia lo que permite cada clasificación.",
    });
    return { ok: true as const, policy: data };
  });

/** Whether one of the person's own notes may leave as a file. */
export const mayExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ docId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    return (await docAllows(sql, context.userId, data.docId, "download"))
      ? { ok: true as const }
      : { ok: false as const, error: BLOCKED.download };
  });
