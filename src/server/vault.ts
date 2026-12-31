import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import { folderColor } from "@/domain/vault/folder-colors";
import { replaceWikiTitle } from "@/domain/vault/links";
import { withManualLink } from "@/domain/vault/manual-link";
import { linkKey } from "@/domain/vault/anchor";
import { merge3 } from "@/domain/vault/merge";
import { descendantIds, withoutCircles } from "@/domain/vault/portfolios";
import type { PullCursor, PullPage } from "@/domain/vault/pull-pages";
import type { Document, ManualLink, Portfolio, SyncBase } from "@/domain/vault/types";
import { migrateLegacyFiles, removeFile, storeIncomingFile } from "./files";
import { ensureFileBaseline, recordFileVersion, recordVersion } from "./history";
import { noteChange } from "./notify";
import { nudgeGraph } from "./graph/nudge";
import { grafenoQuery } from "@/domain/search-text";
import { storableText } from "@/domain/storable";
import { findDocs } from "./index/query";

/**
 * Authoritative per-user server vault for browser synchronization, REST API and AI. Each
 * mutation advances the user revision. Tombstones propagate deletions; trash retains content
 * for TRASH_DAYS. See migration 0008.
 */

export const TRASH_DAYS = 30;

/** Note-text limit, approximately four hundred KB. */
export const MAX_CONTENT = 400_000;

type DocRow = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolio_id: string | null;
  content: string;
  file_name: string | null;
  file_mime: string | null;
  file_data: string | null;
  file_key: string | null;
  file_size: unknown;
  links_json: string;
  pinned: unknown;
  created_at: unknown;
  updated_at: unknown;
  created_by: string;
  updated_by: string;
  deleted: unknown;
};

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

function parseLinks(raw: string): ManualLink[] {
  try {
    const links = JSON.parse(raw) as ManualLink[];
    return Array.isArray(links)
      ? links.filter((link) => link && typeof link.targetId === "string")
      : [];
  } catch {
    return [];
  }
}

function toDocument(row: DocRow): Document {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    portfolioId: row.portfolio_id,
    content: row.content,
    file: row.file_name
      ? {
          name: row.file_name,
          mime: row.file_mime ?? "application/octet-stream",
          ...(row.file_key ? { key: row.file_key, size: Number(row.file_size ?? 0) } : {}),
          ...(row.file_data ? { dataUrl: row.file_data } : {}),
        }
      : null,
    links: parseLinks(row.links_json),
    pinned: flag(row.pinned),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
  };
}

/** Reserve the user's next revision. */
export async function nextRevision(sql: Sql, userId: string): Promise<number> {
  const rows = await sql<{ revision: number }>`
    insert into vault_state (user_id, revision) values (${userId}, 1)
    on conflict (user_id) do update set revision = vault_state.revision + 1
    returning revision
  `;
  // Every vault write reserves a revision first: the graph follows from here.
  nudgeGraph(userId);
  return Number(rows[0]!.revision);
}

export async function currentRevision(sql: Sql, userId: string): Promise<number> {
  const rows = await sql<{
    revision: number;
  }>`select revision from vault_state where user_id = ${userId}`;
  return Number(rows[0]?.revision ?? 0);
}

/** How often a write is tried again when somebody else saved the note in between. */
const WRITE_TRIES = 8;

/** False when `expected` is given and the stored version is no longer that one: nothing is written. */
async function writeDoc(
  sql: Sql,
  userId: string,
  given: Document,
  rev: number,
  onlyIfNewer: boolean,
  separateVersion = false,
  /** Change actor when different from the owner, such as a shared editor. */
  actorId = userId,
  /** When the version this one was made from was saved. */
  expected?: number,
): Promise<boolean> {
  const doc = { ...given, title: storableText(given.title), content: storableText(given.content) };
  const before = await sql<{
    title: string;
    content: string;
    deleted: unknown;
    updated_at: unknown;
  }>`
    select title, content, deleted, updated_at from vault_doc where user_id = ${userId} and id = ${doc.id} limit 1
  `;
  const prior = before[0] && !flag(before[0].deleted) ? before[0] : null;
  if (expected === undefined) await upsertDoc(sql, userId, doc, rev, onlyIfNewer);
  else if (!(await replaceDoc(sql, userId, doc, rev, expected))) return false;
  if (onlyIfNewer && prior && Number(prior.updated_at) > doc.updatedAt) return true;
  if (doc.kind !== "markdown") return true;
  if (prior && prior.title === doc.title && prior.content === doc.content) return true;
  await recordVersion(sql, userId, {
    id: doc.id,
    title: doc.title,
    content: doc.content,
    author: doc.updatedBy,
    at: doc.updatedAt,
    separate: separateVersion,
  });
  await noteChange(sql, { ownerId: userId, docId: doc.id, actorId, actorName: doc.updatedBy });
  return true;
}

/**
 * Write over the version saved at `expected` and no other, in one statement: two people saving
 * the same note at once both read the same version, and the second would erase the first.
 */
async function replaceDoc(
  sql: Sql,
  userId: string,
  doc: Document,
  rev: number,
  expected: number,
): Promise<boolean> {
  const file = doc.file;
  const rows = await sql`
    update vault_doc set
      title = ${doc.title}, kind = ${doc.kind}, portfolio_id = ${doc.portfolioId},
      content = ${doc.content}, file_name = ${file?.name ?? null}, file_mime = ${file?.mime ?? null},
      file_data = ${file?.key ? null : (file?.dataUrl ?? null)}, file_key = ${file?.key ?? null},
      file_size = ${file?.size ?? null}, links_json = ${JSON.stringify(doc.links ?? [])},
      pinned = ${doc.pinned}, updated_at = ${doc.updatedAt}, updated_by = ${doc.updatedBy}, rev = ${rev}
    where user_id = ${userId} and id = ${doc.id} and not deleted and updated_at = ${expected}
    returning id
  `;
  return rows.length > 0;
}

async function upsertDoc(
  sql: Sql,
  userId: string,
  doc: Document,
  rev: number,
  onlyIfNewer: boolean,
): Promise<void> {
  const file = doc.file;
  const links = JSON.stringify(doc.links ?? []);
  if (onlyIfNewer) {
    // Newest changes win so stale browsers cannot overwrite MCP or API changes.
    await sql`
      insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime, file_data,
        file_key, file_size, links_json, pinned, created_at, updated_at, created_by, updated_by, rev, deleted)
      values (${userId}, ${doc.id}, ${doc.title}, ${doc.kind}, ${doc.portfolioId}, ${doc.content},
        ${file?.name ?? null}, ${file?.mime ?? null}, ${file?.key ? null : (file?.dataUrl ?? null)},
        ${file?.key ?? null}, ${file?.size ?? null}, ${links}, ${doc.pinned},
        ${doc.createdAt}, ${doc.updatedAt}, ${doc.createdBy}, ${doc.updatedBy}, ${rev}, false)
      on conflict (user_id, id) do update set
        title = excluded.title, kind = excluded.kind, portfolio_id = excluded.portfolio_id,
        content = excluded.content, file_name = excluded.file_name, file_mime = excluded.file_mime,
        file_data = excluded.file_data, file_key = excluded.file_key, file_size = excluded.file_size, links_json = excluded.links_json, pinned = excluded.pinned,
        updated_at = excluded.updated_at, updated_by = excluded.updated_by, rev = excluded.rev, deleted = false,
        deleted_at = null
      where vault_doc.deleted or vault_doc.updated_at <= excluded.updated_at
    `;
    return;
  }
  await sql`
    insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime, file_data,
      file_key, file_size, links_json, pinned, created_at, updated_at, created_by, updated_by, rev, deleted)
    values (${userId}, ${doc.id}, ${doc.title}, ${doc.kind}, ${doc.portfolioId}, ${doc.content},
      ${file?.name ?? null}, ${file?.mime ?? null}, ${file?.key ? null : (file?.dataUrl ?? null)},
      ${file?.key ?? null}, ${file?.size ?? null}, ${links}, ${doc.pinned},
      ${doc.createdAt}, ${doc.updatedAt}, ${doc.createdBy}, ${doc.updatedBy}, ${rev}, false)
    on conflict (user_id, id) do update set
      title = excluded.title, kind = excluded.kind, portfolio_id = excluded.portfolio_id,
      content = excluded.content, file_name = excluded.file_name, file_mime = excluded.file_mime,
      file_data = excluded.file_data, file_key = excluded.file_key, file_size = excluded.file_size, links_json = excluded.links_json, pinned = excluded.pinned,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by, rev = excluded.rev, deleted = false,
      deleted_at = null
  `;
}

// Browser synchronization.

