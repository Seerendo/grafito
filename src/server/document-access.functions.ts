import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import type { FolderLevel, OwnLevel } from "@/domain/workspace-view";
import { requireLease } from "@/server/lease";
import { shareForUser } from "@/server/share";
import { outsideRefusal } from "@/server/share-access";
import { withSigningCopies } from "@/server/signature-copy";
import { portfolioContext } from "@/server/space.functions";
import { getDoc } from "@/server/vault";
import {
  clearDocumentAccess,
  documentDefault,
  setDocumentAccess,
  setDocumentDefault,
  workspaceAudience,
  workspaceByOwner,
  workspaceDefault,
} from "@/server/workspace";

/**
 * Permissions of one document of a workspace, apart from its folder's. Only for whoever runs
 * the workspace. See workspace-access.ts.
 */

const id = z.string().min(1).max(80);
const where = z.object({ shareId: id, docId: id });
const level = z.enum(["none", "read", "edit"]).nullable();

const DENIED = "Solo los administradores del espacio de trabajo cambian los permisos.";

async function documentContext(userId: string, input: { shareId: string; docId: string }) {
  const sql = await requireLease(userId);
  const share = await shareForUser(sql, userId, input.shareId);
  const doc = share ? await getDoc(sql, share.ownerId, input.docId) : null;
  if (!share || !doc?.portfolioId) return null;
  const folder = await portfolioContext(userId, {
    portfolioId: doc.portfolioId,
    shareId: input.shareId,
  });
  if (!folder?.canManage) return null;
  const workspace = await workspaceByOwner(sql, folder.ownerId);
  return workspace ? { sql, ownerId: folder.ownerId, doc, folder, workspace } : null;
}

type Context = NonNullable<Awaited<ReturnType<typeof documentContext>>>;

export type DocumentMember = {
  userId: string;
  name: string;
  loginName: string;
  /** Runs the workspace: sees and edits everything. */
  admin: boolean;
  access: FolderLevel | null;
  /** Their own access to this document; null: it comes from inherited. */
  own: OwnLevel | null;
  /** What they have without their own: the document's for everyone, else the folder's. */
  inherited: FolderLevel | null;
};

async function describe(context: Context) {
  const { sql, ownerId, doc, folder, workspace } = context;
  const [names, orgAccess, folderOrgAccess, people] = await Promise.all([
    sql<{ name: string }>`
      select name from vault_portfolio where user_id = ${ownerId} and id = ${folder.portfolioId}
    `,
    documentDefault(sql, ownerId, doc.id),
    workspaceDefault(sql, ownerId, folder.portfolioId),
    workspaceAudience(sql, workspace.org_id, ownerId, folder.portfolioId, doc.id),
  ]);
  const members: DocumentMember[] = people.map((person) => ({
    userId: person.userId,
    name: person.name,
    loginName: person.loginName,
    admin: person.admin,
    access: person.access,
    own: person.own,
    inherited: person.inherited,
  }));
  return {
    title: doc.title,
    folder: names[0]?.name ?? "",
    /** What everyone has in this document; null: what the folder gives. */
    orgAccess,
    folderOrgAccess,
    members,
  };
}

export type DocumentAccessState = Awaited<ReturnType<typeof describe>>;

export const documentAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await documentContext(context.userId, data);
    if (!ctx) return { ok: false as const, error: DENIED };
    return { ok: true as const, ...(await describe(ctx)) };
  });

/** One person's access to the document; null: the same as the rest again. */
export const setDocumentPersonAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ userId: id, access: level }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await documentContext(context.userId, data);
    if (!ctx) return { ok: false as const, error: DENIED };
    const person = (await describe(ctx)).members.find((item) => item.userId === data.userId);
    if (!person) return { ok: false as const, error: "Esa persona no es de la organización." };
    if (person.admin)
      return { ok: false as const, error: "Los administradores ya ven todo el espacio." };
    const refused = await outsideRefusal(
      ctx.sql,
      context.userId,
      data.userId,
      person.access,
      data.access,
    );
    if (refused) return { ok: false as const, error: refused };
    const ids = await withSigningCopies(ctx.sql, ctx.ownerId, ctx.doc.id);
    await setDocumentAccess(ctx.sql, ctx.ownerId, ids, data.userId, data.access);
    return { ok: true as const, ...(await describe(ctx)) };
  });

/** Everyone's access to the document, save who has their own; null: the folder's again. */
export const setDocumentOrgAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ access: level }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await documentContext(context.userId, data);
    if (!ctx) return { ok: false as const, error: DENIED };
    const ids = await withSigningCopies(ctx.sql, ctx.ownerId, ctx.doc.id);
    await setDocumentDefault(ctx.sql, ctx.ownerId, ids, data.access);
    return { ok: true as const, ...(await describe(ctx)) };
  });

/** Back to the folder's permissions, for everyone. */
export const followFolderAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await documentContext(context.userId, data);
    if (!ctx) return { ok: false as const, error: DENIED };
    const ids = await withSigningCopies(ctx.sql, ctx.ownerId, ctx.doc.id);
    await clearDocumentAccess(ctx.sql, ctx.ownerId, ids);
    return { ok: true as const, ...(await describe(ctx)) };
  });
