import type { Sql } from "@/lib/db";
import { termsOf, type Terms } from "@/domain/vault/topics";
import { eligible, unchanged, type Candidate } from "./eligibility";
import { preparePassages } from "./passage-store";
import { WINDOW } from "@/domain/vault/passages";
import { bands, encoder, endpoint } from "./embeddings";

// Bump after changing the extractor, model weights, pooling or projection layout.
const MODEL = "words1-e5-small-761b726d-bands1";
const RECENT = 500;
const TARGETED = 1024;

export type Profile = { id: string; terms: Terms; vector?: Float32Array };
type Inference = ReturnType<typeof encoder>;

export function bucketKeys(terms: Terms, vector?: Float32Array) {
  const keys = terms.map(([word]) => "w." + word);
  return vector ? keys.concat(bands(vector)) : keys;
}

/** The index supplies candidate IDs only. It cannot grant access or provide text snippets. */
export async function recentIds(sql: Sql, owner: string) {
  const recent = await sql<{ id: string }>`
    select d.id from vault_doc d join content_index c on c.user_id=d.user_id and c.doc_id=d.id and c.rev=d.rev
    where d.user_id=${owner} and not d.deleted and c.ok and c.error='' and c.chars>0
    order by d.updated_at desc,d.id limit ${RECENT + 1}
  `;
  const limited = recent.length > RECENT;
  const ids = new Set(recent.slice(0, RECENT).map((r) => r.id));
  return { ids: [...ids], limited };
}
export async function targetedIds(sql: Sql, owner: string, keys: string[]) {
  if (!keys.length) return [];

  const candidates = await sql<{ id: string }>`
      with probe as (select array(select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)) as keys)
      select p.doc_id as id from discovery_profile p cross join probe
      where p.user_id=${owner} and p.model=${MODEL} and p.buckets && probe.keys
      order by (select count(*) from unnest(p.buckets) k where k=any(probe.keys)) desc,p.doc_id
      limit ${TARGETED}
    `;
  return candidates.map((row) => row.id);
}

/** Store only current revisions. An encoder outage cannot overwrite a good vector. */
async function persist(sql: Sql, owner: string, rows: Candidate[], ready: Map<string, Profile>) {
  const data = rows.flatMap((row) => {
    const p = ready.get(row.id);
    if (!p) return [];
    return [
      {
        id: row.id,
        rev: row.rev,
        stamp: row.stamp,
        terms: p.terms,
        embedding: p.vector ? Array.from(p.vector) : null,
        buckets: bucketKeys(p.terms, p.vector),
      },
    ];
  });
  if (!data.length || !(await unchanged(sql, owner, rows))) return;
  await sql`
    insert into discovery_profile(user_id,doc_id,revision,stamp,model,terms,embedding,buckets)
    select c.user_id,c.doc_id,c.rev,c.indexed_at,${MODEL},k.terms,k.embedding,k.buckets
    from jsonb_to_recordset(${JSON.stringify(data)}::jsonb)
      as k(id text,rev bigint,stamp bigint,terms jsonb,embedding real[],buckets text[])
    join content_index c on c.user_id=${owner} and c.doc_id=k.id and c.rev=k.rev and c.indexed_at=k.stamp
    join vault_doc d on d.user_id=c.user_id and d.id=c.doc_id and d.rev=c.rev
    where not d.deleted and c.ok and c.error='' and c.chars>0
      and not exists(select 1 from app_source where id='documents' and not enabled)
    on conflict(user_id,doc_id) do update set
    revision=excluded.revision,stamp=excluded.stamp,model=excluded.model,terms=excluded.terms,
    embedding=excluded.embedding,buckets=excluded.buckets
    where discovery_profile.model<>excluded.model or discovery_profile.revision<>excluded.revision
       or discovery_profile.stamp<>excluded.stamp or discovery_profile.embedding is null
  `;
}

