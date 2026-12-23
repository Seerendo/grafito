-- A revision is reserved before its records are written, so the copy to Grafeno can pass by one
-- that is not there yet. Every record at or below mark_rev is copied; a minute after a change
-- the copy looks again above it, up to settle_rev (see src/server/graph/sync.ts).
alter table graph_sync add column if not exists mark_rev bigint;
alter table graph_sync add column if not exists settle_rev bigint;
alter table graph_sync add column if not exists settle_at bigint not null default 0;
