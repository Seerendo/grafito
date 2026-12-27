-- Projects & Tracker, phase 9: GitHub and GitLab. A project listens to a repository, and what a commit,
-- a branch or a pull request says of a package (`ABC-0042`) is linked to it.
create table if not exists work_repo (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  provider text not null check (provider in ('github', 'gitlab')),
  base_url text not null,
  repo text not null,
  -- What the other side calls it, kept from the first delivery: a name can change hands.
  remote_id text,
  -- Sealed with GRAFITO_ENCRYPTION_KEY: ours, and the signing token that GitLab gives.
  secret text not null,
  signing text not null default '',
  state text not null default 'on' check (state in ('on', 'off')),
  -- A release gives the version of the same name as released.
  releases boolean not null default false,
  created_by text references "user"(id) on delete set null,
  created_at bigint not null,
  last_at bigint,
  problem text not null default ''
);
create unique index if not exists work_repo_once on work_repo (project_id, provider, base_url, lower(repo));

-- What came already, by what it says: its id goes outside the signature of GitHub.
create table if not exists work_repo_delivery (
  repo_id text not null references work_repo(id) on delete cascade,
  digest text not null,
  at bigint not null,
  primary key (repo_id, digest)
);
create index if not exists work_repo_delivery_at on work_repo_delivery (at);

create table if not exists work_code (
  id bigint generated always as identity primary key,
  package_id text not null references work_package(id) on delete cascade,
  repo_id text not null references work_repo(id) on delete cascade,
  kind text not null check (kind in ('branch', 'commit', 'change', 'issue', 'pipeline', 'release', 'deploy')),
  -- Its number, its name or its hash, in its repository.
  key text not null,
  title text not null,
  url text not null default '',
  state text not null default '',
  at bigint not null,
  unique (package_id, repo_id, kind, key)
);
create index if not exists work_code_key on work_code (repo_id, kind, key text_pattern_ops);
