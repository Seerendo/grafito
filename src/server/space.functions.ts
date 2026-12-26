import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import type { Document } from "@/domain/vault/types";
import { FOLDER_COLORS } from "@/domain/vault/folder-colors";
import { MAX_FILE_NAME, MAX_FOLDER_NAME } from "@/domain/vault/upload-names";
import type { Sql } from "@/lib/db";
import { notice } from "@/server/notices";
import { outsideRule } from "@/server/classification";
import { requireLease } from "@/server/lease";
import { outsideRefusal } from "@/server/share-access";
import { downloadRules, setDownload } from "@/server/workspace-download";
import { allows, isSystemAdmin, readUserProfile, systemAdminIds } from "@/server/profile";
import { blobSize } from "@/server/blobs";
import {
  portfolioAccess,
  portfolioMembers,
  setGrantAccess,
  shareForUser,
  type ShareAccess,
} from "@/server/share";
import {
  checkShares,
  checkSpace,
  DEFAULT_USER_KEY,
  defaultUserLimit,
  memberLimits,
  portfolioLimit,
  portfolioUsage,
  subtree,
  userLimit,
} from "@/server/space";
import { pageQuery, peopleNames, peoplePage } from "@/server/people";
import { ownLimits, portfolioSpaces, uploadedBy } from "@/server/space-pages";
import { mayUpload, uploadTarget } from "@/server/upload-target";
import {
  checkWorkspaceBytes,
  copyWorkspaceAccess,
  grantFolderCreator,
  grantWorkspaceFolders,
  liveSubtree,
  setWorkspaceDefault,
  workspaceDefault,
  workspaceAudience,
  workspaceByOwner,
  workspaceReach,
} from "@/server/workspace";
import {
  createNote,
  createPortfolio,
  getDoc,
  nextRevision,
  pushChanges,
  VaultError,
} from "@/server/vault";

/**
 * Portfolio owners/admins and space.manage administrators allocate member storage and
 * permissions. Only system administrators set personal limits and the total of a workspace; its
 * administrators set those of the folders inside. Also supports creation within editable shared
 * portfolios.
 */

const SPACE_MANAGE = "space.manage";
const id = z.string().min(1).max(80);
const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
/** Owned portfolio or shareId-scoped shared portfolio. */
const where = z.object({ portfolioId: id, shareId: id.optional() });

type Context = {
  sql: Sql;
  ownerId: string;
  portfolioId: string;
  /** May allocate member storage and change access. */
  canManage: boolean;
  /** May set any limit, of portfolios and of people. */
  sysadmin: boolean;
};

export async function portfolioContext(
  userId: string,
  input: { portfolioId: string; shareId?: string },
): Promise<Context | null> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const sysadmin = allows(profile, SPACE_MANAGE);
  if (!input.shareId) {
    const rows = await sql<{ id: string }>`
      select id from vault_portfolio where user_id = ${userId} and id = ${input.portfolioId} and not deleted limit 1
    `;
    return rows[0]
      ? { sql, ownerId: userId, portfolioId: input.portfolioId, canManage: true, sysadmin }
      : null;
  }
  const share = await shareForUser(sql, userId, input.shareId);
  if (!share || share.kind !== "portfolio") return null;
  if (!(await subtree(sql, share.ownerId, share.targetId)).includes(input.portfolioId)) return null;
  const access = await portfolioAccess(sql, share.ownerId, input.portfolioId, userId);
  if (!access) return null;
  return {
    sql,
    ownerId: share.ownerId,
    portfolioId: input.portfolioId,
    canManage: access === "admin" || sysadmin,
    sysadmin,
  };
}

/**
 * Who sets the limit of a portfolio: a system administrator and, inside a workspace, whoever
 * administers it. The workspace's own total (its root) comes from the system administrator.
 */
function maySetLimit(
  context: Context,
  workspace: { root_portfolio_id: string } | null | undefined,
): boolean {
  if (context.sysadmin) return true;
  return Boolean(
    workspace && context.canManage && workspace.root_portfolio_id !== context.portfolioId,
  );
}

