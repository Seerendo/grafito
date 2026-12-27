-- Projects & Tracker, phase 1 (docs/PROJECTS-DESIGN.md): the projects, who is in them and what
-- they may do there. The extension comes off: without this row it would count as on.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('proyectos', 'Proyectos', 'Proyectos, tareas e incidencias', false, true) on conflict (id) do nothing;
insert into app_permission (key, label, description, area, sort) values
  ('projects.use', 'Usar', 'Entrar en los proyectos en los que participa', 'Proyectos', 80),
  ('projects.create', 'Crear', 'Crear proyectos y dirigirlos', 'Proyectos', 81),
  ('projects.admin', 'Configurar', 'Equipos, tipos, estados, flujos, campos y roles de proyecto', 'Proyectos', 82)
on conflict (key) do nothing;

-- projects.use is within reach of a Hub (domain/federation/capabilities.ts): ordinary people have it.
insert into app_role_permission (role_id, permission_key) values
  ('admin', 'projects.use'), ('admin', 'projects.create'), ('admin', 'projects.admin'),
  ('miembro', 'projects.use') on conflict do nothing;

-- Every list an administrator edits: states, priorities... One table, told apart by kind.
create table if not exists work_choice (
  id text primary key,
  kind text not null check (kind in ('project_state', 'status', 'priority', 'severity', 'resolution')),
  name text not null, color text not null default '', position integer not null default 0,
  -- Of a state: what it means to the code, whatever it is called.
  category text check (category in ('open', 'active', 'done', 'cancelled')),
  archived boolean not null default false,
  check ((kind in ('status', 'project_state')) = (category is not null))
);
insert into work_choice (id, kind, name, color, position, category) values
  ('project-planned', 'project_state', 'Planificado', 'slate', 0, 'open'),
  ('project-active', 'project_state', 'En curso', 'blue', 1, 'active'),
  ('project-paused', 'project_state', 'En pausa', 'amber', 2, 'open'),
  ('project-done', 'project_state', 'Terminado', 'green', 3, 'done'),
  ('project-cancelled', 'project_state', 'Cancelado', 'red', 4, 'cancelled'),
  ('priority-low', 'priority', 'Baja', 'slate', 0, null),
  ('priority-normal', 'priority', 'Normal', 'blue', 1, null),
  ('priority-high', 'priority', 'Alta', 'amber', 2, null),
  ('priority-urgent', 'priority', 'Urgente', 'red', 3, null)
on conflict (id) do nothing;

create table if not exists project_role (
  id text primary key, name text not null unique,
  level smallint not null check (level between 1 and 3), -- 1 read, 2 work, 3 manage
  position integer not null default 0, archived boolean not null default false
);
insert into project_role (id, name, level, position) values
  ('direccion', 'Dirección', 3, 0), ('integrante', 'Integrante', 2, 1),
  ('calidad', 'Calidad', 2, 2), ('lectura', 'Lectura', 1, 3) on conflict (id) do nothing;

create table if not exists project (
  id text primary key, org_id text not null references app_org(id) on delete restrict,
  parent_id text references project(id) on delete restrict,
  kind text not null default 'project' check (kind in ('portfolio', 'program', 'project')), name text not null,
  description text not null default '', goals text not null default '', scope text not null default '',
  state_id text not null references work_choice(id), priority_id text references work_choice(id),
  lead_id text references "user"(id) on delete set null,
  visibility text not null default 'members' check (visibility in ('members', 'org')),
  level text not null default 'internal' check (level in ('public', 'internal', 'confidential', 'restricted')),
  start_date date, end_date date, labels text[] not null default '{}', template boolean not null default false,
  last_number bigint not null default 0,
  created_by text references "user"(id) on delete set null, created_by_name text not null default '',
  created_at bigint not null, updated_at bigint not null, archived_at bigint,
  version integer not null default 1, check (parent_id is distinct from id), check (end_date >= start_date)
);
create index if not exists project_org on project (org_id);

-- The organizations that may have projects; none written: all of them.
create table if not exists project_org_enabled (
  org_id text primary key references app_org(id) on delete cascade
);
create index if not exists project_parent on project (parent_id) where parent_id is not null;

