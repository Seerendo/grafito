-- Projects (phase 20): what a role may do with each type of package. Without a row, what the level
-- of the role says. A role that runs the project does everything, whatever is written here.
create table if not exists project_role_type (
  role_id text not null references project_role(id) on delete cascade,
  type_id text not null references work_type(id) on delete cascade,
  -- 0: only those they take part in, as with a reserved one; 1: all.
  sees smallint not null default 1 check (sees between 0 and 1),
  -- 0: none; 1: those they take part in; 2: all.
  edits smallint not null default 2 check (edits between 0 and 2),
  creates boolean not null default true,
  comments boolean not null default true,
  deletes boolean not null default true,
  primary key (role_id, type_id)
);

-- What a person may do with the types somebody wrote about, by project: the most any of their roles
-- gives, as with the level (see project_access, whose ways in these are). No row: nothing is written.
create or replace function work_type_rights(person text)
returns table (project_id text, type_id text, sees integer, edits integer, creates boolean,
  comments boolean, deletes boolean) as $$
  with recursive told as (select distinct r.type_id from project_role_type r),
  mine(id) as (
    select m.org_id from app_org_member m where m.user_id = person and exists (select 1 from told)
    union
    select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
  ),
  given(project_id, role_id, level) as (
    select m.project_id, r.id, r.level from project_member m join project_role r on r.id = m.role_id
      where m.user_id = person
    union all
    select m.project_id, r.id, r.level from work_team_member t
      join work_team w on w.id = t.team_id and w.archived_at is null
      join mine on mine.id = w.org_id
      join project_member m on m.team_id = t.team_id join project_role r on r.id = m.role_id
      where t.user_id = person
    union all
    select m.project_id, r.id, r.level from mine join project_member m on m.org_id = mine.id
      join project_role r on r.id = m.role_id
    union all
    select p.id, null, 1 from mine join project p on p.org_id = mine.id where p.visibility = 'org'
    union all
    select p.id, null, 3 from project p where exists (select 1 from told) and (
      exists (select 1 from app_admin a where a.user_id = person)
      or exists (select 1 from app_user_role u where u.user_id = person and u.role_id = 'admin'))
  )
  select g.project_id, k.type_id,
    max(case when g.level = 3 then 1 else coalesce(x.sees, 1) end)::integer,
    max(case g.level when 3 then 2 when 1 then 0 else coalesce(x.edits, 2) end)::integer,
    bool_or(g.level = 3 or (g.level = 2 and coalesce(x.creates, true))),
    bool_or(g.level = 3 or (g.level = 2 and coalesce(x.comments, true))),
    bool_or(g.level = 3 or (g.level = 2 and coalesce(x.deletes, true)))
  from told k cross join given g
    left join project_role_type x on x.role_id = g.role_id and x.type_id = k.type_id
  group by g.project_id, k.type_id
$$ language sql stable;

-- The types whose packages a person sees only when they take part in them.
create or replace function work_types_shut(person text)
returns table (project_id text, type_id text) as $$
  select r.project_id, r.type_id from work_type_rights(person) r where r.sees = 0
$$ language sql stable;

-- Whether somebody who already gets into its project sees a package.
create or replace function work_seen(package text, person text) returns boolean
language sql stable as $$
  select exists (select 1 from work_package w where w.id = package and not w.reserved
      and not exists (select 1 from work_types_shut(person) s
        where s.project_id = w.project_id and s.type_id = w.type_id))
    or work_reserved_for(package, person)
$$;
