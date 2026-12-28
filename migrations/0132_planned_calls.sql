-- Video calls for a day and an hour: who they are for, what they are about and, when it is of the
-- projects, which work. Its room is made when somebody enters (call_room).
create table if not exists call_plan (
  id text primary key,
  name text not null,
  description text not null default '',
  start_at bigint not null,
  end_at bigint not null check (end_at > start_at),
  host_id text not null references "user"(id) on delete cascade,
  -- Whoever is in this project sees it there; only those it is for may enter.
  project_id text references project(id) on delete set null,
  -- How long before they are told; null: they are not.
  alert_minutes integer check (alert_minutes between 0 and 10080),
  told_at bigint,
  call_id text references call_room(id) on delete set null,
  cancelled_at bigint,
  version integer not null default 1,
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists call_plan_host on call_plan (host_id, start_at);
create index if not exists call_plan_project on call_plan (project_id, start_at)
  where project_id is not null;
create index if not exists call_plan_untold on call_plan (start_at)
  where told_at is null and cancelled_at is null;
create index if not exists call_plan_call on call_plan (call_id) where call_id is not null;

create table if not exists call_plan_person (
  plan_id text not null references call_plan(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  answer text not null default 'none' check (answer in ('none', 'yes', 'no')),
  primary key (plan_id, user_id)
);
create index if not exists call_plan_person_user on call_plan_person (user_id);

create table if not exists call_plan_package (
  plan_id text not null references call_plan(id) on delete cascade,
  package_id text not null references work_package(id) on delete cascade,
  primary key (plan_id, package_id)
);
create index if not exists call_plan_package_package on call_plan_package (package_id);
