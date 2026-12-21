import { createServerFn } from "@tanstack/react-start";
import type { Org } from "@/domain/orgs";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Sql } from "@/lib/db";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { minioSpace } from "@/server/storage";
import { orgsPage } from "@/server/orgs";
import { pageQuery, peopleNames, peoplePage } from "@/server/people";
import { defaultUserLimit } from "@/server/space";
import { ownLimits, peopleTotals, uploadedBy, workspacesUsed } from "@/server/space-pages";
import { workspaceChildren, workspaces } from "@/server/workspace";

/**
 * Allocated-storage monitoring requires space.manage. Report environment disk, top-level
 * workspace and personal quota allocations, and usage with per-allocation details.
 */

/** File-storage disk: MinIO/S3 when configured, otherwise local volume. */
async function environmentDisk(): Promise<{
  total: number;
  available: number;
  source: string;
} | null> {
  const minio = await minioSpace();
  if (minio) return { total: minio.total, available: minio.available, source: "MinIO" };
  try {
    const { statfsSync } = await import("node:fs");
    const stat = statfsSync(".");
    const block = Number(stat.bsize);
    const total = Number(stat.blocks) * block;
    if (!Number.isFinite(total) || total <= 0) return null;
    return { total, available: Number(stat.bavail) * block, source: "Disco local" };
  } catch {
    return null;
  }
}

async function reader(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return allows(profile, "space.manage") ? sql : null;
}

type Workspace = Org & { ownerId: string; bytes: number | null; given: number };

/** Every workspace as a tree of its own: each hangs from the nearest one above it. */
async function workspaceTree(sql: Sql): Promise<Workspace[]> {
  const orgs = await sql<{
    id: string;
    name: string;
    parent_id: string | null;
  }>`select id, name, parent_id from app_org`;
  const names = new Map(orgs.map((org) => [org.id, org.name]));
  const rows = await workspaces(sql);
  const children = workspaceChildren(orgs, rows);
  const above = new Map<string, string>();
  for (const [orgId, below] of children) for (const row of below) above.set(row.org_id, orgId);
  return rows.map((row) => ({
    id: row.org_id,
    name: names.get(row.org_id) ?? "",
    parentId: above.get(row.org_id) ?? null,
    ownerId: row.owner_id,
    bytes: row.bytes === null || row.bytes === undefined ? null : Number(row.bytes),
    /** Child organization allocations deducted from bytes. */
    given: (children.get(row.org_id) ?? []).reduce(
      (sum, child) => sum + Number(child.bytes ?? 0),
      0,
    ),
  }));
}

/** The sums of the installation; the lists come apart, by pages. */
export const assignedSpaceReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await reader(context.userId);
    if (!sql) return { ok: false as const };
    const [tree, used, people, disk] = await Promise.all([
      workspaceTree(sql),
      workspacesUsed(sql, null),
      defaultUserLimit(sql).then((fallback) => peopleTotals(sql, fallback)),
      environmentDisk(),
    ]);
    const byId = new Map(tree.map((node) => [node.id, node]));
    // Count only top-level workspaces; descendants consume their allocation, and their use is
    // in that of the one at the top.
    const top = (node: Workspace): Workspace => {
      let at = node;
      for (let up = byId.get(at.parentId ?? ""); up; up = byId.get(at.parentId ?? "")) at = up;
      return at;
    };
    let workspaceAssigned = 0;
    let workspaceUsed = 0;
    let usedOfAssigned = 0;
    for (const node of tree) {
      const bytes = used.get(node.ownerId) ?? 0;
      workspaceUsed += bytes;
      if (top(node).bytes !== null) usedOfAssigned += bytes;
      if (node.parentId === null) workspaceAssigned += node.bytes ?? 0;
    }
    return {
      ok: true as const,
      disk,
      assigned: workspaceAssigned + people.assigned,
      usedOfAssigned: usedOfAssigned + people.usedOfAssigned,
      workspaces: { assigned: workspaceAssigned, used: workspaceUsed },
      users: { assigned: people.assigned, used: people.used },
    };
  });

/** A page of the tree of workspaces. */
export const assignedWorkspaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await reader(context.userId);
    if (!sql) return { ok: false as const };
    const { rows, more } = orgsPage(await workspaceTree(sql), data);
    const used = await workspacesUsed(
      sql,
      rows.map((row) => row.ownerId),
    );
    return {
      ok: true as const,
      more,
      workspaces: rows.map(({ ownerId, ...row }) => ({ ...row, used: used.get(ownerId) ?? 0 })),
    };
  });

/** A page of people, with the space each one has: their own or the default. */
export const assignedPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => pageQuery.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const sql = await reader(context.userId);
    if (!sql) return { ok: false as const };
    const { ids, more } = await peoplePage(sql, data);
    const fallback = await defaultUserLimit(sql);
    const used = await uploadedBy(sql, ids, { workspaces: false });
    const limits = await ownLimits(sql, ids);
    return {
      ok: true as const,
      more,
      people: (await peopleNames(sql, ids)).map((person) => ({
        ...person,
        limit: limits.get(person.id) ?? fallback,
        byDefault: !limits.has(person.id) && fallback !== null,
        used: used.get(person.id) ?? 0,
      })),
    };
  });
