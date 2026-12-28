-- A saved view can also be the template of a report: its question and what it adds up.

alter table work_view drop constraint if exists work_view_kind_check;
alter table work_view add constraint work_view_kind_check
  check (kind in ('list', 'table', 'board', 'timeline', 'report'));
