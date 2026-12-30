import type { Sql } from "@/lib/db";
import { excerpt, WINDOW } from "@/domain/vault/passages";
import { rankPassagePairs, type Part } from "@/domain/vault/passage-relations";
import type { PassageAnchor, PassageCitation, TopicMatch } from "@/domain/vault/topics";
import type { Candidate } from "./eligibility";
import { bands } from "./embeddings";
import { LIMIT, passageCandidates, type Hit } from "./passage-search";
import type { Profile } from "./profiles";

const SOURCES = 32;
const inline = (p: Profile): Part => ({
  id: p.id,
  seq: null,
  words: p.terms.map(([word]) => word),
  vector: p.vector,
});
const part = (id: string, hit: Pick<Hit, "seq" | "buckets" | "vector">): Part => ({
  id,
  seq: hit.seq,
  words: hit.buckets.filter((key) => key.startsWith("w.")).map((key) => key.slice(2)),
  vector: hit.vector ? Float32Array.from(hit.vector) : undefined,
});

/** A bounded sample in reading order includes both ends. Following an edge
 * pins the exact chosen window, even if it is outside the regular sample. */
async function sourceParts(
  sql: Sql,
  owner: string,
  row: Candidate,
  profile: Profile,
  semantic: boolean,
  anchor?: PassageAnchor,
) {
  if (
    anchor &&
    (row.rev !== anchor.rev || row.stamp !== anchor.stamp || row.inline !== (anchor.seq === null))
  )
    return { parts: [], limited: false };
  if (row.inline) return { parts: [inline(profile)], limited: false };
  const rows = await sql<Pick<Hit, "seq" | "buckets" | "vector" | "sampled">>`
    with ordered as (
      select s.seq,row_number() over(order by s.start_pos)-1 as pos,count(*) over() as total
      from discovery_passage s join discovery_profile p using(user_id,doc_id)
      where s.user_id=${owner} and s.doc_id=${row.id} and p.revision=${row.rev} and p.stamp=${row.stamp}
    )
    select s.seq,s.buckets,case when ${semantic} then s.embedding end as vector,
      o.total>${SOURCES} as sampled
    from ordered o join discovery_passage s on s.user_id=${owner} and s.doc_id=${row.id} and s.seq=o.seq
    where case when ${!!anchor} then o.seq=${anchor?.seq ?? null}
      else o.total<=${SOURCES} or mod(o.pos*${SOURCES - 1},greatest(1,o.total-1))<${SOURCES - 1} end
    order by o.pos
  `;
  return { parts: rows.map((r) => part(row.id, r)), limited: !anchor && !!rows[0]?.sampled };
}

export async function connectionCandidates(
  sql: Sql,
  owner: string,
  source: Candidate,
  profile: Profile,
  semantic: boolean,
  anchor?: PassageAnchor,
  targets?: string[],
) {
  const { parts, limited } = await sourceParts(sql, owner, source, profile, semantic, anchor);
  // Round-robin vocabulary sampling lets the final page contribute even for large files.
  const words = new Set<string>();
  const keys = new Set<string>();
  for (const item of parts) {
    if (semantic && item.vector) for (const key of bands(item.vector)) keys.add(key);
  }
  const longest = Math.max(0, ...parts.map((p) => p.words.length));
  for (let i = 0; i < longest; i++)
    for (const item of parts) {
      const word = item.words[i];
      if (word) words.add("w." + word);
    }
  const wordLimit = 768;
  for (const word of [...words].slice(0, wordLimit)) keys.add(word);
  const withVectors = semantic && parts.some((p) => !!p.vector);
  const hits = await passageCandidates(sql, owner, [...keys], withVectors, source.id, targets);
  return {
    parts,
    keys: [...keys],
    hits: hits.slice(0, LIMIT),
    limited: limited || words.size > wordLimit || hits.length > LIMIT || !!hits[0]?.sampled,
  };
}

type Probe = Awaited<ReturnType<typeof connectionCandidates>>;

/** Hydrate just the chosen pairs. The browser can ask for an indexed position,
 * never provide source text, offsets, tenant IDs or a candidate list. */
async function citations(
  sql: Sql,
  owner: string,
  allowed: Map<string, Candidate>,
  requests: { part: Part; words: string[]; full?: boolean }[],
) {
  const quotes = new Map<number, PassageCitation>();
  if (!requests.length) return quotes;
  const keys = requests.map(({ part }, idx) => {
    const { rev, stamp } = allowed.get(part.id)!;
    return { idx, id: part.id, seq: part.seq, rev, stamp };
  });
  const snippets = await sql<{ idx: number; body: string; page: number | null; ocr: boolean }>`
    select k.idx,s.page,coalesce(s.ocr,false) as ocr,
      case when k.seq is null then left(i.body,${WINDOW})
      else substring(i.body from s.start_pos for s.span) end as body
    from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as k(idx int,id text,seq int,rev bigint,stamp bigint)
    join discovery_profile p on p.user_id=${owner} and p.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    join doc_index i on i.user_id=p.user_id and i.doc_id=p.doc_id
    left join discovery_passage s on s.user_id=p.user_id and s.doc_id=p.doc_id and s.seq=k.seq
    where s.seq is not null or (k.seq is null and i.page_map is null and length(i.body)<=${WINDOW})
  `;
  for (const { idx, body, page, ocr } of snippets) {
    const quote = excerpt(body, requests[idx]!.words, page, ocr);
    if (quote && requests[idx]!.full)
      quote.after = body.replace(/\s+/gu, " ").trim().slice(quote.match.length);
    const { seq, rev, stamp } = keys[idx]!;
    if (quote) quotes.set(idx, { quote, anchor: { seq, rev, stamp } });
  }
  return quotes;
}

export async function connectPassages(
  sql: Sql,
  owner: string,
  probe: Probe,
  rows: Candidate[],
  ready: Map<string, Profile>,
  semantic: boolean,
  pinned: boolean,
) {
  const allowed = new Map(rows.map((r) => [r.id, r]));
  const others: Part[] = [];
  for (const row of rows) {
    const profile = ready.get(row.id);
    if (row.inline && row.id !== rows[0]!.id && profile) others.push(inline(profile));
  }
  for (const hit of probe.hits) {
    const row = allowed.get(hit.id);
    if (!row || row.rev !== hit.rev || row.stamp !== hit.stamp || !ready.has(hit.id)) continue;
    others.push(part(hit.id, hit));
  }
  const { pairs, compared } = rankPassagePairs(probe.parts, others, semantic);
  const requests: { part: Part; words: string[]; full?: boolean }[] = pairs.flatMap(
    ({ from, to, terms }) => [
      { part: from, words: terms },
      { part: to, words: terms },
    ],
  );
  if (pinned && probe.parts[0]) requests.push({ part: probe.parts[0], words: [], full: true });
  const quotes = await citations(sql, owner, allowed, requests);
  const matches: TopicMatch[] = [];
  for (const [i, pair] of pairs.entries()) {
    const from = quotes.get(2 * i);
    const to = quotes.get(2 * i + 1);
    if (!from || !to) continue;
    matches.push({
      id: pair.to.id,
      indirect: false,
      terms: pair.terms,
      ...(!pair.terms.length ? { semantic: true } : {}),
      pair: { from, to },
    });
  }
  return { matches, compared, focus: pinned ? quotes.get(2 * pairs.length)?.quote : undefined };
}
