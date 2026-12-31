-- Everybody Salud knows is a row of clinic_patient. A patient is one of them with a number: whoever
-- has none is only a person, and becomes a patient by being given one. Those there are stay so.
alter table clinic_patient alter column number drop not null;

-- Who is whose: ids and nothing else. What it says is also in the sealed data of each person, with
-- its history; here it can be walked, and it is what is copied to Grafeno.
create table if not exists clinic_kin (
  person_id text not null references clinic_patient(id) on delete restrict,
  kind text not null check (kind in ('father', 'mother', 'spouse')),
  relative_id text not null references clinic_patient(id) on delete restrict,
  primary key (person_id, kind),
  check (person_id <> relative_id)
);
create index if not exists clinic_kin_of on clinic_kin (relative_id);

-- Those whose family has to be written again in Grafeno. Taken out once written.
create table if not exists clinic_graph_queue (
  id bigint generated always as identity primary key,
  person_id text not null
);
create or replace function clinic_graph_note() returns trigger as $$
begin
  insert into clinic_graph_queue (person_id)
    values (case when tg_op = 'DELETE' then old.person_id else new.person_id end);
  return null;
end
$$ language plpgsql;
drop trigger if exists clinic_graph_note on clinic_kin;
create trigger clinic_graph_note after insert or update or delete on clinic_kin
  for each row execute function clinic_graph_note();

-- Whoever came may be said to have been seen: there is no admission that says it any more.
alter table clinic_appointment drop constraint if exists clinic_appointment_status_check;
alter table clinic_appointment add constraint clinic_appointment_status_check
  check (status in ('booked', 'arrived', 'fulfilled', 'noshow', 'cancelled'));

-- The international lists, the same for the whole installation. They are not ours to give: whoever
-- runs it loads the official file (docs/HIS-DESIGN.md).
create table if not exists clinic_code (
  system text not null check (system in ('icd10', 'loinc')),
  code text not null, name text not null,
  -- Both, without accents or capitals: what is written is looked for in it.
  words text not null, active boolean not null default true,
  -- The load that brought it last.
  load_id text not null,
  primary key (system, code)
);
create table if not exists clinic_code_source (
  system text primary key check (system in ('icd10', 'loinc')),
  file text not null, codes integer not null,
  actor_name text not null, at bigint not null
);

update app_plugin set name = 'Registro de pacientes', description = 'Registro de personas y pacientes'
  where id = 'salud-admision';
update app_permission set label = 'Registrar pacientes',
  description = 'Registrar personas y pacientes, y cambiar sus datos' where key = 'clinic.register';
update app_permission set description = 'Los catálogos, los horarios y los datos obligatorios'
  where key = 'clinic.manage';
