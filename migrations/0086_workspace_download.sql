-- Whether what is in a folder of a workspace may be downloaded (src/server/workspace-download.ts).
-- user_id is empty for everybody. It covers everything inside the folder until another one says
-- something else; without a row, whoever can read something may download it, as before.
create table if not exists workspace_download (
  owner_id text not null,
  portfolio_id text not null,
  user_id text not null default '',
  allowed boolean not null,
  primary key (owner_id, portfolio_id, user_id)
);
