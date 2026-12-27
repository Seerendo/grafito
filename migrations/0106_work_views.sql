-- Views of the work somebody kept: the question and how it is shown, never its answer.

create table if not exists work_view (
  id text primary key,
  -- Null: over all the projects of whoever looks.
  project_id text references project(id) on delete cascade,
  -- Null: of the project, for everybody in it.
  owner_id text references "user"(id) on delete cascade,
  name text not null, kind text not null check (kind in ('list', 'table', 'board')),
  query jsonb not null check (jsonb_typeof(query) = 'object'),
  layout jsonb not null default '{}'::jsonb check (jsonb_typeof(layout) = 'object'),
  position integer not null default 0, updated_at bigint not null, version integer not null default 1,
  check (project_id is not null or owner_id is not null)
);
create index if not exists work_view_project on work_view (project_id, position) where owner_id is null;
create index if not exists work_view_owner on work_view (owner_id, project_id, position)
  where owner_id is not null;

-- What the lists of one person ask for, over all their projects.
create index if not exists work_package_fields on work_package using gin (fields jsonb_path_ops);
create index if not exists work_package_closed on work_package (assignee_id, closed_at desc)
  where closed_at is not null and deleted_at is null;