export type VaultChanges = {
  docs: Document[];
  deletedDocs: string[];
  portfolios: Portfolio[];
  deletedPortfolios: string[];
};

export type PushResult = {
  revision: number;
  /** Merged notes that clients must fetch again. */
  merged: string[];
  /** Conflicting notes retain the server version and return it for resolution. */
  conflicts: Document[];
};

/**
 * One edited note from a browser: joined with what was saved since its base, or returned as it is
 * on the server when both changed the same lines. "missing": the server does not have it.
 */
async function pushNote(
  sql: Sql,
  userId: string,
  incoming: Document,
  base: SyncBase,
  rev: number,
): Promise<"written" | "merged" | "missing" | Document> {
  for (let tries = 0; tries < WRITE_TRIES; tries += 1) {
    const current = await getDoc(sql, userId, incoming.id);
    if (!current) return "missing";
    const at = current.updatedAt;
    let doc = incoming;
    if (at !== base.updatedAt) {
      const result = merge3(base.content, incoming.content, current.content);
      if (!result.ok) return current;
      doc = {
        ...incoming,
        content: result.text,
        title: incoming.title !== base.title ? incoming.title : current.title,
        updatedAt: Math.max(Date.now(), at + 1),
      };
    } else if (incoming.updatedAt <= at) {
      // An edit based on current server state may write despite an older timestamp, as when explicitly keeping a local conflict version.
      doc = { ...incoming, updatedAt: at + 1 };
    }
    if (await writeDoc(sql, userId, doc, rev, false, false, userId, at))
      return doc === incoming ? "written" : "merged";
  }
  return (await getDoc(sql, userId, incoming.id)) ?? "missing";
}

/** Those of these folders that are in the trash, each with the first one above it that is not. */
async function deletedFolders(
  sql: Sql,
  userId: string,
  ids: (string | null)[],
): Promise<Map<string, string | null>> {
  const asked = [...new Set(ids.filter((id) => id !== null))];
  if (asked.length === 0) return new Map();
  const rows = await sql<{ id: string }>`
    select id from vault_portfolio
    where user_id = ${userId} and deleted and id = any(string_to_array(${asked.join(",")}, ','))
  `;
  if (rows.length === 0) return new Map();
  const all = await sql<{ id: string; parent_id: string | null; deleted: unknown }>`
    select id, parent_id, deleted from vault_portfolio where user_id = ${userId}
  `;
  const byId = new Map(all.map((row) => [row.id, row]));
  const place = (id: string): string | null => {
    const seen = new Set<string>();
    for (let at = byId.get(id); at && !seen.has(at.id); at = byId.get(at.parent_id ?? "")) {
      if (!flag(at.deleted)) return at.id;
      seen.add(at.id);
    }
    return null;
  };
  return new Map(rows.map((row) => [row.id, place(row.id)]));
}

/**
 * Apply browser changes. With a base, merge concurrent note edits through merge3 or return
 * conflicts without overwriting. Files and legacy caches without bases use newest-wins.
 */
export async function pushChanges(
  sql: Sql,
  userId: string,
  changes: VaultChanges,
): Promise<PushResult> {
  const empty =
    changes.docs.length +
      changes.deletedDocs.length +
      changes.portfolios.length +
      changes.deletedPortfolios.length ===
    0;
  if (empty) return { revision: await currentRevision(sql, userId), merged: [], conflicts: [] };
  const rev = await nextRevision(sql, userId);
  const now = Date.now();
  let moved = false;
  // What the browser has to read again: it is not here as it was sent.
  const merged: string[] = [];
  const folders = changes.portfolios.some((portfolio) => portfolio.parentId)
    ? withoutCircles(await listPortfolios(sql, userId), changes.portfolios)
    : changes.portfolios;
  for (const [index, portfolio] of folders.entries()) {
    if (portfolio !== changes.portfolios[index]) merged.push(portfolio.id);
    moved ||= !!(
      await sql`
        select 1 from vault_portfolio where user_id = ${userId} and id = ${portfolio.id}
          and parent_id is distinct from ${portfolio.parentId}
          and exists (select 1 from folder_class where owner_id = ${userId})
      `
    ).length;
    // Update links and the colour only when supplied; API and Git callers omit them.
    const links = portfolio.links ? JSON.stringify(portfolio.links) : null;
    await sql`
      insert into vault_portfolio (user_id, id, name, parent_id, rev, deleted, links_json, color)
      values (${userId}, ${portfolio.id}, ${storableText(portfolio.name)}, ${portfolio.parentId}, ${rev}, false, ${links ?? "[]"}, ${portfolio.color ?? ""})
      on conflict (user_id, id) do update set
        name = excluded.name, parent_id = excluded.parent_id, rev = excluded.rev, deleted = false, deleted_at = null,
        links_json = coalesce(${links}, vault_portfolio.links_json),
        color = coalesce(${portfolio.color ?? null}, vault_portfolio.color)
    `;
  }
  for (const id of changes.deletedPortfolios) {
    await sql`
      update vault_portfolio set deleted = true, deleted_at = ${now}, rev = ${rev}
      where user_id = ${userId} and id = ${id} and not deleted
    `;
  }
  if (moved) {
    // Its documents may have another level now, without having changed.
    const { reindexOwner } = await import("./classification");
    await reindexOwner(sql, userId);
  }
  const converted: string[] = [];
  const conflicts: Document[] = [];
  const gone = await deletedFolders(
    sql,
    userId,
    changes.docs.map((doc) => doc.portfolioId),
  );
  // Check new IDs before the batch, since the source may arrive after its copy.
  const origins = changes.docs.filter(
    (doc) => doc.derivedFrom && doc.derivedFrom !== doc.id && doc.kind === "markdown",
  );
  const known = origins.length
    ? await sql<{ id: string }>`
    select id from vault_doc where user_id=${userId} and id in
    (select jsonb_array_elements_text(${JSON.stringify(origins.map((doc) => doc.id))}::jsonb))
  `
    : [];
  for (const { base, ...sent } of changes.docs) {
    // Its folder went to the trash while it was on its way: in there nobody would find it.
    const place = sent.portfolioId ? gone.get(sent.portfolioId) : undefined;
    const incoming = place === undefined ? sent : { ...sent, portfolioId: place };
    if (place !== undefined) merged.push(sent.id);
    if (incoming.kind === "markdown" && base) {
      const result = await pushNote(sql, userId, incoming, base, rev);
      if (result === "merged") merged.push(incoming.id);
      else if (result !== "missing" && result !== "written") conflicts.push(result);
      if (result !== "missing") continue;
    }
    let doc: Document = incoming;
    if (doc.kind === "file" && doc.file) {
      // File content changes only server-side: a browser's rename or move keeps the stored file,
      // whose key is another person's when they gave the document (see transfer.ts).
      const [current] = await sql<{ file_key: string | null; file_size: unknown }>`
        select file_key, file_size from vault_doc where user_id = ${userId} and id = ${doc.id} and not deleted limit 1
      `;
      if (current?.file_key) {
        const { name, mime } = doc.file;
        const size = Number(current.file_size ?? 0);
        doc = { ...doc, file: { name, mime, key: current.file_key, size } };
      } else {
        const stored = await storeIncomingFile(sql, userId, doc.file);
        doc = { ...doc, file: stored.file };
        if (stored.converted) converted.push(doc.id);
      }
    }
    await writeDoc(sql, userId, doc, rev, true);
  }
  for (const child of origins) {
    if (known.some((r) => r.id === child.id)) continue;
    await sql`
      insert into vault_derivation(user_id,child,parent)
      select c.user_id,c.id,p.id from vault_doc c join vault_doc p on p.user_id=c.user_id
      where c.user_id=${userId} and c.id=${child.id} and c.rev=${rev} and not c.deleted
        and c.kind='markdown' and p.id=${child.derivedFrom!} and not p.deleted
        and (p.created_at,p.id)<(c.created_at,c.id)
      on conflict (user_id,child) do nothing
    `;
  }
  // Trash retains content until purge or expiry.
  for (const id of changes.deletedDocs) {
    await sql`
      update vault_doc set deleted = true, deleted_at = ${now}, rev = ${rev}
      where user_id = ${userId} and id = ${id} and not deleted
    `;
  }
  await detachLinks(sql, userId, [...changes.deletedPortfolios, ...changes.deletedDocs], rev, now);
  if (changes.deletedDocs.length > 0) await purgeExpired(sql, userId);
  if (converted.length === 0) return { revision: rev, merged, conflicts };
  // When inline file bytes move to storage, advance revision again so clients fetch the key and discard cached bytes.
  const after = await nextRevision(sql, userId);
  for (const id of converted)
    await sql`update vault_doc set rev = ${after} where user_id = ${userId} and id = ${id}`;
  return { revision: after, merged, conflicts };
}

