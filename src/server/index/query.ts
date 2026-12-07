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

/**
 * Search a phrase in an owner's notes, tables and files. Grafeno finds the documents and orders
 * them; Postgres is only read by id, for each document's metadata and the text the passages come
 * from. Null when Grafeno is not configured or does not answer: search is unavailable then.
 */
export async function queryContent(
  sql: Sql,
  ownerId: string,
  query: string,
  limit = SEARCH_LIMIT,
): Promise<ContentHit[] | null> {
  const q = query.trim();
  if (q.length < 2) return [];
  const order = await findDocs(sql, ownerId, q, limit, true);
  if (order === null) return null;
  if (order.length === 0) return [];
  const rows = await sql<IndexedRow>`
    select d.id as doc_id, d.title, d.kind, d.portfolio_id,
      case
        when d.kind = 'markdown' then coalesce(d.content, '')
        when d.file_name ilike '%.tabla' then coalesce(nullif(m.search_text, ''), i.body, '')
        when coalesce(i.body, '') <> '' then i.body
        else coalesce(m.search_text, '')
      end as body
    from vault_doc d
    left join doc_index i on i.user_id = d.user_id and i.doc_id = d.id
    left join data_meta m on m.owner_id = d.user_id and m.doc_id = d.id
    where d.user_id = ${ownerId} and not d.deleted
      and d.id = any(string_to_array(${order.map((hit) => hit.id).join("\n")}, E'\\n'))
  `;
  const byId = new Map(rows.map((row) => [row.doc_id, row]));
  const hits: ContentHit[] = [];
  for (const { id, fragments } of order) {
    const row = byId.get(id);
    if (!row) continue;
    // The exact phrase where the text has it; Grafeno also matches without accents or case, and
    // then its own fragments show where.
    let body = findPassages(row.body, q);
    if (body.items.length === 0) body = passagesFromFragments(fragments, "body");
    let title = findPassages(row.title, q);
    if (title.items.length === 0) title = passagesFromFragments(fragments, "title");
    hits.push({
      id,
      title: row.title,
      kind: asKind(row.kind),
      portfolioId: row.portfolio_id,
      snippet: plain(body.items.length > 0 ? body.items : title.items),
      passages: body.items,
      more: body.more,
    });
  }
  return hits;
}

/**
 * Text already stored for search. Tables prefer their cell text. Empty when the document is not
 * indexed yet, so the caller can extract it once.
 */
export async function indexedBody(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<string | null> {
  const rows = await sql<{ body: string }>`
    select case
      when d.file_name ilike '%.tabla' then coalesce(nullif(m.search_text, ''), nullif(i.body, ''), '')
      else coalesce(nullif(i.body, ''), '')
    end as body
    from vault_doc d
    left join doc_index i on i.user_id = d.user_id and i.doc_id = d.id
    left join data_meta m on m.owner_id = d.user_id and m.doc_id = d.id
    where d.user_id = ${ownerId} and d.id = ${docId} and not d.deleted
    limit 1
  `;
  const body = rows[0]?.body.trim() ?? "";
  return body || null;
}
