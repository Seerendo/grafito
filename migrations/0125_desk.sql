-- Projects & Tracker, phase 12: the service desk (docs/PROJECTS-ENGINE.md, 6.12). A ticket is a work
-- package; here is only what a package has not: who asks, through where, and what was sent.

alter table work_change drop constraint if exists work_change_via_check;
alter table work_change add constraint work_change_via_check
  check (via in ('web', 'api', 'mcp', 'rule', 'git', 'import', 'desk'));

create table if not exists desk_queue (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  name text not null,
  type_id text not null references work_type(id),
  team_id text references work_team(id) on delete set null,
  -- Who saved it: what comes in is done with their access, and stops when they lose it.
  intake_by text references "user"(id) on delete set null,
  -- Their mailbox. One serves one queue.
  mail_account_id text unique references mail_account(id) on delete set null,
  -- What arrived before it was given is not asked to the queue.
  mail_since bigint,
  -- The server that writes the only Authentication-Results that is believed.
  authserv_id text not null default '',
  portal boolean not null default false,
  slug text unique,
  intro text not null default '',
  -- Fields of the form of the type that whoever asks fills in.
  portal_fields text[] not null default '{}',
  state text not null default 'on' check (state in ('on', 'off')),
  problem text not null default '',
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists desk_queue_project on desk_queue (project_id);

-- Whoever asks: an address, of this project only. It is no account and opens nothing here.
create table if not exists desk_requester (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  -- Null once it was erased.
  email text check (email = lower(email)),
  name text not null default '',
  created_at bigint not null,
  unique (project_id, email)
);

create table if not exists desk_ticket (
  package_id text primary key references work_package(id) on delete cascade,
  queue_id text not null references desk_queue(id) on delete cascade,
  requester_id text not null references desk_requester(id) on delete cascade,
  channel text not null check (channel in ('mail', 'portal', 'agent')),
  -- Whether it is known that the address is of who wrote.
  verified boolean not null default false,
  -- The link of whoever asks: found by its hash, and sealed to write it again in a mail.
  link_hash text not null unique,
  link_sealed text not null,
  opened_at bigint not null,
  first_reply_at bigint,
  rating smallint check (rating between 1 and 5),
  rating_note text not null default '',
  rated_at bigint
);
create index if not exists desk_ticket_queue on desk_ticket (queue_id, opened_at desc);
create index if not exists desk_ticket_requester on desk_ticket (requester_id);

-- Each mail that came or goes, once: what was done with it, without what it says.
create table if not exists desk_mail (
  id text primary key,
  queue_id text not null references desk_queue(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  kind text not null default '',
  internet_message_id text not null,
  -- Null once it is gone: a mail that was taken is not taken again.
  package_id text references work_package(id) on delete set null,
  comment_id text references work_comment(id) on delete set null,
  outcome text not null check (outcome in
    ('ticket', 'comment', 'ignored', 'held', 'waiting', 'sent', 'failed')),
  reason text not null default '',
  tries integer not null default 0,
  -- When what waits to go out, or was held, is tried again; null: when somebody saves the queue.
  next_at bigint,
  at bigint not null,
  unique (queue_id, direction, internet_message_id)
);
create index if not exists desk_mail_waiting on desk_mail (next_at) where outcome = 'waiting';
create index if not exists desk_mail_package on desk_mail (package_id);

-- What was asked in a portal and its address has not confirmed: not a ticket yet.
create table if not exists desk_confirm (
  token_hash text primary key,
  queue_id text not null references desk_queue(id) on delete cascade,
  email text not null,
  payload jsonb not null,
  created_at bigint not null
);
create index if not exists desk_confirm_email on desk_confirm (email, created_at);

-- A comment is of the team unless it was written for whoever asks; and those of theirs.
alter table work_comment add column if not exists public boolean not null default false;
alter table work_comment add column if not exists requester_id text references desk_requester(id) on delete set null;