/** Changes after since, including deletions. */
export async function pullChanges(
  sql: Sql,
  userId: string,
  since: number,
): Promise<VaultChanges & { revision: number }> {
  await migrateLegacyFiles(sql, userId, () => nextRevision(sql, userId));
  const revision = await currentRevision(sql, userId);
  const docs = await sql<DocRow>`
    select id, title, kind, portfolio_id, content, file_name, file_mime, file_data, file_key, file_size, links_json, pinned,
      created_at, updated_at, created_by, updated_by, deleted
    from vault_doc where user_id = ${userId} and rev > ${since}
  `;
  const portfolios = await sql<{
    id: string;
    name: string;
    parent_id: string | null;
    deleted: unknown;
    links_json: string | null;
    color: string;
  }>`
    select id, name, parent_id, deleted, links_json, color from vault_portfolio where user_id = ${userId} and rev > ${since}
  `;
  return {
    revision,
    docs: docs.filter((row) => !flag(row.deleted)).map(toDocument),
    deletedDocs: docs.filter((row) => flag(row.deleted)).map((row) => row.id),
    portfolios: portfolios
      .filter((row) => !flag(row.deleted))
      .map((row) => ({
        id: row.id,
        name: row.name,
        parentId: row.parent_id,
        links: parseLinks(row.links_json ?? "[]"),
        color: folderColor(row.color),
      })),
    deletedPortfolios: portfolios.filter((row) => flag(row.deleted)).map((row) => row.id),
  };
}

/** Bound both SQL materialization and the serialized RPC result, including Unicode. */
export const PULL_ROWS = 4096;
/** Pages are asked for one after another: small ones make a first visit wait for the network. */
export const PULL_BYTES = 8 * 1024 * 1024;
/**
 * A larger row travels alone, up to what one response can carry (32 MiB). Its contents are never
 * left out: the browser would send the document back without them, and they would be lost.
 */
const SINGLE_PULL_BYTES = 30 * 1024 * 1024;
type PageRow = { id: string; candidates: unknown };
type FolderRow = {
  id: string;
  name: string;
  parent_id: string | null;
  deleted: unknown;
  links_json: string | null;
  color: string;
};

/** A second, exact JSON-byte budget accounts for escaping; never skip an oversized row. */
function takePage<R extends PageRow, V>(
  rows: R[],
  value: (row: R) => V,
): { entries: V[]; next: string | false; bytes: number } {
  const entries: V[] = [];
  let bytes = 0;
  let last = "";
  for (const row of rows) {
    const entry = value(row);
    const weight = Buffer.byteLength(JSON.stringify(entry), "utf8") + 16;
    if (entries.length && bytes + weight > PULL_BYTES) break;
    if (weight > SINGLE_PULL_BYTES)
      throw new VaultError("Un documento supera el tamaño máximo de sincronización.", 413);
    entries.push(entry);
    bytes += weight;
    last = row.id;
  }
  return {
    entries,
    next: entries.length < Number(rows[0]?.candidates ?? 0) ? last : false,
    bytes,
  };
}

/**
 * A paged pull keeps the same since on every request and reads each user's tables in id order.
 * Rows edited while we walk can be read early, or be behind the cursor; the client retains
 * the FIRST revision and existing settle mark, so a later pull catches those writes. No
 * transaction or cursor is held between requests. A tombstone needs only its id.
 */
export async function pullChangesPage(
  sql: Sql,
  userId: string,
  since: number,
  page: PullCursor,
): Promise<PullPage> {
  if (page.docs === null && page.portfolios === null)
    await migrateLegacyFiles(sql, userId, () => nextRevision(sql, userId));
  const revision = await currentRevision(sql, userId);
  const result: PullPage = {
    revision,
    docs: [],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
    next: null,
  };
  const next: PullCursor = { docs: false, portfolios: false };
  let alone = false;
  if (page.docs !== false) {
    const after = page.docs;
    const rows = await sql<DocRow & PageRow>`
      with candidates as (
        select id, case when deleted then 256 else
          1024 + octet_length(content) + octet_length(links_json) +
          coalesce(octet_length(file_data), 0) end as weight
        from vault_doc
        where user_id = ${userId} and rev > ${since}
          and (${after}::text is null or id > ${after}::text)
        order by id limit ${PULL_ROWS + 1}
      ), sized as (
        select id, row_number() over (order by id) as n, count(*) over () as candidates,
          sum(weight) over (order by id) as bytes from candidates
      )
      select d.id, title, kind, portfolio_id,
        case when deleted then '' else content end as content,
        file_name, file_mime, case when deleted then null else file_data end as file_data,
        file_key, file_size, case when deleted then '[]' else links_json end as links_json,
        pinned, created_at, updated_at, created_by, updated_by, deleted, s.candidates
      from sized s join vault_doc d on d.user_id = ${userId} and d.id = s.id
      where s.n <= ${PULL_ROWS} and (s.bytes <= ${PULL_BYTES} or s.n = 1)
      order by d.id
    `;
    const selected = takePage(rows, (row) => (flag(row.deleted) ? row.id : toDocument(row)));
    for (const entry of selected.entries) {
      if (typeof entry === "string") result.deletedDocs.push(entry);
      else result.docs.push(entry);
    }
    next.docs = selected.next;
    alone = selected.bytes > PULL_BYTES;
  }
  if (alone) next.portfolios = page.portfolios;
  else if (page.portfolios !== false) {
    const after = page.portfolios;
    const rows = await sql<FolderRow & PageRow>`
      with candidates as (
        select id, case when deleted then 256 else
          512 + octet_length(name) + coalesce(octet_length(links_json), 0) end as weight
        from vault_portfolio
        where user_id = ${userId} and rev > ${since}
          and (${after}::text is null or id > ${after}::text)
        order by id limit ${PULL_ROWS + 1}
      ), sized as (
        select id, row_number() over (order by id) as n, count(*) over () as candidates,
          sum(weight) over (order by id) as bytes from candidates
      )
      select p.id, name, parent_id, deleted,
        case when deleted then '[]' else links_json end as links_json, color, s.candidates
      from sized s join vault_portfolio p on p.user_id = ${userId} and p.id = s.id
      where s.n <= ${PULL_ROWS} and (s.bytes <= ${PULL_BYTES} or s.n = 1)
      order by p.id
    `;
    const selected = takePage(rows, (row) =>
      flag(row.deleted)
        ? row.id
        : {
            id: row.id,
            name: row.name,
            parentId: row.parent_id,
            links: parseLinks(row.links_json ?? "[]"),
            color: folderColor(row.color),
          },
    );
    for (const entry of selected.entries) {
      if (typeof entry === "string") result.deletedPortfolios.push(entry);
      else result.portfolios.push(entry);
    }
    next.portfolios = selected.next;
  }
  if (next.docs !== false || next.portfolios !== false) result.next = next;
  return result;
}

// Read/write operations for API and AI.

export type DocSummary = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolioId: string | null;
  updatedAt: number;
  fileName: string | null;
  fileMime: string | null;
};

