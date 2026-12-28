-- Projects between instances (projects, phase 11). Somebody of another instance may take part in a
-- project only to read, whatever the role, the team or the organization that brings them says. They
-- do not enter here: from their own instance they see the packages that are cited there.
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
  select g.project_id, least(max(g.level), case when exists (select 1 from app_user_role u
    where u.user_id = person and u.role_id like 'guest:%') then 1 else 3 end)::integer
  from given g group by g.project_id
$$ language sql stable;

-- Whether somebody who can enter runs a project, without counting the member `without`. A team put
-- away, or whose people left its organization, runs nothing; nor does
-- somebody of another instance.
create or replace function project_managed(project text, without text default '')
returns boolean as $$
  select exists (
    select 1 from project_member m join project_role r on r.id = m.role_id and r.level = 3
    where m.project_id = project and m.id <> without and (
      (m.user_id is not null and not exists (select 1 from app_user_role u
        where u.user_id = m.user_id and u.role_id like 'guest:%'))
      or exists (
        with recursive tree(id) as (
          select coalesce(m.org_id, t.org_id) from (select 1) one
            left join work_team t on t.id = m.team_id and t.archived_at is null
          union
          select o.id from app_org o join tree on o.parent_id = tree.id
        )
        select 1 from tree join app_org_member g on g.org_id = tree.id
        where (m.team_id is null or exists (select 1 from work_team_member x
            where x.team_id = m.team_id and x.user_id = g.user_id))
          and not exists (select 1 from app_user_role u
            where u.user_id = g.user_id and u.role_id like 'guest:%')
      )
    )
  )
$$ language sql stable;

-- That instance answers for the packages cited from another. It came in its signed card.
alter table federation_peer add column if not exists projects boolean not null default false;

-- What a package cites of another instance: three ids and nothing else. Its title and its state are
-- read there each time by whoever looks, with what they may see there.
create table if not exists work_elsewhere (
  package_id text not null references work_package(id) on delete cascade,
  instance_id uuid not null,
  remote_project_id text not null check (length(remote_project_id) between 1 and 80),
  remote_package_id text not null check (length(remote_package_id) between 1 and 80),
  created_by text references "user"(id) on delete set null,
  created_by_name text not null,
  created_at bigint not null,
  primary key (package_id, instance_id, remote_package_id)
);
