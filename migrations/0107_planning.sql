-- Projects & Tracker, phase 5 (docs/PROJECTS-SCHEDULING.md): working calendars, what a package is
-- planned with, and which ones wait for others. Dates are stored; floats and the critical path are not.
create table if not exists work_calendar (
  id text primary key,
  scope text not null check (scope in ('instance', 'org', 'project', 'person')),
  org_id text unique references app_org(id) on delete cascade,
  project_id text unique references project(id) on delete cascade,
  user_id text unique references "user"(id) on delete cascade,
  -- Of a person: the organization whose week and holidays they follow.
  base_org_id text references app_org(id) on delete set null,
  -- Monday to Sunday, intervals in minutes of the day; null: the level above decides.
  week jsonb,
  time_zone text,
  updated_at bigint not null,
  version integer not null default 1,
  check (num_nonnulls(org_id, project_id, user_id) = case when scope = 'instance' then 0 else 1 end),
  check ((scope = 'org') = (org_id is not null)),
  check ((scope = 'project') = (project_id is not null)),
  check ((scope = 'person') = (user_id is not null)),
  check (scope = 'person' or base_org_id is null),
  check (scope <> 'instance' or (week is not null and time_zone is not null))
);
create unique index if not exists work_calendar_instance on work_calendar (scope)
  where scope = 'instance';
create table if not exists work_calendar_exception (
  id text primary key,
  calendar_id text not null references work_calendar(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  -- Null: not worked. Otherwise the intervals of those days.
  hours jsonb,
  -- The name of a holiday. Always empty for a person: no reason is kept.
  label text not null default '',
  check (to_date >= from_date and to_date - from_date <= 366)
);
create index if not exists work_calendar_exception_dates
  on work_calendar_exception (calendar_id, from_date);

-- Only what plans: «Related to», «Duplicates»… are in work_relation.
create table if not exists work_dependency (
  id text primary key,
  from_id text not null references work_package(id) on delete cascade,
  to_id text not null references work_package(id) on delete cascade,
  type text not null default 'FS' check (type in ('FS', 'SS', 'FF', 'SF')),
  lag integer not null default 0 check (lag between -366 and 366),
  lag_unit text not null default 'working' check (lag_unit in ('working', 'calendar')),
  created_by text references "user"(id) on delete set null,
  created_at bigint not null,
  check (from_id <> to_id),
  unique (from_id, to_id)
);
create index if not exists work_dependency_to on work_dependency (to_id);

alter table work_package
  -- The dates of an automatic one are written by the plan alone.
  add column if not exists schedule_mode text not null default 'manual'
    check (schedule_mode in ('manual', 'auto')),
  add column if not exists duration_days integer check (duration_days between 1 and 3660),
  add column if not exists duration_from text not null default 'fixed'
    check (duration_from in ('fixed', 'effort')),
  add column if not exists not_before date,
  add column if not exists actual_start date,
  add column if not exists actual_end date,
  -- Null: not known, which is not zero.
  add column if not exists estimated_minutes integer check (estimated_minutes between 0 and 6000000),
  add column if not exists remaining_minutes integer check (remaining_minutes between 0 and 6000000),
  add column if not exists allocation_percent integer not null default 100
    check (allocation_percent between 1 and 100);
alter table work_package drop constraint if exists work_package_actual_order,
  add constraint work_package_actual_order check (actual_end >= actual_start);
alter table project
  add column if not exists planned_at bigint,
  -- The day what is left was last planned from: nothing that has not started goes before it.
  add column if not exists planned_from date;
