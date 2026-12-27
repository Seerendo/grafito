-- Projects & Tracker, phase 9: what each person wants to be told of their work, and where.
-- Without a row, the bell and no mail.
create table if not exists work_notice_choice (
  user_id text not null references "user"(id) on delete cascade,
  kind text not null,
  bell boolean not null,
  mail text not null check (mail in ('none', 'now', 'daily')),
  primary key (user_id, kind)
);

-- What waits to go by mail. Only which package it is: its title and whether they may still see it
-- are asked when it is sent.
create table if not exists work_mail (
  id bigint generated always as identity primary key,
  user_id text not null references "user"(id) on delete cascade,
  package_id text references work_package(id) on delete cascade,
  project_id text not null references project(id) on delete cascade,
  notice text not null,
  actor_name text not null default '',
  daily boolean not null,
  at bigint not null
);
create index if not exists work_mail_user on work_mail (user_id, daily, at);

-- What was told once and is not told again: a date that came, or the summary of a day.
create table if not exists work_told (
  user_id text not null references "user"(id) on delete cascade,
  key text not null,
  at bigint not null,
  primary key (user_id, key)
);
