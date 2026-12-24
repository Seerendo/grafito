-- Federation (docs/FEDERATION-DESIGN.md): what the nodes report and what needs attention.

-- The last thing this node reported, for its own administrator to see.
alter table federation_link add column if not exists report jsonb;

-- Until now these were only kept, and the screen said so. From here on they send something, so they
-- are chosen again.
delete from federation_delegation where capability in ('federation.monitoring.read',
  'federation.storage.read', 'federation.services.read', 'federation.backups.read',
  'federation.security.read');

-- On the Hub. One row per node, written over.
create table if not exists federation_status (
  node_id uuid primary key references federation_node (id) on delete cascade,
  reported_at timestamptz not null,
  report jsonb not null
);

-- Summaries by hour and by day (UTC). Percentages as a sum and how many were added; bytes, the last.
create table if not exists federation_metric (
  node_id uuid not null references federation_node (id) on delete cascade,
  period text not null check (period in ('hour', 'day')),
  at timestamptz not null,
  reports int not null default 0,
  cpu_sum real not null default 0,
  cpu_count int not null default 0,
  cpu_max real,
  memory_sum real not null default 0,
  memory_count int not null default 0,
  memory_max real,
  files_used bigint,
  database_bytes bigint,
  primary key (node_id, period, at)
);
create index if not exists federation_metric_age on federation_metric (period, at);

create table if not exists federation_alert (
  id uuid primary key,
  node_id uuid not null references federation_node (id) on delete cascade,
  kind text not null,
  detail text not null default '',
  opened_at timestamptz not null default now(),
  -- When the administrators were told in their bell.
  told_at timestamptz,
  closed_at timestamptz
);
create unique index if not exists federation_alert_open
  on federation_alert (node_id, kind) where closed_at is null;
create index if not exists federation_alert_closed on federation_alert (closed_at);
