-- Answering a message, reacting to one, and searching what was written.

-- The number of the message it answers, in the same conversation.
alter table chat_message add column if not exists reply_to bigint;

create table if not exists chat_reaction (
  conversation_id text not null,
  seq bigint not null,
  user_id text not null references "user"(id) on delete cascade,
  emoji text not null,
  created_at bigint not null,
  primary key (conversation_id, seq, emoji, user_id),
  foreign key (conversation_id, seq) references chat_message (conversation_id, seq) on delete cascade
);
create index if not exists chat_reaction_user on chat_reaction (user_id);

-- Text as it is searched: without capitals or accents.
create or replace function chat_plain(value text) returns text as $$
  select translate(lower(value), 'áàâäãéèêëíìîïóòôöõúùûüñç', 'aaaaaeeeeiiiiooooouuuunc')
$$ language sql immutable parallel safe strict;

create extension if not exists pg_trgm;
create index if not exists chat_message_words on chat_message
  using gin (chat_plain(body) gin_trgm_ops) where kind = 'text' and body <> '';
