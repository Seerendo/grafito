-- Federation (docs/FEDERATION-DESIGN.md): who this installation is, the public keys it knows, the
-- messages already received and the record of what happened. Empty while FEDERATION_MODE is.

create table if not exists federation_self (
  one boolean primary key default true check (one),
  instance_id uuid not null unique,
  name text not null default '',
  federation_id uuid,
  -- The private key is a file outside the database: whoever restores a copy of it does not
  -- become this instance.
  key_id text not null,
  public_key text not null,
  recovery_public_key text,
  created_at timestamptz not null default now()
);

-- Kept after they are revoked: they check what was signed before.
create table if not exists federation_key (
  key_id text primary key,
  instance_id uuid not null,
  public_key text not null,
  state text not null check (state in ('active', 'retiring', 'revoked')),
  created_at timestamptz not null default now(),
  retire_at timestamptz,
  revoked_at timestamptz,
  reason text not null default '',
  check (state <> 'retiring' or retire_at is not null)
);
create unique index if not exists federation_key_active
  on federation_key (instance_id) where state = 'active';

-- A message is taken once. The rows last a few minutes.
create table if not exists federation_nonce (
  key_id text not null,
  message_id uuid not null,
  expires_at timestamptz not null,
  primary key (key_id, message_id)
);
create index if not exists federation_nonce_expires on federation_nonce (expires_at);

-- Each row carries the hash of the one before (src/server/federation/events.ts).
create table if not exists federation_event (
  seq bigint generated always as identity primary key,
  id uuid not null unique,
  at timestamptz not null,
  correlation_id uuid,
  source_id uuid,
  target_id uuid,
  actor text not null default '',
  org text not null default '',
  operation text not null,
  capability text not null default '',
  resource text not null default '',
  outcome text not null check (outcome in ('ok', 'denied', 'error')),
  reason text not null default '',
  approval text not null default '',
  previous bytea not null,
  hash bytea not null
);
create index if not exists federation_event_at on federation_event (at desc);
create index if not exists federation_event_target on federation_event (target_id, at desc);
create index if not exists federation_event_correlation on federation_event (correlation_id);
