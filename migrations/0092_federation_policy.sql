-- Federation (docs/FEDERATION-DESIGN.md): policies. Empty while FEDERATION_MODE is.

-- On the Hub: the policies, every version of each, and which nodes have them.
create table if not exists federation_policy (
  id uuid primary key,
  name text not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

create table if not exists federation_policy_version (
  policy_id uuid not null references federation_policy (id) on delete cascade,
  version int not null check (version > 0),
  -- The text that is signed, as it is: another one with the same version is noticed.
  document text not null check (octet_length(document) <= 16384),
  digest text not null,
  starts_at timestamptz not null,
  published_by text not null,
  published_at timestamptz not null default now(),
  primary key (policy_id, version)
);

create table if not exists federation_policy_assignment (
  policy_id uuid not null references federation_policy (id) on delete cascade,
  node_id uuid not null references federation_node (id) on delete cascade,
  assigned_by text not null,
  assigned_at timestamptz not null default now(),
  -- What the node said last: which version it holds and how each rule stands.
  held_version int,
  held_digest text,
  results jsonb check (octet_length(results::text) <= 16384),
  results_at timestamptz,
  -- Asked for by the node, decided here.
  exceptions jsonb not null default '[]'::jsonb check (octet_length(exceptions::text) <= 40960),
  primary key (policy_id, node_id)
);
create index if not exists federation_policy_assignment_node
  on federation_policy_assignment (node_id);

-- On a node: those of its Hub, and what was decided here about them.
create table if not exists federation_policy_received (
  id uuid primary key,
  hub_id uuid not null,
  name text not null,
  version int not null,
  digest text not null,
  starts_at timestamptz not null,
  rules jsonb not null,
  -- As the Hub signed it, with the key in its header.
  signed text not null check (octet_length(signed) <= 32768),
  -- By rule, the value that holds and the one that was refused.
  accepted jsonb not null default '{}'::jsonb,
  declined jsonb not null default '{}'::jsonb,
  exceptions jsonb not null default '[]'::jsonb,
  received_at timestamptz not null default now()
);

-- Until now nothing could ask for them: whoever has them chooses them again.
delete from federation_delegation where capability like 'federation.policies.%';
