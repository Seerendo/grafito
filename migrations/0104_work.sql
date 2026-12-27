-- Projects & Tracker, phase 2 (docs/PROJECTS-DESIGN.md): the work packages. A task, a bug, a phase
-- and a milestone are rows of work_package, told apart by their type.
insert into work_choice (id, kind, name, color, position, category) values
  ('status-new', 'status', 'Nuevo', 'slate', 0, 'open'),
  ('status-doing', 'status', 'En curso', 'blue', 1, 'active'),
  ('status-review', 'status', 'En revisión', 'violet', 2, 'active'),
  ('status-done', 'status', 'Terminado', 'green', 3, 'done'),
  ('status-cancelled', 'status', 'Cancelado', 'red', 4, 'cancelled'),
  ('severity-low', 'severity', 'Leve', 'slate', 0, null),
  ('severity-medium', 'severity', 'Media', 'blue', 1, null),
  ('severity-high', 'severity', 'Grave', 'amber', 2, null),
  ('severity-critical', 'severity', 'Crítica', 'red', 3, null),
  ('resolution-done', 'resolution', 'Resuelto', 'green', 0, null),
  ('resolution-wont', 'resolution', 'No se hará', 'slate', 1, null),
  ('resolution-duplicate', 'resolution', 'Duplicado', 'slate', 2, null),
  ('resolution-unseen', 'resolution', 'No se reproduce', 'slate', 3, null)
on conflict (id) do nothing;

create table if not exists work_flow (
  id text primary key, name text not null, archived boolean not null default false
);
-- A published version is never changed: another one is made.
create table if not exists work_flow_version (
  flow_id text not null references work_flow(id) on delete restrict, number integer not null,
  state text not null check (state in ('draft', 'published')), definition jsonb not null,
  author_name text not null default '', created_at bigint not null, published_at bigint,
  primary key (flow_id, number)
);
create unique index if not exists work_flow_draft on work_flow_version (flow_id) where state = 'draft';
create table if not exists work_type (
  id text primary key, name text not null, description text not null default '', icon text not null default '',
  color text not null default '',
  -- How it is planned; and whether the tracker lists it.
  planning text not null default 'work' check (planning in ('work', 'summary', 'milestone')),
  issue boolean not null default false, template text not null default '',
  flow_id text not null references work_flow(id), position integer not null default 0,
  archived boolean not null default false
);
-- The types a project uses, each on one version of its flow: every package of that type is on it.
create table if not exists project_type (
  project_id text not null references project(id) on delete cascade,
  type_id text not null references work_type(id), flow_id text not null, flow_number integer not null,
  primary key (project_id, type_id),
  foreign key (flow_id, flow_number) references work_flow_version(flow_id, number)
);
create table if not exists work_package (
  id text primary key, project_id text not null references project(id) on delete cascade,
  number bigint not null, type_id text not null, parent_id text, title text not null,
  description text not null default '', acceptance text not null default '',
  status_id text not null references work_choice(id), priority_id text references work_choice(id),
  severity_id text references work_choice(id), resolution_id text references work_choice(id),
  author_id text references "user"(id) on delete set null, author_name text not null default '',
  assignee_id text references "user"(id) on delete set null,
  responsible_id text references "user"(id) on delete set null,
  team_id text references work_team(id) on delete set null,
  -- Null: its project's. The stricter of the two counts.
  level text check (level in ('public', 'internal', 'confidential', 'restricted')), start_date date,
  end_date date, deadline date, labels text[] not null default '{}',
  -- Custom fields, by the id of the field.
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  position double precision not null default 0, created_at bigint not null, updated_at bigint not null,
  -- Set while its state is of the kind done or cancelled.
  closed_at bigint, deleted_at bigint, version integer not null default 1, unique (project_id, number),
  unique (project_id, id), foreign key (project_id, type_id) references project_type(project_id, type_id),
  foreign key (project_id, parent_id) references work_package(project_id, id) on delete set null (parent_id),
  check (parent_id is distinct from id), check (end_date >= start_date)
);
create index if not exists work_package_board on work_package (project_id, status_id, position)
  where deleted_at is null;
create index if not exists work_package_recent on work_package (project_id, updated_at desc, id)
  where deleted_at is null;
create index if not exists work_package_parent on work_package (project_id, parent_id)
  where parent_id is not null;
