-- Workspace folder access that reaches what is created later, and a default for the whole
-- organization (src/server/workspace.ts).
--
-- inherit: the access was given "to the folder and its subfolders"; a subfolder created
-- afterwards (an upload still running, WebDAV, the MCP server) is born with it.
alter table workspace_access add column if not exists inherit boolean not null default false;

-- 'none' lets a person be left out of a folder the whole organization can see.
alter table workspace_access drop constraint if exists workspace_access_access_check;
alter table workspace_access add constraint workspace_access_access_check
  check (access in ('none', 'read', 'edit'));

-- What everyone in the workspace's organization (and its sub-organizations) has in a folder,
-- unless they have a row of their own in workspace_access.
create table if not exists workspace_default_access (
  owner_id text not null,
  portfolio_id text not null,
  access text not null check (access in ('read', 'edit')),
  inherit boolean not null default false,
  primary key (owner_id, portfolio_id)
);

-- The access each person has in each workspace folder: their own row, else the organization's
-- default. Only rows that show something ('read' or 'edit').
create or replace view workspace_effective_access as
with recursive tree (workspace_owner, org_id) as (
  select w.owner_id, w.org_id from workspace w
  union
  select t.workspace_owner, o.id from app_org o join tree t on o.parent_id = t.org_id
),
audience as (
  select distinct t.workspace_owner as owner_id, m.user_id
  from tree t join app_org_member m on m.org_id = t.org_id
)
select x.owner_id, x.portfolio_id, x.user_id, x.access
from workspace_access x
where x.access in ('read', 'edit')
union all
select d.owner_id, d.portfolio_id, a.user_id, d.access
from workspace_default_access d
join audience a on a.owner_id = d.owner_id
where not exists (
  select 1 from workspace_access x
  where x.owner_id = d.owner_id and x.portfolio_id = d.portfolio_id and x.user_id = a.user_id
);

-- A folder created inside one whose access reaches its subfolders gets that access too.
create or replace function workspace_inherit_access() returns trigger as $$
begin
  if new.parent_id is null then
    return new;
  end if;
  insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
  select x.owner_id, new.id, x.user_id, x.access, true
  from workspace_access x
  where x.owner_id = new.user_id and x.portfolio_id = new.parent_id and x.inherit
  on conflict (owner_id, portfolio_id, user_id) do nothing;
  insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
  select d.owner_id, new.id, d.access, true
  from workspace_default_access d
  where d.owner_id = new.user_id and d.portfolio_id = new.parent_id and d.inherit
  on conflict (owner_id, portfolio_id) do nothing;
  return new;
end;
$$ language plpgsql;

drop trigger if exists workspace_inherit_access on vault_portfolio;
create trigger workspace_inherit_access
  after insert on vault_portfolio
  for each row execute function workspace_inherit_access();
