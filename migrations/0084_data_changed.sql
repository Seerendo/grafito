-- When the pages of an application, or the views and charts of a table, were last changed: the
-- document itself does not change with them, and the file retention would take it for untouched.
-- What was made before this counts from now.
alter table data_meta add column if not exists changed_at bigint not null default 0;
update data_meta set changed_at = (extract(epoch from now()) * 1000)::bigint
where layout <> '' and changed_at = 0;
