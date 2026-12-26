-- The colour of a folder; empty is the usual one (src/domain/vault/folder-colors.ts).
alter table vault_portfolio add column if not exists color text not null default '';
