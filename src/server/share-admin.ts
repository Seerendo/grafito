import { randomBytes, randomUUID } from "node:crypto";
import { closeAppLinks, personName } from "./access-trace.ts";
import type { Sql } from "../lib/db.ts";
import {
  ACCESS_RANK,
  memberLevel,
  type MemberAccess,
  type ShareKind,
  type ShareTarget,
} from "../domain/share.ts";

/**
 * Sharing run by organizations' administrators (migration 0074): what each person of an
 * organization gets of what was shared with it, a folder published with all it holds, and the
 * items a public folder link leaves out. Relative imports: the server tests load it in PGlite.
 */

type Granted = Exclude<MemberAccess, "none">;

function isGranted(value: unknown): value is Granted {
  return value === "read" || value === "edit" || value === "admin";
}

function isMember(value: unknown): value is MemberAccess {
  return value === "none" || isGranted(value);
}

const list = (ids: readonly string[]) => ids.join("\n");

/**
 * The organizations a person administers: those whose workspace they run (an 'admin' grant on
 * its share), and every one for a system administrator.
 */
export async function administeredOrgs(
  sql: Sql,
  userId: string,
  systemAdmin: boolean,
): Promise<string[]> {
  if (systemAdmin)
    return (await sql<{ id: string }>`select id from app_org order by name`).map((row) => row.id);
  const rows = await sql<{ org_id: string }>`
    select w.org_id from workspace w
    join share_grant g on g.share_id = w.share_id
    where g.user_id = ${userId} and g.access = 'admin'
      and (g.expires_at is null or g.expires_at > ${Date.now()})
  `;
  return rows.map((row) => row.org_id);
}

export type OrgShare = {
  shareId: string;
  orgId: string;
  orgName: string;
  kind: ShareKind;
  title: string;
  ownerName: string;
  /** What the organization was given. */
  access: Granted;
  /** What its people get unless they have their own; null, the same as the organization. */
  memberAccess: MemberAccess | null;
  expiresAt: number | null;
};

/**
 * What was shared with these organizations (not their own workspaces, whose folders have their
 * own permissions), still in force.
 */
export async function orgShares(
  sql: Sql,
  orgIds: readonly string[],
  only?: { shareId: string; orgId: string },
): Promise<OrgShare[]> {
  if (orgIds.length === 0) return [];
  const rows = await sql<{
    share_id: string;
    org_id: string;
    org_name: string;
    kind: ShareKind;
    title: string;
    owner_name: string | null;
    access: string | null;
    member_access: string | null;
    expires_at: unknown;
  }>`
    select g.share_id, g.org_id, o.name as org_name, s.kind, s.title, u.name as owner_name,
      coalesce(g.access, s.access) as access, g.member_access, g.expires_at
    from share_org_grant g
    join share_item s on s.id = g.share_id
    join app_org o on o.id = g.org_id
    left join "user" u on u.id = s.owner_id
    where s.visibility = 'shared'
      and g.org_id = any(string_to_array(${list(orgIds)}, E'\\n'))
      and (g.expires_at is null or g.expires_at > ${Date.now()})
      and not exists (select 1 from workspace w where w.share_id = s.id)
      and (${only?.shareId ?? null}::text is null or (g.share_id = ${only?.shareId ?? null} and g.org_id = ${only?.orgId ?? null}))
    order by o.name, s.title
  `;
  return rows.map((row) => ({
    shareId: row.share_id,
    orgId: row.org_id,
    orgName: row.org_name,
    kind: row.kind,
    title: row.title,
    ownerName: row.owner_name?.trim() || "Alguien",
    access: isGranted(row.access) ? row.access : "read",
    memberAccess: isMember(row.member_access) ? row.member_access : null,
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
  }));
}

/** Whether a person is of the organization or of one inside it (who the grant reaches). */
export async function reachedBy(sql: Sql, orgId: string, userId: string): Promise<boolean> {
  const rows = await sql<{ user_id: string }>`
    with recursive tree(id) as (
      select id from app_org where id = ${orgId}
      union
      select c.id from app_org c join tree t on c.parent_id = t.id
    )
    select m.user_id from app_org_member m join tree t on t.id = m.org_id
    where m.user_id = ${userId} limit 1
  `;
  return rows.length > 0;
}

/** What each of these people has of the share through the organization, and their own row. */
export async function orgShareMembers(
  sql: Sql,
  grant: OrgShare,
  userIds: readonly string[],
): Promise<{ userId: string; own: MemberAccess | null; level: MemberAccess }[]> {
  const rows = await sql<{ user_id: string; access: string }>`
    select user_id, access from share_org_member
    where share_id = ${grant.shareId} and org_id = ${grant.orgId}
      and user_id = any(string_to_array(${list(userIds)}, E'\\n'))
  `;
  const own = new Map(
    rows.filter((row) => isMember(row.access)).map((row) => [row.user_id, row.access]),
  );
  return userIds.map((userId) => {
    const mine = (own.get(userId) as MemberAccess | undefined) ?? null;
    return { userId, own: mine, level: memberLevel(grant.access, grant.memberAccess, mine) };
  });
}

