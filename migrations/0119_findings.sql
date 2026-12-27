-- Projects & Tracker, phase 9: what the security and monitoring tools find. Each finding is one,
-- however many times it is seen, and may have a package of its own.
create table if not exists work_finding_source (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  -- With a token of its own for the reports that are sent, or the alerts of a repository linked.
  kind text not null check (kind in ('report', 'repo')),
  repo_id text unique references work_repo(id) on delete cascade,
  name text not null,
  token_hash text not null default '',
  type_id text not null references work_type(id),
  -- From which severity a package is made by itself.
  least text not null default 'high' check (least in ('critical', 'high', 'medium', 'low', 'none')),
  state text not null default 'on' check (state in ('on', 'off')),
  created_by text references "user"(id) on delete set null,
  created_at bigint not null,
  last_at bigint,
  problem text not null default ''
);
create index if not exists work_finding_source_project on work_finding_source (project_id);

create table if not exists work_finding (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  source_id text not null references work_finding_source(id) on delete cascade,
  tool text not null,
  target text not null,
  key text not null,
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  title text not null,
  url text not null default '',
  detail jsonb not null default '{}'::jsonb,
  package_id text references work_package(id) on delete set null,
  -- When its package was made: one that was deleted is not made again.
  made_at bigint,
  first_at bigint not null,
  last_at bigint not null,
  -- Since when it is not seen, and what the other side says of it.
  gone_at bigint,
  gone_why text not null default '',
  unique (source_id, key)
);
create index if not exists work_finding_project on work_finding (project_id, gone_at, last_at desc);
create index if not exists work_finding_package on work_finding (package_id) where package_id is not null;

insert into work_type (id, name, icon, color, planning, issue, flow_id, position) values
  ('vulnerability', 'Vulnerabilidad', 'vulnerability', 'red', 'work', true, 'simple', 11),
  ('infrastructure', 'Problema de infraestructura', 'infrastructure', 'amber', 'work', true, 'simple', 12)
on conflict do nothing;
