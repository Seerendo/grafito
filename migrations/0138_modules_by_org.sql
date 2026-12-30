-- A module may be for some organizations and those below them (docs/MODULES-DESIGN.md, phase 5).
-- Nothing changes when updating: every module stays for all.
alter table app_plugin add column if not exists scope text not null default 'all';
alter table app_plugin drop constraint if exists app_plugin_scope_check;
alter table app_plugin add constraint app_plugin_scope_check check (scope in ('all', 'chosen'));
-- Whether whoever is in no organization has it when only some do.
alter table app_plugin add column if not exists without_org boolean not null default true;

-- The organizations of a module whose scope is 'chosen'. None: it is for no organization.
create table if not exists module_org (
  module_id text not null references app_plugin(id) on delete cascade,
  org_id text not null references app_org(id) on delete cascade,
  primary key (module_id, org_id)
);
create index if not exists module_org_org on module_org (org_id);

-- What was chosen for the projects. An empty list meant all; now that is said by the scope, and
-- deleting the only organization chosen no longer opens them to every other one.
-- project_org_enabled is not used any more, and is kept.
insert into module_org (module_id, org_id)
select 'proyectos', org_id from project_org_enabled
where exists (select 1 from app_plugin where id = 'proyectos')
on conflict do nothing;
update app_plugin set scope = 'chosen'
where id = 'proyectos' and exists (select 1 from project_org_enabled);

-- Whether a module is for an organization: chosen for it, or for one above.
create or replace function module_open_org(module text, org text) returns boolean as $$
  select coalesce((
    select p.enabled and (p.scope = 'all' or exists (
      with recursive up(id) as (
        select org
        union
        select o.parent_id from app_org o join up on up.id = o.id where o.parent_id is not null
      )
      select 1 from module_org g join up on up.id = g.org_id where g.module_id = p.id
    )) from app_plugin p where p.id = module
  ), true)
$$ language sql stable;

-- Whether it is for whose vault it is: a workspace goes by its organization, and a person by any
-- of theirs. What a module needs is not looked at here (server/switches.ts).
-- The projects a person already has are theirs, wherever new ones are made, and whoever sets them
-- up for all goes on doing it.
create or replace function module_open(module text, owner text) returns boolean as $$
  select coalesce((
    select p.enabled and (
      p.scope = 'all'
      or exists (
        with recursive up(id) as (
          (select w.org_id from workspace w where w.owner_id = owner
           union
           select m.org_id from app_org_member m where m.user_id = owner)
          union
          select o.parent_id from app_org o join up on up.id = o.id where o.parent_id is not null
        )
        select 1 from module_org g join up on up.id = g.org_id where g.module_id = p.id
      )
      or (p.without_org
        and not exists (select 1 from workspace w where w.owner_id = owner)
        and not exists (select 1 from app_org_member m where m.user_id = owner))
      or (p.id = 'proyectos' and (
        exists (select 1 from project_access(owner, false))
        or exists (select 1 from app_admin a where a.user_id = owner)
        or exists (select 1 from app_user_role r where r.user_id = owner and (r.role_id = 'admin'
          or exists (select 1 from app_role_permission k
            where k.role_id = r.role_id and k.permission_key = 'projects.admin')))))
    ) from app_plugin p where p.id = module
  ), true)
$$ language sql stable;
