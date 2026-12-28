-- Projects & Tracker, phase 12: how long the service desk may take (docs/PROJECTS-ENGINE.md, 6.12).
-- In minutes of the calendar of the project, and not counting while a ticket waits for something.

-- States in which the clocks are stopped.
alter table desk_queue add column if not exists sla_pauses text[] not null default '{}';

-- What is promised for a priority; without one, for those that have none of their own.
create table if not exists desk_sla (
  id text primary key,
  queue_id text not null references desk_queue(id) on delete cascade,
  priority_id text references work_choice(id) on delete cascade,
  first_minutes integer check (first_minutes > 0),
  solve_minutes integer check (solve_minutes > 0)
);
create unique index if not exists desk_sla_one on desk_sla (queue_id, coalesce(priority_id, ''));

-- The states a ticket went through: all that a clock needs to be worked out again.
create table if not exists desk_state (
  id bigint generated always as identity primary key,
  package_id text not null references work_package(id) on delete cascade,
  at bigint not null,
  status_id text not null,
  closed boolean not null
);
create index if not exists desk_state_package on desk_state (package_id, id);

create table if not exists desk_clock (
  package_id text not null references desk_ticket(package_id) on delete cascade,
  kind text not null check (kind in ('first', 'solve')),
  -- Null: nothing is promised.
  target integer,
  -- Minutes at `at`. Once it ended they are what it took, whatever changes later.
  used double precision not null default 0,
  at bigint not null default 0,
  due_at bigint,
  running boolean not null default false,
  ended boolean not null default false,
  -- There is no calendar to count by.
  blind boolean not null default false,
  warned_at bigint,
  breached_at bigint,
  -- When it has to be looked at; null: when something changes.
  look_at bigint,
  primary key (package_id, kind)
);
create index if not exists desk_clock_look on desk_clock (look_at) where look_at is not null;

-- In the database, so that no way of changing a state or of answering has to remember it.
create or replace function desk_clock_open() returns trigger as $$
begin
  insert into desk_state (package_id, at, status_id, closed)
  select w.id, new.opened_at, w.status_id, w.closed_at is not null
  from work_package w where w.id = new.package_id;
  insert into desk_clock (package_id, kind, look_at)
  values (new.package_id, 'first', 0), (new.package_id, 'solve', 0);
  return null;
end $$ language plpgsql;
drop trigger if exists desk_clock_open on desk_ticket;
create trigger desk_clock_open after insert on desk_ticket
  for each row execute function desk_clock_open();

create or replace function desk_clock_answer() returns trigger as $$
begin
  update desk_clock set look_at = 0 where package_id = new.package_id and kind = 'first' and not ended;
  return null;
end $$ language plpgsql;
drop trigger if exists desk_clock_answer on desk_ticket;
create trigger desk_clock_answer after update of first_reply_at on desk_ticket
  for each row when (old.first_reply_at is distinct from new.first_reply_at)
  execute function desk_clock_answer();

create or replace function desk_clock_state() returns trigger as $$
begin
  if not exists (select 1 from desk_ticket where package_id = new.id) then return null; end if;
  if old.status_id is distinct from new.status_id
    or (old.closed_at is null) is distinct from (new.closed_at is null) then
    insert into desk_state (package_id, at, status_id, closed)
    values (new.id, (extract(epoch from clock_timestamp()) * 1000)::bigint, new.status_id,
      new.closed_at is not null);
  end if;
  -- One that is closed again goes on where it was; the first answer is given once.
  update desk_clock set look_at = 0
  where package_id = new.id and (not ended or (kind = 'solve' and new.closed_at is null));
  return null;
end $$ language plpgsql;
drop trigger if exists desk_clock_state on work_package;
create trigger desk_clock_state
  after update of status_id, priority_id, closed_at, deleted_at on work_package
  for each row when (old.status_id is distinct from new.status_id
    or old.priority_id is distinct from new.priority_id or old.closed_at is distinct from new.closed_at
    or old.deleted_at is distinct from new.deleted_at)
  execute function desk_clock_state();
