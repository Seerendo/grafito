-- Classification of folders (src/server/classification.ts). It covers what is inside; a folder
-- without a row here nor above it is 'internal'.
create table if not exists folder_class (
  owner_id text not null references "user"(id) on delete cascade,
  portfolio_id text not null,
  level text not null check (level in ('public', 'internal', 'confidential', 'restricted')),
  set_by text not null default '',
  set_at timestamptz not null default now(),
  primary key (owner_id, portfolio_id)
);
