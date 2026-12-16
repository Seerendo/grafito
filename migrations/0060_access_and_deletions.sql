-- Personal tokens may expire, be read-only and be limited to some of REST, MCP and WebDAV.
-- Existing tokens keep working everywhere and without an end.
alter table api_token add column if not exists expires_at timestamptz;
alter table api_token add column if not exists read_only boolean not null default false;
alter table api_token add column if not exists surfaces text not null default 'rest,mcp,webdav';

-- Files deleted from the object storage. done_at is empty until the storage confirms it, so a
-- deletion that failed is tried again; afterwards the row tells the backups what to drop.
create table if not exists blob_deletion (
  key text primary key,
  requested_at timestamptz not null default now(),
  next_at timestamptz not null default now(),
  attempts integer not null default 0,
  done_at timestamptz
);
create index if not exists blob_deletion_pending_idx on blob_deletion (next_at) where done_at is null;
