-- Projects & Tracker, phase 9: the conversation where a project is talked about. It is one that
-- exists: who is in it, the chat says, and being in it gives nothing of the project.
create table if not exists project_chat (
  project_id text primary key references project(id) on delete cascade,
  conversation_id text not null references chat_conversation(id) on delete cascade,
  linked_by text references "user"(id) on delete set null,
  linked_at bigint not null
);
create index if not exists project_chat_conversation on project_chat (conversation_id);
