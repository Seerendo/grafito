-- Chat between people: direct conversations, groups somebody makes, and one channel per
-- workspace, whose members are always those of its organization. docs/PRIVACY.md says what is kept.
insert into app_permission (key, label, description, area, sort) values
  ('chat.use', 'Usar', 'Escribir a otras personas y en los canales de sus espacios de trabajo', 'Chat', 76)
on conflict (key) do nothing;

insert into app_role_permission (role_id, permission_key) values
  ('admin', 'chat.use'),
  ('miembro', 'chat.use')
on conflict do nothing;

create table if not exists chat_conversation (
  id text primary key,
  kind text not null check (kind in ('direct', 'group', 'space')),
  -- The two people of a direct one, in order: there is only one between them.
  direct_key text unique,
  org_id text unique references app_org(id) on delete cascade,
  -- Of a direct one, the name of who is gone; of a workspace's, empty: it goes by the organization's.
  name text not null default '',
  -- Its messages are numbered: what is unread is a subtraction, never a count.
  last_seq bigint not null default 0,
  -- The first one still kept (chat_retention_days).
  first_seq bigint not null default 1,
  last_at bigint not null,
  created_at bigint not null,
  check ((kind = 'space') = (org_id is not null)),
  check ((kind = 'direct') = (direct_key is not null))
);

-- Who is in a conversation and how far each one read. In a workspace's channel it only keeps
-- what was read: who is in it, the organization says.
create table if not exists chat_member (
  conversation_id text not null references chat_conversation(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  read_seq bigint not null default 0,
  muted boolean not null default false,
  joined_at bigint not null,
  primary key (conversation_id, user_id)
);
create index if not exists chat_member_user on chat_member (user_id);

create table if not exists chat_message (
  conversation_id text not null references chat_conversation(id) on delete cascade,
  seq bigint not null,
  -- Made by the browser: sent twice, it is the same message.
  id text not null unique,
  author_id text references "user"(id) on delete set null,
  author_name text not null default '',
  kind text not null default 'text' check (kind in ('text', 'system')),
  body text not null default '',
  created_at bigint not null,
  edited_at bigint,
  deleted boolean not null default false,
  primary key (conversation_id, seq)
);
create index if not exists chat_message_author on chat_message (author_id, id)
  where author_id is not null;
create index if not exists chat_message_created on chat_message (created_at);

insert into chat_conversation (id, kind, org_id, last_at, created_at)
select gen_random_uuid()::text, 'space', w.org_id, (extract(epoch from now()) * 1000)::bigint,
  (extract(epoch from now()) * 1000)::bigint
from workspace w
on conflict (org_id) do nothing;

create or replace function workspace_chat() returns trigger as $$
begin
  insert into chat_conversation (id, kind, org_id, last_at, created_at)
  values (gen_random_uuid()::text, 'space', new.org_id, (extract(epoch from now()) * 1000)::bigint,
    (extract(epoch from now()) * 1000)::bigint)
  on conflict (org_id) do nothing;
  return new;
end;
$$ language plpgsql;
drop trigger if exists workspace_chat on workspace;
create trigger workspace_chat after insert on workspace
  for each row execute function workspace_chat();
