import type { Sql } from "@/lib/db";
import { extractWikiLinks } from "../domain/vault/links.ts";
import { type FolderColor, folderColor } from "../domain/vault/folder-colors.ts";
import type { ManualLink } from "@/domain/vault/types";
import { nextMark, type IndexMark } from "./index/mark.ts";

/**
 * Per-owner in-memory vault index retains metadata, links and wiki references without full
 * text. Cache by vault revision and fetch only rows with newer rev values. docContent reads
 * text on opening; each replica maintains its own revision-validated index.
 *
 * A revision is reserved before its rows are written, so a read may pass by one that is not
 * there yet. For a minute after a change (index/mark.ts) every read looks again a little behind.
 */

export type IndexPortfolio = {
  id: string;
  name: string;
  parentId: string | null;
  color?: FolderColor;
};

export type IndexDoc = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolioId: string | null;
  file: { name: string; mime: string } | null;
  updatedBy: string;
  updatedAt: string;
  links: ManualLink[];
  /** Referenced wiki titles for graph and mentions. */
  wikiLinks: string[];
};

type Entry = {
  mark: IndexMark;
  /** The revision each row was read at, also of the deleted ones. */
  portfolioRevs: Map<string, number>;
  docRevs: Map<string, number>;
  portfolios: Map<string, IndexPortfolio>;
  docs: Map<string, IndexDoc>;
  /** Build revision-specific lists once for all requests. */
  lists?: { version: string; portfolios: IndexPortfolio[]; documents: IndexDoc[] };
};

export type VaultIndex = {
  /** Changes with what the index holds; the same in every replica that holds the same. */
  version: string;
  portfolios: IndexPortfolio[];
  documents: IndexDoc[];
  docById: ReadonlyMap<string, IndexDoc>;
};

/** Maximum cached owners, retaining recently used entries. */
const MAX_OWNERS = 200;
const cache = new Map<string, Entry>();
/** Revisions that may still be being written when a vault is read for the first time. */
const IN_FLIGHT = 200;

type DocRow = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolio_id: string | null;
  content: string | null;
  file_name: string | null;
  file_mime: string | null;
  links_json: string | null;
  updated_by: string;
  updated_at: unknown;
  rev: unknown;
  deleted: unknown;
};

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === 1;
}

export function parseLinks(raw: string | null): ManualLink[] {
  try {
    const links = JSON.parse(raw ?? "[]") as ManualLink[];
    return Array.isArray(links)
      ? links.filter(
          (link) =>
            link &&
            typeof link.targetId === "string" &&
            (link.kind === "referencia" || link.kind === "llama"),
        )
      : [];
  } catch {
    return [];
  }
}

function toDoc(row: DocRow): IndexDoc {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    portfolioId: row.portfolio_id,
    file: row.file_name
      ? { name: row.file_name, mime: row.file_mime ?? "application/octet-stream" }
      : null,
    updatedBy: row.updated_by,
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
    links: parseLinks(row.links_json),
    wikiLinks: row.kind === "markdown" && row.content ? extractWikiLinks(row.content) : [],
  };
}

/** Keep a row unless a later one was read meanwhile; false when nothing changes. */
function newer(revs: Map<string, number>, id: string, rev: unknown): boolean {
  if (Number(rev) <= (revs.get(id) ?? -1)) return false;
  revs.set(id, Number(rev));
  return true;
}

