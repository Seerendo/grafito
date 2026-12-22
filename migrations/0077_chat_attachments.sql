-- What goes with a chat message: files sent in it, and documents and folders of Grafito.

-- {"files": [{id, name, mime, size, width, height}], "items": [{kind, ownerId, id, link}]}: what
-- the message shows. An item keeps no title: each reader is told it if they may open it.
alter table chat_message add column if not exists extras jsonb;

-- A file sent in a conversation. Without a message it was uploaded and never sent, or its message
-- was deleted: the sweep (server/chat-files.ts) takes it and its bytes away.
create table if not exists chat_file (
  id text primary key,
  conversation_id text references chat_conversation(id) on delete set null,
  message_id text references chat_message(id) on delete set null,
  uploader_id text references "user"(id) on delete set null,
  storage_key text not null unique,
  name text not null,
  mime text not null default '',
  size bigint not null default 0,
  created_at bigint not null
);
create index if not exists chat_file_message on chat_file (message_id);
create index if not exists chat_file_conversation on chat_file (conversation_id);
create index if not exists chat_file_uploader on chat_file (uploader_id);
create index if not exists chat_file_loose on chat_file (created_at) where message_id is null;