export async function listPortfolios(sql: Sql, userId: string): Promise<Portfolio[]> {
  const rows = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from vault_portfolio where user_id = ${userId} and not deleted order by name
  `;
  return rows.map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id }));
}

/** Revision up to which the vault is in Grafeno (server/index/run.ts); -1 before any. */
async function indexedThrough(sql: Sql, userId: string): Promise<number> {
  const rows = await sql<{ rev: unknown }>`select rev from index_state where user_id = ${userId}`;
  return rows[0] ? Number(rows[0].rev) : -1;
}

/** Notes read per query when looking for wiki links. */
const LINK_PAGE = 200;

/**
 * Notes that may link to a title, with their text: Grafeno finds those holding its exact words,
 * and notes changed above the vault's indexing mark are added, since Grafeno does not have their
 * latest text yet. Without Grafeno, or for a title without letters or digits, the owner's notes
 * are read page by page and matched here: Postgres never runs the text match.
 */
async function linkingNotes(
  sql: Sql,
  userId: string,
  exceptId: string,
  title: string,
): Promise<{ id: string; content: string }[]> {
  const needle = title.toLowerCase();
  // The title as written, every word whole: the notes that may hold [[title]].
  const found = await findDocs(sql, userId, title, 5000, false, true);
  const holds = (row: { content: string }) => row.content.toLowerCase().includes(needle);
  if (found !== null && found.length > 0) {
    const pending = await sql<{ id: string }>`
      select d.id from vault_doc d
      where d.user_id = ${userId} and not d.deleted and d.kind = 'markdown'
        and d.rev > ${await indexedThrough(sql, userId)}
    `;
    const ids = [
      ...new Set([...found.map((hit) => hit.id), ...pending.map((row) => row.id)]),
    ].filter((docId) => docId !== exceptId);
    const notes: { id: string; content: string }[] = [];
    for (let start = 0; start < ids.length; start += LINK_PAGE) {
      const rows = await sql<{ id: string; content: string }>`
        select id, content from vault_doc
        where user_id = ${userId} and not deleted and kind = 'markdown'
          and id = any(string_to_array(${ids.slice(start, start + LINK_PAGE).join("\n")}, E'\\n'))
      `;
      notes.push(...rows.filter(holds));
    }
    return notes;
  }
  if (found !== null && grafenoQuery(title) !== null) {
    // Grafeno holds no note with the title's words; only notes not indexed yet may.
    const rows = await sql<{ id: string; content: string }>`
      select d.id, d.content from vault_doc d
      where d.user_id = ${userId} and not d.deleted and d.kind = 'markdown' and d.id <> ${exceptId}
        and d.rev > ${await indexedThrough(sql, userId)}
    `;
    return rows.filter(holds);
  }
  const notes: { id: string; content: string }[] = [];
  let after = "";
  for (;;) {
    const rows = await sql<{ id: string; content: string }>`
      select id, content from vault_doc
      where user_id = ${userId} and not deleted and kind = 'markdown' and id > ${after}
      order by id
      limit ${LINK_PAGE}
    `;
    notes.push(...rows.filter((row) => row.id !== exceptId && holds(row)));
    if (rows.length < LINK_PAGE) return notes;
    after = rows[rows.length - 1]!.id;
  }
}

export async function listDocs(
  sql: Sql,
  userId: string,
  filter: { portfolioId?: string | null; query?: string; limit?: number } = {},
): Promise<DocSummary[]> {
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 200) || 1, 1), 500);
  const query = filter.query?.trim() ?? "";
  const byPortfolio = filter.portfolioId !== undefined;
  // Text goes to Grafeno, never to Postgres as a scan. Without Grafeno only an exact title
  // (case aside) is found, so a reference by name still resolves.
  let ids: string[] | null = null;
  let exactTitle: string | null = null;
  if (query) {
    const found = await findDocs(sql, userId, query, limit);
    if (found === null) exactTitle = query.toLowerCase();
    else {
      ids = found.map((hit) => hit.id);
      if (ids.length === 0) return [];
    }
  }
  const rows = await sql<{
    id: string;
    title: string;
    kind: "markdown" | "file";
    portfolio_id: string | null;
    updated_at: unknown;
    file_name: string | null;
    file_mime: string | null;
  }>`
    select id, title, kind, portfolio_id, updated_at, file_name, file_mime
    from vault_doc
    where user_id = ${userId} and not deleted
      and (${!byPortfolio} or coalesce(portfolio_id, '') = coalesce(${filter.portfolioId ?? null}, ''))
      and (${ids === null} or id = any(string_to_array(${(ids ?? []).join("\n")}, E'\\n')))
      and (${exactTitle === null} or lower(title) = ${exactTitle ?? ""})
    order by updated_at desc
    limit ${limit}
  `;
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    kind: row.kind,
    portfolioId: row.portfolio_id,
    updatedAt: Number(row.updated_at),
    fileName: row.file_name,
    fileMime: row.file_mime,
  }));
}

export async function getDoc(sql: Sql, userId: string, id: string): Promise<Document | null> {
  const rows = await sql<DocRow>`
    select id, title, kind, portfolio_id, content, file_name, file_mime, file_data, file_key, file_size, links_json, pinned,
      created_at, updated_at, created_by, updated_by, deleted
    from vault_doc where user_id = ${userId} and id = ${id} and not deleted limit 1
  `;
  return rows[0] ? toDocument(rows[0]) : null;
}

/** When a document was last saved, or null without it: cheap enough to ask every second. */
export async function docSavedAt(sql: Sql, userId: string, id: string): Promise<number | null> {
  const rows = await sql<{ updated_at: unknown }>`
    select updated_at from vault_doc where user_id = ${userId} and id = ${id} and not deleted limit 1
  `;
  return rows[0] ? Number(rows[0].updated_at) : null;
}

async function portfolioExists(sql: Sql, userId: string, id: string): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    select id from vault_portfolio where user_id = ${userId} and id = ${id} and not deleted limit 1
  `;
  return rows.length > 0;
}

/** Choose an unused title because wiki links resolve by title. */
export async function freeTitle(
  sql: Sql,
  userId: string,
  base: string,
  exceptId?: string,
): Promise<string> {
  const clean = base.trim().replace(/\s+/g, " ").slice(0, 200) || "Sin título";
  // The title, and titles that start with it and a space ("Acta 2"): a range on the title index
  // (vault_doc_title_key), which also holds with prepared statements, unlike LIKE.
  const rows = await sql<{ title: string }>`
    select title from vault_doc
    where user_id = ${userId} and not deleted and kind = 'markdown' and id <> ${exceptId ?? ""}
      and (lower(title) = lower(${clean})
        or (lower(title) ~>=~ lower(${`${clean} `}) and lower(title) ~<~ lower(${`${clean}!`})))
  `;
  const taken = new Set(rows.map((row) => row.title.toLowerCase()));
  if (!taken.has(clean.toLowerCase())) return clean;
  let index = 2;
  while (taken.has(`${clean} ${index}`.toLowerCase())) index += 1;
  return `${clean} ${index}`;
}

export class VaultError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** The note is no longer the version the change was made from. */
export class StaleNote extends VaultError {
  constructor() {
    super("La nota cambió mientras la editabas.", 409);
  }
}

export async function createNote(
  sql: Sql,
  userId: string,
  input: { title: string; content: string; portfolioId: string | null; actor: string },
): Promise<Document> {
  if (input.content.length > MAX_CONTENT) throw new VaultError("La nota es demasiado larga.");
  if (input.portfolioId && !(await portfolioExists(sql, userId, input.portfolioId))) {
    throw new VaultError("Ese portafolio no existe.", 404);
  }
  const title = await freeTitle(sql, userId, input.title);
  const now = Date.now();
  const content = input.content.trim() ? input.content : `# ${title}\n\n`;
  const doc: Document = {
    id: crypto.randomUUID(),
    title,
    kind: "markdown",
    portfolioId: input.portfolioId,
    content,
    file: null,
    links: [],
    pinned: false,
    createdAt: now,
    updatedAt: now,
    createdBy: input.actor,
    updatedBy: input.actor,
  };
  await writeDoc(sql, userId, doc, await nextRevision(sql, userId), false);
  return doc;
}

export async function updateNote(
  sql: Sql,
  userId: string,
  id: string,
  input: {
    title?: string;
    /**
     * The new text, or how to make it from the one there is: asked again when somebody else saves
     * meanwhile, so what they wrote is not lost.
     */
    content?: string | ((current: string) => string);
    portfolioId?: string | null;
    actor: string;
    /** Non-owner mutation actor for email notifications. */
    actorId?: string;
    separateVersion?: boolean;
    /** Only over the version saved then; otherwise StaleNote. */
    expected?: number;
  },
): Promise<Document> {
  // Several changes sent together (an agent does it) each wait for the others: more turns.
  const limit = typeof input.content === "function" ? WRITE_TRIES * 10 : WRITE_TRIES;
  for (let tries = 0; tries < limit; tries += 1) {
    const doc = await updateNoteOnce(sql, userId, id, input);
    if (doc) return doc;
    if (tries >= WRITE_TRIES) await new Promise((done) => setTimeout(done, Math.random() * 100));
  }
  throw new StaleNote();
}