export type SpaceMember = {
  userId: string;
  name: string;
  loginName: string;
  access: ShareAccess | "owner" | "none";
  orgName: string | null;
  /** Recipient access is editable for direct invitees, not the owner. */
  accessEditable: boolean;
  shareId: string | null;
  used: number;
  limit: number | null;
  /** A system administrator: no per-person space applies (see isSystemAdmin). */
  exempt?: boolean;
  /**
   * In a workspace folder, their own access: "none" leaves them out of what the organization
   * sees, null follows the organization's default.
   */
  own?: "read" | "edit" | "none" | null;
  /** In a workspace folder: whether they may download what is in it. */
  download?: boolean;
};

async function describePortfolio(context: Context, userId: string) {
  const described = await describeMembers(context, userId);
  const admins = await systemAdminIds(context.sql);
  return {
    ...described,
    members: described.members.map((member) =>
      admins.has(member.userId) ? { ...member, exempt: true, limit: null } : member,
    ),
  };
}

async function describeMembers(context: Context, userId: string) {
  const { sql, ownerId, portfolioId } = context;
  const names = await sql<{
    name: string;
  }>`select name from vault_portfolio where user_id = ${ownerId} and id = ${portfolioId} limit 1`;
  const usage = await portfolioUsage(
    sql,
    ownerId,
    portfolioId,
    await outsideRule(sql, ownerId, userId),
  );
  const limits = await memberLimits(sql, ownerId, portfolioId);
  const limit = await portfolioLimit(sql, ownerId, portfolioId);
  const workspace = await workspaceByOwner(sql, ownerId);
  const base = {
    name: names[0]?.name ?? "",
    used: usage.total,
    limit,
    canManage: context.canManage,
    canSetLimit: maySetLimit(context, workspace),
    workspace: Boolean(workspace),
    /** Whether everyone may download what they read here, unless set per person. */
    orgDownload: true,
    /** What everyone in the workspace's organization has here, unless set per person. */
    orgAccess: workspace ? await workspaceDefault(sql, ownerId, portfolioId) : null,
    /** Whether this folder's access also goes to its subfolders, how many there are, and how many
     * documents inside have an access of their own. */
    ...(workspace && context.canManage
      ? await workspaceReach(sql, ownerId, portfolioId)
      : { replicated: false, subfolders: 0, ownDocuments: 0 }),
  };
  // Non-admin workspace members cannot inspect the access roster.
  if (workspace && !context.canManage) return { ...base, members: [] as SpaceMember[] };
  if (workspace && context.canManage) {
    const audience = await workspaceAudience(sql, workspace.org_id, ownerId, portfolioId);
    const rules = await downloadRules(sql, ownerId, null);
    const members: SpaceMember[] = audience.map((person) => ({
      userId: person.userId,
      name: person.name,
      loginName: person.loginName,
      access: person.admin ? "admin" : (person.access ?? "none"),
      own: person.own,
      download: person.admin || rules.of(portfolioId, person.userId),
      orgName: null,
      accessEditable: !person.admin,
      shareId: null,
      used: usage.byUser.get(person.userId) ?? 0,
      limit: limits.get(person.userId) ?? null,
    }));
    for (const [uploader, used] of usage.byUser) {
      if (members.some((member) => member.userId === uploader) || uploader === ownerId) continue;
      const row = await sql<{
        name: string;
      }>`select name from "user" where id = ${uploader} limit 1`;
      members.push({
        userId: uploader,
        name: row[0]?.name?.trim() || "",
        loginName: "",
        access: "none",
        orgName: null,
        accessEditable: false,
        shareId: null,
        used,
        limit: limits.get(uploader) ?? null,
      });
    }
    return { ...base, orgDownload: rules.of(portfolioId, null), members };
  }
  const owner = await sql<{ name: string }>`select name from "user" where id = ${ownerId} limit 1`;
  const shared = await portfolioMembers(sql, ownerId, portfolioId);
  const members: SpaceMember[] = [
    {
      userId: ownerId,
      name: owner[0]?.name?.trim() || "",
      loginName: "",
      access: "owner",
      orgName: null,
      accessEditable: false,
      shareId: null,
      used: usage.byUser.get(ownerId) ?? 0,
      limit: limits.get(ownerId) ?? null,
    },
    ...shared.map((member) => ({
      userId: member.userId,
      name: member.name,
      loginName: member.loginName,
      access: member.access,
      orgName: member.orgName,
      // Organization-derived recipients may receive direct overrides.
      accessEditable: true,
      shareId: member.shareId,
      used: usage.byUser.get(member.userId) ?? 0,
      limit: limits.get(member.userId) ?? null,
    })),
  ];
  // Former recipients' uploads still consume storage after access is removed.
  for (const [uploader, used] of usage.byUser) {
    if (members.some((member) => member.userId === uploader) || uploader === ownerId) continue;
    const row = await sql<{ name: string }>`select name from "user" where id = ${uploader} limit 1`;
    members.push({
      userId: uploader,
      name: row[0]?.name?.trim() || "",
      loginName: "",
      access: "read",
      orgName: null,
      accessEditable: false,
      shareId: null,
      used,
      limit: limits.get(uploader) ?? null,
    });
  }
  const mine = members.find((member) => member.userId === userId);
  return {
    ...base,
    // Without administration permission, expose only the caller's allocation.
    members: context.canManage ? members : mine ? [mine] : [],
  };
}

