-- Salud left Grafito for a program of its own. What it left in the tables of everybody goes. Its own
-- go too, unless there are patients in them: those are not deleted without anybody asking for it.
delete from app_role_permission where permission_key like 'clinic.%';
delete from app_permission where key like 'clinic.%';
delete from app_plugin where id = 'salud' or id like 'salud-%';
delete from calendar_pref where calendar_id like 'clinic:%';
do $$
declare
  held boolean := false;
  one record;
begin
  if to_regclass('clinic_patient') is not null then
    execute 'select exists (select 1 from clinic_patient)' into held;
  end if;
  if held then
    raise notice 'Salud: there are patients, and its tables stay.';
    return;
  end if;
  for one in select tablename from pg_tables
    where schemaname = current_schema() and tablename like 'clinic\_%' loop
    execute format('drop table if exists %I cascade', one.tablename);
  end loop;
  drop function if exists clinic_stays();
  drop function if exists clinic_graph_note();
end $$;