/** Null when somebody else saved the note between reading and writing it. */
async function updateNoteOnce(
  sql: Sql,
  userId: string,
  id: string,
  input: Parameters<typeof updateNote>[3],
): Promise<Document | null> {
  const current = await getDoc(sql, userId, id);
  if (!current) throw new VaultError("Esa nota no existe.", 404);
  if (input.expected !== undefined && input.expected !== current.updatedAt) throw new StaleNote();
  if (input.content !== undefined && current.kind !== "markdown")
    throw new VaultError("Un archivo no tiene texto que editar.");
  const content =
    typeof input.content === "function" ? input.content(current.content) : input.content;
  if (content !== undefined && content.length > MAX_CONTENT)
    throw new VaultError("La nota es demasiado larga.");
  if (input.portfolioId && !(await portfolioExists(sql, userId, input.portfolioId))) {
    throw new VaultError("Ese portafolio no existe.", 404);
  }
  const rev = await nextRevision(sql, userId);
  const now = Math.max(Date.now(), current.updatedAt + 1);
  let title = current.title;
  if (input.title !== undefined && input.title.trim() && input.title.trim() !== current.title) {
    title = await freeTitle(sql, userId, input.title, id);
    // Renaming updates wiki links referencing the previous title, matching browser behavior.
    const others = await linkingNotes(sql, userId, id, current.title);
    for (const other of others) {
      const next = replaceWikiTitle(other.content, current.title, title);
      if (next === other.content) continue;
      await sql`
        update vault_doc set content = ${next}, updated_at = ${now}, updated_by = ${input.actor}, rev = ${rev}
        where user_id = ${userId} and id = ${other.id} and content = ${other.content}
      `;
    }
  }
  const doc: Document = {
    ...current,
    title,
    content: content ?? current.content,
    portfolioId: input.portfolioId !== undefined ? input.portfolioId : current.portfolioId,
    updatedAt: now,
    updatedBy: input.actor,
  };
  const written = await writeDoc(
    sql,
    userId,
    doc,
    rev,
    false,
    input.separateVersion,
    input.actorId ?? userId,
    current.updatedAt,
  );
  return written ? doc : null;
}

/**
 * Store a manual link on the owner's document and advance the revision. File bytes stay. A PDF
 * does not gain a note version. "full" means the document already has the link limit.
 */
export async function attachManualLink(
  sql: Sql,
  userId: string,
  docId: string,
  link: ManualLink,
  actor: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (let tries = 0; tries < WRITE_TRIES; tries += 1) {
    const current = await getDoc(sql, userId, docId);
    if (!current) return { ok: false, error: "No lo encontré entre lo que puedes abrir." };
    if (link.targetId === docId && link.target !== "portfolio") {
      return { ok: false, error: "Un documento no se vincula consigo mismo." };
    }
    const links = withManualLink(current.links, link);
    if (links === "full") return { ok: false, error: "Hay demasiados vínculos en este documento." };
    const at = current.updatedAt;
    const doc = { ...current, links, updatedAt: Math.max(Date.now(), at + 1), updatedBy: actor };
    const rev = await nextRevision(sql, userId);
    if (await writeDoc(sql, userId, doc, rev, false, false, userId, at)) return { ok: true };
  }
  return { ok: false, error: "La nota cambió mientras la editabas." };
}

export async function deleteDoc(sql: Sql, userId: string, id: string): Promise<void> {
  const current = await getDoc(sql, userId, id);
  if (!current) throw new VaultError("Ese documento no existe.", 404);
  await pushChanges(sql, userId, {
    docs: [],
    deletedDocs: [id],
    portfolios: [],
    deletedPortfolios: [],
  });
}

/**
 * Move a portfolio, its nested portfolios and the documents inside them to the trash. Bytes stay
 * until purge. Null when the portfolio is already gone.
 */
export async function trashPortfolio(
  sql: Sql,
  userId: string,
  portfolioId: string,
): Promise<{ portfolios: number; documents: number } | null> {
  const portfolios = await listPortfolios(sql, userId);
  if (!portfolios.some((portfolio) => portfolio.id === portfolioId)) return null;
  const folderIds = [...descendantIds(portfolios, portfolioId)];
  const documents = await sql<{ id: string }>`
    select id from vault_doc
    where user_id = ${userId} and not deleted
      and portfolio_id = any(string_to_array(${folderIds.join(",")}, ','))
  `;
  await pushChanges(sql, userId, {
    docs: [],
    deletedDocs: documents.map((row) => row.id),
    portfolios: [],
    deletedPortfolios: folderIds,
  });
  return { portfolios: folderIds.length, documents: documents.length };
}

export async function createPortfolio(
  sql: Sql,
  userId: string,
  input: { name: string; parentId: string | null },
): Promise<Portfolio> {
  const name = input.name.trim().replace(/[\\/]/g, "").slice(0, 120);
  if (!name) throw new VaultError("Escribe un nombre.");
  if (input.parentId && !(await portfolioExists(sql, userId, input.parentId))) {
    throw new VaultError("El portafolio padre no existe.", 404);
  }
  const taken = await sql<{ id: string }>`
    select id from vault_portfolio
    where user_id = ${userId} and not deleted and lower(name) = lower(${name})
      and coalesce(parent_id, '') = coalesce(${input.parentId}, '')
    limit 1
  `;
  if (taken[0]) throw new VaultError("Ya hay un portafolio con ese nombre ahí.", 409);
  const portfolio: Portfolio = { id: crypto.randomUUID(), name, parentId: input.parentId };
  await pushChanges(sql, userId, {
    docs: [],
    deletedDocs: [],
    portfolios: [portfolio],
    deletedPortfolios: [],
  });
  return portfolio;
}

/**
 * Rename a portfolio or move it under another one (null for the root). A portfolio cannot move
 * inside itself, and a name stays unique among its siblings.
 */
export async function updatePortfolio(
  sql: Sql,
  userId: string,
  id: string,
  input: { name?: string; parentId?: string | null },
): Promise<Portfolio> {
  const portfolios = await listPortfolios(sql, userId);
  const current = portfolios.find((portfolio) => portfolio.id === id);
  if (!current) throw new VaultError("Ese portafolio no existe.", 404);
  const name =
    input.name === undefined ? current.name : input.name.trim().replace(/[\\/]/g, "").slice(0, 120);
  if (!name) throw new VaultError("Escribe un nombre.");
  const parentId = input.parentId === undefined ? current.parentId : input.parentId;
  if (parentId) {
    if (!portfolios.some((portfolio) => portfolio.id === parentId))
      throw new VaultError("El portafolio de destino no existe.", 404);
    if (descendantIds(portfolios, id).has(parentId))
      throw new VaultError("Un portafolio no puede ir dentro de sí mismo.", 409);
  }
  const taken = portfolios.some(
    (portfolio) =>
      portfolio.id !== id &&
      (portfolio.parentId ?? null) === (parentId ?? null) &&
      portfolio.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) throw new VaultError("Ya hay un portafolio con ese nombre ahí.", 409);
  const portfolio: Portfolio = { ...current, name, parentId: parentId ?? null };
  await pushChanges(sql, userId, {
    docs: [],
    deletedDocs: [],
    portfolios: [portfolio],
    deletedPortfolios: [],
  });
  return portfolio;
}

// Imports: folders, notes and files registered one by one as a background upload goes, so each is
// on the server (and can be opened, shared, indexed or trashed) as soon as the browser shows it.

/** Raised when the folder an imported item goes into is gone; the item is reported, not placed. */
async function requireFolder(sql: Sql, userId: string, id: string | null): Promise<void> {
  if (id && !(await portfolioExists(sql, userId, id)))
    throw new VaultError("La carpeta de destino ya no existe.", 409);
}

/**
 * Id of the folder `name` under parentId when an import creates it. The same for every request,
 * so two imports making that folder at the same moment (two tabs, a retry) write one row instead
 * of two folders with the same name.
 */
export function importFolderId(parentId: string | null, name: string): string {
  return `imp-${createHash("sha256")
    .update(`${parentId ?? ""}/${name}`)
    .digest("hex")
    .slice(0, 40)}`;
}

/**
 * The folder named `name` under parentId: an existing one with that name (the same import sent
 * again, or a folder already there), or a new one. Never a second folder with the same name in
 * the same place.
 */
export async function ensureImportFolder(
  sql: Sql,
  userId: string,
  input: { id: string; name: string; parentId: string | null },
): Promise<{ portfolio: Portfolio; created: boolean; revision: number }> {
  const name = input.name.trim().replace(/[\\/]/g, "").slice(0, 120);
  if (!name) throw new VaultError("La carpeta no tiene nombre.");
  await requireFolder(sql, userId, input.parentId);
  const stable = importFolderId(input.parentId, name);
  const found = await sql<{
    id: string;
    name: string;
    parent_id: string | null;
    links_json: string;
    color: string;
    deleted: unknown;
  }>`
    select id, name, parent_id, links_json, color, deleted from vault_portfolio
    where user_id = ${userId}
      and (id = ${stable} or (not deleted and name = ${name}
        and coalesce(parent_id, '') = coalesce(${input.parentId}, '')))
    order by deleted, (id = ${stable}) desc
    limit 1
  `;
  const row = found[0];
  if (row && !flag(row.deleted)) {
    return {
      portfolio: {
        id: row.id,
        name: row.name,
        parentId: row.parent_id,
        links: parseLinks(row.links_json ?? "[]"),
        color: folderColor(row.color),
      },
      created: false,
      revision: await currentRevision(sql, userId),
    };
  }
  // The stable id belongs to a folder in the trash: a new id, so the trash keeps that one.
  const id = row ? input.id : stable;
  const portfolio: Portfolio = { id, name, parentId: input.parentId, links: [] };
  const result = await pushChanges(sql, userId, {
    docs: [],
    deletedDocs: [],
    portfolios: [portfolio],
    deletedPortfolios: [],
  });
  return { portfolio, created: true, revision: result.revision };
}

