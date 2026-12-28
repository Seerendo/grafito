-- Projects & Tracker: care of the service desk and of the imports (docs/PROJECTS-ENGINE.md, 6.12 and 6.13).

-- The subject as it was asked: the project may change the title of the package for itself.
alter table desk_ticket add column if not exists asked_title text;

-- The mailbox an address reaches, whichever way it is written, for the limit of confirmations.
alter table desk_confirm add column if not exists mailbox text;
create index if not exists desk_confirm_mailbox on desk_confirm (queue_id, mailbox, created_at);

-- What was kept of what a mail had attached, for the limit of a day.
alter table desk_mail add column if not exists bytes bigint not null default 0;

-- In the trash a clock stands still, as when closed; and one that was closed with no answer waits
-- for it again when it is opened, whether or not it was looked at meanwhile.
create or replace function desk_clock_state() returns trigger as $$
begin
  if not exists (select 1 from desk_ticket where package_id = new.id) then return null; end if;
  if old.status_id is distinct from new.status_id
    or (old.closed_at is null) is distinct from (new.closed_at is null)
    or (old.deleted_at is null) is distinct from (new.deleted_at is null) then
    insert into desk_state (package_id, at, status_id, closed)
    values (new.id, (extract(epoch from clock_timestamp()) * 1000)::bigint, new.status_id,
      new.closed_at is not null or new.deleted_at is not null);
  end if;
  update desk_clock c set look_at = 0
  where c.package_id = new.id and (not c.ended or (new.closed_at is null and (c.kind = 'solve'
    or exists (select 1 from desk_ticket t where t.package_id = new.id and t.first_reply_at is null))));
  return null;
end $$ language plpgsql;

-- Turns in a row that ended in something nobody expected: past a few, the import stops and says so.
alter table work_import add column if not exists failures integer not null default 0;
-- One that could not be read is over: its key is not kept, and its rows go after a month as those of
-- the others.
update work_import set secret = null, finished_at = coalesce(finished_at, created_at)
where state = 'failed';
