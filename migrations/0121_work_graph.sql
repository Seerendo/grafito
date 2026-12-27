-- The copy of the projects in Grafeno (projects, phase 10). PostgreSQL stays the truth: here is only
-- what still has to be written again there. Rows are added in the transaction that changes the
-- work, and taken out once written; doing one twice leaves the same.
create table if not exists work_graph_queue (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('package', 'project', 'team')),
  what text not null
);

-- How far the whole copy got; without a row, it is made from the start.
create table if not exists work_graph_state (
  one boolean primary key default true check (one),
  -- The last package copied; null when all of them are.
  after text,
  copied_at bigint not null default 0,
  last_error text not null default ''
);

-- tg_argv: what has to be written again, and the column that says which one.
create or replace function work_graph_note() returns trigger as $$
declare
  was text;
  now_is text;
begin
  if tg_op <> 'INSERT' then was := to_jsonb(old) ->> tg_argv[1]; end if;
  if tg_op <> 'DELETE' then now_is := to_jsonb(new) ->> tg_argv[1]; end if;
  insert into work_graph_queue (kind, what)
    select tg_argv[0], x from (values (now_is), (was)) v(x) where x is not null group by x;
  return null;
end $$ language plpgsql;

drop trigger if exists work_graph_note on work_package;
create trigger work_graph_note after insert or delete or update of project_id, parent_id, assignee_id,
  responsible_id, team_id, target_version_id, closed_at, deleted_at on work_package
  for each row execute function work_graph_note('package', 'id');
drop trigger if exists work_graph_note on work_person;
create trigger work_graph_note after insert or delete or update on work_person
  for each row execute function work_graph_note('package', 'package_id');
drop trigger if exists work_graph_note on work_relation;
create trigger work_graph_note after insert or delete or update on work_relation
  for each row execute function work_graph_note('package', 'from_id');
drop trigger if exists work_graph_note on work_dependency;
create trigger work_graph_note after insert or delete or update of from_id, to_id on work_dependency
  for each row execute function work_graph_note('package', 'to_id');
-- One of the project itself has no package.
drop trigger if exists work_graph_note on work_document;
create trigger work_graph_note after insert or delete on work_document
  for each row execute function work_graph_note('package', 'package_id');
drop trigger if exists work_graph_note_project on work_document;
create trigger work_graph_note_project after insert or delete on work_document
  for each row execute function work_graph_note('project', 'project_id');
drop trigger if exists work_graph_note on project;
create trigger work_graph_note after insert or delete or update of parent_id, org_id, lead_id, template
  on project for each row execute function work_graph_note('project', 'id');
drop trigger if exists work_graph_note on project_member;
create trigger work_graph_note after insert or delete or update on project_member
  for each row execute function work_graph_note('project', 'project_id');
drop trigger if exists work_graph_note on project_version;
create trigger work_graph_note after insert or delete on project_version
  for each row execute function work_graph_note('project', 'project_id');
drop trigger if exists work_graph_note on work_repo;
create trigger work_graph_note after insert or delete on work_repo
  for each row execute function work_graph_note('project', 'project_id');
drop trigger if exists work_graph_note on work_team;
create trigger work_graph_note after insert or delete or update of org_id, lead_id, archived_at on work_team
  for each row execute function work_graph_note('team', 'id');
drop trigger if exists work_graph_note on work_team_member;
create trigger work_graph_note after insert or delete on work_team_member
  for each row execute function work_graph_note('team', 'team_id');
