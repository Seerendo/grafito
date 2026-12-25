import { createHash, randomBytes, randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import type { Sql } from "@/lib/db";
import {
  closeAppLinks,
  endOrgGrant,
  endPublicLink,
  endUserGrant,
  noteAccess,
  personName,
  readTrail,
  retireExpired,
  type AccessHit,
  type GrantPeriod,
} from "@/server/access-trace";
import {
  coveredBy,
  coveredByAll,
  linkKept,
  withoutExcluded,
  type ShareKind,
  type ShareTarget,
} from "@/domain/share";
import { exclusionsOf } from "./share-admin";
import { downloadRules, mayDownload } from "./workspace-download";
import {
  BLOCKED,
  type Classes,
  classesOf,
  docAllows,
  docOpensTo,
  linkAllowed,
  openedTo,
  outsideRule,
} from "./classification";
import { signedFileUrl } from "./file-links";
import { isSystemAdmin } from "./profile";
import { portfolioLineage } from "./space";
import {
  redisPutTree,
  redisTreeBody,
  redisTreeChecked,
  redisTreeState,
  type SharedTreeMeta,
} from "./redis";
import { docContent, vaultIndex, type IndexDoc } from "./vault-index";
import {
  packBody,
  packBodyFrom,
  packDoc,
  unpackTree,
  withAccess,
  type PackedTree,
} from "@/domain/share-pack";
import { descendantIds } from "@/domain/vault/portfolios";
import { documentLevel, visibleWorkspace, type FolderLevel } from "@/domain/workspace-view";
import {
  workspaceByOwner,
  workspaceDocumentLevel,
  workspaceFolderLevel,
  workspaceGrants,
} from "./workspace";

/**
 * Server share access through ownership, direct grants or organization/ancestor membership.
 * read is default; edit allows creation/uploads; admin additionally manages quotas and grants.
 * Per-recipient access overrides item access. Public shares stay read-only. Since migration
 * 0008, read vault_doc directly; published_* is only a legacy fallback.
 */

import type { PublishedDoc, PublishedPortfolio, ShareAccess } from "@/domain/shared-tree";
export type {
  PublishedDoc,
  PublishedPortfolio,
  SharedTree,
  ShareAccess,
} from "@/domain/shared-tree";
import { GUEST_SOURCE } from "../domain/federation/guests.ts";
import { findable, guestsAmong, isGuest, sightOf } from "./guests.ts";
import { VaultError } from "./vault";

const RANK: Record<ShareAccess, number> = { read: 1, edit: 2, admin: 3 };

/** Whether the access level permits content creation and modification. */
export function canWrite(access: ShareAccess): boolean {
  return access === "edit" || access === "admin";
}

function fromRank(rank: unknown): ShareAccess {
  const value = Number(rank);
  return value >= 3 ? "admin" : value === 2 ? "edit" : "read";
}

function isAccess(value: unknown): value is ShareAccess {
  return value === "read" || value === "edit" || value === "admin";
}

export type ShareGrant = { id: string; grantedAt: number; expiresAt: number | null };

export type ShareRow = {
  id: string;
  kind: ShareKind;
  targetId: string;
  title: string;
  visibility: "shared" | "public";
  access: ShareAccess;
  publicToken: string | null;
  /** Common recipient expiry when all grants match. */
  grantExpiresAt: number | null;
  linkGrantedAt: number | null;
  linkExpiresAt: number | null;
  linkRevokedAt: number | null;
  grants: ShareGrant[];
  orgGrants: ShareGrant[];
};

/** File view and optional download URLs for an authorized document. */
type FileLinks = (docId: string) => { url: string; downloadUrl: string | null };

/** Owner-browser ShareMirror backup payload. */
export type PublishInput = Omit<PublishedDoc, "file"> & {
  file: { name: string; mime: string; dataUrl?: string } | null;
};

type ItemRecord = {
  id: string;
  owner_id: string;
  kind: ShareKind;
  target_id: string;
  title: string;
  visibility: "shared" | "public";
  access: ShareAccess;
  public_token: string | null;
  link_granted_at?: unknown;
  link_expires_at?: unknown;
  link_revoked_at?: unknown;
};

function accessOf(item: ItemRecord): ShareAccess {
  return item.visibility === "shared" && isAccess(item.access) ? item.access : "read";
}

function millis(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function uniformExpiry(grants: ShareGrant[]): number | null {
  if (grants.length === 0) return null;
  const first = grants[0]?.expiresAt ?? null;
  return grants.every((grant) => grant.expiresAt === first) ? first : null;
}

function toRow(
  item: ItemRecord,
  grants: ShareGrant[] = [],
  orgGrants: ShareGrant[] = [],
): ShareRow {
  return {
    id: item.id,
    kind: item.kind,
    targetId: item.target_id,
    title: item.title,
    visibility: item.visibility,
    access: accessOf(item),
    publicToken: item.public_token,
    grantExpiresAt: uniformExpiry([...grants, ...orgGrants]),
    linkGrantedAt: millis(item.link_granted_at),
    linkExpiresAt: millis(item.link_expires_at),
    linkRevokedAt: millis(item.link_revoked_at),
    grants,
    orgGrants,
  };
}

/** Unguessable 192-bit public-link token. */
function newPublicToken(): string {
  return randomBytes(24).toString("base64url");
}

export async function ownerShares(
  sql: Sql,
  ownerId: string,
): Promise<(ShareRow & { userIds: string[]; orgIds: string[] })[]> {
  await retireExpired(sql);
  const items = await sql<ItemRecord>`
    select id, owner_id, kind, target_id, title, visibility, access, public_token,
      link_granted_at, link_expires_at, link_revoked_at
    from share_item where owner_id = ${ownerId}
  `;
  const grants = await sql<{
    share_id: string;
    user_id: string;
    granted_at: unknown;
    expires_at: unknown;
  }>`
    select g.share_id, g.user_id, g.granted_at, g.expires_at from share_grant g
    join share_item s on s.id = g.share_id
    where s.owner_id = ${ownerId}
  `;
  const orgGrants = await sql<{
    share_id: string;
    org_id: string;
    granted_at: unknown;
    expires_at: unknown;
  }>`
    select g.share_id, g.org_id, g.granted_at, g.expires_at from share_org_grant g
    join share_item s on s.id = g.share_id
    where s.owner_id = ${ownerId}
  `;
  return items.map((item) => {
    const people = grants
      .filter((grant) => grant.share_id === item.id)
      .map((grant) => ({
        id: grant.user_id,
        grantedAt: millis(grant.granted_at) ?? 0,
        expiresAt: millis(grant.expires_at),
      }));
    const orgs = orgGrants
      .filter((grant) => grant.share_id === item.id)
      .map((grant) => ({
        id: grant.org_id,
        grantedAt: millis(grant.granted_at) ?? 0,
        expiresAt: millis(grant.expires_at),
      }));
    return {
      ...toRow(item, people, orgs),
      userIds: people.map((grant) => grant.id),
      orgIds: orgs.map((grant) => grant.id),
    };
  });
}

/** Archive still-active grants and public links. */
export async function archiveShare(
  sql: Sql,
  ownerId: string,
  shareId: string,
  endedBy: string,
): Promise<void> {
  const users = await sql<{
    user_id: string;
  }>`select user_id from share_grant where share_id = ${shareId}`;
  for (const row of users)
    await endUserGrant(sql, { ownerId, shareId, userId: row.user_id, endedBy });
  const orgs = await sql<{
    org_id: string;
  }>`select org_id from share_org_grant where share_id = ${shareId}`;
  for (const row of orgs) await endOrgGrant(sql, { ownerId, shareId, orgId: row.org_id, endedBy });
  const links = await sql<{
    title: string;
    public_token: string | null;
    link_granted_at: unknown;
    link_expires_at: unknown;
  }>`
    select title, public_token, link_granted_at, link_expires_at from share_item where id = ${shareId} limit 1
  `;
  const link = links[0];
  if (link?.public_token) {
    await endPublicLink(sql, {
      ownerId,
      shareId,
      title: link.title,
      grantedAt: millis(link.link_granted_at),
      expiresAt: millis(link.link_expires_at),
      endedBy,
    });
  }
}

export const NO_OUTSIDE = "Tu rol no permite compartir con personas de otras instancias.";

/** Nobody of another instance is added without the permission for it, nor to what is closed to them. */
async function refuseGuests(
  sql: Sql,
  ownerId: string,
  input: ShareTarget & { userIds: string[]; outside?: boolean },
  shareId: string,
): Promise<void> {
  const guests = await guestsAmong(sql, input.userIds);
  if (!guests.size) return;
  const there = await sql<{ user_id: string }>`
    select user_id from share_grant where share_id = ${shareId}
  `;
  for (const row of there) guests.delete(row.user_id);
  if (!guests.size) return;
  if (!input.outside) throw new VaultError(NO_OUTSIDE, 403);
  if (!(await opensOutside(sql, ownerId, input))) throw new VaultError(BLOCKED.outside, 403);
}

/** Whether the level of a document or folder lets it out to other instances. */
export async function opensOutside(
  sql: Sql,
  ownerId: string,
  target: ShareTarget,
): Promise<boolean> {
  if (target.kind === "document") return docAllows(sql, ownerId, target.targetId, "outside");
  return (await classesOf(sql, ownerId)).allows(target.targetId, "outside");
}

/** Create, update or remove visibility for an owned document/portfolio. */
export async function writeShare(
  sql: Sql,
  ownerId: string,
  input: ShareTarget & {
    title: string;
    visibility: "private" | "shared" | "public";
    access: ShareAccess;
    userIds: string[];
    orgIds: string[];
    /** When provided, set retained recipients' expiry; null means no expiry. */
    expiresAt?: number | null;
    /** Equivalent expiry for the public link. */
    linkExpiresAt?: number | null;
    /** Whether whoever shares may give it to people of other instances (share-access.ts). */
    outside?: boolean;
  },
): Promise<{ shareId: string | null; addedUserIds: string[]; addedOrgIds: string[] }> {
  const endedBy = await personName(sql, ownerId);
  const now = Date.now();
  const existing = await sql<ItemRecord>`
    select id, owner_id, kind, target_id, title, visibility, access, public_token,
      link_granted_at, link_expires_at, link_revoked_at
    from share_item
    where owner_id = ${ownerId} and kind = ${input.kind} and target_id = ${input.targetId}
    limit 1
  `;
  const current = existing[0];
  if (input.visibility === "shared") await refuseGuests(sql, ownerId, input, current?.id ?? "");
  if (input.visibility === "private") {
    if (current) {
      await archiveShare(sql, ownerId, current.id, endedBy);
      await sql`delete from share_item where id = ${current.id}`;
    }
    if (input.kind === "document") await closeAppLinks(sql, ownerId, input, endedBy);
    await prunePublished(sql, ownerId);
    return { shareId: null, addedUserIds: [], addedOrgIds: [] };
  }
  const access: ShareAccess = input.visibility === "shared" ? input.access : "read";
  const id = current?.id ?? randomUUID();
  let token = input.visibility === "public" ? (current?.public_token ?? null) : null;
  let linkGranted = input.visibility === "public" ? millis(current?.link_granted_at) : null;
  let linkExpires = input.visibility === "public" ? millis(current?.link_expires_at) : null;
  let linkRevoked = input.visibility === "public" ? millis(current?.link_revoked_at) : null;
  if (input.visibility !== "public" && current?.public_token) {
    await endPublicLink(sql, {
      ownerId,
      shareId: id,
      title: current.title,
      grantedAt: millis(current.link_granted_at),
      expiresAt: millis(current.link_expires_at),
      endedBy,
    });
    token = null;
    linkGranted = null;
    linkExpires = null;
    linkRevoked = now;
  }
  if (input.visibility === "public") {
    if (!token || linkRevoked) {
      token = newPublicToken();
      linkGranted = now;
      linkRevoked = null;
    }
    if (input.linkExpiresAt !== undefined) linkExpires = input.linkExpiresAt;
  }
  if (current) {
    await sql`
      update share_item
      set title = ${input.title}, visibility = ${input.visibility}, access = ${access}, public_token = ${token},
        link_granted_at = ${linkGranted}, link_expires_at = ${linkExpires}, link_revoked_at = ${linkRevoked},
        updated_at = now()
      where id = ${id}
    `;
  } else {
    await sql`
      insert into share_item (
        id, owner_id, kind, target_id, title, visibility, access, public_token,
        link_granted_at, link_expires_at, link_revoked_at
      ) values (
        ${id}, ${ownerId}, ${input.kind}, ${input.targetId}, ${input.title}, ${input.visibility}, ${access}, ${token},
        ${linkGranted}, ${linkExpires}, ${linkRevoked}
      )
    `;
  }
  if (input.visibility !== "shared") {
    const users = await sql<{
      user_id: string;
    }>`select user_id from share_grant where share_id = ${id}`;
    for (const row of users)
      await endUserGrant(sql, { ownerId, shareId: id, userId: row.user_id, endedBy });
    const orgs = await sql<{
      org_id: string;
    }>`select org_id from share_org_grant where share_id = ${id}`;
    for (const row of orgs)
      await endOrgGrant(sql, { ownerId, shareId: id, orgId: row.org_id, endedBy });
    return { shareId: id, addedUserIds: [], addedOrgIds: [] };
  }
  const userAccess = new Map(
    (
      await sql<{
        user_id: string;
        access: string | null;
      }>`select user_id, access from share_grant where share_id = ${id}`
    ).map((row) => [row.user_id, row.access]),
  );
  const orgAccess = new Map(
    (
      await sql<{
        org_id: string;
        access: string | null;
      }>`select org_id, access from share_org_grant where share_id = ${id}`
    ).map((row) => [row.org_id, row.access]),
  );
  const keepUsers = new Set(input.userIds.filter((userId) => userId !== ownerId));
  const keepOrgs = new Set(input.orgIds);
  const currentUsers = await sql<{
    user_id: string;
  }>`select user_id from share_grant where share_id = ${id}`;
  for (const row of currentUsers) {
    if (!keepUsers.has(row.user_id))
      await endUserGrant(sql, { ownerId, shareId: id, userId: row.user_id, endedBy });
  }
  const currentOrgs = await sql<{
    org_id: string;
  }>`select org_id from share_org_grant where share_id = ${id}`;
  for (const row of currentOrgs) {
    if (!keepOrgs.has(row.org_id))
      await endOrgGrant(sql, { ownerId, shareId: id, orgId: row.org_id, endedBy });
  }
  const addedUserIds: string[] = [];
  const addedOrgIds: string[] = [];
  for (const orgId of keepOrgs) {
    const known = orgAccess.has(orgId);
    if (!known) {
      const inserted = await sql<{ org_id: string }>`
        insert into share_org_grant (share_id, org_id, access, granted_at, expires_at)
        select ${id}, o.id, null, ${now}, ${input.expiresAt ?? null} from app_org o where o.id = ${orgId}
        on conflict do nothing
        returning org_id
      `;
      if (inserted[0]) addedOrgIds.push(inserted[0].org_id);
    } else if (input.expiresAt !== undefined) {
      await sql`update share_org_grant set expires_at = ${input.expiresAt} where share_id = ${id} and org_id = ${orgId}`;
    }
  }
  for (const userId of keepUsers) {
    const known = userAccess.has(userId);
    if (!known) {
      const inserted = await sql<{ user_id: string }>`
        insert into share_grant (share_id, user_id, access, granted_at, expires_at)
        select ${id}, id, null, ${now}, ${input.expiresAt ?? null} from "user" where id = ${userId}
        on conflict do nothing
        returning user_id
      `;
      if (inserted[0]) addedUserIds.push(inserted[0].user_id);
    } else if (input.expiresAt !== undefined) {
      await sql`update share_grant set expires_at = ${input.expiresAt} where share_id = ${id} and user_id = ${userId}`;
    }
  }
  return { shareId: id, addedUserIds, addedOrgIds };
}

/**
 * Replace published backup with currently covered content, discard excess client data and
 * remove shares whose targets no longer exist.
 */
export async function writePublished(
  sql: Sql,
  ownerId: string,
  vault: { documentIds: string[]; portfolios: PublishedPortfolio[]; documents: PublishInput[] },
): Promise<void> {
  const known = new Set(vault.documentIds);
  const portfolioIds = new Set(vault.portfolios.map((portfolio) => portfolio.id));
  for (const share of await ownerShares(sql, ownerId)) {
    const gone =
      share.kind === "document" ? !known.has(share.targetId) : !portfolioIds.has(share.targetId);
    if (gone) {
      await archiveShare(sql, ownerId, share.id, "");
      await sql`delete from share_item where id = ${share.id}`;
    }
  }
  const shares = await ownerShares(sql, ownerId);
  const covered = coveredByAll(shares, vault.portfolios, vault.documents);
  await sql`delete from published_doc where owner_id = ${ownerId}`;
  await sql`delete from published_portfolio where owner_id = ${ownerId}`;
  for (const portfolio of vault.portfolios) {
    if (!covered.portfolioIds.has(portfolio.id)) continue;
    await sql`
      insert into published_portfolio (owner_id, portfolio_id, name, parent_id)
      values (${ownerId}, ${portfolio.id}, ${portfolio.name}, ${portfolio.parentId})
    `;
  }
  for (const document of vault.documents) {
    if (!covered.documentIds.has(document.id)) continue;
    await sql`
      insert into published_doc
        (owner_id, doc_id, title, kind, portfolio_id, content, file_name, file_mime, file_data, updated_by, updated_at)
      values (
        ${ownerId}, ${document.id}, ${document.title}, ${document.kind}, ${document.portfolioId},
        ${document.content}, ${document.file?.name ?? null}, ${document.file?.mime ?? null},
        ${document.file?.dataUrl || null}, ${document.updatedBy}, now()
      )
    `;
  }
  for (const share of shares) {
    const title =
      share.kind === "document"
        ? vault.documents.find((document) => document.id === share.targetId)?.title
        : vault.portfolios.find((portfolio) => portfolio.id === share.targetId)?.name;
    if (title && title !== share.title) {
      await sql`update share_item set title = ${title} where id = ${share.id}`;
    }
  }
}

/** Prune published content no longer covered by any share. */
async function prunePublished(sql: Sql, ownerId: string): Promise<void> {
  const shares = await ownerShares(sql, ownerId);
  const portfolios = await readPortfolios(sql, ownerId);
  const documents = await readDocs(sql, ownerId, false);
  const covered = coveredByAll(shares, portfolios, documents);
  for (const document of documents) {
    if (!covered.documentIds.has(document.id)) {
      await sql`delete from published_doc where owner_id = ${ownerId} and doc_id = ${document.id}`;
    }
  }
  for (const portfolio of portfolios) {
    if (!covered.portfolioIds.has(portfolio.id)) {
      await sql`delete from published_portfolio where owner_id = ${ownerId} and portfolio_id = ${portfolio.id}`;
    }
  }
}

async function readPortfolios(sql: Sql, ownerId: string): Promise<PublishedPortfolio[]> {
  const rows = await sql<{ portfolio_id: string; name: string; parent_id: string | null }>`
    select portfolio_id, name, parent_id from published_portfolio where owner_id = ${ownerId}
  `;
  return rows.map((row) => ({ id: row.portfolio_id, name: row.name, parentId: row.parent_id }));
}

async function readDocs(sql: Sql, ownerId: string, withFiles: boolean): Promise<PublishedDoc[]> {
  const rows = await sql<{
    doc_id: string;
    title: string;
    kind: "markdown" | "file";
    portfolio_id: string | null;
    content: string;
    file_name: string | null;
    file_mime: string | null;
    file_data: string | null;
    updated_by: string;
    updated_at: unknown;
  }>`
    select doc_id, title, kind, portfolio_id, content, file_name, file_mime,
      case when ${withFiles} then file_data else null end as file_data, updated_by, updated_at
    from published_doc where owner_id = ${ownerId}
  `;
  return rows.map((row) => ({
    id: row.doc_id,
    title: row.title,
    kind: row.kind,
    portfolioId: row.portfolio_id,
    content: row.content,
    file: row.file_name
      ? {
          name: row.file_name,
          mime: row.file_mime ?? "application/octet-stream",
          url: row.file_data ?? "",
          downloadUrl: row.file_data,
        }
      : null,
    updatedBy: row.updated_by,
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  }));
}

async function ownerName(sql: Sql, ownerId: string): Promise<string> {
  const rows = await sql<{ name: string }>`select name from "user" where id = ${ownerId} limit 1`;
  return rows[0]?.name?.trim() || "Alguien";
}

/** Convert an index document without content into viewer data. */
function indexDocument(document: IndexDoc): PublishedDoc {
  return {
    id: document.id,
    title: document.title,
    kind: document.kind,
    portfolioId: document.portfolioId,
    content: "",
    lazy: true,
    wikiLinks: document.wikiLinks,
    file: document.file ? { ...document.file, url: "", downloadUrl: null } : null,
    updatedBy: document.updatedBy,
    updatedAt: document.updatedAt,
    links: document.links,
  };
}

/** Cache packed index documents until each document changes. */
const packedDocs = new WeakMap<IndexDoc, string>();

/**
 * Cache packed trees per item/access variant and owner revision. Reuse for at most ten minutes
 * because signed links last an hour. STALE_MS avoids rebuilding on every workspace save; note
 * content is fetched fresh separately, and mutation clients request fresh trees.
 */
const TREE_TTL_MS = 10 * 60_000;
const STALE_MS = 15_000;
const MAX_TREES = 300;

/**
 * One tree version shared across replicas through Redis, preserving body/ETag consistency.
 * Derive plain or gzip representations lazily.
 */
type PackedEntry = {
  /** Version of the owner's index it was made from. */
  revision: string | null;
  at: number;
  checkedAt: number;
  body?: string;
  gzip?: Buffer;
};
const packedTrees = new Map<string, PackedEntry>();

function bodyOf(entry: PackedEntry): string {
  return (entry.body ??= gunzipSync(entry.gzip!).toString("utf8"));
}

function gzipOf(entry: PackedEntry): Buffer {
  return (entry.gzip ??= gzipSync(entry.body!, { level: 4 }));
}

function keepLocal(key: string, entry: PackedEntry): void {
  packedTrees.delete(key);
  packedTrees.set(key, entry);
  while (packedTrees.size > MAX_TREES) packedTrees.delete(packedTrees.keys().next().value!);
}

/** Read Redis metadata, reusing a matching local version. */
async function sharedVersion(
  key: string,
  meta: SharedTreeMeta,
  local: PackedEntry | undefined,
  now: number,
): Promise<PackedEntry | null> {
  if (local && local.revision === meta.revision && local.at === meta.at) return local;
  const gzip = await redisTreeBody(key, meta).catch(() => null);
  if (!gzip) return null;
  const entry: PackedEntry = { revision: meta.revision, at: meta.at, checkedAt: now, gzip };
  keepLocal(key, entry);
  return entry;
}

/** Build packed shared viewer data with signed session links or public-token file URLs. */
async function packedEntry(
  sql: Sql,
  item: ItemRecord,
  variant: string,
  links: FileLinks,
  fresh = false,
  /** Of somebody of another instance, whose variant is theirs alone. */
  guest = false,
): Promise<{ share: PackedTree["share"]; entry: PackedEntry; key: string }> {
  const share = {
    id: item.id,
    kind: item.kind,
    title: item.title,
    ownerName: await ownerName(sql, item.owner_id),
    visibility: item.visibility,
    access: accessOf(item),
  };
  const classes = await classesOf(sql, item.owner_id);
  // What its owner took out of a public folder's link counts in the cached tree too.
  const excluded = item.visibility === "public" ? await exclusionsOf(sql, item.id) : [];
  const left = excluded.length
    ? `:${createHash("sha1")
        .update(excluded.map((one) => `${one.kind}:${one.targetId}`).join(","))
        .digest("hex")
        .slice(0, 12)}`
    : "";
  const key = `${item.id}:${variant}:${classes.stamp}${left}`;
  const now = Date.now();
  const local = packedTrees.get(key);
  const alive = (entry: { at: number } | null | undefined) =>
    Boolean(entry && now - entry.at < TREE_TTL_MS);
  // First use this replica's recently checked tree.
  if (local && alive(local) && !fresh && now - local.checkedAt < STALE_MS)
    return { share, entry: local, key };
  // Then use a shared tree recently checked by another replica.
  const state = await redisTreeState(key).catch(() => null);
  if (
    state?.meta &&
    alive(state.meta) &&
    !fresh &&
    state.checkedAt !== null &&
    now - state.checkedAt < STALE_MS
  ) {
    const entry = await sharedVersion(key, state.meta, local, now);
    if (entry) {
      entry.checkedAt = state.checkedAt;
      return { share, entry, key };
    }
  }
  // Reuse the tree if the owner revision is unchanged.
  const index = await vaultIndex(sql, item.owner_id);
  if (index) {
    const meta = state?.meta ?? (local ? { revision: local.revision ?? "", at: local.at } : null);
    if (meta && alive(meta) && meta.revision === index.version) {
      const entry = state?.meta ? await sharedVersion(key, state.meta, local, now) : local!;
      if (entry) {
        entry.checkedAt = now;
        if (state)
          await redisTreeChecked(key, now, TREE_TTL_MS - (now - entry.at)).catch(() => undefined);
        return { share, entry, key };
      }
    }
  }
  // Build a new tree.
  let body: string;
  if (index) {
    let covered = coveredBy(
      { kind: item.kind, targetId: item.target_id },
      index.portfolios,
      index.documents,
    );
    if (guest) covered = withoutClosed(classes, covered, index.documents, "outside");
    if (item.visibility === "public") {
      covered = withoutClosed(classes, covered, index.documents, "publicLink");
      covered = withoutExcluded(covered, excluded, index.portfolios, index.documents);
    }
    const docs: string[] = [];
    for (const document of index.documents) {
      if (!covered.documentIds.has(document.id)) continue;
      // Reuse packed ordinary notes with internal links until they change, making large-tree rebuilds inexpensive.
      const kept = !classes.allows(document.portfolioId, "download");
      const plain =
        !document.file && !kept && document.links.every((link) => linkKept(link, covered));
      if (plain) {
        let packed = packedDocs.get(document);
        if (!packed) {
          packed = packDoc(indexDocument(document));
          packedDocs.set(document, packed);
        }
        docs.push(packed);
        continue;
      }
      const shown = indexDocument(document);
      const own = links(document.id);
      if (kept) own.downloadUrl = null;
      docs.push(
        packDoc({
          ...shown,
          links: shown.links?.filter((link) => linkKept(link, covered)),
          file: shown.file ? { ...shown.file, ...own } : null,
          ...(kept && !shown.file ? { kept: true as const } : {}),
        }),
      );
    }
    body = packBodyFrom(
      index.portfolios.filter((portfolio) => covered.portfolioIds.has(portfolio.id)),
      docs,
    );
  } else {
    // Without a server vault, fall back to published content including text.
    const portfolios = await readPortfolios(sql, item.owner_id);
    const documents = await readDocs(sql, item.owner_id, true);
    let covered = coveredBy({ kind: item.kind, targetId: item.target_id }, portfolios, documents);
    if (guest) covered = withoutClosed(classes, covered, documents, "outside");
    if (item.visibility === "public") {
      covered = withoutClosed(classes, covered, documents, "publicLink");
      covered = withoutExcluded(covered, excluded, portfolios, documents);
    }
    body = packBody(
      portfolios.filter((portfolio) => covered.portfolioIds.has(portfolio.id)),
      documents
        .filter((document) => covered.documentIds.has(document.id))
        .map((document) => ({
          ...document,
          links: document.links?.filter((link) => linkKept(link, covered)),
        })),
    );
  }
  const entry: PackedEntry = { body, at: now, checkedAt: now, revision: index?.version ?? null };
  // Legacy published copies lack revisions and are not cached.
  if (index) {
    keepLocal(key, entry);
    if (state)
      await redisPutTree(
        key,
        { revision: index.version, at: now },
        gzipOf(entry),
        TREE_TTL_MS,
      ).catch(() => undefined);
  }
  return { share, entry, key };
}

type TreeResponse = {
  share: PackedTree["share"];
  body: () => string;
  etag: string;
  gzip: () => Buffer;
};

/**
 * Return tree body and cross-replica ETag incorporating version and caller visibility, avoiding
 * unchanged downloads.
 */
function treeResponse(share: PackedTree["share"], entry: PackedEntry, key: string): TreeResponse {
  const version =
    entry.revision === null
      ? createHash("sha1").update(bodyOf(entry)).digest("hex")
      : `${key}:${entry.revision}:${entry.at}`;
  const tag = createHash("sha1")
    .update(`${version}|${JSON.stringify(share)}`)
    .digest("base64url");
  return { share, body: () => bodyOf(entry), etag: `"${tag}"`, gzip: () => gzipOf(entry) };
}

/** Shared-tree endpoint data; see treeResponse. */
export async function sharedTreeForUser(
  sql: Sql,
  userId: string,
  shareId: string,
  canDownload: boolean,
  fresh = false,
): Promise<TreeResponse | null> {
  const item = await grantedItem(sql, userId, shareId);
  if (!item) return null;
  // The links of somebody of another instance name them: they end with their visit (api/files).
  const named = (await isGuest(sql, userId)) ? userId : "";
  const packed = await packedEntry(
    sql,
    item,
    `${canDownload ? "download" : "view"}${named && `:${named}`}`,
    (docId) => ({
      url: signedFileUrl(docId, item.owner_id, false, item.id, named),
      downloadUrl: canDownload ? signedFileUrl(docId, item.owner_id, true, item.id, named) : null,
    }),
    fresh,
    named !== "",
  );
  const limited = await limitWorkspaceTree(
    sql,
    userId,
    item,
    packed.share,
    packed.entry,
    packed.key,
    canDownload,
  );
  return treeResponse(limited.share, limited.entry, limited.key);
}

/**
 * Filter workspace trees to what members without full edit/admin access were given. Keep the
 * full cached tree unchanged and build a caller-specific copy, whose file links name the person:
 * each is asked again when used (see api/files), so one stops working with the access.
 */
async function limitWorkspaceTree(
  sql: Sql,
  userId: string,
  item: ItemRecord,
  share: PackedTree["share"],
  entry: PackedEntry,
  key: string,
  canDownload: boolean,
): Promise<{ share: PackedTree["share"]; entry: PackedEntry; key: string }> {
  const workspace = await workspaceByOwner(sql, item.owner_id);
  if (!workspace) return { share, entry, key };
  const marked = { ...share, workspace: true as const };
  const access = accessOf(item);
  if (access === "admin" || access === "edit") return { share: marked, entry, key };
  const grants = await workspaceGrants(sql, item.owner_id, userId);
  const tree = unpackTree({ share, body: bodyOf(entry) });
  const visible = visibleWorkspace(
    workspace.root_portfolio_id,
    tree.portfolios,
    tree.documents,
    grants,
  );
  const signed = (docId: string, download: boolean) =>
    signedFileUrl(docId, item.owner_id, download, item.id, userId);
  const rules = await downloadRules(sql, item.owner_id, userId);
  // By its real folder: the tree may hang it from another one.
  const closed = new Set(
    rules.stamp
      ? tree.documents.filter((one) => !rules.allows(one.portfolioId)).map((one) => one.id)
      : [],
  );
  // A link to something they cannot see is not told to them either.
  const seen = new Set([...visible.documents, ...visible.portfolios].map((item) => item.id));
  const told = visible.documents.map((document) =>
    document.links?.some((link) => !seen.has(link.targetId))
      ? { ...document, links: document.links.filter((link) => seen.has(link.targetId)) }
      : document,
  );
  const documents = told.map((document) =>
    document.file
      ? {
          ...document,
          file: {
            ...document.file,
            url: signed(document.id, false),
            downloadUrl:
              canDownload && document.file.downloadUrl && !closed.has(document.id)
                ? signed(document.id, true)
                : null,
          },
        }
      : closed.has(document.id)
        ? { ...document, kept: true as const }
        : document,
  );
  const sorted = <T>(record: Readonly<Record<string, T>>) =>
    Object.entries(record).sort((a, b) => a[0].localeCompare(b[0]));
  const folders = sorted(grants.folders).filter(([id]) => seen.has(id));
  const own = sorted(grants.docs);
  const shown = new Set(documents.map((document) => document.id));
  const body = withAccess(
    packBody(visible.portfolios, documents),
    folders,
    own.filter((pair): pair is [string, FolderLevel] => pair[1] !== "none" && shown.has(pair[0])),
  );
  // Those left out count too: what they no longer see must not stay in a cached view.
  const view = createHash("sha1")
    .update([...folders, ["", ""], ...own].map(([id, level]) => `${id}:${level}`).join(","))
    .update(rules.stamp && `|${rules.stamp}`)
    .digest("hex")
    .slice(0, 12);
  return {
    share: { ...marked, view },
    entry: { revision: entry.revision, at: entry.at, checkedAt: Date.now(), body },
    key: `${key}:${view}`,
  };
}

async function folderOpens(
  sql: Sql,
  ownerId: string,
  userId: string,
  portfolioId: string | null,
): Promise<boolean> {
  const opens = await outsideRule(sql, ownerId, userId);
  return !opens || opens(portfolioId);
}

/** Whether shared portfolio content may be created or modified. */
export async function mayWriteInPortfolio(
  sql: Sql,
  share: { ownerId: string; access: ShareAccess },
  userId: string,
  portfolioId: string | null,
): Promise<boolean> {
  if (share.access === "admin") return true;
  if (!(await folderOpens(sql, share.ownerId, userId, portfolioId))) return false;
  const workspace = await workspaceByOwner(sql, share.ownerId);
  if (!workspace) return canWrite(share.access);
  if (share.access === "edit") return true;
  if (!portfolioId) return false;
  return (await workspaceFolderLevel(sql, share.ownerId, portfolioId, userId)) === "edit";
}

/** Whether a portfolio opens to them; ordinary share access suffices outside workspaces. */
export async function mayReadInPortfolio(
  sql: Sql,
  share: { ownerId: string; access: ShareAccess },
  userId: string,
  portfolioId: string | null,
): Promise<boolean> {
  if (!(await folderOpens(sql, share.ownerId, userId, portfolioId))) return false;
  const workspace = await workspaceByOwner(sql, share.ownerId);
  if (!workspace) return true;
  if (share.access === "admin" || share.access === "edit") return true;
  if (!portfolioId) return false;
  return (await workspaceFolderLevel(sql, share.ownerId, portfolioId, userId)) !== null;
}

/**
 * What a person may do with a document of a share they have: the share's access, and in a
 * workspace they do not run, what the document gives them (its own access or its folder's).
 * Every path to a document asks here; a folder's access only says what may be added to it.
 */
async function documentRight(
  sql: Sql,
  share: { ownerId: string; access: ShareAccess },
  userId: string,
  docId: string,
): Promise<FolderLevel | null> {
  if (!(await docOpensTo(sql, share.ownerId, docId, userId))) return null;
  if (canWrite(share.access)) return "edit";
  if (!(await workspaceByOwner(sql, share.ownerId))) return "read";
  return workspaceDocumentLevel(sql, share.ownerId, docId, userId);
}

export async function mayReadDocument(...args: Parameters<typeof documentRight>): Promise<boolean> {
  return (await documentRight(...args)) !== null;
}

export async function mayWriteDocument(
  ...args: Parameters<typeof documentRight>
): Promise<boolean> {
  return (await documentRight(...args)) === "edit";
}

/**
 * Whether these folders (one and all inside it) and every document in them may be changed:
 * asked before deleting a folder, so nobody deletes what they cannot see or only read.
 */
export async function mayWriteBranch(
  sql: Sql,
  share: { ownerId: string; access: ShareAccess },
  userId: string,
  folderIds: readonly string[],
): Promise<boolean> {
  const opens = await outsideRule(sql, share.ownerId, userId);
  if (opens && !folderIds.every(opens)) return false;
  if (canWrite(share.access)) return true;
  if (!(await workspaceByOwner(sql, share.ownerId))) return false;
  const grants = await workspaceGrants(sql, share.ownerId, userId);
  if (!folderIds.every((id) => grants.folders[id] === "edit")) return false;
  const limited = Object.keys(grants.docs).filter((id) => grants.docs[id] !== "edit");
  if (limited.length === 0) return true;
  const inside = await sql<{ id: string }>`
    select id from vault_doc
    where user_id = ${share.ownerId} and not deleted
      and id = any(string_to_array(${limited.join("\n")}, E'\\n'))
      and portfolio_id = any(string_to_array(${folderIds.join("\n")}, E'\\n'))
    limit 1
  `;
  return inside.length === 0;
}

/** Public-token tree without session authentication. */
export async function publicTreeFor(
  sql: Sql,
  token: string,
  fresh = false,
): Promise<TreeResponse | null> {
  const item = await publicItem(sql, token);
  if (!item) return null;
  const { share, entry, key } = await packedEntry(
    sql,
    item,
    "public",
    (docId) => {
      const url = `/api/files/${encodeURIComponent(docId)}?token=${encodeURIComponent(token)}`;
      return { url, downloadUrl: `${url}&download=1` };
    },
    fresh,
  );
  return treeResponse({ ...share, token }, entry, key);
}

type Covered = ReturnType<typeof coveredBy>;

/** Without the classified folders inside that a public link, or another instance, may not see. */
function withoutClosed(
  classes: Classes,
  covered: Covered,
  documents: readonly { id: string; portfolioId: string | null }[],
  action: "publicLink" | "outside",
): Covered {
  const open = (id: string | null) => classes.allows(id, action);
  return {
    ...covered,
    portfolioIds: new Set([...covered.portfolioIds].filter(open)),
    documentIds: new Set(
      documents
        .filter((document) => covered.documentIds.has(document.id) && open(document.portfolioId))
        .map((document) => document.id),
    ),
  };
}

/** Check document inclusion without building the whole tree. */
async function covers(sql: Sql, item: ItemRecord, docId: string): Promise<boolean> {
  if (!(await coversPlainly(sql, item, docId))) return false;
  if (item.visibility !== "public" || item.kind !== "portfolio") return true;
  const excluded = await exclusionsOf(sql, item.id);
  if (excluded.length === 0) return true;
  const index = await vaultIndex(sql, item.owner_id);
  const portfolios = index ? index.portfolios : await readPortfolios(sql, item.owner_id);
  const document = index
    ? index.docById.get(docId)
    : (await readDocs(sql, item.owner_id, false)).find((one) => one.id === docId);
  if (!document) return false;
  const one = { documentIds: new Set([docId]), portfolioIds: new Set<string>() };
  return withoutExcluded(one, excluded, portfolios, [document]).documentIds.has(docId);
}

async function coversPlainly(sql: Sql, item: ItemRecord, docId: string): Promise<boolean> {
  if (item.visibility === "public" && !(await docAllows(sql, item.owner_id, docId, "publicLink")))
    return false;
  const index = await vaultIndex(sql, item.owner_id);
  if (!index) {
    const portfolios = await readPortfolios(sql, item.owner_id);
    const documents = await readDocs(sql, item.owner_id, false);
    return coveredBy(
      { kind: item.kind, targetId: item.target_id },
      portfolios,
      documents,
    ).documentIds.has(docId);
  }
  const document = index.docById.get(docId);
  if (!document) return false;
  if (item.kind === "document") return item.target_id === docId;
  return (
    document.portfolioId !== null &&
    descendantIds(index.portfolios, item.target_id).has(document.portfolioId)
  );
}

/** Fetch lazy shared document text by user invitation or public token. */
export async function sharedDocText(
  sql: Sql,
  access: { userId: string; shareId: string } | { token: string },
  docId: string,
): Promise<{ content: string; updatedAt: string; updatedBy: string } | null> {
  const owner =
    "token" in access
      ? await publicDocOwner(sql, access.token, docId)
      : await grantedDocOwner(sql, access.userId, access.shareId, docId);
  return owner ? docContent(sql, owner, docId) : null;
}

/**
 * For search: for each owner who shares something with userId, which of their documents the
 * caller may read and through which share, with the same rules as the shared tree (the share's
 * target; in a workspace, only what documentLevel gives unless they run it). Nothing is
 * recorded as an access: a search result is not an opening.
 */
export async function readableShared(
  sql: Sql,
  userId: string,
): Promise<Map<string, (docId: string) => string | null>> {
  const checks = new Map<string, ((docId: string) => string | null)[]>();
  for (const share of await sharedWith(sql, userId)) {
    const target = await sql<{ target_id: string }>`
      select target_id from share_item where id = ${share.id} limit 1
    `;
    const index = await vaultIndex(sql, share.ownerId);
    if (!target[0] || !index) continue;
    const targetId = target[0].target_id;
    const inside = share.kind === "document" ? null : descendantIds(index.portfolios, targetId);
    const granted =
      share.workspace && share.access !== "admin" && share.access !== "edit"
        ? await workspaceGrants(sql, share.ownerId, userId)
        : null;
    const opens = await outsideRule(sql, share.ownerId, userId);
    const check = (docId: string): string | null => {
      const document = index.docById.get(docId);
      if (!document) return null;
      if (inside === null ? docId !== targetId : !inside.has(document.portfolioId ?? ""))
        return null;
      if (granted && !documentLevel(granted, document)) return null;
      if (opens && !opens(document.portfolioId)) return null;
      return share.id;
    };
    checks.set(share.ownerId, [...(checks.get(share.ownerId) ?? []), check]);
  }
  return new Map(
    [...checks].map(([ownerId, list]) => [
      ownerId,
      (docId: string) => {
        for (const check of list) {
          const shareId = check(docId);
          if (shareId) return shareId;
        }
        return null;
      },
    ]),
  );
}

/** Items explicitly shared with userId, excluding public-link-only visibility. */
export async function sharedWith(
  sql: Sql,
  userId: string,
): Promise<
  {
    id: string;
    ownerId: string;
    kind: ShareKind;
    title: string;
    ownerName: string;
    access: ShareAccess;
    workspace: boolean;
  }[]
> {
  await retireExpired(sql);
  const admin = await isSystemAdmin(sql, userId);
  const rows = await sql<{
    id: string;
    owner_id: string;
    kind: ShareKind;
    target_id: string;
    title: string;
    owner_name: string;
    rank: unknown;
    workspace: unknown;
  }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    )
    select s.id, s.owner_id, s.kind, s.target_id, s.title, u.name as owner_name,
      exists (select 1 from workspace w where w.owner_id = s.owner_id) as workspace,
      case when ${admin} and exists (select 1 from workspace w where w.share_id = s.id) then 3 else coalesce(
        (
          select case coalesce(g.access, s.access) when 'admin' then 3 when 'edit' then 2 else 1 end
          from share_grant g where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()})
        ),
        (
          -- What the organization's administrators gave them of it, never above the grant.
          select nullif(max(share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access)), 0)
          from share_org_grant g where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()})
        )
      ) end as rank
    from share_item s
    join "user" u on u.id = s.owner_id
    where s.visibility = 'shared'
      and s.owner_id <> ${userId}
      and (
        (${admin} and exists (select 1 from workspace w where w.share_id = s.id))
        or exists (select 1 from share_grant g where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()}))
        or exists (select 1 from share_org_grant g where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()}) and share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access) > 0)
      )
    order by u.name, s.title
  `;
  const guest = await isGuest(sql, userId);
  const shown = [];
  for (const row of rows)
    if (
      !guest ||
      (await opensOutside(sql, row.owner_id, { kind: row.kind, targetId: row.target_id }))
    )
      shown.push(row);
  return shown.map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    kind: row.kind,
    title: row.title,
    ownerName: row.owner_name?.trim() || "Alguien",
    access: fromRank(row.rank),
    workspace: row.workspace === true || row.workspace === "t" || row.workspace === 1,
  }));
}

/** Resolve docId's owner when userId may read it through shareId. */
export async function grantedDocOwner(
  sql: Sql,
  userId: string,
  shareId: string,
  docId: string,
): Promise<string | null> {
  const item = await grantedItem(sql, userId, shareId);
  if (!item || !(await covers(sql, item, docId))) return null;
  const share = { ownerId: item.owner_id, access: accessOf(item) };
  if (!(await mayReadDocument(sql, share, userId, docId))) return null;
  return item.owner_id;
}

/** Whether a person may take out of Grafito a document they read through a share. */
export async function mayTakeDocument(
  sql: Sql,
  userId: string,
  shareId: string,
  docId: string,
): Promise<boolean> {
  const share = await shareForUser(sql, userId, shareId);
  return share !== null && mayDownload(sql, share, userId, docId);
}

/**
 * Whether shareId is still shared with someone and still covers docId: signed file links issued
 * through a share stop working once the share is withdrawn, its grants expire or the document
 * leaves it (security finding GRAF-10).
 */
export async function liveShareCovers(
  sql: Sql,
  shareId: string,
  ownerId: string,
  docId: string,
): Promise<boolean> {
  const now = Date.now();
  const rows = await sql<ItemRecord>`
    select s.id, s.owner_id, s.kind, s.target_id, s.title, s.visibility, s.access, s.public_token
    from share_item s
    where s.id = ${shareId} and s.owner_id = ${ownerId} and s.visibility = 'shared'
      and (
        exists (select 1 from share_grant g where g.share_id = s.id and (g.expires_at is null or g.expires_at > ${now}))
        or exists (select 1 from share_org_grant g where g.share_id = s.id and (g.expires_at is null or g.expires_at > ${now}))
      )
    limit 1
  `;
  const item = rows[0];
  return item ? covers(sql, item, docId) : false;
}

/** Owner of a live public link, without recording an access (the graph asks on every view). */
export async function publicTokenOwner(sql: Sql, token: string): Promise<string | null> {
  const rows = await sql<{ owner_id: string }>`
    select owner_id from share_item
    where public_token = ${token} and visibility = 'public' and link_revoked_at is null
      and (link_expires_at is null or link_expires_at > ${Date.now()})
    limit 1
  `;
  return rows[0]?.owner_id ?? null;
}

/** Resolve docId's owner when a public token covers it. */
export async function publicDocOwner(
  sql: Sql,
  token: string,
  docId: string,
): Promise<string | null> {
  const item = await publicItem(sql, token);
  return item && (await covers(sql, item, docId)) ? item.owner_id : null;
}

/**
 * Resolve an editable shared document owner only if the share covers the document and grants
 * the caller edit access.
 */
export async function editableTarget(
  sql: Sql,
  userId: string,
  shareId: string,
  docId: string,
): Promise<{ ownerId: string } | null> {
  const item = await grantedItem(sql, userId, shareId);
  if (!item || item.owner_id === userId || !(await covers(sql, item, docId))) return null;
  const share = { ownerId: item.owner_id, access: accessOf(item) };
  if (!(await mayWriteDocument(sql, share, userId, docId))) return null;
  return { ownerId: item.owner_id };
}

/** Return the item for its owner or a direct/organization recipient. */
async function grantedItem(sql: Sql, userId: string, shareId: string): Promise<ItemRecord | null> {
  await retireExpired(sql);
  // A system administrator runs every workspace, with or without a grant.
  const admin = await isSystemAdmin(sql, userId);
  const rows = await sql<ItemRecord>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    )
    select s.id, s.owner_id, s.kind, s.target_id, s.title, s.visibility, s.public_token,
      case when s.owner_id = ${userId} then 'admin'
        when ${admin} and exists (select 1 from workspace w where w.share_id = s.id) then 'admin'
        else coalesce(
        -- Lo puesto a la persona manda sobre lo de sus organizaciones.
        (select coalesce(g.access, s.access) from share_grant g where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()})),
        (
          select case max(share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access))
            when 3 then 'admin' when 2 then 'edit' when 1 then 'read' end
          from share_org_grant g where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()})
        )
      ) end as access
    from share_item s
    where s.id = ${shareId}
      and (
        s.owner_id = ${userId}
        or (${admin} and exists (select 1 from workspace w where w.share_id = s.id))
        or (s.visibility = 'shared' and (
          exists (select 1 from share_grant g where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()}))
          or exists (select 1 from share_org_grant g where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()}) and share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access) > 0)
        ))
      )
    limit 1
  `;
  const item = rows[0] ?? null;
  if (
    item &&
    item.owner_id !== userId &&
    (await isGuest(sql, userId)) &&
    !(await opensOutside(sql, item.owner_id, { kind: item.kind, targetId: item.target_id }))
  )
    return null;
  if (item && item.owner_id !== userId) {
    await noteAccess(sql, {
      ownerId: item.owner_id,
      shareId: item.id,
      channel: "grant",
      actorId: userId,
      actorName: "",
    }).catch(() => undefined);
  }
  return item;
}

