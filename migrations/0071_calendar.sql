-- Calendars. Each person has their own (one is made the first time they open it) and may share
-- them with people and organizations. Each workspace has one for its organization: everyone in
-- it sees it, whoever runs the workspace manages it and says who else schedules in it.
insert into app_permission (key, label, description, area, sort) values
  ('calendar.use', 'Usar', 'Tener calendarios, compartirlos y ver los de su organización', 'Calendario', 75)
on conflict (key) do nothing;

insert into app_role_permission (role_id, permission_key) values
  ('admin', 'calendar.use'),
  ('miembro', 'calendar.use')
on conflict do nothing;

create table if not exists calendar (
  id text primary key,
  owner_id text references "user"(id) on delete cascade,
  org_id text unique references app_org(id) on delete cascade,
  -- Of an organization's calendar, empty: it goes by the organization's name.
  name text not null default '',
  color text not null default '',
  created_at bigint not null,
  check ((owner_id is null) <> (org_id is null))
);
create index if not exists calendar_owner on calendar (owner_id) where owner_id is not null;

create table if not exists calendar_user_grant (
  calendar_id text not null references calendar(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  access text not null check (access in ('read', 'edit')),
  granted_at bigint not null,
  primary key (calendar_id, user_id)
);
create index if not exists calendar_user_grant_user on calendar_user_grant (user_id);

create table if not exists calendar_org_grant (
  calendar_id text not null references calendar(id) on delete cascade,
  org_id text not null references app_org(id) on delete cascade,
  access text not null check (access in ('read', 'edit')),
  granted_at bigint not null,
  primary key (calendar_id, org_id)
);
create index if not exists calendar_org_grant_org on calendar_org_grant (org_id);

-- What each person shows, and in what color: also the calendars of their mail accounts (by
-- their mail_calendar id) and «scheduled», their mail waiting to go out.
create table if not exists calendar_pref (
  user_id text not null references "user"(id) on delete cascade,
  calendar_id text not null,
  shown boolean not null,
  color text not null default '',
  primary key (user_id, calendar_id)
);

create table if not exists calendar_event (
  id text primary key,
  calendar_id text not null references calendar(id) on delete cascade,
  kind text not null default 'event' check (kind in ('event', 'reminder')),
  title text not null,
  description text not null default '',
  location text not null default '',
  all_day boolean not null default false,
  start_at bigint not null,
  end_at bigint not null,
  -- The days as written, the end not included. The hours are those of time_zone.
  start_date text not null,
  end_date text not null,
  time_zone text not null,
  -- iCalendar RRULE; the days taken out of the series, separated by commas.
  rule text,
  excluded text not null default '',
  -- When its last repetition ends; null: never.
  last_at bigint,
  -- It repeats or lasts more than a month: read apart, so a view of a few days does not read
  -- a calendar's whole past.
  spans boolean not null default false,
  -- One day of a series changed on its own: the series, and the day it takes the place of.
  series_id text references calendar_event(id) on delete cascade,
  occurrence text,
  done_at bigint,
  alert_minutes integer,
  alert_mail boolean not null default false,
  next_alert_at bigint,
  created_by text references "user"(id) on delete set null,
  created_by_name text not null default '',
  updated_by_name text not null default '',
  created_at bigint not null,
  updated_at bigint not null,
  version integer not null default 1
);
create index if not exists calendar_event_start on calendar_event (calendar_id, start_at);
create index if not exists calendar_event_spans on calendar_event (calendar_id, last_at) where spans;
create index if not exists calendar_event_series on calendar_event (series_id)
  where series_id is not null;
create index if not exists calendar_event_alert on calendar_event (next_alert_at)
  where next_alert_at is not null;
create index if not exists calendar_event_author on calendar_event (created_by, created_at desc)
  where created_by is not null;

insert into calendar (id, org_id, created_at)
select gen_random_uuid()::text, w.org_id, (extract(epoch from now()) * 1000)::bigint from workspace w
on conflict (org_id) do nothing;

create or replace function workspace_calendar() returns trigger as $$
begin
  insert into calendar (id, org_id, created_at)
  values (gen_random_uuid()::text, new.org_id, (extract(epoch from now()) * 1000)::bigint)
  on conflict (org_id) do nothing;
  return new;
end;
$$ language plpgsql;
drop trigger if exists workspace_calendar on workspace;
create trigger workspace_calendar after insert on workspace
  for each row execute function workspace_calendar();

-- Mail written now to go out later, by the mail-sync worker.
create table if not exists mail_scheduled (
  id text primary key,
  user_id text not null references "user"(id) on delete cascade,
  account_id text not null references mail_account(id) on delete cascade,
  subject text not null default '',
  recipients text not null default '',
  -- What the compose window sent (server/mail/compose.ts, SendInput).
  payload text not null,
  message_id text not null,
  send_at bigint not null,
  state text not null default 'waiting'
    check (state in ('waiting', 'sending', 'sent', 'failed', 'cancelled')),
  -- When a failed try is made again.
  retry_at bigint,
  attempts integer not null default 0,
  error text not null default '',
  -- The person was told it could not go out.
  seen boolean not null default false,
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists mail_scheduled_due on mail_scheduled ((coalesce(retry_at, send_at)))
  where state = 'waiting';
create index if not exists mail_scheduled_running on mail_scheduled (updated_at)
  where state = 'sending';
create index if not exists mail_scheduled_user on mail_scheduled (user_id, send_at);
