-- The modules of the documents and the service desk get a switch, on for everybody: nothing changes
-- until an administrator turns one off.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('tablas', 'Tablas y formularios', 'Tablas, gráficos y formularios', true, true),
  ('aplicaciones', 'Aplicaciones', 'Páginas sobre los datos de las tablas', true, true),
  ('office', 'Office', 'Editar documentos, hojas de cálculo y presentaciones', true, true),
  ('firmas', 'Firmas', 'Pedir firmas y firmar documentos PDF', true, true),
  ('dibujos', 'Dibujos', 'Dibujos de Excalidraw', true, true),
  ('descubrimiento', 'Descubrimiento', 'Temas, espacios inteligentes y sugerencias', true, true),
  ('mesa', 'Mesa de ayuda', 'Solicitudes de personas sin cuenta en los proyectos', true, true)
on conflict (id) do nothing;

-- To create and change. What is shared is read as before, by the sharing alone.
insert into app_permission (key, label, description, area, sort) values
  ('tables.use', 'Tablas', 'Crear y cambiar tablas y formularios', 'Herramientas', 60),
  ('apps.use', 'Aplicaciones', 'Crear, cambiar y publicar aplicaciones', 'Herramientas', 61),
  ('office.use', 'Office', 'Crear y editar documentos de Office', 'Herramientas', 62),
  ('signatures.use', 'Firmas', 'Pedir firmas y firmar', 'Herramientas', 63),
  ('drawings.use', 'Dibujos', 'Crear y cambiar dibujos', 'Herramientas', 64),
  ('latex.use', 'LaTeX', 'Crear, cambiar y compilar documentos LaTeX', 'Herramientas', 65),
  ('discovery.use', 'Descubrimiento', 'Temas, espacios inteligentes y sugerencias', 'Herramientas', 66)
on conflict (key) do nothing;

-- Whoever is of another instance may have them too (0094): they edit what is shared with them.
alter table app_role_permission drop constraint if exists guest_role_limit;
alter table app_role_permission add constraint guest_role_limit check (
  role_id not like 'guest:%' or permission_key in (
    'notes.read', 'notes.create', 'notes.edit', 'notes.delete', 'files.upload', 'files.download',
    'graph.view', 'calendar.use', 'chat.use', 'calls.use', 'tables.use', 'apps.use', 'office.use',
    'signatures.use', 'drawings.use', 'latex.use', 'discovery.use'
  )
);

-- All of it asked for notes.read, and goes on asking for what it did: nobody gains nor loses anything.
insert into app_role_permission (role_id, permission_key)
select r.role_id, p.key from app_role_permission r
cross join (values ('tables.use'), ('apps.use'), ('office.use'), ('signatures.use'), ('drawings.use'),
  ('latex.use'), ('discovery.use')) as p (key)
where r.permission_key = 'notes.read'
on conflict do nothing;

-- When the service desk was off: its clocks do not count that time.
create table if not exists desk_pause (
  from_at bigint primary key,
  to_at bigint
);

-- In the database, as the clocks are (0126), so that no way of switching has to remember it.
create or replace function desk_paused() returns trigger as $$
declare
  now_at bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if exists (select 1 from app_plugin where id in ('mesa', 'proyectos') and not enabled) then
    if not exists (select 1 from desk_pause where to_at is null) then
      insert into desk_pause (from_at) values (now_at) on conflict (from_at) do update set to_at = null;
    end if;
  elsif exists (select 1 from desk_pause where to_at is null) then
    update desk_pause set to_at = now_at where to_at is null;
    update desk_clock set look_at = 0 where running;
  end if;
  return null;
end $$ language plpgsql;
drop trigger if exists desk_paused on app_plugin;
create trigger desk_paused after insert or update or delete on app_plugin
  for each statement execute function desk_paused();
-- Where the projects are off now, from now.
insert into desk_pause (from_at)
select (extract(epoch from clock_timestamp()) * 1000)::bigint
where exists (select 1 from app_plugin where id in ('mesa', 'proyectos') and not enabled);
