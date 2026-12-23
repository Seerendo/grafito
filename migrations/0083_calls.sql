-- Video calls. The picture and the sound go through LiveKit (docker-compose.yml), never through
-- here: these tables say who may enter a call, who is in it, what is written in it, and how the
-- recordings are going. docs/PRIVACY.md says what is kept.
insert into app_permission (key, label, description, area, sort) values
  ('calls.use', 'Usar', 'Hacer videollamadas y entrar en ellas', 'Videollamadas', 78),
  ('calls.record', 'Grabar', 'Grabar las videollamadas en las que es anfitrión', 'Videollamadas', 79)
on conflict (key) do nothing;

insert into app_role_permission (role_id, permission_key) values
  ('admin', 'calls.use'),
  ('admin', 'calls.record'),
  ('miembro', 'calls.use'),
  ('miembro', 'calls.record')
on conflict do nothing;

insert into app_plugin (id, name, description, enabled, built_in) values
  ('videollamadas', 'Videollamadas', 'Llamadas con cámara, pantalla compartida, chat y grabación (LiveKit)', true, true)
on conflict (id) do nothing;

create table if not exists call_room (
  id text primary key,
  name text not null,
  host_id text references "user"(id) on delete set null,
  -- Whoever is in this conversation may enter.
  conversation_id text references chat_conversation(id) on delete set null,
  created_at bigint not null,
  -- When somebody was last in it: an empty one ends.
  seen_at bigint not null,
  ended_at bigint
);
-- A conversation has one call at a time.
create unique index if not exists call_room_conversation on call_room (conversation_id)
  where ended_at is null and conversation_id is not null;
create index if not exists call_room_going on call_room (created_at) where ended_at is null;
create index if not exists call_room_ended on call_room (ended_at) where ended_at is not null;

create table if not exists call_person (
  call_id text not null references call_room(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role text not null default 'member' check (role in ('host', 'cohost', 'member')),
  -- asking: at the door; joining: with a pass, not in yet; removed: has to ask again.
  state text not null check (state in ('invited', 'asking', 'joining', 'in', 'out', 'declined', 'removed')),
  state_at bigint not null,
  hand boolean not null default false,
  -- Which connection of LiveKit is theirs: the end of an older one changes nothing.
  sid text,
  primary key (call_id, user_id)
);
create index if not exists call_person_user on call_person (user_id);

-- What is written in a call: it goes with the call when it ends.
create table if not exists call_message (
  id text primary key,
  call_id text not null references call_room(id) on delete cascade,
  author_id text references "user"(id) on delete set null,
  author_name text not null,
  body text not null,
  at bigint not null
);
create index if not exists call_message_call on call_message (call_id, at);

create table if not exists call_recording (
  id text primary key,
  call_id text not null references call_room(id) on delete cascade,
  -- Whose space it takes, and who is told.
  user_id text not null references "user"(id) on delete cascade,
  -- Where it is kept: a vault and a folder of it.
  owner_id text not null references "user"(id) on delete cascade,
  portfolio_id text,
  share_id text,
  title text not null,
  storage_key text not null,
  upload_id text not null,
  -- What the recorder proves it is with; only its hash.
  secret_hash text not null,
  state text not null default 'starting'
    check (state in ('starting', 'going', 'stopping', 'saving', 'saved', 'failed')),
  bytes bigint not null default 0,
  ms bigint not null default 0,
  -- Why it stopped or failed, as it is said to the person.
  reason text not null default '',
  document_id text,
  started_at bigint not null,
  -- The last word of the recorder: without any for a while, it is closed with what there is.
  beat_at bigint not null,
  ended_at bigint
);
create unique index if not exists call_recording_one on call_recording (call_id)
  where state in ('starting', 'going', 'stopping');
create index if not exists call_recording_open on call_recording (beat_at)
  where state not in ('saved', 'failed');

create table if not exists call_recording_part (
  recording_id text not null references call_recording(id) on delete cascade,
  part integer not null,
  etag text not null,
  size integer not null,
  primary key (recording_id, part)
);
