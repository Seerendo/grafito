-- Page offsets belong to the extraction that produced the body. Older PDFs
-- stay searchable without a page number until the next content rebuild.
alter table doc_index add column if not exists page_map jsonb;

-- Each span points into doc_index.body. Do not duplicate the source text.
-- The existing profile invalidation trigger and FK cascade on revision changes.
create table if not exists discovery_passage (
  user_id text not null,
  doc_id text not null,
  seq integer not null check (seq >= 0),
  start_pos integer not null check (start_pos >= 1),
  span integer not null check (span between 1 and 384),
  page integer check (page > 0),
  ocr boolean not null default false,
  buckets text[] not null,
  embedding real[] check (embedding is null or cardinality(embedding) = 384),
  primary key(user_id,doc_id,seq),
  foreign key(user_id,doc_id) references discovery_profile(user_id,doc_id) on delete cascade
);
create index if not exists discovery_passage_buckets on discovery_passage using gin (buckets);
create index if not exists discovery_passage_pending on discovery_passage(user_id,doc_id,seq)
  where embedding is null;
