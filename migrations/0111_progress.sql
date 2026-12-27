-- Projects & Tracker, phase 7 (docs/PROJECTS-SCHEDULING.md, 5.1 and 5.2): how far a project is.
-- The method is the project's; the figure is worked out when it is read, never stored.
alter table project
  add column if not exists progress_method text not null default 'packages'
    check (progress_method in ('packages', 'weighted', 'effort', 'deliverables', 'manual')),
  -- Of the manual method: what was written, who wrote it and when. Null: nothing yet.
  add column if not exists progress_manual smallint check (progress_manual between 0 and 100),
  add column if not exists progress_by text references "user"(id) on delete set null,
  -- Kept when the account goes, as comments keep theirs.
  add column if not exists progress_by_name text not null default '',
  add column if not exists progress_at bigint;

-- A package's own progress, as its people write it; finished, it counts as 100 and keeps this.
alter table work_package
  add column if not exists progress smallint not null default 0 check (progress between 0 and 100),
  add column if not exists weight integer not null default 1 check (weight between 0 and 10000);
