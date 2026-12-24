import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { deletePermission, PERMISSION } from "@/domain/permissions";
import { logActivity } from "@/server/audit";
import { copyItems } from "@/server/copy";
import { requireLease } from "@/server/lease";
import { deliverNotice } from "@/server/notify";
import { allows, readUserProfile, type UserProfile } from "@/server/profile";
import { mayWriteInPortfolio, shareForUser } from "@/server/share";
import { subtree } from "@/server/space";
import {
  moveToWorkspaceFolder,
  transferItems,
  transferPlace,
  transferTarget,
} from "@/server/transfer";
import { VaultError } from "@/server/vault";

/** Copy and paste, and giving what is one's own to another person. */

const id = z.string().min(1).max(80);
const items = z
  .object({ documents: z.array(id).max(1000), portfolios: z.array(id).max(1000) })
  .refine((value) => value.documents.length + value.portfolios.length > 0);

const actorOf = (profile: UserProfile) => profile.displayName || profile.loginName || "Alguien";

export const pasteItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ items, to: id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const needed = [
      PERMISSION.notesCreate,
      PERMISSION.filesUpload,
      ...(data.items.portfolios.length ? [PERMISSION.portfoliosManage] : []),
    ];
    if (!needed.every((key) => allows(profile, key)))
      return { ok: false as const, error: "Tu rol no permite copiar esto." };
    try {
      const copied = await copyItems(sql, {
        ownerId: context.userId,
        items: data.items,
        to: data.to,
        actor: actorOf(profile),
      });
      return { ok: true as const, ...copied };
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      return { ok: false as const, error: error.message };
    }
  });

export const transferVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ items, userId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    // It leaves one's vault and somebody else gets it: what deleting and sharing ask for.
    const needed = [
      PERMISSION.notesShare,
      ...(data.items.portfolios.length ? [PERMISSION.portfoliosManage] : []),
      deletePermission("markdown"),
      deletePermission("file"),
    ];
    if (!needed.every((key) => allows(profile, key)))
      return { ok: false as const, error: "Tu rol no permite transferir esto." };
    const target = data.userId === context.userId ? null : await transferTarget(sql, data.userId);
    if (!target) return { ok: false as const, error: "Ese usuario no está." };
    try {
      const given = await transferItems(sql, {
        from: context.userId,
        to: target.id,
        items: data.items,
      });
      const actorName = actorOf(profile);
      const named = given.titles.slice(0, 5).join(", ") + (given.titles.length > 5 ? "…" : "");
      await logActivity(sql, {
        actorId: context.userId,
        actorName,
        area: "Bóveda",
        message: `Transfiere a ${target.name}: ${named}`,
      });
      const notice = await deliverNotice(sql, {
        actorId: context.userId,
        actorName,
        title: named,
        path: "/",
        userIds: [target.id],
        orgIds: [],
        kind: "transfer",
      });
      return { ok: true as const, ...given, notice };
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      return { ok: false as const, error: error.message };
    }
  });

/** Move what is in one's Carpeta Personal to a folder of a workspace that one may edit. */
export const moveToWorkspace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ items, shareId: id, folderId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const { userId } = context;
    const sql = await requireLease(userId);
    const profile = await readUserProfile(sql, userId);
    // It leaves one's vault and it is new there: what deleting and creating ask for.
    const needed = [
      PERMISSION.notesCreate,
      PERMISSION.filesUpload,
      ...(data.items.portfolios.length ? [PERMISSION.portfoliosManage] : []),
      deletePermission("markdown"),
      deletePermission("file"),
    ];
    if (!needed.every((key) => allows(profile, key)))
      return { ok: false as const, error: "Tu rol no permite mover esto." };
    const share = await shareForUser(sql, userId, data.shareId);
    const workspace =
      share && share.ownerId !== userId ? await transferPlace(sql, share.ownerId) : null;
    if (
      !share ||
      !workspace ||
      share.kind !== "portfolio" ||
      !(await subtree(sql, share.ownerId, share.targetId)).includes(data.folderId) ||
      !(await mayWriteInPortfolio(sql, share, userId, data.folderId))
    )
      return { ok: false as const, error: "No puedes añadir nada a ese portafolio." };
    try {
      const moved = await moveToWorkspaceFolder(sql, {
        from: userId,
        to: share.ownerId,
        items: data.items,
        into: {
          folderId: data.folderId,
          mover: userId,
          grantMover: share.access !== "admin" && share.access !== "edit",
        },
      });
      const named = moved.titles.slice(0, 5).join(", ") + (moved.titles.length > 5 ? "…" : "");
      await logActivity(sql, {
        actorId: userId,
        actorName: actorOf(profile),
        area: "Bóveda",
        message: `Mueve al espacio de trabajo «${workspace.name}»: ${named}`,
      });
      return { ok: true as const, ...moved };
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      return { ok: false as const, error: error.message };
    }
  });