/** Apply changes above the mark; minus one loads everything. */
async function apply(sql: Sql, ownerId: string, entry: Entry): Promise<void> {
  const since = entry.mark.rev;
  const portfolios = await sql<{
    id: string;
    name: string;
    parent_id: string | null;
    color: string;
    rev: unknown;
    deleted: unknown;
  }>`
    select id, name, parent_id, color, rev, deleted from vault_portfolio
    where user_id = ${ownerId} and rev > ${since}
  `;
  for (const row of portfolios) {
    if (!newer(entry.portfolioRevs, row.id, row.rev)) continue;
    entry.lists = undefined;
    if (flag(row.deleted)) entry.portfolios.delete(row.id);
    else
      entry.portfolios.set(row.id, {
        id: row.id,
        name: row.name,
        parentId: row.parent_id,
        ...(row.color ? { color: folderColor(row.color) } : {}),
      });
  }
  // What is looked at again was mostly read already: its text is not asked for twice.
  let wanted = "";
  if (entry.docRevs.size) {
    const seen = await sql<{ id: string; rev: unknown }>`
      select id, rev from vault_doc where user_id = ${ownerId} and rev > ${since}
    `;
    const changed = seen.filter((row) => Number(row.rev) > (entry.docRevs.get(row.id) ?? -1));
    if (!changed.length) return;
    wanted = changed.map((row) => row.id).join("\n");
  }
  // Read text only to extract wiki links; do not retain it in the index.
  const docs = await sql<DocRow>`
    select id, title, kind, portfolio_id, case when kind = 'markdown' then content else null end as content,
      file_name, file_mime, links_json, updated_by, updated_at, rev, deleted
    from vault_doc where user_id = ${ownerId} and rev > ${since}
      and (${wanted} = '' or id = any(string_to_array(${wanted}, E'\\n')))
  `;
  for (const row of docs) {
    if (!newer(entry.docRevs, row.id, row.rev)) continue;
    entry.lists = undefined;
    if (flag(row.deleted)) entry.docs.delete(row.id);
    else entry.docs.set(row.id, toDoc(row));
  }
}

/** The lists of an entry, with a version made from the revisions of what they hold. */
function listed(entry: Entry) {
  let sum = 0;
  for (const id of entry.portfolios.keys()) sum += entry.portfolioRevs.get(id) ?? 0;
  for (const id of entry.docs.keys()) sum += entry.docRevs.get(id) ?? 0;
  return {
    version: `${entry.mark.readRev}.${sum}`,
    portfolios: [...entry.portfolios.values()],
    documents: [...entry.docs.values()],
  };
}

/** Current owner vault index, or null without a server vault. */
export async function vaultIndex(
  sql: Sql,
  ownerId: string,
  now = Date.now(),
): Promise<VaultIndex | null> {
  const state = await sql<{
    revision: unknown;
  }>`select revision from vault_state where user_id = ${ownerId} limit 1`;
  if (!state[0]) {
    cache.delete(ownerId);
    return null;
  }
  const revision = Number(state[0].revision);
  let entry = cache.get(ownerId);
  if (!entry || revision < entry.mark.readRev) {
    entry = {
      mark: { rev: -1, readRev: -1, settleRev: null, settleAt: 0 },
      portfolioRevs: new Map(),
      docRevs: new Map(),
      portfolios: new Map(),
      docs: new Map(),
    };
    await apply(sql, ownerId, entry);
    entry.mark.rev = Math.max(-1, revision - IN_FLIGHT);
  } else if (revision > entry.mark.readRev || entry.mark.settleRev !== null) {
    await apply(sql, ownerId, entry);
  }
  if (revision > entry.mark.readRev) entry.lists = undefined;
  entry.mark = nextMark(entry.mark, revision, now);
  // Move recently used owners to the end; evict oldest first.
  cache.delete(ownerId);
  cache.set(ownerId, entry);
  while (cache.size > MAX_OWNERS) cache.delete(cache.keys().next().value!);
  entry.lists ??= listed(entry);
  return { ...entry.lists, docById: entry.docs };
}

/** Live document text from the owner's vault. */
export async function docContent(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<{ content: string; updatedAt: string; updatedBy: string } | null> {
  const rows = await sql<{ content: string; updated_at: unknown; updated_by: string }>`
    select content, updated_at, updated_by from vault_doc where user_id = ${ownerId} and id = ${docId} and not deleted limit 1
  `;
  const row = rows[0];
  return row
    ? {
        content: row.content,
        updatedAt: new Date(Number(row.updated_at)).toISOString(),
        updatedBy: row.updated_by,
      }
    : null;
}

/** Test-only index reset. */
export function clearVaultIndex(): void {
  cache.clear();
}
