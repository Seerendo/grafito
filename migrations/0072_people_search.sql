-- Finding whom to share with, by a piece of their name or login, and the first names of the
-- list, without reading everybody.
create extension if not exists pg_trgm;
create index if not exists user_name_order on "user" (name);
create index if not exists user_name_trgm on "user" using gin (lower(name) gin_trgm_ops);
create index if not exists app_user_role_login_trgm on app_user_role
  using gin (lower(login_name) gin_trgm_ops);