async function publicItem(sql: Sql, token: string): Promise<ItemRecord | null> {
  await retireExpired(sql);
  const rows = await sql<ItemRecord>`
    select id, owner_id, kind, target_id, title, visibility, access, public_token, link_expires_at, link_revoked_at
    from share_item
    where public_token = ${token} and visibility = 'public' and link_revoked_at is null
      and (link_expires_at is null or link_expires_at > ${Date.now()})
    limit 1
  `;
  const item = rows[0] ?? null;
  // Classified after the link was given.
  if (item && !(await linkAllowed(sql, item.owner_id, item.kind, item.target_id))) return null;
  if (item) {
    await noteAccess(sql, {
      ownerId: item.owner_id,
      shareId: item.id,
      channel: "public",
      actorId: "",
      actorName: "Enlace público",
    }).catch(() => undefined);
  }
  return item;
}

/** Available organization recipients. */
export async function shareOrgCandidates(
  sql: Sql,
  userId: string,
): Promise<{ id: string; name: string; parentId: string | null }[]> {
  const rows = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from app_org order by name
  `;
  const sight = await sightOf(sql, userId);
  return rows
    .filter((row) => !sight || sight.orgs.has(row.id))
    .map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id }));
}

/** What a list of people is asked for: a piece of a name, and those already chosen. */
export const peopleQuery = z.object({
  query: z.string().max(120).default(""),
  keep: z.array(z.string().max(80)).max(5000).default([]),
});

/** The most people one answer carries: an installation may have a million. */
const MAX_CANDIDATES = 100;

/**
 * User recipients, excluding the caller: the first by name, or those whose name or login has
 * `query` in it. `keep` are people already chosen, given wherever they fall.
 */
export async function shareCandidates(
  sql: Sql,
  userId: string,
  query = "",
  keep: readonly string[] = [],
  /** Also those of other instances; without it, only the ones already chosen. */
  guests = true,
): Promise<{ id: string; name: string; loginName: string }[]> {
  const term = query.trim().toLowerCase();
  const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  type Row = { id: string; name: string; login_name: string | null };
  const rows = term
    ? await sql<Row>`
        select u.id, u.name, coalesce(m.login_name, a.login_name) as login_name
        from "user" u
        left join app_user_role m on m.user_id = u.id
        left join app_admin a on a.user_id = u.id
        where u.id <> ${userId} and u.id not in (select owner_id from workspace)
          and u.id = any(array(
            (select id from "user" where lower(name) like ${like}
              and id not in (select owner_id from workspace)
              and (${guests} or id not in (select user_id from app_user_role where source = ${GUEST_SOURCE}))
              limit ${MAX_CANDIDATES + 1})
            union
            (select user_id from app_user_role where lower(login_name) like ${like}
              and (${guests} or source is distinct from ${GUEST_SOURCE})
              limit ${MAX_CANDIDATES + 1})
            union (select user_id from app_admin where lower(login_name) like ${like})
          ))
        order by u.name limit ${MAX_CANDIDATES}
      `
    : await sql<Row>`
        select u.id, u.name, coalesce(m.login_name, a.login_name) as login_name
        from (
          (select id, name from "user"
            where id <> ${userId} and id not in (select owner_id from workspace)
              and (${guests} or id not in (select user_id from app_user_role where source = ${GUEST_SOURCE}))
            order by name limit ${MAX_CANDIDATES})
          union
          (select id, name from "user" where id = any(string_to_array(${keep.join("\n")}, E'\\n'))
            and id <> ${userId})
        ) u
        left join app_user_role m on m.user_id = u.id
        left join app_admin a on a.user_id = u.id
        order by u.name
      `;
  const seen = new Set(
    await findable(
      sql,
      userId,
      rows.map((row) => row.id),
    ),
  );
  return rows
    .filter((row) => seen.has(row.id))
    .map((row) => ({
      id: row.id,
      name: row.name?.trim() || "Sin nombre",
      loginName: row.login_name ?? "",
    }));
}

// Portfolio members for quota and access management; see space.ts.

export type PortfolioMember = {
  userId: string;
  name: string;
  loginName: string;
  access: ShareAccess;
  /** Share and whether the recipient has a direct, individually editable grant. */
  shareId: string;
  direct: boolean;
  /** Organization through which access is inherited. */
  orgName: string | null;
};

/**
 * Portfolio access from covering shares and organization membership. Across multiple shares,
 * use the strongest access level.
 */
export async function portfolioMembers(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
): Promise<PortfolioMember[]> {
  await retireExpired(sql);
  const lineage = await portfolioLineage(sql, ownerId, portfolioId);
  if (lineage.length === 0) return [];
  const items = (
    await sql<ItemRecord>`
      select id, owner_id, kind, target_id, title, visibility, access, public_token
      from share_item where owner_id = ${ownerId} and kind = 'portfolio' and visibility = 'shared'
    `
  ).filter((item) => lineage.includes(item.target_id));
  const byUser = new Map<string, PortfolioMember>();
  // Across covering shares, the strongest level wins.
  const add = (member: PortfolioMember) => {
    const known = byUser.get(member.userId);
    if (
      !known ||
      RANK[member.access] > RANK[known.access] ||
      (RANK[member.access] === RANK[known.access] && member.direct && !known.direct)
    ) {
      byUser.set(member.userId, member);
    }
  };
  for (const item of items) {
    // Within one share, direct user access overrides organization access.
    const here = new Map<string, PortfolioMember>();
    const direct = await sql<{
      user_id: string;
      name: string;
      login: string | null;
      access: string | null;
    }>`
      select g.user_id, u.name, coalesce(m.login_name, a.login_name) as login, g.access
      from share_grant g join "user" u on u.id = g.user_id
      left join app_user_role m on m.user_id = g.user_id
      left join app_admin a on a.user_id = g.user_id
      where g.share_id = ${item.id} and (g.expires_at is null or g.expires_at > ${Date.now()})
    `;
    for (const row of direct) {
      here.set(row.user_id, {
        userId: row.user_id,
        name: row.name?.trim() || row.login || "",
        loginName: row.login ?? "",
        access: isAccess(row.access) ? row.access : accessOf(item),
        shareId: item.id,
        direct: true,
        orgName: null,
      });
    }
    const viaOrg = await sql<{
      user_id: string;
      name: string;
      login: string | null;
      access: string | null;
      org_name: string;
    }>`
      with recursive tree(id, root) as (
        select o.id, o.id from app_org o join share_org_grant g on g.org_id = o.id
        where g.share_id = ${item.id} and (g.expires_at is null or g.expires_at > ${Date.now()})
        union
        select c.id, t.root from app_org c join tree t on c.parent_id = t.id
      )
      select distinct mem.user_id, u.name, coalesce(r.login_name, a.login_name) as login,
        case share_org_level(${item.id}, t.root, mem.user_id, coalesce(g.access, ${item.access}), g.member_access)
          when 3 then 'admin' when 2 then 'edit' when 1 then 'read' end as access,
        o.name as org_name
      from tree t
      join app_org_member mem on mem.org_id = t.id
      join share_org_grant g on g.share_id = ${item.id} and g.org_id = t.root and (g.expires_at is null or g.expires_at > ${Date.now()})
      join app_org o on o.id = t.root
      join "user" u on u.id = mem.user_id
      left join app_user_role r on r.user_id = mem.user_id
      left join app_admin a on a.user_id = mem.user_id
    `;
    for (const row of viaOrg) {
      // Left out by the organization's administrators.
      if (row.user_id === ownerId || !isAccess(row.access)) continue;
      const known = here.get(row.user_id);
      if (known?.direct) continue;
      const access = isAccess(row.access) ? row.access : accessOf(item);
      if (known && RANK[known.access] >= RANK[access]) continue;
      here.set(row.user_id, {
        userId: row.user_id,
        name: row.name?.trim() || row.login || "",
        loginName: row.login ?? "",
        access,
        shareId: item.id,
        direct: false,
        orgName: row.org_name,
      });
    }
    for (const member of here.values()) add(member);
  }
  const reading = await openedTo(sql, ownerId, portfolioId, [...byUser.keys()]);
  return [...byUser.values()]
    .filter((member) => reading.has(member.userId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** User access to an owner's portfolio, or null without shared access. */
export async function portfolioAccess(
  sql: Sql,
  ownerId: string,
  portfolioId: string,
  userId: string,
): Promise<ShareAccess | null> {
  if (userId === ownerId) return "admin";
  if ((await isSystemAdmin(sql, userId)) && (await workspaceByOwner(sql, ownerId))) return "admin";
  if (!(await folderOpens(sql, ownerId, userId, portfolioId))) return null;
  await retireExpired(sql);
  const lineage = await portfolioLineage(sql, ownerId, portfolioId);
  if (lineage.length === 0) return null;
  // Resolve only this user instead of enumerating every recipient. Direct grants override organization grants within a share; strongest level wins across shares.
  const rows = await sql<{ target_id: string; rank: unknown }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    )
    select s.target_id, coalesce(
      (
        select case coalesce(g.access, s.access) when 'admin' then 3 when 'edit' then 2 else 1 end
        from share_grant g where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()})
      ),
      (
        select nullif(max(share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access)), 0)
        from share_org_grant g where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()})
      )
    ) as rank
    from share_item s
    where s.owner_id = ${ownerId} and s.kind = 'portfolio' and s.visibility = 'shared'
  `;
  const best = Math.max(
    0,
    ...rows.filter((row) => lineage.includes(row.target_id)).map((row) => Number(row.rank ?? 0)),
  );
  return best > 0 ? fromRank(best) : null;
}

