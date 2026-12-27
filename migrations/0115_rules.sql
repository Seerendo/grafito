-- Projects & Tracker, phase 9 (docs/PROJECTS-ENGINE.md, 6.4): rules. When something happens to a
-- package and it is as asked, some actions of a closed list are done with it.
create table if not exists work_rule (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  name text not null,
  -- `paused`: the server turned it off, and `reason` says why.
  state text not null default 'off' check (state in ('off', 'on', 'paused')),
  reason text not null default '',
  -- Whose access it has, asked each time: who saved it last or turned it on.
  runs_as text references "user"(id) on delete set null,
  number integer not null default 1,
  -- The first day it looks at, and the last one it did, for those that go by the calendar.
  since date,
  last_day date,
  created_at bigint not null,
  updated_at bigint not null
);
create unique index if not exists work_rule_name on work_rule (project_id, lower(name));
create index if not exists work_rule_on on work_rule (project_id) where state = 'on';

-- What it said each time it was saved; it never changes.
create table if not exists work_rule_version (
  rule_id text not null references work_rule(id) on delete cascade,
  number integer not null,
  definition jsonb not null,
  author_id text references "user"(id) on delete set null,
  author_name text not null default '',
  at bigint not null,
  primary key (rule_id, number)
);

-- What waits to be looked at. It goes once every rule has had its turn.
create table if not exists work_event (
  id bigint generated always as identity primary key,
  project_id text not null references project(id) on delete cascade,
  package_id text not null references work_package(id) on delete cascade,
  kind text not null,
  fields text[] not null default '{}',
  -- The rules that led here, the last one at the end.
  chain text[] not null default '{}',
  -- Only for one rule: a date that came, or a day of the week.
  rule_id text references work_rule(id) on delete cascade,
  key text not null,
  at bigint not null,
  run_after bigint not null,
  attempts integer not null default 0,
  lease_until bigint not null default 0
);
create index if not exists work_event_due on work_event (run_after, id);
create unique index if not exists work_event_once on work_event (rule_id, key) where rule_id is not null;

-- What each rule did with each event. Being there once is what stops doing it twice.
create table if not exists work_rule_run (
  id bigint generated always as identity primary key,
  rule_id text not null references work_rule(id) on delete cascade,
  number integer not null,
  key text not null,
  package_id text references work_package(id) on delete cascade,
  at bigint not null,
  state text not null check (state in ('done', 'refused', 'failed', 'skipped', 'expired')),
  detail jsonb not null default '[]'::jsonb,
  unique (rule_id, key)
);
create index if not exists work_rule_run_rule on work_rule_run (rule_id, id desc);

-- In the database, so that no door that writes the history has to remember it, those written in
-- bulk included. `grafito.rule_chain` is what the engine says inside its own transaction.
create or replace function work_change_event() returns trigger as $$
begin
  if new.package_id is null or new.kind not in ('created', 'updated', 'moved-state', 'planned')
    or not exists (select 1 from work_rule r where r.project_id = new.project_id and r.state = 'on')
  then return null; end if;
  insert into work_event (project_id, package_id, kind, fields, chain, key, at, run_after)
  values (new.project_id, new.package_id, new.kind,
    array(select c ->> 'field' from jsonb_array_elements(new.changes) c where c ->> 'field' is not null),
    coalesce(string_to_array(nullif(current_setting('grafito.rule_chain', true), ''), ','), '{}'),
    'change:' || new.id, new.at, new.at);
  return null;
end $$ language plpgsql;
drop trigger if exists work_change_event on work_change;
create trigger work_change_event after insert on work_change
  for each row execute function work_change_event();

create or replace function work_comment_event() returns trigger as $$
begin
  insert into work_event (project_id, package_id, kind, chain, key, at, run_after)
  select w.project_id, w.id, 'commented',
    coalesce(string_to_array(nullif(current_setting('grafito.rule_chain', true), ''), ','), '{}'),
    'comment:' || new.id, new.created_at, new.created_at
  from work_package w where w.id = new.package_id
    and exists (select 1 from work_rule r where r.project_id = w.project_id and r.state = 'on');
  return null;
end $$ language plpgsql;
drop trigger if exists work_comment_event on work_comment;
create trigger work_comment_event after insert on work_comment
  for each row execute function work_comment_event();
