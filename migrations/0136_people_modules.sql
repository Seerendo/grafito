-- Calendario, Chat, API REST, Asistentes and WebDAV get a switch, on for everybody: nothing changes
-- until an administrator turns one off.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('calendario', 'Calendario', 'Calendarios, eventos y avisos', true, true),
  ('chat', 'Chat', 'Conversaciones, grupos y canales', true, true),
  ('api', 'API REST', 'Programas que usan Grafito', true, true),
  ('asistentes', 'Asistentes (MCP)', 'Asistentes que leen y escriben por MCP', true, true),
  ('webdav', 'WebDAV', 'Los documentos como un disco', true, true)
on conflict (id) do nothing;

update app_permission set label = 'API REST',
  description = 'Usar Grafito desde programas con un token personal'
where key = 'api.use';
insert into app_permission (key, label, description, area, sort)
select 'mcp.use', 'Asistentes (MCP)', 'Conectar asistentes con un token personal', area, sort
from app_permission where key = 'api.use'
on conflict (key) do nothing;
insert into app_permission (key, label, description, area, sort)
select 'webdav.use', 'WebDAV', 'Abrir sus documentos como un disco', area, sort
from app_permission where key = 'api.use'
on conflict (key) do nothing;

-- Nobody gains nor loses anything: one key opened both the API and the assistants, and WebDAV asked
-- for none. Whoever comes from another instance has no password nor token here, which is what a
-- disk needs, and their roles may not have it (0094).
insert into app_role_permission (role_id, permission_key)
select role_id, 'mcp.use' from app_role_permission where permission_key = 'api.use'
on conflict do nothing;
insert into app_role_permission (role_id, permission_key)
select id, 'webdav.use' from app_role where id not like 'guest:%'
on conflict do nothing;
