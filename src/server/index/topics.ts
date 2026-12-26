import type { Sql } from "@/lib/db";
import { indexBlocked } from "@/domain/file-extensions";
import {
  rankTopics,
  termsOf,
  type Terms,
  type TopicRequest,
  type TopicResult,
} from "@/domain/vault/topics";
import { classesOf } from "@/server/classification";
import { readExtensionRules } from "@/server/file-rules";
import { needsVector, vectorSample, withEmbeddings } from "./embeddings";
import { documentsEnabled } from "./run";

/** On demand, sample the most recent personal documents and always include the focus if eligible. */
const MAX_DOCS = 500;
const SAMPLE = 12_000;
const BATCH = 24;
const CACHE_LIMIT = 2500;
const terms = new Map<string, Terms>();

type Candidate = {
  id: string;
  name: string;
  folder: string | null;
  rev: string;
  stamp: string;
};

function key(owner: string, doc: Candidate) {
  return JSON.stringify([owner, doc.id, doc.rev, doc.stamp]);
}

export const noTopics = (state: TopicResult["state"]): TopicResult => ({
  state,
  limited: false,
  matches: [],
});

async function candidates(sql: Sql, owner: string, source: string) {
  const [classes, rules] = await Promise.all([classesOf(sql, owner), readExtensionRules(sql)]);
  const rows = await sql<Candidate>`
    select d.id, d.portfolio_id as folder, d.rev::text as rev, c.indexed_at::text as stamp,
      case when d.kind = 'markdown' then d.title || '.md' else coalesce(d.file_name, '') end as name
    from vault_doc d
    join content_index c on c.user_id = d.user_id and c.doc_id = d.id and c.rev = d.rev
    where d.user_id = ${owner} and not d.deleted and c.ok and c.error = '' and c.chars > 0
    order by (d.id = ${source}) desc, d.updated_at desc, d.id
    limit ${MAX_DOCS + 1}
  `;
  const eligible = rows
    .slice(0, MAX_DOCS)
    .filter((row) => !indexBlocked(row.name, rules) && classes.allows(row.folder, "index"));
  return { eligible, limited: rows.length > MAX_DOCS };
}

/** The cache never grants access. Resolve the owner, policy and current indexed revision each time. */
export async function topicMatches(
  sql: Sql,
  owner: string,
  request: TopicRequest,
): Promise<TopicResult> {
  if (!(await documentsEnabled(sql))) return noTopics("off");
  const source = "source" in request ? request.source : "";
  const { eligible, limited } = await candidates(sql, owner, source);
  if (source && !eligible.some((row) => row.id === source)) return noTopics("absent");

  const documents = vectorSample(eligible.map((row) => ({ id: row.id, key: key(owner, row) })));
  const vectorKeys = new Set(documents.filter((doc) => needsVector(doc.key)).map((doc) => doc.key));
  const samples = new Map<string, string>();
  const ready = new Map<string, Terms>();
  const missing: Candidate[] = [];
  for (const row of eligible) {
    const cached = terms.get(key(owner, row));
    if (cached) ready.set(row.id, cached);
    if (!cached || vectorKeys.has(key(owner, row))) missing.push(row);
  }

  // No text search in SQL. Fetch bounded prefixes of already indexed bodies by id in small batches.
  for (let start = 0; start < missing.length; start += BATCH) {
    const batch = missing.slice(start, start + BATCH);
    const result = await sql<{ id: string; body: string }>`
      select i.doc_id as id, left(i.body, ${SAMPLE}) as body
      from doc_index i
      join jsonb_to_recordset(${JSON.stringify(batch.map(({ id, rev, stamp }) => ({ id, rev, stamp })))}::jsonb)
        as k(id text, rev bigint, stamp bigint) on i.doc_id = k.id
      join content_index c on c.user_id = i.user_id and c.doc_id = k.id
        and c.rev = k.rev and c.indexed_at = k.stamp and c.ok and c.error = ''
      join vault_doc d on d.user_id = i.user_id and d.id = i.doc_id and not d.deleted and d.rev = k.rev
      where i.user_id = ${owner}
    `;
    const batchRows = new Map(batch.map((row) => [row.id, row]));
    for (const { id, body } of result) {
      const stamp = key(owner, batchRows.get(id)!);
      if (vectorKeys.has(stamp) && body.trim()) samples.set(stamp, body.slice(0, 768));
      const profile = ready.get(id) ?? termsOf(body);
      ready.set(id, profile);
      terms.set(stamp, profile);
      if (terms.size > CACHE_LIMIT) terms.delete(terms.keys().next().value!);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (source && !ready.has(source)) return noTopics("absent");
  // Identical scores sort identically on cold and warm reads.
  const corpus = new Map(eligible.map((row) => [row.id, ready.get(row.id) ?? []]));
  const { matches, embedded } = await withEmbeddings(
    rankTopics(corpus, request),
    request,
    documents,
    samples,
  );
  // During a cold model pass another tab may trash a file, replace it or change its access.
  if (embedded !== undefined) {
    if (!(await documentsEnabled(sql))) return noTopics("off");
    const current = await candidates(sql, owner, source);
    if (
      current.eligible.length !== eligible.length ||
      current.eligible.some((row, i) => key(owner, row) !== key(owner, eligible[i]!))
    )
      return noTopics("failed");
  }
  return {
    state: "ok",
    matches: source ? matches.slice(0, 12) : matches,
    limited,
    ...(embedded === undefined ? {} : { embedded }),
  };
}