export const portfolioSpace = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx) return { ok: false as const };
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

export const setMemberSpace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ userId: id, bytes }).parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    if (data.bytes !== null && (await isSystemAdmin(ctx.sql, data.userId)))
      return { ok: false as const, error: ADMIN_NO_LIMIT };
    const limits = await memberLimits(ctx.sql, ctx.ownerId, ctx.portfolioId);
    if (data.bytes === null) limits.delete(data.userId);
    else limits.set(data.userId, data.bytes);
    const problem = checkShares(
      await portfolioLimit(ctx.sql, ctx.ownerId, ctx.portfolioId),
      limits,
    );
    if (problem) return { ok: false as const, error: problem };
    if (data.bytes === null) {
      await ctx.sql`
        delete from space_member where owner_id = ${ctx.ownerId} and portfolio_id = ${ctx.portfolioId} and user_id = ${data.userId}
      `;
    } else {
      await ctx.sql`
        insert into space_member (owner_id, portfolio_id, user_id, bytes)
        values (${ctx.ownerId}, ${ctx.portfolioId}, ${data.userId}, ${data.bytes})
        on conflict (owner_id, portfolio_id, user_id) do update set bytes = excluded.bytes
      `;
    }
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

export const setMemberAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({ userId: id, memberShareId: id, access: z.enum(["read", "edit", "admin"]) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    // Workspace access is per folder through setWorkspaceAccess, not whole-share access.
    if (await workspaceByOwner(ctx.sql, ctx.ownerId)) {
      return { ok: false as const, error: "En un espacio de trabajo el acceso se da por carpeta." };
    }
    // Restrict changes to shares covering this portfolio.
    const member = (await portfolioMembers(ctx.sql, ctx.ownerId, ctx.portfolioId)).find(
      (item) => item.userId === data.userId && item.shareId === data.memberShareId,
    );
    if (!member) return { ok: false as const, error: "Ese usuario no tiene acceso aquí." };
    // Someone who administers a folder through a share may change shares of that folder or
    // below it, not a share of a folder above, which would reach its siblings (GRAF-22).
    if (ctx.ownerId !== context.userId && !ctx.sysadmin) {
      const target = await ctx.sql<{ target_id: string }>`
        select target_id from share_item where id = ${data.memberShareId} and owner_id = ${ctx.ownerId} limit 1
      `;
      const below = await subtree(ctx.sql, ctx.ownerId, ctx.portfolioId);
      if (!target[0] || !below.includes(target[0].target_id))
        return {
          ok: false as const,
          error: "Ese acceso viene de un portafolio superior; cámbialo desde allí.",
        };
    }
    const refused = await outsideRefusal(
      ctx.sql,
      context.userId,
      data.userId,
      member.access,
      data.access,
    );
    if (refused) return { ok: false as const, error: refused };
    await setGrantAccess(ctx.sql, data.memberShareId, data.userId, data.access);
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

/** Set a user's workspace portfolio access, optionally propagating to everything inside. */
export const setWorkspaceAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({
        userId: id,
        // null: their own access goes and they follow the organization (or see nothing);
        // "none": without access here, whatever the organization has.
        access: z.enum(["none", "read", "edit"]).nullable(),
        replicate: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    const workspace = await workspaceByOwner(ctx.sql, ctx.ownerId);
    if (!workspace)
      return { ok: false as const, error: "Este portafolio no es de un espacio de trabajo." };
    const audience = await workspaceAudience(
      ctx.sql,
      workspace.org_id,
      ctx.ownerId,
      ctx.portfolioId,
    );
    const person = audience.find((item) => item.userId === data.userId);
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
    // Read from the table: folders an upload made a moment ago are already there, and those it
    // makes afterwards inherit the access (migration 0065).
    const ids = data.replicate
      ? await liveSubtree(ctx.sql, ctx.ownerId, ctx.portfolioId)
      : [ctx.portfolioId];
    await grantWorkspaceFolders(
      ctx.sql,
      ctx.ownerId,
      ids,
      data.userId,
      data.access,
      data.replicate,
    );
    if ((data.access === "read" || data.access === "edit") && person.access === null) {
      const [names] = await ctx.sql<{ who: string; folder: string }>`
        select (select name from "user" where id = ${context.userId}) as who, name as folder
        from vault_portfolio where user_id = ${ctx.ownerId} and id = ${ctx.portfolioId}
      `;
      if (names)
        await notice(ctx.sql, {
          kind: "share",
          actorId: context.userId,
          actor: names.who,
          title: names.folder,
          people: [data.userId],
          target: { item: { kind: "portfolio", ownerId: ctx.ownerId, id: ctx.portfolioId } },
        });
    }
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

/**
 * Give everyone in the workspace's organization (and its sub-organizations) one access to a
 * folder, instead of person by person; null removes it. See setWorkspaceDefault for what each
 * person's own access does.
 */
export const setWorkspaceOrgAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where
      .extend({ access: z.enum(["read", "edit"]).nullable(), replicate: z.boolean() })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    if (!(await workspaceByOwner(ctx.sql, ctx.ownerId)))
      return { ok: false as const, error: "Este portafolio no es de un espacio de trabajo." };
    const ids = data.replicate
      ? await liveSubtree(ctx.sql, ctx.ownerId, ctx.portfolioId)
      : [ctx.portfolioId];
    await setWorkspaceDefault(ctx.sql, ctx.ownerId, ids, data.access, data.replicate);
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

/** Whether a person, or everyone (null), may download what is in this folder and inside it. */
export const setWorkspaceDownload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ userId: id.nullable(), allowed: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    const workspace = await workspaceByOwner(ctx.sql, ctx.ownerId);
    if (!workspace)
      return { ok: false as const, error: "Este portafolio no es de un espacio de trabajo." };
    if (data.userId) {
      const audience = await workspaceAudience(
        ctx.sql,
        workspace.org_id,
        ctx.ownerId,
        ctx.portfolioId,
      );
      const person = audience.find((item) => item.userId === data.userId);
      if (!person) return { ok: false as const, error: "Esa persona no es de la organización." };
      if (person.admin)
        return { ok: false as const, error: "Los administradores ya ven todo el espacio." };
    }
    await setDownload(ctx.sql, {
      ownerId: ctx.ownerId,
      portfolioId: ctx.portfolioId,
      userId: data.userId,
      allowed: data.allowed,
    });
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

/**
 * Give every folder inside this one exactly its permissions, also those created before, and
 * every document in them and in this one their folder's.
 */
export const replicateWorkspaceAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const ctx = await portfolioContext(context.userId, data);
    if (!ctx?.canManage) return { ok: false as const, error: "No administras este portafolio." };
    if (!(await workspaceByOwner(ctx.sql, ctx.ownerId)))
      return { ok: false as const, error: "Este portafolio no es de un espacio de trabajo." };
    await copyWorkspaceAccess(
      ctx.sql,
      ctx.ownerId,
      await liveSubtree(ctx.sql, ctx.ownerId, ctx.portfolioId),
    );
    return { ok: true as const, ...(await describePortfolio(ctx, context.userId)) };
  });

export const setPortfolioSpace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.extend({ bytes, ownerId: id.optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const refused = {
      ok: false as const,
      error: "Solo el administrador del sistema pone este espacio.",
    };
    // Administration supplies owner identity; portfolio views supply the share.
    if (data.ownerId && !allows(await readUserProfile(sql, context.userId), SPACE_MANAGE))
      return refused;
    const ctx: Context | null = data.ownerId
      ? {
          sql,
          ownerId: data.ownerId,
          portfolioId: data.portfolioId,
          canManage: true,
          sysadmin: true,
        }
      : await portfolioContext(context.userId, data);
    if (!ctx) return { ok: false as const, error: "Ese portafolio no existe." };
    const workspace = await workspaceByOwner(sql, ctx.ownerId);
    if (!maySetLimit(ctx, workspace)) return refused;
    // Workspace root quota comes from the workspace allocation.
    if (workspace && workspace.root_portfolio_id === ctx.portfolioId) {
      const problem = await checkWorkspaceBytes(sql, workspace.org_id, data.bytes);
      if (problem) return { ok: false as const, error: problem };
      await sql`update workspace set bytes = ${data.bytes} where org_id = ${workspace.org_id}`;
      return { ok: true as const };
    }
    const problem = checkShares(data.bytes, await memberLimits(sql, ctx.ownerId, ctx.portfolioId));
    if (problem) return { ok: false as const, error: problem };
    if (data.bytes === null) {
      await sql`delete from space_portfolio where owner_id = ${ctx.ownerId} and portfolio_id = ${ctx.portfolioId}`;
    } else {
      await sql`
        insert into space_portfolio (owner_id, portfolio_id, bytes) values (${ctx.ownerId}, ${ctx.portfolioId}, ${data.bytes})
        on conflict (owner_id, portfolio_id) do update set bytes = excluded.bytes
      `;
    }
    return { ok: true as const };
  });

// Storage administration.

async function sysadmin(userId: string): Promise<Sql | null> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return allows(profile, SPACE_MANAGE) ? sql : null;
}

const ADMIN_NO_LIMIT = "Un administrador del sistema no tiene tope de espacio por persona.";

/** The personal space everybody has, and that of a page of people. */
export const userSpaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const };
    const { ids, more } = await peoplePage(sql, data);
    const used = await uploadedBy(sql, ids);
    const limits = await ownLimits(sql, ids);
    const admins = await systemAdminIds(sql);
    return {
      ok: true as const,
      more,
      defaultLimit: await defaultUserLimit(sql),
      users: (await peopleNames(sql, ids)).map((person) => ({
        ...person,
        used: used.get(person.id) ?? 0,
        exempt: admins.has(person.id),
        limit: admins.has(person.id) ? null : (limits.get(person.id) ?? null),
      })),
    };
  });

