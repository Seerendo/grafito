import type { Sql } from "@/lib/db";
import { excerpt, WINDOW } from "@/domain/vault/passages";
import type { Terms, TopicMatch } from "@/domain/vault/topics";
import type { Candidate } from "./eligibility";
import { bucketKeys } from "./profiles";

export type Hit = {
  id: string;
  rev: string;
  stamp: string;
  seq: number;
  sampled: boolean;
  buckets: string[];
  vector: number[] | null;
};
export const LIMIT = 1024;

/** Seek by word or projection. A small exact sample also covers misses from the projections.
 * Resolve access and revision before scoring. The candidate query never retrieves source text. */
export async function passageMatches(
  sql: Sql,
  owner: string,
  query: Terms,
  reference?: Float32Array,
) {
  return passageCandidates(sql, owner, bucketKeys(query, reference), !!reference);
}

export async function passageCandidates(
  sql: Sql,
  owner: string,
  keys: string[],
  semantic: boolean,
  exclude?: string,
  targets?: string[],
) {
  if (!keys.length) return [];
  const restrict = targets ? JSON.stringify(targets) : null;
  return sql<Hit>`
    with probe as (select array(select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)) as keys),
    targeted as (
      select s.doc_id,s.seq,
        (select sum(case when k like 'w.%' then 20 else 1 end) from unnest(s.buckets) k
         where k=any(probe.keys)) as weight
      from discovery_passage s cross join probe
      where s.user_id=${owner} and s.buckets && probe.keys and s.doc_id is distinct from ${exclude ?? null}
      and (${restrict}::jsonb is null or s.doc_id in(select jsonb_array_elements_text(${restrict}::jsonb)))
      order by weight desc,s.seq,s.doc_id limit ${LIMIT + 1}
    ), sample as (
      select doc_id,seq,0 as weight from discovery_passage
      where ${semantic} and user_id=${owner} and embedding is not null and doc_id is distinct from ${exclude ?? null}
      and (${restrict}::jsonb is null or doc_id in(select jsonb_array_elements_text(${restrict}::jsonb)))
      order by doc_id,seq limit 513
    ), picked as (
      select doc_id,seq,max(weight) as weight from
      (select * from targeted union all select * from sample) t
      group by doc_id,seq order by weight desc,seq,doc_id limit ${LIMIT + 1}
    )
    select s.doc_id as id,s.seq,s.buckets,p.revision::text as rev,p.stamp::text as stamp,
      exists(select 1 from sample offset 512) as sampled,
      case when ${semantic} then s.embedding end as vector
    from picked t join discovery_passage s using(doc_id,seq)
    join discovery_profile p on p.user_id=s.user_id and p.doc_id=s.doc_id
    where s.user_id=${owner}
    order by t.weight desc,t.seq,t.doc_id
  `;
}

/** Keep one coherent passage per document for each signal. A bucket collision is
 * never evidence by itself. Use the full vector for semantic comparisons. */
export function selectPassages(
  hits: Hit[],
  rows: Candidate[],
  query: Terms,
  corpus: Map<string, Terms>,
  vectors: Map<string, Float32Array>,
  reference?: Float32Array,
) {
  const allowed = new Map(rows.map((row) => [row.id, row]));
  const words = new Set(query.map(([word]) => "w." + word));
  const direct = new Map<string, { score: number; seq: number }>();
  const semantic = new Map<string, { score: number; seq: number }>();
  for (const hit of hits.slice(0, LIMIT)) {
    const { id, seq, buckets } = hit;
    const row = allowed.get(id);
    if (!row || row.rev !== hit.rev || row.stamp !== hit.stamp || !corpus.has(id)) continue;
    const overlap = buckets.filter((key) => words.has(key)).length;
    if (overlap) {
      const terms: Terms = buckets.filter((k) => k.startsWith("w.")).map((k) => [k.slice(2), 1]);
      const score = overlap + 1 / (terms.length + 1);
      if (score > (direct.get(id)?.score ?? 0)) {
        direct.set(id, { score, seq });
        corpus.set(id, terms);
      }
    }
    if (reference && hit.vector) {
      const vector = Float32Array.from(hit.vector);
      let score = 0;
      for (let j = 0; j < reference.length; j++) score += reference[j]! * vector[j]!;
      if (score > (semantic.get(id)?.score ?? -Infinity)) {
        semantic.set(id, { score, seq });
        vectors.set(id, vector);
      }
    }
  }
  return { direct, semantic, limited: hits.length > LIMIT || !!hits[0]?.sampled };
}

/** Retrieve only the selected excerpts, once the document ranking is final.
 * Short documents can use their existing index text directly. */
export async function citePassages(
  sql: Sql,
  owner: string,
  rows: Candidate[],
  matches: TopicMatch[],
  choices: ReturnType<typeof selectPassages>,
) {
  if (!matches.length) return;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const requested = matches.map((hit) => ({
    ...byId.get(hit.id)!,
    keys: hit.terms.map((word) => "w." + word),
    seq: (hit.semantic ? choices.semantic : choices.direct).get(hit.id)?.seq,
  }));
  const snippets = await sql<{ id: string; body: string; page: number | null; ocr: boolean }>`
    select k.id,s.page,s.ocr,
      case when s.seq is null then left(i.body,${WINDOW})
        else substring(i.body from s.start_pos for s.span) end as body
    from jsonb_to_recordset(${JSON.stringify(requested)}::jsonb) as k(id text,seq int,rev bigint,stamp bigint,keys text[])
    join discovery_profile p on p.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    join doc_index i on i.user_id=p.user_id and i.doc_id=p.doc_id
    left join discovery_passage s on s.user_id=p.user_id and s.doc_id=p.doc_id and s.seq=coalesce(k.seq,(
      select a.seq from discovery_passage a
      where a.user_id=p.user_id and a.doc_id=p.doc_id and cardinality(k.keys)>0 and a.buckets && k.keys
      order by (a.buckets @> k.keys) desc,a.start_pos limit 1
    ))
    where p.user_id=${owner} and (s.seq is not null or (k.seq is null and i.page_map is null))
  `;
  const found = new Map(snippets.map((s) => [s.id, s]));
  for (const hit of matches) {
    const s = found.get(hit.id);
    if (!s) continue;
    const passage = excerpt(s.body, hit.terms, s.page, s.ocr);
    if (passage) hit.passage = passage;
  }
}
