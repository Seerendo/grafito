-- Projects & Tracker, phase 7 (docs/PROJECTS-SCHEDULING.md, 5.4): the hours a person logs on a package.
-- The project is the package's: it follows the package when it moves, and the hours go with the project.
create table if not exists work_time_entry (
  -- Made by the browser: sending it twice writes it once.
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  package_id text not null,
  user_id text references "user"(id) on delete set null,
  -- Kept when the account goes, as comments keep theirs.
  user_name text not null default '',
  spent_on date not null,
  minutes integer not null check (minutes between 1 and 1440),
  kind text not null default '',
  note text not null default '',
  state text not null default 'open' check (state in ('open', 'approved', 'rejected')),
  decided_by text references "user"(id) on delete set null,
  decided_name text not null default '',
  decided_at bigint,
  created_at bigint not null,
  updated_at bigint not null,
  version integer not null default 1,
  -- A package with hours is not deleted, but checked at the end: deleting the whole project takes its
  -- packages first and its hours with the project, in one transaction.
  constraint work_time_entry_package foreign key (project_id, package_id)
    references work_package(project_id, id) on update cascade on delete no action
    deferrable initially deferred
);
create index if not exists work_time_entry_package on work_time_entry (package_id, spent_on);
create index if not exists work_time_entry_user on work_time_entry (user_id, spent_on);
create index if not exists work_time_entry_project on work_time_entry (project_id, spent_on);

-- What an entry was before each correction or decision. Not in work_change: whoever reads the history
-- of a package would read the hours of each person.
create table if not exists work_time_change (
  id text primary key,
  entry_id text not null references work_time_entry(id) on delete cascade,
  at bigint not null,
  actor_id text references "user"(id) on delete set null,
  actor_name text not null default '',
  kind text not null check (kind in ('changed', 'approved', 'rejected')),
  before jsonb not null,
  after jsonb not null
);
create index if not exists work_time_change_entry on work_time_change (entry_id, at);

alter table project add column if not exists approves_time boolean not null default false;
