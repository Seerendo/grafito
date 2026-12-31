-- Enfermería, a part of Salud (docs/HIS-DESIGN.md).
insert into app_plugin (id, name, description, enabled, built_in) values
  ('salud-enfermeria', 'Enfermería', 'Signos vitales, procedimientos y entregas de enfermería', false, true)
on conflict (id) do nothing;
insert into app_permission (key, label, description, area, sort) values
  ('clinic.nurse', 'Enfermería', 'Ver y registrar lo que hace enfermería con un paciente', 'Salud', 96)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key) values ('admin', 'clinic.nurse')
on conflict do nothing;

-- Where whoever comes to a service goes first, and where somebody who came is now.
alter table clinic_service add column if not exists first_step text not null default 'nursing'
  check (first_step in ('nursing', 'care'));
alter table clinic_appointment add column if not exists stage text
  check (stage in ('nursing', 'ready'));
create index if not exists clinic_appointment_waiting on clinic_appointment (org_id, starts_at)
  where status = 'arrived' and stage = 'nursing';

create table if not exists clinic_nursing (
  id text primary key,
  org_id text not null references app_org(id) on delete restrict,
  patient_id text not null references clinic_patient(id) on delete restrict,
  -- One for each appointment; without it, they came with none.
  appointment_id text unique references clinic_appointment(id) on delete restrict,
  reason text not null check (reason in ('visit', 'procedure', 'contraceptive')),
  started_at bigint not null, ended_at bigint not null check (ended_at >= started_at),
  -- What was measured and done, sealed with the key of the patient.
  data text not null,
  version integer not null default 1,
  actor_id text not null, actor_name text not null, created_at bigint not null
);
create index if not exists clinic_nursing_when on clinic_nursing (org_id, started_at desc);
create index if not exists clinic_nursing_patient on clinic_nursing (patient_id, started_at desc);
-- Each one as it was written, by whom and when: what is corrected stays.
create table if not exists clinic_nursing_version (
  nursing_id text not null references clinic_nursing(id) on delete restrict,
  version integer not null, data text not null,
  actor_id text not null, actor_name text not null, at bigint not null,
  primary key (nursing_id, version)
);
drop trigger if exists clinic_nursing_version_stays on clinic_nursing_version;
create trigger clinic_nursing_version_stays before update or delete on clinic_nursing_version
  for each row execute function clinic_stays();
