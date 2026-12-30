-- The switch of Vínculos did nothing until now, so whoever has it off has been using them: it
-- starts on, and from here on it works.
update app_plugin set enabled = true where id = 'vinculos';
-- An extension without its row is on. Git was the only one that took it as off.
insert into app_plugin (id, name, description, enabled, built_in) values
  ('git', 'Git', 'Sincronizar portafolios con un repositorio de GitHub o GitLab', false, true)
on conflict (id) do nothing;
