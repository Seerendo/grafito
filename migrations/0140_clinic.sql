-- Salud: a family of modules (docs/HIS-DESIGN.md), and Admisión, the first of its parts. Off until
-- they are turned on, and only for administrators until a role is given them.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('salud', 'Salud', 'Pacientes y su atención', false, true),
  ('salud-admision', 'Admisión', 'Registro de pacientes y llegadas', false, true)
on conflict (id) do nothing;

insert into app_permission (key, label, description, area, sort) values
  ('clinic.use', 'Ver pacientes', 'Buscar pacientes de sus organizaciones y ver su identificación', 'Salud', 95),
  ('clinic.register', 'Admisión', 'Registrar pacientes y sus llegadas', 'Salud', 96),
  ('clinic.manage', 'Configurar', 'Crear y cambiar servicios', 'Salud', 97),
  ('clinic.supervise', 'Ver los accesos', 'Ver quién ha abierto los datos de un paciente', 'Salud', 98)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key)
select 'admin', key from app_permission where key like 'clinic.%' on conflict do nothing;

-- What makes the digests patients are found by. Sealed with the key of the installation.
create table if not exists clinic_secret (id text primary key, secret text not null);

-- An organization that has patients, with those of the ones below it, and its last number.
create table if not exists clinic_institution (
  org_id text primary key references app_org(id) on delete restrict,
  last_number bigint not null default 0
);

create table if not exists clinic_patient (
  id text primary key,
  org_id text not null references clinic_institution(org_id) on delete restrict,
  number bigint not null,
  -- The key of this patient, sealed with that of the installation, and who they are, with it.
  key text not null, data text not null,
  version integer not null default 1, created_at bigint not null, updated_at bigint not null,
  unique (org_id, number)
);
create index if not exists clinic_patient_recent on clinic_patient (org_id, updated_at desc);

-- Who they were said to be each time, and by whom.
create table if not exists clinic_patient_version (
  patient_id text not null references clinic_patient(id) on delete restrict,
  version integer not null, data text not null,
  actor_id text not null, actor_name text not null, at bigint not null,
  primary key (patient_id, version)
);

-- Digests with the secret above: the same document is not of two people of an institution.
create table if not exists clinic_patient_document (
  org_id text not null references clinic_institution(org_id) on delete restrict,
  digest text not null,
  patient_id text not null references clinic_patient(id) on delete restrict,
  primary key (org_id, digest)
);
create index if not exists clinic_patient_document_of on clinic_patient_document (patient_id);
create table if not exists clinic_patient_term (
  patient_id text not null references clinic_patient(id) on delete restrict,
  digest text not null, primary key (digest, patient_id)
);
create index if not exists clinic_patient_term_of on clinic_patient_term (patient_id);

create table if not exists clinic_service (
  id text primary key, org_id text not null references app_org(id) on delete restrict,
  name text not null, archived boolean not null default false, created_at bigint not null
);
create unique index if not exists clinic_service_name on clinic_service (org_id, lower(name));

-- One time somebody is cared for. The statuses are those of Encounter in FHIR R4.
create table if not exists clinic_encounter (
  id text primary key,
  org_id text not null references app_org(id) on delete restrict,
  patient_id text not null references clinic_patient(id) on delete restrict,
  service_id text not null references clinic_service(id) on delete restrict,
  kind text not null check (kind in ('ambulatory', 'emergency')),
  status text not null check (status in ('planned', 'arrived', 'triaged', 'in-progress', 'onleave',
    'finished', 'cancelled', 'entered-in-error')),
  -- Why they come, sealed with the key of the patient.
  reason text not null default '',
  arrived_at bigint not null, started_at bigint, ended_at bigint
);
create index if not exists clinic_encounter_patient on clinic_encounter (patient_id, arrived_at desc);
create index if not exists clinic_encounter_open on clinic_encounter (org_id, arrived_at)
  where status in ('arrived', 'triaged', 'in-progress', 'onleave');
-- Nobody waits twice for the same.
create unique index if not exists clinic_encounter_once on clinic_encounter (patient_id, service_id)
  where status in ('arrived', 'triaged', 'in-progress', 'onleave');
create table if not exists clinic_encounter_event (
  seq bigint generated always as identity primary key,
  encounter_id text not null references clinic_encounter(id) on delete restrict,
  status text not null, actor_id text not null, actor_name text not null, at bigint not null
);
create index if not exists clinic_encounter_event_of on clinic_encounter_event (encounter_id, seq);

-- Who saw whom. No patient: a search or a list, with how many it showed.
create table if not exists clinic_access (
  seq bigint generated always as identity primary key,
  org_id text not null references app_org(id) on delete restrict,
  patient_id text references clinic_patient(id) on delete restrict,
  action text not null, shown integer not null default 1,
  actor_id text not null, actor_name text not null, at bigint not null
);
create index if not exists clinic_access_patient on clinic_access (patient_id, seq desc);
create index if not exists clinic_access_actor on clinic_access (actor_id, seq desc);

-- What is written here stays as it was, whatever the code does.
create or replace function clinic_stays() returns trigger as $$
begin
  raise exception 'clinic: % is only added to', tg_table_name;
end
$$ language plpgsql;
drop trigger if exists clinic_access_stays on clinic_access;
create trigger clinic_access_stays before update or delete on clinic_access
  for each row execute function clinic_stays();
drop trigger if exists clinic_patient_version_stays on clinic_patient_version;
create trigger clinic_patient_version_stays before update or delete on clinic_patient_version
  for each row execute function clinic_stays();
drop trigger if exists clinic_encounter_event_stays on clinic_encounter_event;
create trigger clinic_encounter_event_stays before update or delete on clinic_encounter_event
  for each row execute function clinic_stays();
