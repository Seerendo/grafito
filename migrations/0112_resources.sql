-- Projects & Tracker, phase 7 (docs/PROJECTS-SCHEDULING.md, 6): who sees the load of the people of the
-- organizations they run, and who also keeps their calendars. Nobody has them until a role is given them.
insert into app_permission (key, label, description, area, sort) values
  ('resources.view', 'Ver la carga', 'La carga de trabajo de las personas de las organizaciones que administra', 'Proyectos', 83),
  ('resources.manage', 'Llevar calendarios', 'Lo mismo, y cambiar los horarios y las ausencias de esas personas', 'Proyectos', 84)
on conflict (key) do nothing;

-- How much of each day a person keeps for other things: support, meetings.
alter table work_calendar add column if not exists reserved_percent smallint not null default 0
  check (reserved_percent between 0 and 90);