type Done = { ok: true } | { ok: false; error: string };

function tooMuch(asked: MemberAccess | null, granted: Granted): boolean {
  return asked !== null && ACCESS_RANK[asked] > ACCESS_RANK[granted];
}

const TOO_MUCH = "No puedes dar más de lo que se compartió con la organización.";
const GONE = "Eso ya no está compartido con esa organización.";

/** Give one person of the organization a level of the share, or (null) the organization's. */
export async function setOrgShareMember(
  sql: Sql,
  input: { shareId: string; orgId: string; userId: string; access: MemberAccess | null },
): Promise<Done> {
  const [grant] = await orgShares(sql, [input.orgId], input);
  if (!grant) return { ok: false, error: GONE };
  if (tooMuch(input.access, grant.access)) return { ok: false, error: TOO_MUCH };
  if (!(await reachedBy(sql, input.orgId, input.userId)))
    return { ok: false, error: "Esa persona no es de la organización." };
  if (input.access === null) {
    await sql`
      delete from share_org_member
      where share_id = ${input.shareId} and org_id = ${input.orgId} and user_id = ${input.userId}
    `;
    return { ok: true };
  }
  await sql`
    insert into share_org_member (share_id, org_id, user_id, access, granted_at)
    values (${input.shareId}, ${input.orgId}, ${input.userId}, ${input.access}, ${Date.now()})
    on conflict (share_id, org_id, user_id) do update set access = excluded.access,
      granted_at = excluded.granted_at
  `;
  return { ok: true };
}

/** What everyone of the organization gets unless they have their own; null, all it was given. */
export async function setOrgShareDefault(
  sql: Sql,
  input: { shareId: string; orgId: string; access: MemberAccess | null },
): Promise<Done> {
  const [grant] = await orgShares(sql, [input.orgId], input);
  if (!grant) return { ok: false, error: GONE };
  if (tooMuch(input.access, grant.access)) return { ok: false, error: TOO_MUCH };
  await sql`
    update share_org_grant set member_access = ${input.access}
    where share_id = ${input.shareId} and org_id = ${input.orgId}
  `;
  return { ok: true };
}

/** Unguessable 192-bit public-link token, as share.ts makes them. */
function newToken(): string {
  return randomBytes(24).toString("base64url");
}

/** The live folders and documents inside a folder (not the folder itself). */
async function branchOf(
  sql: Sql,
  ownerId: string,
  folderId: string,
): Promise<{ folders: { id: string; name: string }[]; docs: { id: string; title: string }[] }> {
  const folders = await sql<{ id: string; name: string }>`
    with recursive tree(id, name, n) as (
      select id, name, 0 from vault_portfolio
      where user_id = ${ownerId} and id = ${folderId} and not deleted
      union all
      select p.id, p.name, t.n + 1 from vault_portfolio p join tree t on p.parent_id = t.id
      where p.user_id = ${ownerId} and not p.deleted and t.n < 200
    )
    select id, name from tree
  `;
  const docs = await sql<{ id: string; title: string }>`
    select id, title from vault_doc
    where user_id = ${ownerId} and not deleted
      and portfolio_id = any(string_to_array(${list(folders.map((folder) => folder.id))}, E'\\n'))
  `;
  return { folders: folders.filter((folder) => folder.id !== folderId), docs };
}

/**
 * Publish everything inside a public folder with a link of its own, as a workspace's access is
 * copied to its subfolders: what has no share yet gets a public one; what is already shared
 * with people keeps that. Whatever the folder's link had left out shows again.
 */
export async function publishBranch(
  sql: Sql,
  ownerId: string,
  folderId: string,
  /** Whether a link may show it (classified folders may forbid it). */
  allowed: (target: ShareTarget) => Promise<boolean>,
): Promise<{ published: number; kept: number; closed: number }> {
  const { folders, docs } = await branchOf(sql, ownerId, folderId);
  const items: (ShareTarget & { title: string })[] = [
    ...folders.map((folder) => ({
      kind: "portfolio" as const,
      targetId: folder.id,
      title: folder.name,
    })),
    ...docs.map((doc) => ({ kind: "document" as const, targetId: doc.id, title: doc.title })),
  ];
  const existing = new Map(
    (
      await sql<{ kind: string; target_id: string; visibility: string }>`
        select kind, target_id, visibility from share_item where owner_id = ${ownerId}
      `
    ).map((row) => [`${row.kind}:${row.target_id}`, row.visibility]),
  );
  let published = 0;
  let kept = 0;
  let closed = 0;
  const now = Date.now();
  for (const item of items) {
    const had = existing.get(`${item.kind}:${item.targetId}`);
    if (had === "public") continue;
    if (had) {
      kept += 1;
      continue;
    }
    if (!(await allowed(item))) {
      closed += 1;
      continue;
    }
    await sql`
      insert into share_item (
        id, owner_id, kind, target_id, title, visibility, access, public_token,
        link_granted_at, link_expires_at, link_revoked_at
      ) values (
        ${randomUUID()}, ${ownerId}, ${item.kind}, ${item.targetId}, ${item.title}, 'public',
        'read', ${newToken()}, ${now}, null, null
      )
      on conflict (owner_id, kind, target_id) do nothing
    `;
    published += 1;
  }
  await sql`
    delete from share_public_exclusion where share_id in (
      select id from share_item
      where owner_id = ${ownerId} and kind = 'portfolio' and target_id = ${folderId}
    )
  `;
  return { published, kept, closed };
}