/** Set direct user access, overriding inherited organization access even when lowering it. */
export async function setGrantAccess(
  sql: Sql,
  shareId: string,
  userId: string,
  access: ShareAccess,
): Promise<boolean> {
  const rows = await sql<{ user_id: string }>`
    insert into share_grant (share_id, user_id, access, granted_at) values (${shareId}, ${userId}, ${access}, ${Date.now()})
    on conflict (share_id, user_id) do update set access = excluded.access
    returning user_id
  `;
  return rows.length > 0;
}

/** Share with the caller's effective access; owner receives admin. Return null when inaccessible. */
export async function shareForUser(
  sql: Sql,
  userId: string,
  shareId: string,
): Promise<{ ownerId: string; kind: ShareKind; targetId: string; access: ShareAccess } | null> {
  const item = await grantedItem(sql, userId, shareId);
  if (!item) return null;
  return {
    ownerId: item.owner_id,
    kind: item.kind,
    targetId: item.target_id,
    access: item.owner_id === userId ? "admin" : accessOf(item),
  };
}

async function ownItem(
  sql: Sql,
  ownerId: string,
  kind: ShareKind,
  targetId: string,
): Promise<ItemRecord | null> {
  const rows = await sql<ItemRecord>`
    select id, owner_id, kind, target_id, title, visibility, access, public_token,
      link_granted_at, link_expires_at, link_revoked_at
    from share_item where owner_id = ${ownerId} and kind = ${kind} and target_id = ${targetId} limit 1
  `;
  return rows[0] ?? null;
}

