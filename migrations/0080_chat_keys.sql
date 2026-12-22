-- End-to-end encryption of the direct conversations and the groups of the chat. The keys are made
-- by the browsers (src/app/chat/keys.ts): here there is nothing that opens a message.

-- Each person's key. `backup` is the private one, closed with their recovery code.
create table if not exists chat_identity (
  user_id text primary key references "user"(id) on delete cascade,
  public_key text not null,
  backup text not null,
  created_at bigint not null
);

-- The key a conversation is written with has a number: 0, none yet. `stale`: somebody left or
-- changed their own, and the next message needs a new one.
alter table chat_conversation add column if not exists epoch int not null default 0;
alter table chat_conversation add column if not exists stale boolean not null default false;
-- The first of its keys this person may be given.
alter table chat_member add column if not exists from_epoch int not null default 1;
-- The key the text of a message was closed with. Null: it is not closed.
alter table chat_message add column if not exists epoch int;

-- The key of a conversation, closed for each person in it.
create table if not exists chat_key (
  conversation_id text not null references chat_conversation(id) on delete cascade,
  epoch int not null,
  user_id text not null references "user"(id) on delete cascade,
  wrapped text not null,
  primary key (conversation_id, epoch, user_id)
);
create index if not exists chat_key_user on chat_key (user_id);

create or replace function chat_member_gone() returns trigger as $$
begin
  delete from chat_key where conversation_id = old.conversation_id and user_id = old.user_id;
  update chat_conversation set stale = true where id = old.conversation_id and epoch > 0;
  return old;
end;
$$ language plpgsql;
drop trigger if exists chat_member_gone on chat_member;
create trigger chat_member_gone after delete on chat_member
  for each row execute function chat_member_gone();

-- Closed text has no words to find.
drop index if exists chat_message_words;
create index if not exists chat_message_words on chat_message
  using gin (chat_plain(body) gin_trgm_ops)
  where kind = 'text' and body <> '' and epoch is null;
