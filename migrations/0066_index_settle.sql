-- A revision is reserved before its document is written, so one saved at the same moment as others
-- can appear below a revision the indexing pass already read. The mark (rev) now follows a minute
-- behind (server/index/mark.ts): settle_rev is the revision it moves to next, seen at settle_at,
-- and read_rev the last one read, to take new changes before looking again at the recent ones.
alter table index_state add column if not exists settle_rev bigint;
alter table index_state add column if not exists settle_at bigint not null default 0;
alter table index_state add column if not exists read_rev bigint not null default -1;
