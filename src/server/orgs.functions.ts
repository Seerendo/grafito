import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import { requireLease } from "@/server/lease";
import {
  createOrg,
  deleteOrg,
  moveOrg,
  orgCounts,
  orgDetail,
  orgsWithMembers,
  renameOrg,
  setOrgMember,
} from "@/server/orgs";
import { pageQuery } from "@/server/people";
import { allows, readUserProfile } from "@/server/profile";

/** Organization administration server functions. */

const id = z.string().min(1).max(80);

async function manager(userId: string) {
  const sql = await requireLease(userId);
  const actor = await readUserProfile(sql, userId);
  return { sql, actor, ok: allows(actor, "orgs.manage") };
}

async function log(
  sql: Awaited<ReturnType<typeof requireLease>>,
  actor: string,
  message: string,
  actorId: string,
) {
  await logActivity(sql, { actorId, actorName: actor, area: "Organizaciones", message });
}

const DENIED = { ok: false as const, error: "Sin permiso para administrar organizaciones." };

export const orgsState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await manager(context.userId);
    if (!ok) return { ok: false as const };
    return { ok: true as const, ...(await orgsWithMembers(sql, data)) };
  });

/** One organization, with a page of people to put in it. */
export const orgState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.extend({ id }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await manager(context.userId);
    const detail = ok ? await orgDetail(sql, data.id, data) : null;
    return detail ? { ok: true as const, ...detail } : { ok: false as const };
  });

export const createOrgFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ name: z.string().max(80), parentId: id.nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, actor, ok } = await manager(context.userId);
    if (!ok) return DENIED;
    const result = await createOrg(sql, data.name, data.parentId);
    if (result.ok)
      await log(
        sql,
        actor.loginName || actor.displayName,
        `Crea ${data.name.trim()}`,
        context.userId,
      );
    return result;
  });

export const renameOrgFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id, name: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await manager(context.userId);
    if (!ok) return DENIED;
    return renameOrg(sql, data.id, data.name);
  });

export const moveOrgFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id, parentId: id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await manager(context.userId);
    if (!ok) return DENIED;
    return moveOrg(sql, data.id, data.parentId);
  });

export const deleteOrgFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, actor, ok } = await manager(context.userId);
    if (!ok) return DENIED;
    const result = await deleteOrg(sql, data.id);
    if (!result.ok) return result;
    await log(sql, actor.loginName || actor.displayName, "Borra una organización", context.userId);
    return { ok: true as const };
  });

export const setOrgMemberFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id, userId: id, member: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const { sql, ok } = await manager(context.userId);
    if (!ok) return DENIED;
    await setOrgMember(sql, data.id, data.userId, data.member);
    return { ok: true as const, ...(await orgCounts(sql, data.id)) };
  });
