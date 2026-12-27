-- Only relationships declared on creation. Trashing hides both directions, purge removes the edge.
create table if not exists vault_derivation (
  user_id text not null,
  child text not null,
  parent text not null,
  primary key(user_id,child),
  check (child <> parent),
  foreign key(user_id,child) references vault_doc(user_id,id) on delete cascade,
  foreign key(user_id,parent) references vault_doc(user_id,id) on delete cascade
);
create index if not exists derivation_parent on vault_derivation(user_id,parent);
