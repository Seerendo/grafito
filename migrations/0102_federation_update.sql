-- Updates that the Hub asks for, and when they will be done (docs/FEDERATION-UPDATES-DESIGN.md).
-- Nothing here applies them. Empty while nobody uses it.

-- On an instance: the plan, one at most. It belongs to its administrator.
create table if not exists federation_update (
  id int primary key default 1 check (id = 1),
  version text not null,
  before timestamptz not null,
  urgent boolean not null default false,
  asked_by text not null,
  approved_by text not null,
  at timestamptz not null,
  state text not null default 'planned' check (state in ('planned', 'done', 'dropped')),
  -- When its administrators heard of it: the day before, and at the hour.
  told_day_at timestamptz,
  told_hour_at timestamptz,
  changed_at timestamptz not null default now()
);

-- On the Hub: what each instance said last of its plan, and the last migration its build knows.
alter table federation_node add column if not exists update_plan jsonb
  check (octet_length(update_plan::text) <= 1024);
alter table federation_node add column if not exists data_version text not null default '';
