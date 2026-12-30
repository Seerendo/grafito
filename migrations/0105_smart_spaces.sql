-- A named query belongs to its creator. No copies of documents, result IDs or sharing grants.
create table if not exists smart_space (
  owner_id text not null references "user"(id) on delete cascade,
  id text not null,
  name text not null,
  query text not null,
  topic boolean not null,
  revision int not null default 1,
  primary key(owner_id,id)
);
create unique index if not exists smart_space_name on smart_space(owner_id,lower(name));
