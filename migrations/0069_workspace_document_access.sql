-- Access of their own for the documents of a workspace, apart from their folder's
-- (src/server/workspace-access.ts). Without rows here a document has its folder's access, so
-- nothing changes for what was granted before.

-- What one person has in one document, whatever their folder says.
create table if not exists workspace_doc_access (
  owner_id text not null,
  doc_id text not null,
  user_id text not null,
  access text not null check (access in ('none', 'read', 'edit')),
  primary key (owner_id, doc_id, user_id)
);
create index if not exists workspace_doc_access_user on workspace_doc_access (owner_id, user_id);

-- What everyone else has in that document.
create table if not exists workspace_doc_default (
  owner_id text not null,
  doc_id text not null,
  access text not null check (access in ('none', 'read', 'edit')),
  primary key (owner_id, doc_id)
);

-- The one rule: the person's own in the document, else the document's for everyone, else the
-- person's own in the folder, else the folder's for the organization (only for its members).
create or replace function workspace_document_level(
  owner text, doc text, folder text, person text, member boolean
) returns text as $$
  select coalesce(
    (select x.access from workspace_doc_access x
      where x.owner_id = owner and x.doc_id = doc and x.user_id = person),
    (select d.access from workspace_doc_default d
      where d.owner_id = owner and d.doc_id = doc),
    (select x.access from workspace_access x
      where x.owner_id = owner and x.portfolio_id = folder and x.user_id = person),
    (select d.access from workspace_default_access d
      where member and d.owner_id = owner and d.portfolio_id = folder),
    'none')
$$ language sql stable;

-- Whether a person is of the workspace's organization or of one inside it.
create or replace function workspace_member(owner text, person text) returns boolean as $$
  with recursive up (id) as (
    select m.org_id from app_org_member m where m.user_id = person
    union
    select o.parent_id from app_org o join up u on o.id = u.id where o.parent_id is not null
  )
  select exists (
    select 1 from workspace w join up u on u.id = w.org_id where w.owner_id = owner
  )
$$ language sql stable;

-- Everyone the rule can give something to: the members, and whoever has a row of their own.
create or replace view workspace_person as
with recursive tree (workspace_owner, org_id) as (
  select w.owner_id, w.org_id from workspace w
  union
  select t.workspace_owner, o.id from app_org o join tree t on o.parent_id = t.org_id
),
named as (
  select t.workspace_owner as owner_id, m.user_id, true as member
  from tree t join app_org_member m on m.org_id = t.org_id
  union all
  select owner_id, user_id, false from workspace_access
  union all
  select owner_id, user_id, false from workspace_doc_access
)
select owner_id, user_id, bool_or(member) as member from named group by owner_id, user_id;

-- A document moved to another folder follows the new one, but nobody gets more than they had:
-- where the new folder would give more, the document keeps what there was as its own access.
create or replace function workspace_document_moved() returns trigger as $$
declare
  was_all text;
  now_all text;
  closes boolean;
  ranks constant text[] := array['none', 'read', 'edit'];
begin
  if not exists (select 1 from workspace w where w.owner_id = new.user_id) then
    return new;
  end if;
  -- With a default of its own, the folder decides nothing for anyone.
  if exists (
    select 1 from workspace_doc_default d where d.owner_id = new.user_id and d.doc_id = new.id
  ) then
    return new;
  end if;
  was_all := coalesce((select d.access from workspace_default_access d
    where d.owner_id = new.user_id and d.portfolio_id = old.portfolio_id), 'none');
  now_all := coalesce((select d.access from workspace_default_access d
    where d.owner_id = new.user_id and d.portfolio_id = new.portfolio_id), 'none');
  closes := array_position(ranks, now_all) > array_position(ranks, was_all);
  insert into workspace_doc_access (owner_id, doc_id, user_id, access)
  select new.user_id, new.id, l.user_id, ranks[least(l.was, l.now)]
  from (
    select p.user_id,
      array_position(ranks, coalesce(was.access, case when p.member then was_all end, 'none')) as was,
      array_position(ranks, coalesce(now.access, case when p.member then now_all end, 'none')) as now
    from workspace_person p
    left join workspace_access was on was.owner_id = new.user_id
      and was.portfolio_id = old.portfolio_id and was.user_id = p.user_id
    left join workspace_access now on now.owner_id = new.user_id
      and now.portfolio_id = new.portfolio_id and now.user_id = p.user_id
    where p.owner_id = new.user_id
      and not exists (
        select 1 from workspace_doc_access x
        where x.owner_id = new.user_id and x.doc_id = new.id and x.user_id = p.user_id
      )
  ) l
  where case when closes then least(l.was, l.now) <> array_position(ranks, was_all)
    else l.now > l.was end
  on conflict (owner_id, doc_id, user_id) do nothing;
  if closes then
    insert into workspace_doc_default (owner_id, doc_id, access)
    values (new.user_id, new.id, was_all)
    on conflict (owner_id, doc_id) do nothing;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists workspace_document_moved on vault_doc;
create trigger workspace_document_moved
  after update of portfolio_id on vault_doc
  for each row when (new.portfolio_id is distinct from old.portfolio_id)
  execute function workspace_document_moved();
