-- Projects & Tracker, phase 3 (docs/PROJECTS-DESIGN.md): custom fields and forms, versions,
-- approvals and files of the work packages. The flows are those of migration 0104.
create table if not exists work_field (
  id text primary key, name text not null,
  type text not null check (type in ('text', 'long', 'integer', 'decimal', 'percent', 'money', 'date',
  'datetime', 'boolean', 'select', 'user', 'team', 'project', 'package', 'document', 'url', 'email', 'minutes')),
  multiple boolean not null default false, options jsonb not null default '{}'::jsonb,
  position integer not null default 0, archived boolean not null default false
);
-- The form of a type; with a project, what that project adds or changes to it.
create table if not exists work_type_field (
  id text primary key, type_id text not null references work_type(id) on delete cascade,
  project_id text references project(id) on delete cascade, field_id text not null references work_field(id),
  section text not null default '', position integer not null default 0,
  required boolean not null default false, hidden boolean not null default false, shown_when jsonb
);
create unique index if not exists work_type_field_one
  on work_type_field (type_id, coalesce(project_id, ''), field_id);
create index if not exists work_type_field_project on work_type_field (project_id) where project_id is not null;
create index if not exists work_package_fields on work_package using gin (fields jsonb_path_ops);

create table if not exists project_version (
  id text primary key, project_id text not null references project(id) on delete cascade, name text not null,
  state text not null default 'open' check (state in ('open', 'released', 'closed')), due_date date,
  released_at bigint, created_at bigint not null, unique (project_id, name)
);
alter table work_package add column if not exists found_version_id text references project_version(id) on delete set null;
alter table work_package add column if not exists target_version_id text references project_version(id) on delete set null;
create index if not exists work_package_found on work_package (found_version_id)
  where found_version_id is not null;
create index if not exists work_package_target on work_package (target_version_id)
  where target_version_id is not null;
-- Only for its own people and who manages the project: a vulnerability not told yet.
alter table work_package add column if not exists reserved boolean not null default false;
create index if not exists work_package_reserved on work_package (project_id) where reserved;

-- Whether somebody who already gets into its project sees a reserved package. Watching does not count.
create or replace function work_reserved_for(package text, person text) returns boolean
language sql stable as $$
  select exists (
    select 1 from work_package w where w.id = package and (
      person in (w.author_id, w.assignee_id, w.responsible_id)
      or exists (select 1 from work_person x
        where x.package_id = w.id and x.user_id = person and x.role <> 'watcher')
      or exists (select 1 from work_team_member t join work_team g on g.id = t.team_id
        where t.team_id = w.team_id and t.user_id = person and g.archived_at is null)
      or exists (select 1 from project_access(person) a where a.project_id = w.project_id and a.level = 3)
    ))
$$;
-- What a document given as evidence was then, to say if it changed since.
alter table work_document add column if not exists stamp text not null default '';
create or replace function work_stamp(owner text, doc text) returns text language sql stable as $$
  select md5(coalesce(d.content, '') || ' ' || coalesce(d.file_key, md5(coalesce(d.file_data, ''))))
  from vault_doc d where d.user_id = owner and d.id = doc and not d.deleted
$$;

create table if not exists work_approval (
  id text primary key, package_id text not null references work_package(id) on delete cascade,
  transition_id text not null, flow_id text not null, flow_number integer not null,
  -- The version of the package asked about: changed since, it has to be asked again.
  package_version integer not null, asked_by text references "user"(id) on delete set null,
  asked_name text not null default '', asked_at bigint not null,
  state text not null default 'waiting' check (state in ('waiting', 'approved', 'rejected', 'void')),
  ended_at bigint, foreign key (flow_id, flow_number) references work_flow_version(flow_id, number)
);
create unique index if not exists work_approval_waiting on work_approval (package_id) where state = 'waiting';
create index if not exists work_approval_package on work_approval (package_id, asked_at desc);
create table if not exists work_approval_vote (
  approval_id text not null references work_approval(id) on delete cascade, user_id text not null,
  user_name text not null default '', approves boolean not null, note text not null default '',
  at bigint not null, primary key (approval_id, user_id)
);

-- A screenshot or a log put in a package, as a file of a chat message (chat_file, 0077).
create table if not exists work_file (
  id text primary key, package_id text references work_package(id) on delete set null,
  uploader_id text references "user"(id) on delete set null, uploader_name text not null default '',
  storage_key text not null unique, name text not null, mime text not null default '',
  size bigint not null default 0, evidence boolean not null default false, created_at bigint not null
);
create index if not exists work_file_package on work_file (package_id);
create index if not exists work_file_uploader on work_file (uploader_id);
create index if not exists work_file_loose on work_file (created_at) where package_id is null;

-- What a bug and a risk are asked for at first; they can be changed or taken out.
insert into work_field (id, name, type, options, position) values
  ('component', 'Componente', 'text', '{}', 0),
  ('environment', 'Dónde ocurre', 'text', '{}', 1),
  ('steps', 'Pasos para reproducirlo', 'long', '{}', 2),
  ('expected', 'Resultado esperado', 'long', '{}', 3),
  ('obtained', 'Resultado obtenido', 'long', '{}', 4),
  ('cause', 'Causa raíz', 'long', '{}', 5),
  ('probability', 'Probabilidad', 'select', '{"choices": [{"id": "1", "name": "Baja"},
    {"id": "2", "name": "Media"}, {"id": "3", "name": "Alta"}]}', 6),
  ('impact', 'Impacto', 'select', '{"choices": [{"id": "1", "name": "Bajo"},
    {"id": "2", "name": "Medio"}, {"id": "3", "name": "Alto"}]}', 7),
  ('mitigation', 'Mitigación', 'long', '{}', 8)
on conflict (id) do nothing;
insert into work_type_field (id, type_id, field_id, position) values
  ('bug-component', 'bug', 'component', 0), ('bug-environment', 'bug', 'environment', 1),
  ('bug-steps', 'bug', 'steps', 2), ('bug-expected', 'bug', 'expected', 3),
  ('bug-obtained', 'bug', 'obtained', 4), ('bug-cause', 'bug', 'cause', 5),
  ('risk-probability', 'risk', 'probability', 0), ('risk-impact', 'risk', 'impact', 1),
  ('risk-mitigation', 'risk', 'mitigation', 2)
on conflict do nothing;
