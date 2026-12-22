-- What happened that concerns a person, for the bell of the taskbar: something was shared with
-- them, somebody commented or mentioned them. Never that a document was edited.
create table if not exists notice (
  user_id text not null references "user"(id) on delete cascade,
  -- The same for everybody it was told to at once.
  id text not null,
  kind text not null,
  actor_name text not null default '',
  title text not null default '',
  -- What it opens: {item: {kind, ownerId, id}} | {view: {...}} | {href}.
  target jsonb,
  -- The conversation of a mention: reading it reads the notice.
  conversation_id text references chat_conversation(id) on delete cascade,
  created_at bigint not null,
  read_at bigint,
  primary key (user_id, id)
);
create index if not exists notice_recent on notice (user_id, created_at desc);
create index if not exists notice_unread on notice (user_id) where read_at is null;
create index if not exists notice_conversation on notice (conversation_id)
  where conversation_id is not null;
create index if not exists notice_old on notice (created_at);

-- What was written in a workspace's channel between joining and first opening it is unread:
-- joining is what starts the count, not the first sign-in.
create or replace function space_chat_joined() returns trigger as $$
begin
  insert into chat_member (conversation_id, user_id, read_seq, joined_at)
  select c.id, new.user_id, c.last_seq, (extract(epoch from now()) * 1000)::bigint
  from chat_conversation c
  where c.org_id in (
    with recursive up(id, parent_id) as (
      select id, parent_id from app_org where id = new.org_id
      union
      select o.id, o.parent_id from app_org o join up on o.id = up.parent_id
    )
    select id from up
  )
  on conflict do nothing;
  return new;
end;
$$ language plpgsql;
drop trigger if exists space_chat_joined on app_org_member;
create trigger space_chat_joined after insert on app_org_member
  for each row execute function space_chat_joined();
