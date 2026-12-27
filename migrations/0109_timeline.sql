-- A saved view can also be a timeline: the same question, drawn in time.

alter table work_view drop constraint if exists work_view_kind_check;
alter table work_view add constraint work_view_kind_check
  check (kind in ('list', 'table', 'board', 'timeline'));
