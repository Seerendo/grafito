-- Federation (docs/FEDERATION-DESIGN.md): the trust between a Hub and its nodes. Empty while
-- FEDERATION_MODE is.

-- A key that replaces another of the same instance carries what the other one signed about it.
alter table federation_key add column if not exists certificate text;

-- On the Hub.
create table if not exists federation_node (
  id uuid primary key,
  name text not null,
  trust text not null
    check (trust in ('pending', 'enrolling', 'active', 'suspended', 'revoked', 'disconnected')),
  -- Only whoever suspended it resumes it.
  suspended_by text check (suspended_by in ('hub', 'node')),
  -- 'duplicate': two copies of the instance spoke. It cannot be resumed, only linked again.
  trust_reason text not null default '',
  software_version text not null default '',
  -- What the node says it delegates, only to show it: the node decides from its own table.
  delegation jsonb not null default '[]',
  -- The hash of the last value given to the node and of the one before (hub.ts, continuity).
  continuity_hash bytea,
  continuity_previous bytea,
  -- When the last heartbeat taken was signed: an older one that arrives late is refused.
  beat_issued_at timestamptz,
  seen_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists federation_invite (
  id uuid primary key,
  -- SHA-256 of the secret of the code. The secret itself is shown once and never sent.
  secret_hash bytea not null,
  label text not null default '',
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  node_id uuid references federation_node (id) on delete set null,
  cancelled_at timestamptz
);

-- On a node: its only Hub.
create table if not exists federation_link (
  one boolean primary key default true check (one),
  hub_id uuid not null,
  hub_name text not null default '',
  hub_url text not null,
  -- The authority of its certificate, when it is not a public one.
  ca_pem text,
  -- The local administrator said that the Hub is in a private network.
  allow_private boolean not null default false,
  state text not null
    check (state in ('enrolling', 'active', 'suspended', 'revoked', 'disconnected')),
  reason text not null default '',
  -- Suspended here, whatever the Hub says.
  paused boolean not null default false,
  continuity text,
  contact_at timestamptz,
  -- The last failure, a code; empty when the last contact went well.
  error text not null default '',
  failures int not null default 0,
  heartbeat_seconds int not null default 60,
  next_at timestamptz not null default now(),
  lease_owner text,
  lease_until timestamptz,
  joined_at timestamptz not null default now()
);

-- On a node: what the Hub may ask for. This table, and nothing the Hub says, decides it.
create table if not exists federation_delegation (
  capability text primary key,
  approval boolean not null default false,
  -- Null: every organization.
  org_ids jsonb,
  expires_at timestamptz,
  granted_by text not null,
  granted_at timestamptz not null default now()
);