/** A page of people's portfolios. Those of workspaces are managed in workspace administration. */
export const portfolioSpacesPage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const };
    return { ok: true as const, ...(await portfolioSpaces(sql, data)) };
  });

export const setUserSpace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: id, bytes }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const };
    if (data.bytes !== null && (await isSystemAdmin(sql, data.userId)))
      return { ok: false as const, error: ADMIN_NO_LIMIT };
    if (data.bytes === null) await sql`delete from space_user where user_id = ${data.userId}`;
    else {
      await sql`
        insert into space_user (user_id, bytes) values (${data.userId}, ${data.bytes})
        on conflict (user_id) do update set bytes = excluded.bytes
      `;
    }
    return { ok: true as const };
  });

export const setDefaultUserSpace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ bytes }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const };
    if (data.bytes === null) await sql`delete from app_setting where key = ${DEFAULT_USER_KEY}`;
    else {
      await sql`
        insert into app_setting (key, value) values (${DEFAULT_USER_KEY}, ${String(data.bytes)})
        on conflict (key) do update set value = excluded.value
      `;
    }
    return { ok: true as const };
  });

/** Personal storage usage for account screens and upload notices. */
export const mySpace = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const { userUsage } = await import("@/server/space");
    return {
      used: await userUsage(sql, context.userId),
      limit: (await userLimit(sql, context.userId)).bytes,
    };
  });