/**
 * Store an imported document (a note, or a file whose object was just uploaded and scanned)
 * under the browser's id. Sending the same id again, even at the same moment, returns what is
 * stored: one insert claims the id and a retried request never makes a second copy.
 */
export async function registerImportedDoc(
  sql: Sql,
  userId: string,
  given: Document,
): Promise<{ doc: Document; created: boolean; revision: number }> {
  const doc = { ...given, title: storableText(given.title), content: storableText(given.content) };
  if (doc.content.length > MAX_CONTENT) throw new VaultError("La nota es demasiado larga.");
  await requireFolder(sql, userId, doc.portfolioId);
  const file = doc.kind === "file" ? (await storeIncomingFile(sql, userId, doc.file)).file : null;
  const rev = await nextRevision(sql, userId);
  const claimed = await sql<{ id: string }>`
    insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime,
      file_key, file_size, links_json, pinned, created_at, updated_at, created_by, updated_by, rev, deleted)
    values (${userId}, ${doc.id}, ${doc.title}, ${doc.kind}, ${doc.portfolioId}, ${doc.content},
      ${file?.name ?? null}, ${file?.mime ?? null}, ${file?.key ?? null}, ${file?.size ?? null},
      ${JSON.stringify(doc.links ?? [])}, ${doc.pinned}, ${doc.createdAt}, ${doc.updatedAt},
      ${doc.createdBy}, ${doc.updatedBy}, ${rev}, false)
    on conflict (user_id, id) do nothing
    returning id
  `;
  if (!claimed[0]) {
    const existing = await getDoc(sql, userId, doc.id);
    // An id already used by something in the trash is not reused: that would restore it.
    if (!existing) throw new VaultError("Ese documento ya existió y está en la papelera.", 409);
    return { doc: existing, created: false, revision: await currentRevision(sql, userId) };
  }
  // A note gets its first version and its change notices, as when it is written by a sync.
  if (doc.kind === "markdown") await writeDoc(sql, userId, { ...doc, file: null }, rev, false);
  const stored = await getDoc(sql, userId, doc.id);
  if (!stored) throw new VaultError("No se pudo guardar el documento.", 500);
  return { doc: stored, created: true, revision: rev };
}

/**
 * Replace file content after Office saves or restores. The new object already exists; retain
 * the old one in history.
 */
export async function replaceFile(
  sql: Sql,
  userId: string,
  id: string,
  input: {
    key: string;
    size: number;
    actor: string;
    actorId?: string;
    separateVersion?: boolean;
    autosave?: boolean;
    /** Replace only while this is still the current file key (409 otherwise). */
    expectedKey?: string;
  },
): Promise<Document> {
  const current = await getDoc(sql, userId, id);
  if (!current?.file?.key) throw new VaultError("Ese archivo no existe.", 404);
  const changed = () =>
    new VaultError("El archivo cambió mientras tanto. Vuelve a intentarlo.", 409);
  if (input.expectedKey != null && current.file.key !== input.expectedKey) throw changed();
  await ensureFileBaseline(sql, userId, {
    id,
    title: current.title,
    key: current.file.key,
    size: current.file.size ?? 0,
    author: current.updatedBy,
    at: current.updatedAt,
  });
  const now = Date.now();
  const rev = await nextRevision(sql, userId);
  // Compare-and-set on the key read above, so a file written meanwhile is never overwritten.
  const updated = await sql<{ id: string }>`
    update vault_doc set file_key = ${input.key}, file_size = ${input.size}, updated_at = ${now}, updated_by = ${input.actor},
      rev = ${rev}
    where user_id = ${userId} and id = ${id}
      and (${input.expectedKey ?? null}::text is null or file_key = ${input.expectedKey ?? null})
    returning id
  `;
  if (!updated[0]) throw changed();
  await recordFileVersion(sql, userId, {
    id,
    title: current.title,
    key: input.key,
    size: input.size,
    author: input.actor,
    at: now,
    separate: input.separateVersion,
    autosave: input.autosave,
  });
  await noteChange(sql, {
    ownerId: userId,
    docId: id,
    actorId: input.actorId ?? userId,
    actorName: input.actor,
  });
  const doc = await getDoc(sql, userId, id);
  if (!doc) throw new VaultError("Ese archivo no existe.", 404);
  return doc;
}

// Trash.

type LinkSource = "doc" | "portfolio";

/** The same link: kind, target, PDF phrase and share. */
function sameLink(a: ManualLink, b: ManualLink): boolean {
  return (
    a.kind === b.kind &&
    linkKey(a) === linkKey(b) &&
    (a.target ?? "") === (b.target ?? "") &&
    (a.shareId ?? "") === (b.shareId ?? "")
  );
}

async function sourceLinks(
  sql: Sql,
  userId: string,
  kind: LinkSource,
  id: string,
): Promise<ManualLink[] | null> {
  const rows =
    kind === "doc"
      ? await sql<{ links_json: string | null }>`
          select links_json from vault_doc where user_id = ${userId} and id = ${id} and not deleted limit 1`
      : await sql<{ links_json: string | null }>`
          select links_json from vault_portfolio where user_id = ${userId} and id = ${id} and not deleted limit 1`;
  return rows[0] ? parseLinks(rows[0].links_json ?? "[]") : null;
}

async function writeLinks(
  sql: Sql,
  userId: string,
  kind: LinkSource,
  id: string,
  links: ManualLink[],
  rev: number,
): Promise<void> {
  const json = JSON.stringify(links);
  if (kind === "doc")
    await sql`update vault_doc set links_json = ${json}, rev = ${rev} where user_id = ${userId} and id = ${id}`;
  else
    await sql`update vault_portfolio set links_json = ${json}, rev = ${rev} where user_id = ${userId} and id = ${id}`;
}

/**
 * Take out of live documents and portfolios their manual links to what was just deleted, and
 * keep them in trash_link, so restoring it puts them back (reattachLinks). Links into someone
 * else's share are not about this vault and stay.
 */
export async function detachLinks(
  sql: Sql,
  userId: string,
  targets: string[],
  rev: number,
  now: number,
): Promise<void> {
  if (targets.length === 0) return;
  const gone = new Set(targets);
  // Ids hold no commas, quotes or LIKE wildcards; anything else is dropped from the pattern.
  const patterns = targets.map((id) => `%"targetId":"${id.replace(/[,"%_\\]/g, "")}"%`).join(",");
  const sources: { kind: LinkSource; id: string; links_json: string | null }[] = [
    ...(
      await sql<{ id: string; links_json: string | null }>`
        select id, links_json from vault_doc
        where user_id = ${userId} and not deleted and links_json like any(string_to_array(${patterns}, ','))`
    ).map((row) => ({ kind: "doc" as const, ...row })),
    ...(
      await sql<{ id: string; links_json: string | null }>`
        select id, links_json from vault_portfolio
        where user_id = ${userId} and not deleted and links_json like any(string_to_array(${patterns}, ','))`
    ).map((row) => ({ kind: "portfolio" as const, ...row })),
  ];
  for (const source of sources) {
    const links = parseLinks(source.links_json ?? "[]");
    const removed = links.filter((link) => !link.shareId && gone.has(link.targetId));
    if (removed.length === 0) continue;
    for (const link of removed)
      await sql`
        insert into trash_link (user_id, target_id, source_kind, source_id, link_json, deleted_at)
        values (${userId}, ${link.targetId}, ${source.kind}, ${source.id}, ${JSON.stringify(link)}, ${now})
        on conflict do nothing
      `;
    await writeLinks(
      sql,
      userId,
      source.kind,
      source.id,
      links.filter((link) => !removed.includes(link)),
      rev,
    );
  }
}

/**
 * Put back the links kept by detachLinks once both ends are alive again: links to what was
 * restored, and links from what was restored to targets that are alive. A link whose source is
 * still in the trash waits for it.
 */
