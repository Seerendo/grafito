-- What a document gives "everyone" is for the organization's members: whoever is not one has
-- only what they were given by name, as in folders (src/server/workspace-access.ts).
create or replace function workspace_document_level(
  owner text, doc text, folder text, person text, member boolean
) returns text as $$
  select coalesce(
    (select x.access from workspace_doc_access x
      where x.owner_id = owner and x.doc_id = doc and x.user_id = person),
    (select case when member then d.access else 'none' end from workspace_doc_default d
      where d.owner_id = owner and d.doc_id = doc),
    (select x.access from workspace_access x
      where x.owner_id = owner and x.portfolio_id = folder and x.user_id = person),
    (select d.access from workspace_default_access d
      where member and d.owner_id = owner and d.portfolio_id = folder),
    'none')
$$ language sql stable;

-- A document that takes the place of another (like_doc) opens to nobody the other did not, nor
-- to anyone it did not open to itself: each person keeps the lower of the two.
create or replace function workspace_document_narrow(owner text, doc text, like_doc text)
returns void as $$
declare
  folder text;
  like_folder text;
  all_had text;
  all_like text;
  all_now text;
  ranks constant text[] := array['none', 'read', 'edit'];
begin
  select v.portfolio_id into folder from vault_doc v where v.user_id = owner and v.id = doc;
  select v.portfolio_id into like_folder from vault_doc v
    where v.user_id = owner and v.id = like_doc;
  all_had := coalesce(
    (select d.access from workspace_doc_default d where d.owner_id = owner and d.doc_id = doc),
    (select d.access from workspace_default_access d
      where d.owner_id = owner and d.portfolio_id = folder), 'none');
  all_like := coalesce(
    (select d.access from workspace_doc_default d where d.owner_id = owner and d.doc_id = like_doc),
    (select d.access from workspace_default_access d
      where d.owner_id = owner and d.portfolio_id = like_folder), 'none');
  all_now := ranks[least(array_position(ranks, all_had), array_position(ranks, all_like))];
  insert into workspace_doc_access (owner_id, doc_id, user_id, access)
  select owner, doc, p.user_id, ranks[least(
    array_position(ranks, workspace_document_level(owner, doc, folder, p.user_id, p.member)),
    array_position(ranks,
      workspace_document_level(owner, like_doc, like_folder, p.user_id, p.member)))]
  from workspace_person p where p.owner_id = owner
  on conflict (owner_id, doc_id, user_id) do update set access = excluded.access;
  insert into workspace_doc_default (owner_id, doc_id, access) values (owner, doc, all_now)
  on conflict (owner_id, doc_id) do update set access = excluded.access;
  delete from workspace_doc_access x using workspace_person p
  where x.owner_id = owner and x.doc_id = doc and p.owner_id = owner and p.user_id = x.user_id
    and x.access = case when p.member then all_now else 'none' end;
end;
$$ language plpgsql;
