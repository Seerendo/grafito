-- Projects & Tracker, phase 9: webhooks. An address outside that an administrator approved, where the
-- rules of a project may tell what happened.
create table if not exists work_hook (
  id text primary key,
  name text not null,
  url text not null,
  -- Sealed with GRAFITO_ENCRYPTION_KEY: what signs each delivery.
  secret text not null,
  -- The only authority accepted, instead of the public ones; and whether it may be in the network
  -- of the server.
  ca_pem text not null default '',
  allow_private boolean not null default false,
  state text not null default 'on' check (state in ('on', 'off', 'paused')),
  reason text not null default '',
  -- Deliveries given up one after another.
  failures integer not null default 0,
  version integer not null default 1,
  created_by text not null default '',
  created_at bigint not null,
  updated_at bigint not null
);
create unique index if not exists work_hook_name on work_hook (lower(name));

create table if not exists work_hook_delivery (
  id text primary key,
  hook_id text not null references work_hook(id) on delete cascade,
  rule_id text references work_rule(id) on delete set null,
  project_id text references project(id) on delete cascade,
  package_id text references work_package(id) on delete cascade,
  -- What it says, as it was when it happened; emptied once it is given or given up.
  body text not null,
  state text not null default 'waiting' check (state in ('waiting', 'sent', 'failed')),
  attempts integer not null default 0,
  -- What the other side answered the last time, or why it was not reached.
  status integer,
  problem text not null default '',
  run_after bigint not null,
  lease_until bigint not null default 0,
  created_at bigint not null,
  ended_at bigint
);
create index if not exists work_hook_delivery_due on work_hook_delivery (run_after) where state = 'waiting';
create index if not exists work_hook_delivery_hook on work_hook_delivery (hook_id, created_at desc);