async function reattachLinks(
  sql: Sql,
  userId: string,
  restored: string[],
  rev: number,
): Promise<void> {
  if (restored.length === 0) return;
  const list = restored.join(",");
  const rows = await sql<{
    target_id: string;
    source_kind: LinkSource;
    source_id: string;
    link_json: string;
  }>`
    select target_id, source_kind, source_id, link_json from trash_link
    where user_id = ${userId}
      and (target_id = any(string_to_array(${list}, ',')) or source_id = any(string_to_array(${list}, ',')))
  `;
  for (const row of rows) {
    const alive = await sql<{ id: string }>`
      select id from vault_doc where user_id = ${userId} and id = ${row.target_id} and not deleted
      union all
      select id from vault_portfolio where user_id = ${userId} and id = ${row.target_id} and not deleted
    `;
    const links = await sourceLinks(sql, userId, row.source_kind, row.source_id);
    if (!alive[0] || !links) continue;
    const parsed = parseLinks(`[${row.link_json}]`)[0];
    if (parsed && !links.some((link) => sameLink(link, parsed)))
      await writeLinks(sql, userId, row.source_kind, row.source_id, [...links, parsed], rev);
    await sql`
      delete from trash_link where user_id = ${userId} and target_id = ${row.target_id}
        and source_kind = ${row.source_kind} and source_id = ${row.source_id} and link_json = ${row.link_json}
    `;
  }
}

export type TrashItem = {
  id: string;
  title: string;
  kind: "markdown" | "file" | "portfolio";
  portfolioId: string | null;
  portfolioName: string | null;
  deletedAt: number;
  /** Number of documents restored with a portfolio. */
  count?: number;
};

type TrashedPortfolio = { id: string; name: string; parent_id: string | null; deleted_at: unknown };

/** Deleted portfolios still recoverable from trash. */
async function trashedPortfolios(sql: Sql, userId: string): Promise<TrashedPortfolio[]> {
  return sql<TrashedPortfolio>`
    select id, name, parent_id, deleted_at from vault_portfolio
    where user_id = ${userId} and deleted and deleted_at is not null
  `;
}

/** ID and its trashed descendant portfolios. */
function trashedSubtree(trashed: TrashedPortfolio[], id: string): Set<string> {
  return descendantIds(
    trashed.map((portfolio) => ({ id: portfolio.id, parentId: portfolio.parent_id })),
    id,
  );
}

/**
 * List deleted portfolios once with their contents; list individually deleted documents only
 * when their portfolio survives.
 */
export async function listTrash(sql: Sql, userId: string): Promise<TrashItem[]> {
  await purgeExpired(sql, userId);
  const trashed = await trashedPortfolios(sql, userId);
  const trashedIds = new Set(trashed.map((portfolio) => portfolio.id));
  const rows = await sql<{
    id: string;
    title: string;
    kind: "markdown" | "file";
    portfolio_id: string | null;
    portfolio_name: string | null;
    deleted_at: unknown;
  }>`
    select d.id, d.title, d.kind, d.portfolio_id, p.name as portfolio_name, d.deleted_at
    from vault_doc d
    left join vault_portfolio p on p.user_id = d.user_id and p.id = d.portfolio_id
    where d.user_id = ${userId} and d.deleted and d.deleted_at is not null
  `;
  const names = await sql<{
    id: string;
    name: string;
  }>`select id, name from vault_portfolio where user_id = ${userId}`;
  const nameById = new Map(names.map((row) => [row.id, row.name]));
  const nameOf = (id: string | null) => (id ? (nameById.get(id) ?? null) : null);
  const trashedAt = new Map(
    trashed.map((portfolio) => [portfolio.id, Number(portfolio.deleted_at)]),
  );
  // Listed on its own unless its folder went to the trash with it (or after it is restored with
  // that folder; see restorePortfolio): one deleted before its folder keeps its own entry.
  const ownEntry = (parentId: string | null, deletedAt: unknown) =>
    !parentId || !trashedIds.has(parentId) || Number(deletedAt) < (trashedAt.get(parentId) ?? 0);
  const docs: TrashItem[] = rows
    .filter((row) => ownEntry(row.portfolio_id, row.deleted_at))
    .map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.kind,
      portfolioId: row.portfolio_id,
      portfolioName: row.portfolio_name,
      deletedAt: Number(row.deleted_at),
    }));
  // Deletion times of the trashed documents of each folder, and each trashed folder's trashed
  // subfolders: counting is then a walk of each entry's own subtree, not a scan per entry.
  const docTimes = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.portfolio_id) continue;
    const list = docTimes.get(row.portfolio_id) ?? [];
    list.push(Number(row.deleted_at));
    docTimes.set(row.portfolio_id, list);
  }
  const childrenOf = new Map<string, TrashedPortfolio[]>();
  for (const portfolio of trashed) {
    if (!portfolio.parent_id) continue;
    const list = childrenOf.get(portfolio.parent_id) ?? [];
    list.push(portfolio);
    childrenOf.set(portfolio.parent_id, list);
  }
  const portfolios: TrashItem[] = trashed
    .filter((portfolio) => ownEntry(portfolio.parent_id, portfolio.deleted_at))
    .map((portfolio) => {
      // What restoring it brings back; see restorePortfolio: the folders deleted with it or
      // after it, and their documents deleted with it or after it.
      const cutoff = Number(portfolio.deleted_at);
      let count = 0;
      const seen = new Set<string>();
      const stack = [portfolio.id];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        for (const at of docTimes.get(id) ?? []) if (at >= cutoff) count += 1;
        for (const child of childrenOf.get(id) ?? [])
          if (Number(child.deleted_at) >= cutoff) stack.push(child.id);
      }
      return {
        id: portfolio.id,
        title: portfolio.name,
        kind: "portfolio" as const,
        portfolioId: portfolio.parent_id,
        portfolioName: nameOf(portfolio.parent_id),
        deletedAt: cutoff,
        count,
      };
    });
  return [...portfolios, ...docs].sort((a, b) => b.deletedAt - a.deletedAt);
}

/**
 * Restore deleted portfolio ancestors. Return the original destination or root if an ancestor
 * was permanently removed.
 */
async function reviveParents(
  sql: Sql,
  userId: string,
  portfolioId: string | null,
  rev: number,
  /** Collects the ids of the ancestors brought back. */
  revived: string[] = [],
): Promise<string | null> {
  let cursor = portfolioId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const found = await sql<{ parent_id: string | null; deleted: unknown; deleted_at: unknown }>`
      select parent_id, deleted, deleted_at from vault_portfolio where user_id = ${userId} and id = ${cursor} limit 1
    `;
    const folder = found[0];
    if (!folder || (flag(folder.deleted) && folder.deleted_at == null)) return null;
    if (flag(folder.deleted)) {
      await sql`
        update vault_portfolio set deleted = false, deleted_at = null, rev = ${rev}
        where user_id = ${userId} and id = ${cursor}
      `;
      revived.push(cursor);
    }
    cursor = folder.parent_id;
  }
  return portfolioId;
}

/** Restore a document and any trashed ancestors; fall back to root when its portfolio no longer exists. */
export async function restoreFromTrash(
  sql: Sql,
  userId: string,
  id: string,
  actor: string,
): Promise<Document> {
  const rows = await sql<{ title: string; kind: string; portfolio_id: string | null }>`
    select title, kind, portfolio_id from vault_doc
    where user_id = ${userId} and id = ${id} and deleted and deleted_at is not null limit 1
  `;
  const row = rows[0];
  if (!row) throw new VaultError("Ese documento ya no está en la papelera.", 404);
  const rev = await nextRevision(sql, userId);
  const revived: string[] = [];
  const portfolioId = await reviveParents(sql, userId, row.portfolio_id, rev, revived);
  await reviveDoc(sql, userId, id, row, portfolioId, actor, rev);
  await reattachLinks(sql, userId, [id, ...revived], rev);
  const doc = await getDoc(sql, userId, id);
  if (!doc) throw new VaultError("No se pudo recuperar.", 500);
  return doc;
}

async function reviveDoc(
  sql: Sql,
  userId: string,
  id: string,
  row: { title: string; kind: string },
  portfolioId: string | null,
  actor: string,
  rev: number,
): Promise<void> {
  const title = row.kind === "markdown" ? await freeTitle(sql, userId, row.title, id) : row.title;
  await sql`
    update vault_doc set deleted = false, deleted_at = null, title = ${title}, portfolio_id = ${portfolioId},
      updated_at = ${Date.now()}, updated_by = ${actor}, rev = ${rev}
    where user_id = ${userId} and id = ${id}
  `;
}

/**
 * Restore a portfolio subtree and trashed ancestors, falling back to root if an ancestor was
 * permanently removed.
 */
