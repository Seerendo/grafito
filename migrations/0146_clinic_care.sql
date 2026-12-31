-- Atención médica, a part of Salud (docs/HIS-DESIGN.md).
insert into app_plugin (id, name, description, enabled, built_in) values
  ('salud-consulta', 'Atención médica', 'La historia clínica: consultas, diagnósticos y recetas', false, true)
on conflict (id) do nothing;
insert into app_permission (key, label, description, area, sort) values
  ('clinic.practise', 'Atención médica', 'Ver la historia clínica de un paciente y escribir en ella', 'Salud', 97)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key) values ('admin', 'clinic.practise')
on conflict do nothing;

create table if not exists clinic_care (
  id text primary key,
  org_id text not null references app_org(id) on delete restrict,
  patient_id text not null references clinic_patient(id) on delete restrict,
  -- One for each appointment; without it, they came with none.
  appointment_id text unique references clinic_appointment(id) on delete restrict,
  -- A draft is not of the record yet; what is done is only corrected by who did it.
  status text not null check (status in ('draft', 'done')),
  started_at bigint not null, ended_at bigint not null check (ended_at >= started_at),
  -- What was said, found and decided, sealed with the key of the patient.
  data text not null,
  version integer not null default 1,
  actor_id text not null, actor_name text not null, created_at bigint not null
);
create index if not exists clinic_care_when on clinic_care (org_id, status, started_at desc);
create index if not exists clinic_care_patient on clinic_care (patient_id, started_at desc);
-- Each one as it was written, by whom and when: what is corrected stays.
create table if not exists clinic_care_version (
  care_id text not null references clinic_care(id) on delete restrict,
  version integer not null, status text not null, data text not null,
  actor_id text not null, actor_name text not null, at bigint not null,
  primary key (care_id, version)
);
drop trigger if exists clinic_care_version_stays on clinic_care_version;
create trigger clinic_care_version_stays before update or delete on clinic_care_version
  for each row execute function clinic_stays();

-- What is true of a patient beyond one attention: allergies, problems, what they and theirs had.
create table if not exists clinic_background (
  patient_id text primary key references clinic_patient(id) on delete restrict,
  data text not null, version integer not null default 1, updated_at bigint not null
);
create table if not exists clinic_background_version (
  patient_id text not null references clinic_patient(id) on delete restrict,
  version integer not null, data text not null,
  actor_id text not null, actor_name text not null, at bigint not null,
  primary key (patient_id, version)
);
drop trigger if exists clinic_background_version_stays on clinic_background_version;
create trigger clinic_background_version_stays before update or delete on clinic_background_version
  for each row execute function clinic_stays();

-- Somebody may come to nursing only to be measured.
alter table clinic_nursing drop constraint if exists clinic_nursing_reason_check;
alter table clinic_nursing add constraint clinic_nursing_reason_check
  check (reason in ('visit', 'vitals', 'procedure', 'contraceptive'));