/** Remove a user/organization grant and archive its validity interval. */
export async function revokeShareSubject(
  sql: Sql,
  ownerId: string,
  input: { kind: ShareKind; targetId: string; subjectKind: "user" | "org"; subjectId: string },
): Promise<boolean> {
  const item = await ownItem(sql, ownerId, input.kind, input.targetId);
  if (!item) return false;
  const endedBy = await personName(sql, ownerId);
  if (input.subjectKind === "org")
    return endOrgGrant(sql, { ownerId, shareId: item.id, orgId: input.subjectId, endedBy });
  return endUserGrant(sql, { ownerId, shareId: item.id, userId: input.subjectId, endedBy });
}

/** Invalidate previously copied public links. */
export async function revokeShareLink(
  sql: Sql,
  ownerId: string,
  input: { kind: ShareKind; targetId: string },
): Promise<boolean> {
  const item = await ownItem(sql, ownerId, input.kind, input.targetId);
  if (!item?.public_token) return false;
  const endedBy = await personName(sql, ownerId);
  await endPublicLink(sql, {
    ownerId,
    shareId: item.id,
    title: item.title,
    grantedAt: millis(item.link_granted_at),
    expiresAt: millis(item.link_expires_at),
    endedBy,
  });
  await sql`
    update share_item set public_token = null, link_revoked_at = ${Date.now()} where id = ${item.id}
  `;
  return true;
}

