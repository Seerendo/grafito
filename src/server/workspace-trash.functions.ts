import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { notePurge } from "@/server/purge-audit";
import { allows, readUserProfile } from "@/server/profile";
import { mayWriteInPortfolio, sharedWith, shareForUser } from "@/server/share";
import { subtree } from "@/server/space";
import {
  deleteDoc,
  getDoc,
  listTrash,
  pushChanges,
  purgeTrash,
  restoreTrashItem,
  VaultError,
} from "@/server/vault";
import { workspaces } from "@/server/workspace";

/**
 * Editable shared deletions enter owner trash. Workspace/system administrators may inspect,
 * restore and purge authorized workspace trash; see TrashBoard.
 */

const id = z.string().min(1).max(80);
const SPACE_MANAGE = "space.manage";

async function context(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return { sql, profile, sysadmin: allows(profile, SPACE_MANAGE) };
}

/** Workspaces administered by userId, or all workspaces for system administrators. */
async function administered(userId: string) {
  const ctx = await context(userId);
  const rows = await workspaces(ctx.sql);
  const orgs = new Map(
    (await ctx.sql<{ id: string; name: string }>`select id, name from app_org`).map((org) => [
      org.id,
      org.name,
    ]),
  );
  // One query for all workspaces rather than one per workspace.
  const mine = ctx.sysadmin
    ? null
    : new Set(
        (await sharedWith(ctx.sql, userId))
          .filter((item) => item.access === "admin")
          .map((item) => item.id),
      );
  const list = rows
    .filter((row) => !mine || mine.has(row.share_id))
    .map((row) => ({
      shareId: row.share_id,
      ownerId: row.owner_id,
      name: orgs.get(row.org_id) ?? "",
    }));
  return { ...ctx, list: list.sort((a, b) => a.name.localeCompare(b.name)) };
}

export const myWorkspaceTrashes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context: auth }) => {
    const { list } = await administered(auth.userId);
    return list.map(({ shareId, name }) => ({ shareId, name }));
  });

async function ownerFor(userId: string, shareId: string) {
  const ctx = await administered(userId);
  const found = ctx.list.find((item) => item.shareId === shareId);
  return found ? { ...ctx, ownerId: found.ownerId } : null;
}

export const workspaceTrashList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const ctx = await ownerFor(auth.userId, data.shareId);
    if (!ctx) return { ok: false as const, items: [] };
    return { ok: true as const, items: await listTrash(ctx.sql, ctx.ownerId) };
  });

export const workspaceTrashRestore = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id, id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const ctx = await ownerFor(auth.userId, data.shareId);
    if (!ctx)
      return {
        ok: false as const,
        error: "Solo los administradores del espacio de trabajo pueden recuperar.",
      };
    try {
      const item = await restoreTrashItem(
        ctx.sql,
        ctx.ownerId,
        data.id,
        ctx.profile.displayName || ctx.profile.loginName,
      );
      return { ok: true as const, id: item.id, kind: item.kind };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });

export const workspaceTrashPurge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ shareId: id, ids: z.array(id).max(2000).optional() }).parse(input),
  )
  .handler(async ({ context: auth, data }) => {
    const ctx = await ownerFor(auth.userId, data.shareId);
    if (!ctx)
      return {
        ok: false as const,
        error: "Solo los administradores del espacio de trabajo pueden vaciar su papelera.",
      };
    const gone = await purgeTrash(ctx.sql, ctx.ownerId, data.ids);
    await notePurge(ctx.sql, {
      actorId: auth.userId,
      ownerId: ctx.ownerId,
      all: !data.ids,
      gone,
    });
    return { ok: true as const };
  });

/** Move an editable shared document to owner trash. */
export const deleteSharedDoc = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id, docId: id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, profile } = await context(auth.userId);
    const share = await shareForUser(sql, auth.userId, data.shareId);
    if (!share || share.kind !== "portfolio")
      return { ok: false as const, error: "No puedes eliminar aquí." };
    const doc = await getDoc(sql, share.ownerId, data.docId);
    if (
      !doc?.portfolioId ||
      !(await subtree(sql, share.ownerId, share.targetId)).includes(doc.portfolioId)
    ) {
      return { ok: false as const, error: "Ese documento no es parte de lo compartido." };
    }
    // Workspace deletion requires edit access to the document's folder, or workspace administration.
    if (!(await mayWriteInPortfolio(sql, share, auth.userId, doc.portfolioId))) {
      return { ok: false as const, error: "No puedes eliminar aquí." };
    }
    const needed = doc.kind === "file" ? PERMISSION.filesDelete : PERMISSION.notesDelete;
    if (!allows(profile, needed))
      return { ok: false as const, error: "Tu rol no puede eliminar esto." };
    await deleteDoc(sql, share.ownerId, data.docId);
    return { ok: true as const };
  });

/** Trash an editable shared portfolio and its contents while preserving the shared root itself. */
export const deleteSharedPortfolio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id, portfolioId: id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, profile } = await context(auth.userId);
    const share = await shareForUser(sql, auth.userId, data.shareId);
    if (!share || share.kind !== "portfolio")
      return { ok: false as const, error: "No puedes eliminar aquí." };
    if (
      data.portfolioId === share.targetId ||
      !(await subtree(sql, share.ownerId, share.targetId)).includes(data.portfolioId)
    ) {
      return { ok: false as const, error: "Ese portafolio no se puede eliminar aquí." };
    }
    if (!allows(profile, PERMISSION.portfoliosManage))
      return { ok: false as const, error: "Tu rol no puede eliminar portafolios." };
    const folders = await subtree(sql, share.ownerId, data.portfolioId);
    // Require access to every descendant portfolio to avoid deleting hidden content.
    for (const folder of folders) {
      if (!(await mayWriteInPortfolio(sql, share, auth.userId, folder))) {
        return { ok: false as const, error: "No puedes eliminar aquí." };
      }
    }
    const docs: string[] = [];
    for (const folder of folders) {
      const rows = await sql<{ id: string }>`
        select id from vault_doc where user_id = ${share.ownerId} and portfolio_id = ${folder} and not deleted
      `;
      docs.push(...rows.map((row) => row.id));
    }
    await pushChanges(sql, share.ownerId, {
      docs: [],
      deletedDocs: docs,
      portfolios: [],
      deletedPortfolios: folders,
    });
    return { ok: true as const };
  });
