-- A folder moved into one whose access reaches its subfolders gets that access too, with every
-- folder inside it, as one created there does (migration 0065). What they already had stays.
create or replace function workspace_inherit_moved() returns trigger as $$
begin
  if not exists (
    select 1 from workspace_access x
    where x.owner_id = new.user_id and x.portfolio_id = new.parent_id and x.inherit
  ) and not exists (
    select 1 from workspace_default_access d
    where d.owner_id = new.user_id and d.portfolio_id = new.parent_id and d.inherit
  ) then
    return new;
  end if;
  insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
  with recursive tree (id) as (
    select new.id
    union
    select p.id from vault_portfolio p join tree t on p.parent_id = t.id
    where p.user_id = new.user_id
  )
  select x.owner_id, t.id, x.user_id, x.access, true
  from workspace_access x cross join tree t
  where x.owner_id = new.user_id and x.portfolio_id = new.parent_id and x.inherit
  on conflict (owner_id, portfolio_id, user_id) do nothing;
  insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
  with recursive tree (id) as (
    select new.id
    union
    select p.id from vault_portfolio p join tree t on p.parent_id = t.id
    where p.user_id = new.user_id
  )
  select d.owner_id, t.id, d.access, true
  from workspace_default_access d cross join tree t
  where d.owner_id = new.user_id and d.portfolio_id = new.parent_id and d.inherit
  on conflict (owner_id, portfolio_id) do nothing;
  return new;
end;
$$ language plpgsql;

drop trigger if exists workspace_inherit_moved on vault_portfolio;
create trigger workspace_inherit_moved
  after update of parent_id on vault_portfolio
  for each row when (new.parent_id is not null and new.parent_id is distinct from old.parent_id)
  execute function workspace_inherit_moved();
