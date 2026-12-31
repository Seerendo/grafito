-- Citas, a part of Salud, and the catalogues of each centre (docs/HIS-DESIGN.md).
insert into app_plugin (id, name, description, enabled, built_in) values
  ('salud-citas', 'Citas', 'Agenda y citas de los pacientes', false, true)
on conflict (id) do nothing;
insert into app_permission (key, label, description, area, sort) values
  ('clinic.appoint', 'Citas', 'Ver la agenda, dar citas y cambiarlas', 'Salud', 96)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key) values ('admin', 'clinic.appoint')
on conflict do nothing;

-- What a centre chooses from. What is of a patient (types of document, who somebody is to them) is
-- of the institution, which its centres share. Nothing is deleted: it stops being in use.
create table if not exists clinic_catalog (
  org_id text not null references app_org(id) on delete restrict,
  id text not null,
  kind text not null check (kind in ('specialty', 'professional', 'room', 'visit', 'document',
    'relation')),
  code text not null, name text not null, active boolean not null default true,
  -- By kind: the specialty and the services of a professional and when they work, or how long a visit is.
  details text not null default '{}',
  created_at bigint not null,
  primary key (org_id, id)
);
create unique index if not exists clinic_catalog_code on clinic_catalog (org_id, kind, lower(code));
create unique index if not exists clinic_catalog_name on clinic_catalog (org_id, kind, lower(name));

alter table clinic_service add column if not exists code text;
alter table clinic_service add column if not exists specialty_id text;
update clinic_service s set code = 'S' || n.at from (
  select id, row_number() over (partition by org_id order by created_at, id) as at from clinic_service
) n where n.id = s.id and s.code is null;
alter table clinic_service alter column code set not null;
create unique index if not exists clinic_service_code on clinic_service (org_id, lower(code));

-- The statuses are those of Appointment in FHIR R4. Whether they were seen is said by its encounter.
create table if not exists clinic_appointment (
  id text primary key,
  org_id text not null references app_org(id) on delete restrict,
  patient_id text not null references clinic_patient(id) on delete restrict,
  service_id text not null references clinic_service(id) on delete restrict,
  professional_id text not null, room_id text, visit_id text,
  starts_at bigint not null, minutes integer not null check (minutes between 5 and 720),
  status text not null check (status in ('booked', 'arrived', 'noshow', 'cancelled')),
  -- Sealed with the key of the patient.
  reason text not null default '', notes text not null default '',
  encounter_id text references clinic_encounter(id) on delete restrict,
  version integer not null default 1, created_at bigint not null,
  foreign key (org_id, professional_id) references clinic_catalog (org_id, id) on delete restrict,
  foreign key (org_id, room_id) references clinic_catalog (org_id, id) on delete restrict,
  foreign key (org_id, visit_id) references clinic_catalog (org_id, id) on delete restrict
);
create index if not exists clinic_appointment_when on clinic_appointment (org_id, starts_at);
create index if not exists clinic_appointment_patient on clinic_appointment (patient_id, starts_at desc);
create table if not exists clinic_appointment_event (
  seq bigint generated always as identity primary key,
  appointment_id text not null references clinic_appointment(id) on delete restrict,
  action text not null,
  -- What it said before, sealed with the key of the patient.
  before text not null default '',
  actor_id text not null, actor_name text not null, at bigint not null
);
create index if not exists clinic_appointment_event_of on clinic_appointment_event (appointment_id, seq);
drop trigger if exists clinic_appointment_event_stays on clinic_appointment_event;
create trigger clinic_appointment_event_stays before update or delete on clinic_appointment_event
  for each row execute function clinic_stays();