export async function profiles(sql: Sql, owner: string, rows: Candidate[], model: Inference) {
  const ready = new Map<string, Profile>();
  if (!rows.length) return ready;
  const enabled = !!endpoint();
  const known = await sql<{ id: string; terms: Terms; embedding: number[] | null }>`
    select p.doc_id as id,p.terms,case when ${enabled} then p.embedding end as embedding
    from discovery_profile p join jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
    as k(id text,rev bigint,stamp bigint) on p.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    where p.user_id=${owner} and p.model=${MODEL}
  `;
  for (const p of known)
    ready.set(p.id, {
      id: p.id,
      terms: p.terms,
      vector: p.embedding ? Float32Array.from(p.embedding) : undefined,
    });
  const infer = new Set(
    model.sample(rows.filter((row) => !ready.get(row.id)?.vector)).map((r) => r.id),
  );
  const missing = rows.filter((r) => !ready.has(r.id) || infer.has(r.id));
  for (let start = 0; start < missing.length; start += 48) {
    const batch = missing.slice(start, start + 48);
    const raw = await sql<{ id: string; body: string }>`
      select i.doc_id as id,left(i.body,12000) as body from doc_index i
      join jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) as k(id text,rev bigint,stamp bigint) on i.doc_id=k.id
      join content_index c on c.user_id=i.user_id and c.doc_id=i.doc_id and c.rev=k.rev
        and c.indexed_at=k.stamp and c.ok and c.error=''
      join vault_doc d on d.user_id=i.user_id and d.id=i.doc_id and d.rev=k.rev and not d.deleted
      where i.user_id=${owner}
    `;
    const texts = raw.filter((r) => infer.has(r.id) && r.body.trim());
    const vectors = await model.vectors(texts.map((r) => "passage: " + r.body.slice(0, 768)));
    for (const r of raw)
      ready.set(r.id, { id: r.id, terms: ready.get(r.id)?.terms ?? termsOf(r.body) });
    vectors.forEach((v, i) => {
      ready.get(texts[i]!.id)!.vector = v;
    });
    await persist(sql, owner, batch, ready);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return ready;
}

/** Rotate through outstanding revisions. Blocked items cannot starve later owners. */
type Cursor = { owner: string; id: string };
export async function profileStep(sql: Sql, cursor: Cursor = { owner: "", id: "" }) {
  if ((await sql`select id from app_source where id='documents' and not enabled`).length) return;
  const rows = await sql<Cursor>`
    select c.user_id as owner,c.doc_id as id from content_index c
    left join discovery_profile p on p.user_id=c.user_id and p.doc_id=c.doc_id
    join doc_index i on i.user_id=c.user_id and i.doc_id=c.doc_id
    where c.ok and c.error='' and c.chars>0 and (c.user_id,c.doc_id)>(${cursor.owner},${cursor.id})
    and (p.doc_id is null or p.model<>${MODEL} or p.revision<>c.rev or p.stamp<>c.indexed_at
      or (${!!endpoint()} and p.embedding is null)
      or ((c.chars>${WINDOW} or i.page_map is not null) and (
        not exists(select 1 from discovery_passage s where s.user_id=c.user_id and s.doc_id=c.doc_id)
        or (${!!endpoint()} and exists(select 1 from discovery_passage s where s.user_id=c.user_id and s.doc_id=c.doc_id and s.embedding is null))
      )))
    order by c.user_id,c.doc_id limit 48
  `;
  const byOwner = new Map<string, string[]>();
  for (const row of rows) {
    const ids = byOwner.get(row.owner) ?? [];
    ids.push(row.id);
    byOwner.set(row.owner, ids);
  }
  const model = encoder();
  for (const [owner, ids] of byOwner) {
    const allowed = await eligible(sql, owner, ids);
    await profiles(sql, owner, allowed, model);
    await preparePassages(sql, owner, allowed, model);
  }
  return rows.at(-1);
}
