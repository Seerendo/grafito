-- A saved view can also be the design of a report on paper: its parts, their order and its sheets.

alter table work_view drop constraint if exists work_view_kind_check;
alter table work_view add constraint work_view_kind_check
  check (kind in ('list', 'table', 'board', 'timeline', 'report', 'paper'));
