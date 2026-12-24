-- Federation (docs/FEDERATION-DESIGN.md): what the Hub asks of its nodes. Empty while
-- FEDERATION_MODE is. The answers to queries are in no table.

-- Until now these were only kept, and the screen said so. From here on the Hub can ask for them, so
-- they are chosen again.
delete from federation_delegation where capability not in ('federation.monitoring.read',
  'federation.storage.read', 'federation.services.read', 'federation.backups.read',
  'federation.security.read');

-- On the Hub: the commands.
create table if not exists federation_operation (
  -- Also its idempotency key: sent again, the node knows it.
  id uuid primary key,
  correlation_id uuid not null,
  node_id uuid not null references federation_node (id) on delete cascade,
  operation text not null,
  version int not null,
  capability text not null,
  -- Emptied when it ends.
  input jsonb check (octet_length(input::text) <= 20480),
  -- What it is about, in a few words, for the list.
  subject text not null default '',
  -- Kept after the account is gone, as in the record.
  asked_by text references "user" (id) on delete set null,
  actor_id text not null,
  actor_name text not null,
  second_factor boolean not null default false,
  state text not null default 'pending'
    check (state in ('pending', 'dispatched', 'acknowledged', 'awaiting_approval', 'running',
      'succeeded', 'failed', 'rejected', 'expired', 'cancelled', 'unknown')),
  code text not null default '',
  message text not null default '',
  result jsonb check (octet_length(result::text) <= 10240),
  attempts int not null default 0,
  -- Somebody on the Hub no longer wants it; the node says whether it was in time.
  cancelling boolean not null default false,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  expires_at timestamptz not null,
  ended_at timestamptz
);
create index if not exists federation_operation_open on federation_operation (node_id, created_at)
  where ended_at is null;
create index if not exists federation_operation_latest on federation_operation (created_at desc);

-- On the Hub: who may ask which node for what. The system's administrators need no row.
create table if not exists federation_operator (
  user_id text not null references "user" (id) on delete cascade,
  node_id uuid not null references federation_node (id) on delete cascade,
  capability text not null,
  granted_by text not null,
  granted_at timestamptz not null default now(),
  primary key (user_id, node_id, capability)
);

-- On a node: the commands received. One is done once, however many times it arrives.
create table if not exists federation_inbox (
  id uuid primary key,
  correlation_id uuid not null,
  hub_id uuid not null,
  operation text not null,
  version int not null,
  input jsonb check (octet_length(input::text) <= 20480),
  -- The same id with something else inside is refused.
  input_hash bytea not null,
  actor_id text not null,
  actor_name text not null,
  second_factor boolean not null default false,
  state text not null default 'acknowledged'
    check (state in ('acknowledged', 'awaiting_approval', 'running', 'succeeded', 'failed',
      'rejected', 'expired', 'cancelled', 'unknown')),
  code text not null default '',
  message text not null default '',
  result jsonb check (octet_length(result::text) <= 10240),
  decided_by text not null default '',
  received_at timestamptz not null default now(),
  started_at timestamptz,
  expires_at timestamptz not null,
  ended_at timestamptz,
  -- The last state the Hub said it has.
  told text not null default ''
);
create index if not exists federation_inbox_untold on federation_inbox (received_at)
  where told <> state;

-- On a node: which replica has the request that waits at the Hub.
alter table federation_link add column if not exists poll_owner text;
alter table federation_link add column if not exists poll_until timestamptz;
