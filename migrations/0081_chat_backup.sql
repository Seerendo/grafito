-- Saving a copy of a group or of a workspace's channel needs the word of whoever runs it: who
-- asked, and until when they may.
create table if not exists chat_backup_request (
  conversation_id text not null references chat_conversation(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  asked_at bigint not null,
  -- Null while nobody has answered.
  until bigint,
  primary key (conversation_id, user_id)
);
create index if not exists chat_backup_request_user on chat_backup_request (user_id);