create index if not exists work_package_trash on work_package (deleted_at) where deleted_at is not null;
create index if not exists work_package_assignee on work_package (assignee_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_responsible on work_package (responsible_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_team on work_package (team_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_author on work_package (author_id, updated_at desc)
  where deleted_at is null;
create index if not exists work_package_labels on work_package using gin (labels);
create index if not exists work_package_title on work_package using gin (lower(title) gin_trgm_ops);
-- The numbers a package had in other projects: they still lead to it.
create table if not exists work_alias (
  project_id text not null references project(id) on delete cascade, number bigint not null,
  package_id text not null references work_package(id) on delete cascade, primary key (project_id, number)
);
create index if not exists work_alias_package on work_alias (package_id);
create table if not exists work_person (
  package_id text not null references work_package(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role text not null check (role in ('collaborator', 'reviewer', 'approver', 'watcher')),
  added_at bigint not null, primary key (package_id, user_id, role)
);
create index if not exists work_person_user on work_person (user_id, role);
create table if not exists work_relation (
  id text primary key, from_id text not null references work_package(id) on delete cascade,
  to_id text not null references work_package(id) on delete cascade,
  kind text not null check (kind in ('blocks', 'relates', 'duplicates', 'implements', 'fixes',
  'verifies', 'replaces', 'causes', 'affects', 'requires', 'delivers')), note text not null default '',
  author_id text references "user"(id) on delete set null, created_at bigint not null,
  unique (from_id, to_id, kind), check (from_id <> to_id)
);
create index if not exists work_relation_to on work_relation (to_id, kind);
create table if not exists work_comment (
  id text primary key, package_id text not null references work_package(id) on delete cascade,
  reply_to text references work_comment(id) on delete set null,
  author_id text references "user"(id) on delete set null, author_name text not null default '',
  body text not null, created_at bigint not null, edited_at bigint, deleted_at bigint
);
create index if not exists work_comment_package on work_comment (package_id, created_at);
-- Documents and folders of Grafito, by their id: no title is kept, each reader is told it if they
-- may open it (as in chat messages, migration 0077).
create table if not exists work_document (
  id text primary key, project_id text not null references project(id) on delete cascade,
  package_id text references work_package(id) on delete cascade,
  owner_id text not null references "user"(id) on delete cascade,
  kind text not null check (kind in ('document', 'portfolio')), doc_id text not null,
  purpose text not null default 'reference' check (purpose in ('reference', 'evidence', 'deliverable')),
  added_by text references "user"(id) on delete set null, added_at bigint not null
);
create unique index if not exists work_document_one
  on work_document (project_id, coalesce(package_id, ''), owner_id, doc_id, purpose);
create index if not exists work_document_package on work_document (package_id) where package_id is not null;
create index if not exists work_document_doc on work_document (owner_id, doc_id);
-- What happened in a package says which one; the rest is of the project.
alter table work_change add column if not exists package_id text references work_package(id) on delete cascade;
-- The version the change left the package in; null: it did not change its version.
alter table work_change add column if not exists version integer;
create unique index if not exists work_change_version on work_change (package_id, version)
  where version is not null;
create index if not exists work_change_package on work_change (package_id, id desc) where package_id is not null;
-- The history of a project itself, among all that of its packages.
create index if not exists work_change_own on work_change (project_id, id desc) where package_id is null;

-- The flow that all start with: nobody is asked for anything. Others come with phase 3.
insert into work_flow (id, name) values ('simple', 'Simple') on conflict (id) do nothing;
insert into work_flow_version (flow_id, number, state, definition, created_at, published_at) values
  ('simple', 1, 'published', '{
    "start": "status-new",
    "statuses": ["status-new", "status-doing", "status-review", "status-done", "status-cancelled"],
    "transitions": [
      {"id": "start", "name": "Empezar", "from": ["status-new", "status-review"], "to": "status-doing"},
      {"id": "review", "name": "Pasar a revisión", "from": ["status-doing"], "to": "status-review"},
      {"id": "finish", "name": "Terminar", "from": ["status-new", "status-doing", "status-review"], "to": "status-done"},
      {"id": "wait", "name": "Volver a nuevo", "from": ["status-doing", "status-review"], "to": "status-new"},
      {"id": "cancel", "name": "Cancelar", "from": ["status-new", "status-doing", "status-review"], "to": "status-cancelled"},
      {"id": "reopen", "name": "Reabrir", "from": ["status-done", "status-cancelled"], "to": "status-doing"}
    ]
  }', 0, 0) on conflict do nothing;
insert into work_type (id, name, icon, color, planning, issue, flow_id, position) values
  ('task', 'Tarea', 'task', 'blue', 'work', false, 'simple', 0),
  ('phase', 'Fase', 'phase', 'violet', 'summary', false, 'simple', 1),
  ('milestone', 'Hito', 'milestone', 'amber', 'milestone', false, 'simple', 2),
  ('deliverable', 'Entregable', 'deliverable', 'green', 'work', false, 'simple', 3),
  ('requirement', 'Requerimiento', 'requirement', 'slate', 'work', false, 'simple', 4),
  ('bug', 'Error', 'bug', 'red', 'work', true, 'simple', 5),
  ('incident', 'Incidente', 'incident', 'red', 'work', true, 'simple', 6),
  ('request', 'Solicitud', 'request', 'blue', 'work', true, 'simple', 7),
  ('risk', 'Riesgo', 'risk', 'amber', 'work', true, 'simple', 8)
on conflict (id) do nothing;

-- The types of a project are those there are when it is made.
insert into project_type (project_id, type_id, flow_id, flow_number)
  select p.id, t.id, t.flow_id, 1 from project p cross join work_type t on conflict do nothing;
