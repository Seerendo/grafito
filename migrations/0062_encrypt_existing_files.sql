-- Files stored before encryption was turned on that could not be encrypted yet (blob-migration.ts).
-- One without a row here nor in blob_crypto is waiting its turn.
create table if not exists blob_migration_failure (
  storage_key text primary key,
  reason text not null,
  attempts integer not null default 1,
  next_at timestamptz not null default now()
);