-- MPI, FHIR... A code is never given to another project, not even when its own is deleted.
create table if not exists project_code (
  code text primary key check (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  project_id text references project(id) on delete set null, current boolean not null default true,
  created_at bigint not null
);
create unique index if not exists project_code_current on project_code (project_id)
  where current and project_id is not null;

create table if not exists work_team (
  id text primary key, org_id text not null references app_org(id) on delete cascade, name text not null,
  lead_id text references "user"(id) on delete set null, created_at bigint not null, archived_at bigint
);
create unique index if not exists work_team_name on work_team (org_id, lower(name));

create table if not exists work_team_member (
  team_id text not null references work_team(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade, added_at bigint not null,
  primary key (team_id, user_id)
);
create index if not exists work_team_member_user on work_team_member (user_id);

create table if not exists project_member (
  id text primary key, project_id text not null references project(id) on delete cascade,
  role_id text not null references project_role(id), user_id text references "user"(id) on delete cascade,
  team_id text references work_team(id) on delete cascade, org_id text references app_org(id) on delete cascade,
  added_at bigint not null, check (num_nonnulls(user_id, team_id, org_id) = 1)
);
create unique index if not exists project_member_one
  on project_member (project_id, role_id, coalesce(user_id, team_id, org_id));
create index if not exists project_member_user on project_member (user_id) where user_id is not null;
create index if not exists project_member_team on project_member (team_id) where team_id is not null;
create index if not exists project_member_org on project_member (org_id) where org_id is not null;

-- What happened in a project. It is only added to; see work_change_kept.
create table if not exists work_change (
  id bigint generated always as identity primary key,
  project_id text not null references project(id) on delete cascade, at bigint not null,
  actor_id text references "user"(id) on delete set null, actor_name text not null default '',
  via text not null default 'web' check (via in ('web', 'api', 'mcp', 'rule', 'git', 'import')),
  kind text not null,
  -- [{field, from, to}]
  changes jsonb not null default '[]'::jsonb
);
create index if not exists work_change_project on work_change (project_id, id desc);

create or replace function work_change_kept() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    -- Only with its project or its package, never by itself.
    if pg_trigger_depth() < 2 then raise exception 'work_change is only added to'; end if;
    return old;
  end if;
  -- The account went away, or somebody took out what should never have been written.
  if (to_jsonb(new) - 'actor_id' - 'project_id') = (to_jsonb(old) - 'actor_id' - 'project_id')
    or (new.kind = 'redacted' and new.changes = '[]'::jsonb and new.id = old.id and new.at = old.at)
  then return new; end if;
  raise exception 'work_change is only added to';
end;
$$ language plpgsql;
drop trigger if exists work_change_kept on work_change;
create trigger work_change_kept before update or delete on work_change
  for each row execute function work_change_kept();
-- The projects a person reaches and how far: 1 read, 2 work, 3 manage. The only rule there is.

-- Without `passing`, only what they were given: not what an administrator of the system passes to.
create or replace function project_access(person text, passing boolean default true)
returns table (project_id text, level integer) as $$
  with recursive mine(id) as (
    select m.org_id from app_org_member m where m.user_id = person
    union
    select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
  ),
  given(project_id, level) as (
    select m.project_id, r.level from project_member m join project_role r on r.id = m.role_id
      where m.user_id = person
    union all
    -- Whoever left the organization of a team is no longer of the team.
    select m.project_id, r.level from work_team_member t
      join work_team w on w.id = t.team_id and w.archived_at is null
      join mine on mine.id = w.org_id
      join project_member m on m.team_id = t.team_id join project_role r on r.id = m.role_id
      where t.user_id = person
    union all
    select m.project_id, r.level from mine join project_member m on m.org_id = mine.id
      join project_role r on r.id = m.role_id
    union all
    select p.id, 1 from mine join project p on p.org_id = mine.id where p.visibility = 'org'
    union all
    select p.id, 3 from project p where passing and (
      exists (select 1 from app_admin a where a.user_id = person)
      or exists (select 1 from app_user_role u where u.user_id = person and u.role_id = 'admin'))
  )
  select g.project_id, max(g.level)::integer from given g group by g.project_id
$$ language sql stable;

-- Whether somebody who can enter runs a project, without counting the member `without`. A team put
-- away, or whose people left its organization, runs nothing.
create or replace function project_managed(project text, without text default '')
returns boolean as $$
  select exists (
    select 1 from project_member m join project_role r on r.id = m.role_id and r.level = 3
    where m.project_id = project and m.id <> without and (
      m.user_id is not null
      or exists (
        with recursive tree(id) as (
          select coalesce(m.org_id, t.org_id) from (select 1) one
            left join work_team t on t.id = m.team_id and t.archived_at is null
          union
          select o.id from app_org o join tree on o.parent_id = tree.id
        )
        select 1 from tree join app_org_member g on g.org_id = tree.id
        where m.team_id is null or exists (select 1 from work_team_member x
          where x.team_id = m.team_id and x.user_id = g.user_id)
      )
    )
  )
$$ language sql stable;