async function restorePortfolio(
  sql: Sql,
  userId: string,
  id: string,
  actor: string,
): Promise<void> {
  const trashed = await trashedPortfolios(sql, userId);
  const portfolio = trashed.find((item) => item.id === id);
  if (!portfolio) throw new VaultError("Ese portafolio ya no está en la papelera.", 404);
  // What went to the trash with this portfolio (the same deletion or a later one); a subfolder or
  // a document deleted on its own before stays in the trash as its own entry.
  const cutoff = Number(portfolio.deleted_at);
  const withIt = trashed.filter((item) => item.id === id || Number(item.deleted_at) >= cutoff);
  const rev = await nextRevision(sql, userId);
  const revived: string[] = [];
  const parentId = await reviveParents(sql, userId, portfolio.parent_id, rev, revived);
  for (const folder of trashedSubtree(withIt, id)) {
    revived.push(folder);
    await sql`
      update vault_portfolio set deleted = false, deleted_at = null, rev = ${rev}
      where user_id = ${userId} and id = ${folder}
    `;
    const docs = await sql<{ id: string; title: string; kind: string }>`
      select id, title, kind from vault_doc
      where user_id = ${userId} and deleted and deleted_at is not null and portfolio_id = ${folder}
        and deleted_at >= ${cutoff}
    `;
    for (const doc of docs) {
      await reviveDoc(sql, userId, doc.id, doc, folder, actor, rev);
      revived.push(doc.id);
    }
  }
  await reattachLinks(sql, userId, revived, rev);
  await sql`update vault_portfolio set parent_id = ${parentId} where user_id = ${userId} and id = ${id}`;
}

/** Restore one trashed document or portfolio; see listTrash. */
export async function restoreTrashItem(
  sql: Sql,
  userId: string,
  id: string,
  actor: string,
): Promise<{ id: string; kind: "document" | "portfolio" }> {
  const trashed = await trashedPortfolios(sql, userId);
  if (trashed.some((portfolio) => portfolio.id === id)) {
    await restorePortfolio(sql, userId, id, actor);
    return { id, kind: "portfolio" };
  }
  const doc = await restoreFromTrash(sql, userId, id, actor);
  return { id: doc.id, kind: "document" };
}

/** False when it was not in the trash, or had already gone. */
/** Ids as one text parameter, for `= any(string_to_array(…))`: every driver passes a string. */
const idList = (ids: readonly string[]) => ids.join("\n");

/** Files deleted from the storage at once while purging. */
const PURGE_FILE_LANES = 8;

/**
 * Purge trashed documents for good, in batches: each step is one statement for the whole batch
 * instead of a dozen per document. Their rows are emptied first; then their files and the
 * files of their versions leave the storage, a few at a time (a deletion the storage does not
 * confirm is asked again later, see blob-deletions.ts). Returns how many were in the trash.
 */
async function purgeDocs(sql: Sql, userId: string, ids: readonly string[]): Promise<number> {
  let gone = 0;
  const keys = new Set<string>();
  for (let at = 0; at < ids.length; at += 500) {
    const asked = idList(ids.slice(at, at + 500));
    // Emptied and read in one statement: only what is still deleted. One restored meanwhile (the
    // list a browser shows may be old) keeps its versions, comments, signatures and rows.
    const rows = await sql<{ id: string; file_key: string | null; trashed: unknown }>`
      with old as (
        select id, file_key, deleted_at is not null as trashed from vault_doc
        where user_id = ${userId} and deleted
          and id = any(string_to_array(${asked}, E'\\n'))
        for update
      )
      update vault_doc d set content = '', file_data = null, file_key = null, file_size = null,
        links_json = '[]', deleted_at = null
      from old
      where d.user_id = ${userId} and d.id = old.id
      returning d.id, old.file_key, old.trashed
    `;
    if (rows.length === 0) continue;
    for (const row of rows) {
      if (row.file_key) keys.add(row.file_key);
      if (row.trashed === true || row.trashed === "t" || row.trashed === 1) gone += 1;
    }
    const batch = idList(rows.map((row) => row.id));
    const versions = await sql<{ file_key: string | null }>`
      delete from vault_doc_version
      where user_id = ${userId} and doc_id = any(string_to_array(${batch}, E'\\n'))
      returning file_key
    `;
    for (const version of versions) if (version.file_key) keys.add(version.file_key);
    await sql`
      delete from trash_link where user_id = ${userId}
        and (target_id = any(string_to_array(${batch}, E'\\n'))
          or source_id = any(string_to_array(${batch}, E'\\n')))
    `;
    await sql`delete from doc_comment where owner_id = ${userId} and doc_id = any(string_to_array(${batch}, E'\\n'))`;
    await sql`
      with gone as (
        delete from work_document where owner_id = ${userId}
          and doc_id = any(string_to_array(${batch}, E'\\n'))
        returning project_id, package_id, purpose
      )
      insert into work_change (project_id, at, kind, changes, package_id)
      select project_id, ${Date.now()}::bigint, 'document-removed',
        jsonb_build_array(jsonb_build_object('field', 'purpose', 'to', purpose)), package_id from gone
    `;
    for (const table of [
      "doc_signature",
      "doc_signature_file",
      "doc_signature_stamp",
      "doc_signature_copy",
      "doc_signature_document",
      "workspace_doc_access",
      "workspace_doc_default",
      // Also table columns and rows; see table.ts.
      "data_meta",
      "data_form",
      "app_link",
      "data_row",
      "data_row_history",
      "data_field",
    ])
      await sql.query(
        `delete from ${table} where owner_id = $1 and doc_id = any(string_to_array($2, E'\\n'))`,
        [userId, batch],
      );
  }
  const pending = [...keys];
  const lane = async () => {
    for (let key = pending.pop(); key; key = pending.pop()) await removeFile(sql, key);
  };
  await Promise.all(Array.from({ length: PURGE_FILE_LANES }, lane));
  return gone;
}

/**
 * Permanently purge selected trash or all entries when IDs are omitted, including portfolio
 * descendants. Returns how many documents and folders went.
 */
export async function purgeTrash(
  sql: Sql,
  userId: string,
  ids?: string[],
): Promise<{ documents: number; folders: number }> {
  const gone = { documents: 0, folders: 0 };
  const targets = ids ?? (await listTrash(sql, userId)).map((item) => item.id);
  const trashed = await trashedPortfolios(sql, userId);
  const byId = new Map(trashed.map((item) => [item.id, item]));
  const docIds: string[] = [];
  const folderIds = new Set<string>();
  // Documents of the folders, with their deletion time, read once.
  const inFolders = new Map<string, { id: string; at: number }[]>();
  if (targets.some((id) => byId.has(id))) {
    const rows = await sql<{ id: string; portfolio_id: string; deleted_at: unknown }>`
      select id, portfolio_id, deleted_at from vault_doc
      where user_id = ${userId} and deleted and deleted_at is not null and portfolio_id is not null
    `;
    for (const row of rows) {
      const list = inFolders.get(row.portfolio_id) ?? [];
      list.push({ id: row.id, at: Number(row.deleted_at) });
      inFolders.set(row.portfolio_id, list);
    }
  }
  for (const id of targets) {
    const portfolio = byId.get(id);
    if (!portfolio) {
      docIds.push(id);
      continue;
    }
    // The same items listTrash shows inside it; those deleted earlier keep their own entries.
    const cutoff = Number(portfolio.deleted_at);
    const withIt = trashed.filter((item) => item.id === id || Number(item.deleted_at) >= cutoff);
    for (const folder of trashedSubtree(withIt, id)) {
      folderIds.add(folder);
      for (const doc of inFolders.get(folder) ?? []) if (doc.at >= cutoff) docIds.push(doc.id);
    }
  }
  gone.documents = await purgeDocs(sql, userId, [...new Set(docIds)]);
  const folders = [...folderIds];
  for (let at = 0; at < folders.length; at += 500) {
    const batch = idList(folders.slice(at, at + 500));
    await sql`
      update vault_portfolio set deleted_at = null
      where user_id = ${userId} and id = any(string_to_array(${batch}, E'\\n'))
    `;
    await sql`
      delete from trash_link where user_id = ${userId}
        and (target_id = any(string_to_array(${batch}, E'\\n'))
          or source_id = any(string_to_array(${batch}, E'\\n')))
    `;
  }
  gone.folders = folders.length;
  return gone;
}

/** Purge content older than TRASH_DAYS. */
async function purgeExpired(sql: Sql, userId: string): Promise<void> {
  const cutoff = Date.now() - TRASH_DAYS * 86_400_000;
  const expired = await sql<{ id: string }>`
    select id from vault_doc where user_id = ${userId} and deleted and deleted_at is not null and deleted_at < ${cutoff}
  `;
  if (expired.length > 0)
    await purgeTrash(
      sql,
      userId,
      expired.map((row) => row.id),
    );
  await sql`
    update vault_portfolio set deleted_at = null
    where user_id = ${userId} and deleted and deleted_at is not null and deleted_at < ${cutoff}
  `;
}
