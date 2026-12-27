-- Projects & Tracker, phase 8 (docs/PROJECTS-SCHEDULING.md, section 10): sprints and story points.
-- A sprint has two dates and gives none to its packages.
create table if not exists project_sprint (
  id text primary key, project_id text not null references project(id) on delete cascade,
  name text not null, goal text not null default '', start_date date, end_date date,
  state text not null default 'planned' check (state in ('planned', 'active', 'done')),
  -- What the team thinks that fits in it, in points. Of the team, never of a person.
  capacity_points integer check (capacity_points between 0 and 100000),
  retro text not null default '',
  started_at bigint, ended_at bigint, created_at bigint not null,
  version integer not null default 1,
  check (end_date >= start_date),
  check (state = 'planned' or (start_date is not null and end_date is not null))
);
create index if not exists project_sprint_project on project_sprint (project_id);
create unique index if not exists project_sprint_active on project_sprint (project_id) where state = 'active';

-- How it was at the end of each day: what was left then cannot be worked out later. A day the server
-- was off has no row, and is drawn as a gap.
create table if not exists project_sprint_day (
  sprint_id text not null references project_sprint(id) on delete cascade, day date not null,
  packages integer not null, packages_done integer not null,
  points integer not null, points_done integer not null,
  minutes integer not null, minutes_left integer not null,
  taken_at bigint not null, primary key (sprint_id, day)
);

alter table work_package add column if not exists sprint_id text references project_sprint(id) on delete set null;
alter table work_package add column if not exists story_points integer check (story_points between 0 and 1000);
create index if not exists work_package_sprint on work_package (sprint_id) where sprint_id is not null;

-- For the projects made from now on; those there are add them in their settings.
insert into work_type (id, name, icon, color, planning, issue, flow_id, position) values
  ('epic', 'Épica', 'epic', 'violet', 'summary', false, 'simple', 9),
  ('story', 'Historia de usuario', 'story', 'green', 'work', false, 'simple', 10)
on conflict do nothing;
