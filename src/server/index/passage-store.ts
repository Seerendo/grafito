import type { Sql } from "@/lib/db";
import { WINDOW, passageWindows } from "@/domain/vault/passages";
import type { PageRange } from "@/domain/vault/pdf-text";
import { termsOf } from "@/domain/vault/topics";
import { bands, endpoint, type encoder } from "./embeddings";
import { unchanged, type Candidate } from "./eligibility";

type Inference = ReturnType<typeof encoder>;

/** Split at most eight bodies per pass. Old unpaginated extracts remain usable. */
export async function preparePassages(
  sql: Sql,
  owner: string,
  rows: Candidate[],
  model: Inference,
) {
  if (!rows.length) return false;
  const selection = JSON.stringify(rows);
  const todo = await sql<{ id: string }>`
    select p.doc_id as id from discovery_profile p
    join jsonb_to_recordset(${selection}::jsonb) as k(id text,rev bigint,stamp bigint)
      on p.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    join content_index c on c.user_id=p.user_id and c.doc_id=p.doc_id
    join doc_index i on i.user_id=p.user_id and i.doc_id=p.doc_id
    where p.user_id=${owner} and (c.chars>${WINDOW} or i.page_map is not null)
      and not exists (select 1 from discovery_passage s where s.user_id=p.user_id and s.doc_id=p.doc_id)
    order by (p.doc_id=${rows[0]!.id}) desc,p.doc_id limit 9
  `;
  let pending = todo.length > 8;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const deadline = performance.now() + 400;
  for (const { id } of todo.slice(0, 8)) {
    if (performance.now() > deadline) {
      pending = true;
      break;
    }
    const row = byId.get(id)!;
    const [item] = await sql<{ body: string; pages: PageRange[] | null }>`
      select i.body, i.page_map as pages from doc_index i join discovery_profile p using(user_id,doc_id)
      where i.user_id=${owner} and i.doc_id=${id} and p.revision=${row.rev} and p.stamp=${row.stamp}
    `;
    if (!item) continue;
    const chunks = passageWindows(item.body, item.pages);
    const records = chunks.map(({ pos, span, page, ocr, text }, idx) => ({
      // Alternate from both ends, so the last pages get encoded early too.
      seq: idx < chunks.length / 2 ? 2 * idx : 2 * (chunks.length - idx) - 1,
      pos,
      span,
      page,
      ocr,
      keys: termsOf(text).map(([word]) => "w." + word),
    }));
    if (!records.length || !(await unchanged(sql, owner, [row]))) continue;
    const reuse = !!endpoint() && chunks.length === 1 && chunks[0]!.text === item.body;
    await sql`
      insert into discovery_passage(user_id,doc_id,seq,start_pos,span,page,ocr,buckets,embedding)
      select p.user_id,p.doc_id,r.seq,r.pos,r.span,r.page,r.ocr,
        case when ${reuse} and p.embedding is not null then p.buckets else r.keys end,
        case when ${reuse} then p.embedding end
      from discovery_profile p cross join jsonb_to_recordset(${JSON.stringify(records)}::jsonb)
        as r(seq int,pos int,span int,page int,ocr bool,keys text[])
      where p.user_id=${owner} and p.doc_id=${id} and p.revision=${row.rev} and p.stamp=${row.stamp}
        and not exists(select 1 from app_source where id='documents' and not enabled)
      on conflict do nothing
    `;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (!endpoint()) return pending;
  // Use the same inference budget as the document profiles. Only load text for this batch.
  const candidates = await sql<{ id: string; seq: number }>`
    select s.doc_id as id,s.seq from discovery_passage s join discovery_profile p using(user_id,doc_id)
    join jsonb_to_recordset(${selection}::jsonb) as k(id text,rev bigint,stamp bigint)
      on s.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    where s.user_id=${owner} and s.embedding is null order by s.seq,s.doc_id limit 97
  `;
  const selected = model.sample(candidates);
  if (!selected.length) return pending || !!candidates.length;
  const batch = [...new Set(selected.map((x) => byId.get(x.id)!))];
  if (!(await unchanged(sql, owner, batch))) return true;
  const raw = await sql<{ id: string; seq: number; body: string }>`
    select s.doc_id as id,s.seq,substring(i.body from s.start_pos for s.span) as body
    from discovery_passage s join doc_index i using(user_id,doc_id)
    join discovery_profile p using(user_id,doc_id)
    join jsonb_to_recordset(${JSON.stringify(selected.map((x) => ({ ...x, ...byId.get(x.id)! })))}::jsonb)
        as k(id text,seq int,rev bigint,stamp bigint)
      on s.doc_id=k.id and s.seq=k.seq and p.revision=k.rev and p.stamp=k.stamp
    where s.user_id=${owner} and s.embedding is null
      and not exists(select 1 from app_source where id='documents' and not enabled)
  `;
  const vectors = await model.vectors(raw.map((r) => "passage: " + r.body));
  if (!vectors.length || !(await unchanged(sql, owner, batch))) return true;
  const data = vectors.map((v, i) => {
    const r = raw[i]!;
    return { ...byId.get(r.id)!, seq: r.seq, embedding: Array.from(v), keys: bands(v) };
  });
  await sql`
    update discovery_passage s set embedding=k.embedding, buckets=s.buckets||k.keys
    from discovery_profile p join jsonb_to_recordset(${JSON.stringify(data)}::jsonb)
      as k(id text,seq int,rev bigint,stamp bigint,embedding real[],keys text[])
      on p.doc_id=k.id and p.revision=k.rev and p.stamp=k.stamp
    where s.user_id=${owner} and p.user_id=s.user_id and s.doc_id=k.id and s.seq=k.seq
      and s.embedding is null and not exists(select 1 from app_source where id='documents' and not enabled)
  `;
  return pending || candidates.length > selected.length;
}
