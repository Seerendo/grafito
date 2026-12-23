-- A published application: a link anyone opens without an account. What is seen is the design as it
-- was when it was published, so changing the application publishes nothing by itself. The rows are
-- read from the tables each time.
create table if not exists app_link (
  owner_id text not null,
  doc_id text not null,
  public_token text not null,
  -- The pages, as in data_meta.layout.
  design text not null,
  opened_at bigint not null,
  published_at bigint not null,
  expires_at bigint,
  primary key (owner_id, doc_id)
);
create unique index if not exists app_link_token on app_link (public_token);
