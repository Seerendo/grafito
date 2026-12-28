-- People are found by any of their names, in any order, with or without accents: «oscar paredes»
-- finds «Óscar Guillermo Paredes». The names are only read; the indexes keep it quick with a million.
create extension if not exists pg_trgm;
create or replace function people_key(name text) returns text as $$
  select translate(lower(name), 'áàâäãåéèêëíìîïóòôöõúùûüñçý', 'aaaaaaeeeeiiiiooooouuuuncy')
$$ language sql immutable parallel safe;

create index if not exists user_name_key_trgm on "user" using gin (people_key(name) gin_trgm_ops);
create index if not exists app_user_role_login_key_trgm on app_user_role
  using gin (people_key(login_name) gin_trgm_ops);