/** Active grants, closed grant periods and recent openings. */
export async function shareActivity(
  sql: Sql,
  ownerId: string,
  input: { kind: ShareKind; targetId: string },
): Promise<{ periods: GrantPeriod[]; events: AccessHit[] }> {
  await retireExpired(sql);
  const item = await ownItem(sql, ownerId, input.kind, input.targetId);
  if (!item) return { periods: [], events: [] };
  const trail = await readTrail(sql, ownerId, "share", item.id);
  const users = await sql<{
    user_id: string;
    name: string;
    granted_at: unknown;
    expires_at: unknown;
  }>`
    select g.user_id, u.name, g.granted_at, g.expires_at from share_grant g
    join "user" u on u.id = g.user_id where g.share_id = ${item.id}
  `;
  const orgs = await sql<{
    org_id: string;
    name: string;
    granted_at: unknown;
    expires_at: unknown;
  }>`
    select g.org_id, o.name, g.granted_at, g.expires_at from share_org_grant g
    join app_org o on o.id = g.org_id where g.share_id = ${item.id}
  `;
  const open: GrantPeriod[] = [
    ...users.map((row) => ({
      subjectKind: "user" as const,
      subjectId: row.user_id,
      subjectName: row.name?.trim() || "",
      grantedAt: millis(row.granted_at) ?? 0,
      expiresAt: millis(row.expires_at),
      endedAt: null,
      endKind: "" as const,
    })),
    ...orgs.map((row) => ({
      subjectKind: "org" as const,
      subjectId: row.org_id,
      subjectName: row.name?.trim() || "",
      grantedAt: millis(row.granted_at) ?? 0,
      expiresAt: millis(row.expires_at),
      endedAt: null,
      endKind: "" as const,
    })),
  ];
  if (item.public_token && !millis(item.link_revoked_at)) {
    open.push({
      subjectKind: "link",
      subjectId: "",
      subjectName: item.title,
      grantedAt: millis(item.link_granted_at) ?? 0,
      expiresAt: millis(item.link_expires_at),
      endedAt: null,
      endKind: "",
    });
  }
  return { periods: [...open, ...trail.periods], events: trail.events };
}

