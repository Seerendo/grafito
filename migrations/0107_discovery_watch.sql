-- Private subscriptions and a queue of arrivals. Use real inserts, never the
-- timestamp in a file, an edit to an old document or a rebuild of the index.
create table if not exists discovery_watch (
  user_id text not null,
  source text not null,
  primary key(user_id,source),
  foreign key(user_id,source) references vault_doc(user_id,id) on delete cascade
);
create table if not exists discovery_alert (
  user_id text not null,
  source text not null,
  target text not null,
  arrived_at timestamptz not null default now(),
  kind text check (kind in ('same','version','partial','similar')),
  source_rev bigint,
  target_rev bigint,
  primary key(user_id,source,target),
  check(source<>target),
  foreign key(user_id,source) references discovery_watch(user_id,source) on delete cascade,
  foreign key(user_id,target) references vault_doc(user_id,id) on delete cascade
);
create index if not exists discovery_arrivals on discovery_alert(user_id,arrived_at) where kind is null;
create index if not exists discovery_target on discovery_alert(user_id,target);
create or replace function queue_discovery_arrival() returns trigger language plpgsql as $$
begin
  insert into discovery_alert(user_id,source,target)
    select w.user_id,w.source,new.id from discovery_watch w
    join vault_doc d on d.user_id=w.user_id and d.id=w.source
    where w.user_id=new.user_id and not d.deleted and w.source<>new.id
    on conflict do nothing;
  return new;
end;
$$;
drop trigger if exists discovery_arrival on vault_doc;
create trigger discovery_arrival after insert on vault_doc for each row
  when (not new.deleted) execute function queue_discovery_arrival();
