-- Projects & Tracker, phase 8 (docs/PROJECTS-SCHEDULING.md, 10): versions to plan with, and their notes.
-- A target date warns and moves nothing; the progress is worked out when it is read, never stored.
alter table project_version
  add column if not exists description text not null default '',
  add column if not exists start_date date,
  -- Who answers for it; the account may go, the version stays.
  add column if not exists owner_id text references "user"(id) on delete set null,
  -- The release notes, in Markdown, as written: a draft is only proposed.
  add column if not exists notes text not null default '',
  -- Raised on each save, so two people editing it do not overwrite each other.
  add column if not exists version integer not null default 1;
