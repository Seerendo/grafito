-- Projects & Tracker, phase 11 (docs/PROJECTS-ENGINE.md): the projects a node shows to its Hub.
-- The Hub reads their figures when it asks, only with federation.projects.read delegated, and
-- keeps nothing. Who runs the project chooses to show it; whoever administers the node may stop it.
create table if not exists project_shown (
  project_id text primary key references project(id) on delete cascade,
  -- Milestone titles go out only with this: they are free text somebody wrote.
  titles boolean not null default false,
  -- What the Hub groups by: written here, so the Hub owns no list of programs.
  program text not null default '' check (length(program) <= 80),
  shown_by text references "user"(id) on delete set null,
  shown_by_name text not null,
  shown_at bigint not null
);
