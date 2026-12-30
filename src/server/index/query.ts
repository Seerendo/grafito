import { fileIndex, inScope, type FileScope } from "@/domain/vault/quick-search";
import type { Sql } from "@/lib/db";
import {
  findPassages,
  grafenoQuery,
  passagesFromFragments,
  type Passage,
} from "@/domain/search-text";
import { docSpace, findTexts, type TextHit } from "@/server/index/grafeno-text";

/** Document holding the phrase, with an excerpt for each occurrence. */
export type ContentHit = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolioId: string | null;
  snippet: string;
  passages: Passage[];
  more: number;
};

function asKind(value: string): "markdown" | "file" {
  return value === "file" ? "file" : "markdown";
}

type IndexedRow = {
  doc_id: string;
  title: string;
  kind: string;
  portfolio_id: string | null;
  body: string;
};

type Passages = ReturnType<typeof findPassages>;

/** Documents whose text is read at once: each may have a million characters. */
const BODIES = 8;

/** The documents by id, with where each one has the phrase. Lets requests through between them. */
async function readHits(
  sql: Sql,
  ownerId: string,
  ids: readonly string[],
  phrase: string,
): Promise<Map<string, { row: Omit<IndexedRow, "body">; body: Passages; title: Passages }>> {
  const read = new Map();
  for (let at = 0; at < ids.length; at += BODIES) {
    const rows = await sql<IndexedRow>`
      select d.id as doc_id, d.title, d.kind, d.portfolio_id,
        case
          when d.kind = 'markdown' then coalesce(d.content, '')
          when (d.file_name ilike '%.tabla' or d.file_name ilike '%.aplicacion') then coalesce(nullif(m.search_text, ''), i.body, '')
          when coalesce(i.body, '') <> '' then i.body
          else coalesce(m.search_text, '')
        end as body
      from vault_doc d
      left join doc_index i on i.user_id = d.user_id and i.doc_id = d.id
      left join data_meta m on m.owner_id = d.user_id and m.doc_id = d.id
      where d.user_id = ${ownerId} and not d.deleted
        and d.id = any(string_to_array(${ids.slice(at, at + BODIES).join("\n")}, E'\\n'))
    `;
    for (const { body, ...row } of rows) {
      read.set(row.doc_id, {
        row,
        body: findPassages(body, phrase),
        title: findPassages(row.title, phrase),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return read;
}

function plain(items: Passage[]): string {
  return items
    .slice(0, 4)
    .map((item) => `${item.before}${item.match}${item.after}`)
    .join("\n");
}

/** Results a search lists by default. */
export const SEARCH_LIMIT = 40;

/**
 * Documents of an owner whose title or text hold the phrase, best first, from Grafeno. Null when
 * Grafeno is not configured or does not answer. A vault Grafeno does not hold yet is queued for
 * indexing again and finds nothing until then.
 */
export async function findDocs(
  sql: Sql,
  ownerId: string,
  phrase: string,
  limit: number,
  fragments = false,
  whole = false,
): Promise<TextHit[] | null> {
  const query = grafenoQuery(phrase, [], whole);
  if (!query) return [];
  return findTexts(docSpace(ownerId), query, limit, {
    fragments,
    missing: async () => {
      await sql`delete from content_index where user_id = ${ownerId}`;
      await sql`delete from index_state where user_id = ${ownerId}`;
    },
  });
}

/** Matches asked of Grafeno when a search is limited to some documents. */
const SCOPED_LIMIT = 5000;

/**
 * What a search is limited to: the documents directly in some portfolios (null: the root), or
 * those that `reads` lets through, for somebody who may read a part of the vault.
 */
type Among = readonly (string | null)[] | ((docId: string) => boolean) | FileScope;

/** Filter only Grafeno's hits, before pagination. A browser path never selects another owner. */
export async function scopedIds(sql: Sql, owner: string, ids: string[], scope: FileScope) {
  const folders = scope.folder
    ? await sql<{ id: string; name: string; parentId: string | null }>`
    select id, name, parent_id as "parentId" from vault_portfolio where user_id=${owner} and not deleted
  `
    : [];
  const paths = fileIndex([], folders, scope.root);
  const formats = new Set(scope.formats);
  const rows = await sql<{
    id: string;
    kind: "markdown" | "file";
    name: string | null;
    folder: string | null;
  }>`
    select id,kind,file_name as name,portfolio_id as folder from vault_doc
    where user_id=${owner} and not deleted and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  return new Set(
    rows
      .filter((row) =>
        inScope(
          {
            id: row.id,
            title: "",
            portfolioId: row.folder,
            kind: row.kind,
            file: row.name ? { name: row.name, mime: "" } : null,
          },
          paths.pathFor(row.folder).key,
          formats,
          scope.folder,
        ),
      )
      .map((row) => row.id),
  );
}

/**
 * The matches among some documents, best first. Grafeno does not know where a document is nor
 * who reads it, so when its best `limit` matches are not all there are, the rest are asked for
 * before choosing: none is lost behind better matches elsewhere.
 */
async function findWithin(
  sql: Sql,
  ownerId: string,
  phrase: string,
  limit: number,
  among: Among,
): Promise<TextHit[] | null> {
  let order = await findDocs(sql, ownerId, phrase, limit);
  if (order === null) return null;
  if (order.length >= limit) {
    order = await findDocs(sql, ownerId, phrase, SCOPED_LIMIT);
    if (order === null) return null;
  }
  if (order.length === 0) return [];
  if (typeof among === "function") return order.filter((hit) => among(hit.id)).slice(0, limit);
  if ("formats" in among) {
    const inside = await scopedIds(
      sql,
      ownerId,
      order.map((hit) => hit.id),
      among,
    );
    return order.filter((hit) => inside.has(hit.id)).slice(0, limit);
  }
  const ids = among.filter((id) => id !== null);
  const rows = await sql<{ id: string }>`
    select id from vault_doc
    where user_id = ${ownerId} and not deleted
      and id = any(string_to_array(${order.map((hit) => hit.id).join("\n")}, E'\\n'))
      and (portfolio_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
        or (${ids.length < among.length} and portfolio_id is null))
  `;
  const inside = new Set(rows.map((row) => row.id));
  return order.filter((hit) => inside.has(hit.id)).slice(0, limit);
}

/**
 * Search a phrase in an owner's notes, tables and files. Grafeno finds the documents and orders
 * them; Postgres is only read by id, for each document's metadata and the text the passages come
 * from. Null when Grafeno is not configured or does not answer: search is unavailable then.
 * With `among`, only some documents.
 */
export async function queryContent(
  sql: Sql,
  ownerId: string,
  query: string,
  limit = SEARCH_LIMIT,
  among?: Among,
): Promise<ContentHit[] | null> {
  const q = query.trim();
  if (q.length < 2) return [];
  const order = among
    ? await findWithin(sql, ownerId, q, limit, among)
    : await findDocs(sql, ownerId, q, limit);
  if (order === null) return null;
  if (order.length === 0) return [];
  const read = await readHits(
    sql,
    ownerId,
    order.map((hit) => hit.id),
    q,
  );
  // Grafeno also finds words that are not next to each other in the text, while the last one is
  // being typed. Its own fragments show where, and are only asked for then: it reads every text
  // again to make them, almost two seconds for forty of a million characters.
  const fragments = new Map<string, TextHit["fragments"]>();
  if ([...read.values()].some((hit) => !hit.body.items.length && !hit.title.items.length))
    for (const hit of (await findDocs(sql, ownerId, q, limit, true)) ?? [])
      fragments.set(hit.id, hit.fragments);
  const hits: ContentHit[] = [];
  for (const { id } of order) {
    const found = read.get(id);
    if (!found) continue;
    let { body, title } = found;
    const pieces = fragments.get(id) ?? [];
    if (body.items.length === 0) body = passagesFromFragments(pieces, "body");
    if (title.items.length === 0) title = passagesFromFragments(pieces, "title");
    hits.push({
      id,
      title: found.row.title,
      kind: asKind(found.row.kind),
      portfolioId: found.row.portfolio_id,
      snippet: plain(body.items.length > 0 ? body.items : title.items),
      passages: body.items,
      more: body.more,
    });
  }
  return hits;
}

/**
 * The text of a document as it was indexed. Null when it is not indexed, or it changed since: the
 * caller takes it from the file then.
 */
export async function indexedBody(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<string | null> {
  const rows = await sql<{ body: string }>`
    select i.body
    from vault_doc d
    join doc_index i on i.user_id = d.user_id and i.doc_id = d.id
    join content_index c on c.user_id = d.user_id and c.doc_id = d.id and c.ok and c.rev = d.rev
    where d.user_id = ${ownerId} and d.id = ${docId} and not d.deleted
    limit 1
  `;
  return rows[0]?.body || null;
}
