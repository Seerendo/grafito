-- Sharing between instances (docs/FEDERATION-SHARING-DESIGN.md). Empty while nobody uses it.

-- The key to write to another instance so that the Hub cannot read it. It came in its signed card.
alter table federation_peer add column if not exists seal_key text;

-- On the host: what was given to somebody of another instance. The right is the grant of the
-- share, and never this: here is what their instance is told of it. Without foreign keys to the
-- share, because its end has to be told too.
create table if not exists federation_offer (
  id uuid primary key,
  share_id text not null,
  instance_id uuid not null,
  -- Whoever gave it, and for whom: a user of the other instance, as it was written, until it is
  -- known who it is.
  sent_by text references "user" (id) on delete set null,
  login text not null default '',
  guest_id uuid references federation_guest (id) on delete set null,
  -- When the right is over, in milliseconds.
  expires_at bigint,
  -- 'sent': nobody took it yet. 'withdrawn': the right is gone. 'ended': nobody took it in time.
  state text not null check (state in ('sent', 'taken', 'withdrawn', 'ended')),
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);
create unique index if not exists federation_offer_waiting
  on federation_offer (share_id, instance_id, lower(login)) where state = 'sent';
create index if not exists federation_offer_taken
  on federation_offer (share_id, guest_id) where state = 'taken';
create index if not exists federation_offer_live
  on federation_offer (sent_by) where state in ('sent', 'taken');

-- At home: what somebody of another instance shares with somebody of here. It is not a right:
-- whether it opens is said there.
create table if not exists federation_remote_reference (
  instance_id uuid not null,
  offer_id uuid not null,
  user_id text not null references "user" (id) on delete cascade,
  kind text not null check (kind in ('document', 'portfolio')),
  title text not null default '',
  shared_by text not null default '',
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  -- The person took it out of their list.
  hidden boolean not null default false,
  -- It was taken back. The row stays some days, so that the same letter does not bring it again.
  gone_at timestamptz,
  primary key (instance_id, offer_id)
);
create index if not exists federation_remote_reference_user
  on federation_remote_reference (user_id, instance_id) where gone_at is null;

-- The person wants nothing more from that instance.
create table if not exists federation_remote_stop (
  user_id text not null references "user" (id) on delete cascade,
  instance_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, instance_id)
);

-- Two more things to tell another instance, both about an offer.
alter table federation_letter add column if not exists offer_id uuid;
alter table federation_letter drop constraint if exists federation_letter_kind_check;
alter table federation_letter add constraint federation_letter_kind_check
  check (kind in ('ending', 'ended', 'offer', 'withdrawal'));
