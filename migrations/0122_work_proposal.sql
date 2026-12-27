-- What somebody's assistant proposes for a project (projects, phase 10). It changes nothing: a
-- person looks at what it would do, with their own access, and applies it or not.
create table if not exists work_proposal (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  title text not null,
  reason text not null default '',
  -- src/domain/projects/proposal.ts
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  state text not null default 'open' check (state in ('open', 'applied', 'discarded')),
  author_id text references "user"(id) on delete set null,
  author_name text not null,
  created_at bigint not null,
  decided_by text references "user"(id) on delete set null,
  decided_name text not null default '',
  decided_at bigint
);
create index if not exists work_proposal_project on work_proposal (project_id, created_at desc);
