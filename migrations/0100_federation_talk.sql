-- Hearing at home of the messages of another instance, and inviting somebody of another one to
-- talk (docs/FEDERATION-TOGETHER-DESIGN.md). Empty while nobody uses it.

-- That instance answers what is new, and takes invitations to talk. It came in its signed card.
alter table federation_peer add column if not exists news boolean not null default false;

-- At home: who wants to hear here of what they have there. `told_at`: when it was last written in
-- the record, once a day.
create table if not exists federation_listen (
  user_id text not null references "user" (id) on delete cascade,
  instance_id uuid not null,
  created_at timestamptz not null default now(),
  told_at timestamptz,
  primary key (user_id, instance_id)
);
-- The same at the host, for each guest.
alter table federation_guest add column if not exists listened_at timestamptz;

-- At the host: somebody of another instance was invited to talk. The conversation is made when
-- they come, and not before. The right is being in it, and never this.
create table if not exists federation_invitation (
  id uuid primary key,
  instance_id uuid not null,
  sent_by text references "user" (id) on delete set null,
  -- The user they have there, as it was written, until it is known who it is.
  login text not null default '',
  guest_id uuid references federation_guest (id) on delete set null,
  conversation_id text,
  state text not null check (state in ('sent', 'taken', 'withdrawn', 'ended')),
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);
create unique index if not exists federation_invitation_waiting
  on federation_invitation (sent_by, instance_id, lower(login)) where state = 'sent';

-- At home an invitation is one more thing that comes from another instance.
alter table federation_remote_reference
  drop constraint if exists federation_remote_reference_kind_check;
alter table federation_remote_reference add constraint federation_remote_reference_kind_check
  check (kind in ('document', 'portfolio', 'chat'));