/**
 * The owner of the workspace a person runs through its share (an 'admin' grant, or a system
 * administrator): who may share and publish what the workspace holds. Null otherwise.
 */
export async function runWorkspaceOwner(
  sql: Sql,
  userId: string,
  shareId: string,
): Promise<string | null> {
  const item = await grantedItem(sql, userId, shareId);
  if (!item || item.owner_id === userId || item.access !== "admin") return null;
  // An organization may give it to all its people: those of another instance run nothing here.
  if (await isGuest(sql, userId)) return null;
  return (await workspaceByOwner(sql, item.owner_id)) ? item.owner_id : null;
}

/** Whether a document or folder is the owner's and not in the trash. */
export async function ownsTarget(sql: Sql, ownerId: string, target: ShareTarget): Promise<boolean> {
  const rows =
    target.kind === "document"
      ? await sql<{ id: string }>`
          select id from vault_doc where user_id = ${ownerId} and id = ${target.targetId} and not deleted limit 1
        `
      : await sql<{ id: string }>`
          select id from vault_portfolio where user_id = ${ownerId} and id = ${target.targetId} and not deleted limit 1
        `;
  return rows.length > 0;
}

/** A workspace's root folder: its share is the workspace's own, run from its administration. */
export async function isWorkspaceRoot(
  sql: Sql,
  ownerId: string,
  target: ShareTarget,
): Promise<boolean> {
  if (target.kind !== "portfolio") return false;
  return (await workspaceByOwner(sql, ownerId))?.root_portfolio_id === target.targetId;
}
