import type { Sql } from "@/lib/db";
import { findPassages, type Passage } from "@/domain/search-text";
import { grafenoCandidates } from "@/server/index/grafeno-text";

/** Document containing the exact phrase, with an excerpt for each occurrence. */
export type ContentHit = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolioId: string | null;
  snippet: string;
  passages: Passage[];
  more: number;
};

function likeTerm(value: string): string {
  const collapsed = value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\\%_]/g, "");
  return `%${collapsed}%`;
}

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

/** Search the entire phrase in actual note or extracted file text; individual words alone do not match. */
export async function queryContent(
  sql: Sql,
  ownerId: string,
  query: string,
): Promise<ContentHit[]> {
  const q = query.trim();
  const term = likeTerm(q);
  if (term.length < 4) return [];
  // With the Grafeno index, read only its candidates plus what it may not hold yet: documents
  // not indexed at their current revision, or whose indexing failed. They are picked first
  // (materialized), so the phrase is matched against those rows only.
  const candidates = await grafenoCandidates(sql, ownerId, q);
  const rows =
    candidates === null
      ? await sql<IndexedRow>`
    select doc_id, title, kind, portfolio_id, body from (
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
    ) found
    where regexp_replace(found.title, '[[:space:]]+', ' ', 'g') ilike ${term}
       or regexp_replace(found.body, '[[:space:]]+', ' ', 'g') ilike ${term}
    order by found.title
    limit 40
  `
      : await sql<IndexedRow>`
    with picked as materialized (
      select d.id, d.title, d.kind, d.portfolio_id, d.content, d.file_name
      from vault_doc d
      left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
      where d.user_id = ${ownerId} and not d.deleted
        and (
          d.id = any(string_to_array(${candidates.join("\n")}, E'\\n'))
          or c.doc_id is null or c.rev <> d.rev or not c.ok
        )
    )
    select doc_id, title, kind, portfolio_id, body from (
      select d.id as doc_id, d.title, d.kind, d.portfolio_id,
        case
          when d.kind = 'markdown' then coalesce(d.content, '')
          when d.file_name ilike '%.tabla' then coalesce(nullif(m.search_text, ''), i.body, '')
          when coalesce(i.body, '') <> '' then i.body
          else coalesce(m.search_text, '')
        end as body
      from picked d
      left join doc_index i on i.user_id = ${ownerId} and i.doc_id = d.id
      left join data_meta m on m.owner_id = ${ownerId} and m.doc_id = d.id
    ) found
    where regexp_replace(found.title, '[[:space:]]+', ' ', 'g') ilike ${term}
       or regexp_replace(found.body, '[[:space:]]+', ' ', 'g') ilike ${term}
    order by found.title
    limit 40
  `;
  const hits: ContentHit[] = [];
  for (const row of rows) {
    const body = findPassages(row.body, q);
    const title = findPassages(row.title, q);
    if (body.items.length === 0 && title.items.length === 0) continue;
    hits.push({
      id: row.doc_id,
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
