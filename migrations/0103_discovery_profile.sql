-- A rebuildable, per-owner index. Never store queries or a second body.
create table if not exists discovery_profile (
  user_id text not null,
  doc_id text not null,
  revision bigint not null,
  stamp bigint not null,
  model text not null,
  terms jsonb not null,
  embedding real[] check (embedding is null or cardinality(embedding) = 384),
  buckets text[] not null,
  primary key(user_id, doc_id),
  foreign key(user_id, doc_id) references content_index(user_id, doc_id) on delete cascade
);
create index if not exists discovery_buckets on discovery_profile using gin (buckets);

-- A skipped, failed or freshly re-indexed document must lose the previous profile.
create or replace function invalidate_discovery_profile() returns trigger language plpgsql as $$
begin
  delete from discovery_profile where user_id=old.user_id and doc_id=old.doc_id;
  return new;
end;
$$;
drop trigger if exists invalidate_discovery on content_index;
create trigger invalidate_discovery after update on content_index
for each row execute function invalidate_discovery_profile();
