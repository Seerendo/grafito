-- Who may write in the channel of a workspace (src/server/chat-posting.ts). user_id is empty for
-- everybody; what is said for a person counts before that. Without a row everybody writes and
-- attaches, as before. Whoever runs the workspace always may.
create table if not exists chat_posting (
  conversation_id text not null references chat_conversation(id) on delete cascade,
  user_id text not null default '',
  -- 'read': only read. 'write': also messages. 'all': files and things of Grafito too.
  posting text not null check (posting in ('read', 'write', 'all')),
  primary key (conversation_id, user_id)
);
create index if not exists chat_posting_user on chat_posting (user_id);
