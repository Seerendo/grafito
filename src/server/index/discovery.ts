import type { Sql } from "@/lib/db";
import { compareText, sequences } from "@/domain/vault/discovery";
import type { Terms, TopicMatch } from "@/domain/vault/topics";
import type { Candidate } from "./eligibility";

const REGION = 16384;
const MAX = 3 * REGION;
const CANDIDATES = 24;

/** Compare a bounded shortlist. Never interpret the overlap of two samples as a version. */
export async function classify(
  sql: Sql,
  owner: string,
  source: string,
  rows: Candidate[],
  hits: TopicMatch[],
  corpus: ReadonlyMap<string, Terms>,
  batch: boolean,
) {
  const shortlist = hits.slice(0, CANDIDATES);
  const keep = new Set([source, ...shortlist.map((h) => h.id)]);
  // TF-IDF discards ubiquitous words. A vault full of copies or a document
  // without searchable words must still be comparable by its actual text.
  const words = new Set(corpus.get(source)?.map(([word]) => word));
  for (const [id, terms] of corpus) {
    if (shortlist.length >= CANDIDATES) break;
    if (keep.has(id)) continue;
    if (
      !batch &&
      terms.filter(([word]) => words.has(word)).length < 0.65 * Math.max(words.size, terms.length)
    )
      continue;
    shortlist.push({ id, terms: [], indirect: false });
    keep.add(id);
  }
  if (keep.size < 2) return;
  const picks = rows
    .filter((r) => keep.has(r.id))
    .map(({ id, rev, stamp }) => ({ id, rev, stamp }));
  const data = await sql<{
    id: string;
    start: string;
    middle: string | null;
    tail: string | null;
    declared: boolean;
  }>`
    select i.doc_id as id,
      left(i.body,case when c.chars>${MAX} then ${REGION}::int else ${MAX}::int end) as start,
      case when c.chars>${MAX} then substring(i.body from greatest(1,(length(i.body)-${REGION})/2) for ${REGION}) end as middle,
      case when c.chars>${MAX} then right(i.body,${REGION}) end as tail,
      exists(select 1 from vault_derivation l where l.user_id=i.user_id
        and ((l.child=i.doc_id and l.parent=${source}) or (l.parent=i.doc_id and l.child=${source}))) as declared
    from jsonb_to_recordset(${JSON.stringify(picks)}::jsonb) k(id text,rev bigint,stamp bigint)
    join content_index c on c.doc_id=k.id and c.user_id=${owner} and c.rev=k.rev and c.indexed_at=k.stamp
    join doc_index i using(user_id,doc_id)
    where c.ok and c.error=''
  `;
  const byId = new Map(data.map((row) => [row.id, row]));
  const main = byId.get(source);
  if (!main) return;
  const text = (row: typeof main) =>
    sequences(
      row.tail === null ? [row.start] : [row.start, row.middle!, row.tail],
      row.tail !== null,
    );
  const left = text(main);
  for (const [index, hit] of shortlist.entries()) {
    if (index && index % 4 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    const target = byId.get(hit.id);
    if (!target) continue;
    hit.finding =
      compareText(left, text(target), target.declared) ??
      (hit.pair || hit.semantic || (!hit.indirect && hit.terms.length >= 2)
        ? { kind: "similar", declared: target.declared }
        : undefined);
    if (hit.finding && !hits.includes(hit)) hits.push(hit);
  }
  const rank = { same: 0, version: 1, partial: 2, similar: 3 };
  const order = (hit: TopicMatch) => (hit.finding ? rank[hit.finding.kind] : 4);
  hits.sort((a, b) => order(a) - order(b));
}