// Create content in editable shared portfolios or granted workspace folders.

async function writer(userId: string, shareId: string, portfolioId: string | null) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const share = await shareForUser(sql, userId, shareId);
  if (!share || share.kind !== "portfolio") return null;
  const target = await uploadTarget(sql, userId, { shareId, portfolioId });
  if (typeof target === "string") return null;
  return { sql, profile, target, share };
}

export const createSharedNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ shareId: id, portfolioId: id.nullable(), title: z.string().trim().max(200) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await writer(context.userId, data.shareId, data.portfolioId);
    if (!ctx || !allows(ctx.profile, PERMISSION.notesCreate))
      return { ok: false as const, error: "No puedes crear notas aquí." };
    try {
      const doc = await createNote(ctx.sql, ctx.target.ownerId, {
        title: data.title || "Sin título",
        content: "",
        portfolioId: ctx.target.portfolioId,
        actor: ctx.profile.displayName || ctx.profile.loginName,
      });
      return { ok: true as const, id: doc.id };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof VaultError ? error.message : "No se pudo crear la nota.",
      };
    }
  });

export const addSharedFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        portfolioId: id.nullable(),
        key: z.string().min(1).max(200),
        name: z.string().trim().min(1).max(MAX_FILE_NAME),
        mime: z.string().max(120),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await writer(context.userId, data.shareId, data.portfolioId);
    if (!ctx || !allows(ctx.profile, PERMISSION.filesUpload))
      return { ok: false as const, error: "No puedes subir archivos aquí." };
    // The key must be one this person started for this very portfolio (GRAF-23).
    if (!(await mayUpload(ctx.sql, context.userId, data.key, data.shareId, ctx.target.portfolioId)))
      return { ok: false as const, error: "Esa subida no es tuya." };
    const size = await blobSize(ctx.sql, data.key);
    if (size === null) return { ok: false as const, error: "El archivo no llegó al servidor." };
    const full = await checkSpace(ctx.sql, {
      ...ctx.target,
      uploaderId: context.userId,
      bytes: size,
    });
    if (full) return { ok: false as const, error: full };
    const actor = ctx.profile.displayName || ctx.profile.loginName;
    const now = Date.now();
    const doc: Document = {
      id: crypto.randomUUID(),
      title: data.name.replace(/\.[^.]+$/, "") || data.name,
      kind: "file",
      portfolioId: ctx.target.portfolioId,
      content: "",
      file: { name: data.name, mime: data.mime || "application/octet-stream", key: data.key, size },
      links: [],
      pinned: false,
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      updatedBy: actor,
    };
    await pushChanges(ctx.sql, ctx.target.ownerId, {
      docs: [doc],
      deletedDocs: [],
      portfolios: [],
      deletedPortfolios: [],
    });
    // Charge storage to the uploader rather than the portfolio owner.
    await ctx.sql`update vault_doc set uploaded_by = ${context.userId} where user_id = ${ctx.target.ownerId} and id = ${doc.id}`;
    return (await getDoc(ctx.sql, ctx.target.ownerId, doc.id))
      ? { ok: true as const, id: doc.id }
      : { ok: false as const, error: "No se pudo guardar el archivo." };
  });

