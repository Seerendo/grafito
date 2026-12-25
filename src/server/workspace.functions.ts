import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Sql } from "@/lib/db";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { listOrgs, orgsPage } from "@/server/orgs";
import { PAGE, pageQuery, peopleBelow, peopleNames } from "@/server/people";
import { workspacesUsed } from "@/server/space-pages";
import { endUserGrant, personName } from "@/server/access-trace";
import {
  checkWorkspaceBytes,
  createWorkspace,
  orgMemberIds,
  workspaceChildren,
  workspaces,
} from "@/server/workspace";
import { isGuest } from "@/server/guests";

/**
 * Workspace administration requires space.manage for organization workspace creation, quota and
 * administrators. Workspace admins manage internal allocations and folder access separately.
 */

const SPACE_MANAGE = "space.manage";
const id = z.string().min(1).max(80);

async function sysadmin(userId: string): Promise<Sql | null> {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return allows(profile, SPACE_MANAGE) ? sql : null;
}

/**
 * Those who can administer some workspaces: the members of the organization and of those below
 * it. `null` when they are more than a page, to search them instead.
 */
async function administrators(sql: Sql, orgIds: string[]) {
  const roots = orgIds.join("\n");
  const some = await sql<{ user_id: string }>`
    with recursive tree(id) as (
      select id from app_org where id = any(string_to_array(${roots}, E'\\n'))
      union
      select c.id from app_org c join tree t on c.parent_id = t.id
    )
    select distinct m.user_id from app_org_member m join tree t on t.id = m.org_id
    limit ${PAGE + 1}
  `;
  if (some.length > PAGE) return null;
  const pairs = await sql<{ org_id: string; user_id: string }>`
    with recursive tree(root, id) as (
      select id, id from app_org where id = any(string_to_array(${roots}, E'\\n'))
      union
      select t.root, c.id from app_org c join tree t on c.parent_id = t.id
    )
    select distinct t.root as org_id, m.user_id
    from app_org_member m join tree t on t.id = m.org_id
  `;
  const people = (
    await peopleNames(
      sql,
      some.map((row) => row.user_id),
    )
  ).sort((a, b) => a.name.localeCompare(b.name));
  const inside = new Map<string, Set<string>>();
  for (const { org_id, user_id } of pairs) {
    const list = inside.get(org_id);
    if (list) list.add(user_id);
    else inside.set(org_id, new Set([user_id]));
  }
  return (orgId: string) => people.filter((person) => inside.get(orgId)?.has(person.id));
}

/** A page of the tree of organizations with their workspaces. */
export const workspaceOverview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const };
    const orgs = await listOrgs(sql);
    const { rows: shown, more } = orgsPage(orgs, data);
    const all = await workspaces(sql);
    const children = workspaceChildren(
      orgs.map((org) => ({ id: org.id, name: org.name, parent_id: org.parentId })),
      all,
    );
    const byOrg = new Map(all.map((row) => [row.org_id, row]));
    const rows = shown.flatMap((org) => byOrg.get(org.id) ?? []);
    const used = await workspacesUsed(
      sql,
      rows.map((row) => row.owner_id),
    );
    const admins = await sql<{ share_id: string; user_id: string; name: string }>`
      select g.share_id, g.user_id, u.name from share_grant g join "user" u on u.id = g.user_id
      where g.access = 'admin'
        and g.share_id = any(string_to_array(${rows.map((row) => row.share_id).join("\n")}, E'\\n'))
        and (g.expires_at is null or g.expires_at > ${Date.now()})
    `;
    const candidates = await administrators(
      sql,
      rows.map((row) => row.org_id),
    );
    return {
      ok: true as const,
      more,
      items: shown.map((org) => {
        const row = byOrg.get(org.id);
        return {
          ...org,
          workspace: row
            ? {
                bytes: row.bytes === null || row.bytes === undefined ? null : Number(row.bytes),
                /** Child organization allocations deducted from bytes. */
                given: (children.get(org.id) ?? []).reduce(
                  (sum, child) => sum + Number(child.bytes ?? 0),
                  0,
                ),
                used: used.get(row.owner_id) ?? 0,
                admins: admins
                  .filter((admin) => admin.share_id === row.share_id)
                  .map((admin) => ({ id: admin.user_id, name: admin.name?.trim() || "" })),
                /** Who can be made administrator; null when there are too many to list. */
                candidates: candidates?.(org.id) ?? null,
              }
            : null,
        };
      }),
    };
  });

/** Who can administer a workspace and does not yet: the first ones, or those searched. */
export const workspaceCandidates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ orgId: id, query: z.string().max(120).default("") }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return [];
    const admins = await sql<{ user_id: string }>`
      select g.user_id from share_grant g join workspace w on w.share_id = g.share_id
      where w.org_id = ${data.orgId} and g.access = 'admin'
        and (g.expires_at is null or g.expires_at > ${Date.now()})
    `;
    const ids = await peopleBelow(
      sql,
      data.orgId,
      data.query,
      admins.map((row) => row.user_id),
    );
    return peopleNames(sql, ids);
  });

export const createOrgWorkspace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ orgId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const, error: "Sin permiso." };
    return createWorkspace(sql, data.orgId);
  });

export const setWorkspaceSpace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ orgId: id, bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable() })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const, error: "Sin permiso." };
    const problem = await checkWorkspaceBytes(sql, data.orgId, data.bytes);
    if (problem) return { ok: false as const, error: problem };
    await sql`update workspace set bytes = ${data.bytes} where org_id = ${data.orgId}`;
    return { ok: true as const };
  });

/** Grant or revoke workspace administrator status. */
export const setWorkspaceAdmin = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ orgId: id, userId: id, admin: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await sysadmin(context.userId);
    if (!sql) return { ok: false as const, error: "Sin permiso." };
    const row = (await workspaces(sql)).find((item) => item.org_id === data.orgId);
    if (!row) return { ok: false as const, error: "Esa organización no tiene espacio de trabajo." };
    if (data.admin && !(await orgMemberIds(sql, data.orgId)).has(data.userId)) {
      return {
        ok: false as const,
        error: "Solo puede administrarlo alguien de esa organización o de sus suborganizaciones.",
      };
    }
    if (data.admin && (await isGuest(sql, data.userId)))
      return {
        ok: false as const,
        error: "Alguien de otra instancia no puede administrar un espacio de trabajo.",
      };
    if (data.admin) {
      await sql`
        insert into share_grant (share_id, user_id, access, granted_at) values (${row.share_id}, ${data.userId}, 'admin', ${Date.now()})
        on conflict (share_id, user_id) do update set access = 'admin'
      `;
    } else {
      // Retain organization-derived access if the user remains a member.
      await endUserGrant(sql, {
        ownerId: row.owner_id,
        shareId: row.share_id,
        userId: data.userId,
        endedBy: await personName(sql, context.userId),
      });
    }
    return { ok: true as const };
  });