/** The folders above an item, nearest first. */
async function foldersAbove(sql: Sql, ownerId: string, target: ShareTarget): Promise<string[]> {
  const start =
    target.kind === "document"
      ? await sql<{ id: string | null }>`
          select portfolio_id as id from vault_doc where user_id = ${ownerId} and id = ${target.targetId}
        `
      : await sql<{ id: string | null }>`
          select parent_id as id from vault_portfolio where user_id = ${ownerId} and id = ${target.targetId}
        `;
  const first = start[0]?.id;
  if (!first) return [];
  const rows = await sql<{ id: string }>`
    with recursive up(id, parent_id, n) as (
      select id, parent_id, 0 from vault_portfolio where user_id = ${ownerId} and id = ${first}
      union all
      select p.id, p.parent_id, up.n + 1 from vault_portfolio p join up on p.id = up.parent_id
      where p.user_id = ${ownerId} and up.n < 200
    )
    select id from up order by n
  `;
  return rows.map((row) => row.id);
}

export type PublicFolder = {
  shareId: string;
  targetId: string;
  title: string;
  /** Whether that folder's link leaves this item out. */
  excluded: boolean;
};

/** The published folders whose public link reaches an item, nearest first. */
export async function publicFoldersAbove(
  sql: Sql,
  ownerId: string,
  target: ShareTarget,
): Promise<PublicFolder[]> {
  const above = await foldersAbove(sql, ownerId, target);
  if (above.length === 0) return [];
  const rows = await sql<{ id: string; target_id: string; title: string; excluded: unknown }>`
    select s.id, s.target_id, s.title,
      exists (
        select 1 from share_public_exclusion x
        where x.share_id = s.id and x.kind = ${target.kind} and x.target_id = ${target.targetId}
      ) as excluded
    from share_item s
    where s.owner_id = ${ownerId} and s.kind = 'portfolio' and s.visibility = 'public'
      and s.public_token is not null and s.link_revoked_at is null
      and s.target_id = any(string_to_array(${list(above)}, E'\\n'))
  `;
  const order = new Map(above.map((id, index) => [id, index]));
  return rows
    .map((row) => ({
      shareId: row.id,
      targetId: row.target_id,
      title: row.title,
      excluded: row.excluded === true || row.excluded === "t" || row.excluded === 1,
    }))
    .sort((a, b) => (order.get(a.targetId) ?? 0) - (order.get(b.targetId) ?? 0));
}

/**
 * Take an item out of the public links of the folders above it, or put it back. Taken out, its
 * own public links go too (the item's, and for a folder those of everything inside it): the
 * caller makes those private, and gets them here.
 */
export async function setPublicExclusion(
  sql: Sql,
  ownerId: string,
  target: ShareTarget,
  excluded: boolean,
): Promise<{ folders: number; unpublish: ShareTarget[] }> {
  const above = await publicFoldersAbove(sql, ownerId, target);
  for (const folder of above) {
    if (excluded)
      await sql`
        insert into share_public_exclusion (share_id, kind, target_id)
        values (${folder.shareId}, ${target.kind}, ${target.targetId})
        on conflict do nothing
      `;
    else
      await sql`
        delete from share_public_exclusion
        where share_id = ${folder.shareId} and kind = ${target.kind} and target_id = ${target.targetId}
      `;
  }
  if (!excluded) return { folders: above.length, unpublish: [] };
  await closeAppLinks(sql, ownerId, target, await personName(sql, ownerId));
  const inside =
    target.kind === "portfolio"
      ? await branchOf(sql, ownerId, target.targetId)
      : { folders: [], docs: [] };
  const targets: ShareTarget[] = [
    target,
    ...inside.folders.map((folder) => ({ kind: "portfolio" as const, targetId: folder.id })),
    ...inside.docs.map((doc) => ({ kind: "document" as const, targetId: doc.id })),
  ];
  const keys = new Set(targets.map((item) => `${item.kind}:${item.targetId}`));
  const public_ = await sql<{ kind: ShareKind; target_id: string }>`
    select kind, target_id from share_item
    where owner_id = ${ownerId} and visibility = 'public'
  `;
  return {
    folders: above.length,
    unpublish: public_
      .filter((row) => keys.has(`${row.kind}:${row.target_id}`))
      .map((row) => ({ kind: row.kind, targetId: row.target_id })),
  };
}

/** What a public link leaves out. */
export async function exclusionsOf(sql: Sql, shareId: string): Promise<ShareTarget[]> {
  const rows = await sql<{ kind: ShareKind; target_id: string }>`
    select kind, target_id from share_public_exclusion where share_id = ${shareId}
    order by kind, target_id
  `;
  return rows.map((row) => ({ kind: row.kind, targetId: row.target_id }));
}