export const createSharedPortfolio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        parentId: id.nullable(),
        name: z.string().trim().min(1).max(MAX_FOLDER_NAME),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await writer(context.userId, data.shareId, data.parentId);
    if (!ctx || !allows(ctx.profile, PERMISSION.portfoliosManage)) {
      return { ok: false as const, error: "No puedes crear portafolios aquí." };
    }
    try {
      const portfolio = await createPortfolio(ctx.sql, ctx.target.ownerId, {
        name: data.name,
        parentId: ctx.target.portfolioId,
      });
      // Users without full workspace visibility must receive access to newly created content.
      if (ctx.share.access !== "admin" && ctx.share.access !== "edit") {
        const workspace = await workspaceByOwner(ctx.sql, ctx.target.ownerId);
        if (workspace)
          await grantFolderCreator(ctx.sql, ctx.target.ownerId, portfolio.id, context.userId);
      }
      return { ok: true as const, id: portfolio.id };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof VaultError ? error.message : "No se pudo crear el portafolio.",
      };
    }
  });

/** The colour of a folder of a workspace, for whoever may write in it; all see the same one. */
export const colorSharedPortfolio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ shareId: id, portfolioId: id, color: z.enum(FOLDER_COLORS) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const ctx = await writer(context.userId, data.shareId, data.portfolioId);
    if (
      !ctx ||
      !allows(ctx.profile, PERMISSION.portfoliosManage) ||
      !(await workspaceByOwner(ctx.sql, ctx.target.ownerId))
    )
      return { ok: false as const, error: "No puedes cambiar esa carpeta." };
    const { sql, target } = ctx;
    await sql`
      update vault_portfolio set color = ${data.color}, rev = ${await nextRevision(sql, target.ownerId)}
      where user_id = ${target.ownerId} and id = ${target.portfolioId} and not deleted
    `;
    return { ok: true as const };
  });
