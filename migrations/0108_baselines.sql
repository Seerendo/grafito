-- Projects & Tracker, phase 6 (docs/PROJECTS-SCHEDULING.md, 5.3): baselines. A copy of the figures of
-- a plan at one moment, never changed: it is deleted whole, or goes with its project.
create table if not exists project_baseline (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  name text not null,
  reason text not null,
  -- The last day of the plan then.
  end_date date,
  time_zone text not null,
  created_by text references "user"(id) on delete set null,
  created_by_name text not null default '',
  created_at bigint not null
);
create index if not exists project_baseline_project on project_baseline (project_id, created_at);

create table if not exists project_baseline_item (
  baseline_id text not null references project_baseline(id) on delete cascade,
  -- No foreign key: the baseline outlives the package.
  package_id text not null,
  number bigint not null,
  title text not null,
  parent_id text,
  kind text not null check (kind in ('task', 'summary', 'milestone')),
  start_date date,
  end_date date,
  -- Working days, by the calendar of then.
  duration_days integer,
  estimated_minutes integer,
  reserved boolean not null,
  primary key (baseline_id, package_id)
);

create table if not exists project_baseline_dependency (
  baseline_id text not null references project_baseline(id) on delete cascade,
  from_id text not null,
  to_id text not null,
  type text not null check (type in ('FS', 'SS', 'FF', 'SF')),
  lag integer not null,
  lag_unit text not null check (lag_unit in ('working', 'calendar')),
  primary key (baseline_id, from_id, to_id)
);

-- Nothing of a baseline changes. Only the foreign key may take away who made it, when the account goes.
create or replace function project_baseline_kept() returns trigger as $$
begin
  if tg_table_name = 'project_baseline'
    and to_jsonb(old)->>'created_by' is not null and to_jsonb(new)->>'created_by' is null
    and to_jsonb(new) - 'created_by' = to_jsonb(old) - 'created_by' then
    return new;
  end if;
  raise exception 'A baseline is never changed: it is deleted whole.' using errcode = 'P0001';
end;
$$ language plpgsql;

drop trigger if exists project_baseline_kept on project_baseline;
create trigger project_baseline_kept before update on project_baseline
  for each row execute function project_baseline_kept();
drop trigger if exists project_baseline_kept on project_baseline_item;
create trigger project_baseline_kept before update on project_baseline_item
  for each row execute function project_baseline_kept();
drop trigger if exists project_baseline_kept on project_baseline_dependency;
create trigger project_baseline_kept before update on project_baseline_dependency
  for each row execute function project_baseline_kept();
