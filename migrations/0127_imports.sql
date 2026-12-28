-- Projects & Tracker, phase 13: what comes from other tools (docs/PROJECTS-ENGINE.md, 6.13).

-- What an import writes is told to nobody: no rule sees it. It is said inside its own transaction.
create or replace function work_change_event() returns trigger as $$
begin
  if new.package_id is null or new.kind not in ('created', 'updated', 'moved-state', 'planned')
    or current_setting('grafito.quiet_import', true) = 'on'
    or not exists (select 1 from work_rule r where r.project_id = new.project_id and r.state = 'on')
  then return null; end if;
  insert into work_event (project_id, package_id, kind, fields, chain, key, at, run_after)
  values (new.project_id, new.package_id, new.kind,
    array(select c ->> 'field' from jsonb_array_elements(new.changes) c where c ->> 'field' is not null),
    coalesce(string_to_array(nullif(current_setting('grafito.rule_chain', true), ''), ','), '{}'),
    'change:' || new.id, new.at, new.at);
  return null;
end $$ language plpgsql;

create or replace function work_comment_event() returns trigger as $$
begin
  if current_setting('grafito.quiet_import', true) = 'on' then return null; end if;
  insert into work_event (project_id, package_id, kind, chain, key, at, run_after)
  select w.project_id, w.id, 'commented',
    coalesce(string_to_array(nullif(current_setting('grafito.rule_chain', true), ''), ','), '{}'),
    'comment:' || new.id, new.created_at, new.created_at
  from work_package w where w.id = new.package_id
    and exists (select 1 from work_rule r where r.project_id = w.project_id and r.state = 'on');
  return null;
end $$ language plpgsql;

create table if not exists work_import (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  source text not null check (source in ('table', 'openproject')),
  -- Which thing outside it is: another import of the same one goes on where this one was.
  origin text not null,
  label text not null,
  -- `reading`: from the other server. `draft`: a person says what its words mean.
  state text not null default 'draft'
    check (state in ('reading', 'draft', 'running', 'done', 'paused', 'failed', 'undoing', 'undone')),
  settings jsonb not null default '{}'::jsonb,
  -- The names of the columns, or what the other server said that it has.
  facts jsonb not null default '{}'::jsonb,
  -- The address and the key of the other server, sealed; gone when it ends.
  secret text,
  cursor jsonb,
  problem text not null default '',
  lease_until bigint not null default 0,
  -- What is written is written with their access, and stops when they lose it.
  created_by text references "user"(id) on delete set null,
  created_name text not null default '',
  created_at bigint not null,
  finished_at bigint
);
create index if not exists work_import_project on work_import (project_id, created_at desc);
create index if not exists work_import_due on work_import (lease_until)
  where state in ('reading', 'running', 'undoing');

-- What was read, until thirty days after it ends: what is left to write, and what became of each one.
create table if not exists work_import_row (
  import_id text not null references work_import(id) on delete cascade,
  n integer not null,
  -- `detail`: what hangs from a package of the other server, still to be asked for.
  kind text not null check (kind in ('package', 'link', 'time', 'detail')),
  external_id text not null default '',
  data jsonb not null,
  -- `made`: written, without what ties it to others. `differs`: it was brought before, and has changed there.
  state text not null default 'waiting'
    check (state in ('waiting', 'made', 'done', 'same', 'differs', 'failed', 'undo', 'undone', 'kept')),
  notes jsonb not null default '[]'::jsonb,
  package_id text references work_package(id) on delete set null,
  primary key (import_id, n)
);
create index if not exists work_import_row_state on work_import_row (import_id, state, n);

-- What of another tool is what here: what stops bringing it twice.
create table if not exists work_import_item (
  project_id text not null references project(id) on delete cascade,
  origin text not null,
  kind text not null check (kind in ('package', 'comment', 'file', 'time')),
  external_id text not null,
  import_id text references work_import(id) on delete set null,
  package_id text not null references work_package(id) on delete cascade,
  -- Of a package: what it said there, and the version it was left in here.
  digest text not null default '',
  version integer,
  at bigint not null,
  primary key (project_id, origin, kind, external_id)
);
create index if not exists work_import_item_package on work_import_item (package_id);
create index if not exists work_import_item_import on work_import_item (import_id);
