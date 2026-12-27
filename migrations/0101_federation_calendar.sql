-- Seeing at home the calendars of another instance, and sharing one with somebody of another one
-- (docs/FEDERATION-TOGETHER-DESIGN.md, 6). Empty while nobody uses it.

-- That instance shows its calendars, and takes those that are shared. It came in its signed card.
alter table federation_peer add column if not exists calendars boolean not null default false;

-- At home: who wants to see here the calendars they have there. Nothing of what is in them.
-- `told_at`: when it was last written in the record, once a day.
create table if not exists federation_calendar_view (
  user_id text not null references "user" (id) on delete cascade,
  instance_id uuid not null,
  created_at timestamptz not null default now(),
  told_at timestamptz,
  primary key (user_id, instance_id)
);
-- The same at the host, for each guest.
alter table federation_guest add column if not exists looked_at timestamptz;

-- At the host: an invitation with a calendar is to see it, and not to talk. The right is the
-- grant of the calendar (calendar_user_grant), and never this. It has no foreign key: when the
-- calendar is deleted, the other instance still has to be told.
alter table federation_invitation add column if not exists calendar_id text;
alter table federation_invitation add column if not exists access text
  check (access in ('read', 'edit'));
drop index if exists federation_invitation_waiting;
create unique index federation_invitation_waiting on federation_invitation
  (sent_by, instance_id, lower(login), coalesce(calendar_id, '')) where state = 'sent';

alter table federation_remote_reference
  drop constraint if exists federation_remote_reference_kind_check;
alter table federation_remote_reference add constraint federation_remote_reference_kind_check
  check (kind in ('document', 'portfolio', 'chat', 'calendar'));
