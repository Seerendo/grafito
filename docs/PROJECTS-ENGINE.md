# Projects & Tracker: the work engine

> Part of [Projects & Tracker: design](PROJECTS-DESIGN.md), Phase 0 (2026-12-27). Data, permissions, workflows, tracker, REST, MCP and threats.
> Where it differs from the design, the design decides.

Phase 0 design note. Read on commit `838abd7`, branch `main`, 2026-12-27; the last migration is
`0102_federation_update.sql`. **Everything marked «new» does not exist yet.** Scheduling, calendars,
capacity, hours, baselines, progress and Gantt are in [scheduling](PROJECTS-SCHEDULING.md); here only what they need
from a package (§2.7).

The phases are those of the assignment (§74): 1 projects, 2 packages, 3 tracker and workflows, 4 views.

**What was run, and what was not.** The SQL of §2 was applied twice over the 102 real migrations in
PGLite (PostgreSQL 18.3), in memory and outside the repository, and the rules marked ✔ were checked
there. The timings of §2.5 come from the same place: they compare options, they do not promise what a
server does. Nothing was run on PostgreSQL 16, nor with several connections at once: PGLite has one.

## 0. What the repository decides for us

| Fact                                                                                                                                                 | Where                                                                                                    | What follows                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| A permission is a key in `app_permission`, given by role; `PERMISSION` repeats those the code uses                                                   | `migrations/0005_access.sql`, `src/domain/permissions.ts`                                                | Three new keys (§3.1)                                |
| Ids are `text`; times are `bigint` milliseconds in the newer tables                                                                                  | `0071_calendar.sql`, `0076_chat.sql`                                                                     | Same here                                            |
| An extension **without a row in `app_plugin` counts as on**                                                                                          | `extensionChosen`, `src/server/extensions.ts`                                                            | The migration must insert its row, off               |
| `usePluginEnabled` says «on» while it does not know; `usePluginActive` says «off»                                                                    | `src/app/plugins.ts`                                                                                     | The interface uses `usePluginActive`                 |
| Whoever is in an organization reaches what is given to the ones above it                                                                             | `readCalendars` in `src/server/calendar.ts`; `orgMemberIds` in `src/server/workspace.ts`                 | Same recursion in `project_access`                   |
| System administrators pass every workspace and organization calendar, never a personal one                                                           | `isSystemAdmin` in `src/server/profile.ts`; `administered` in `calendar.ts`                              | Same rule for projects                               |
| Classification marks **folders**; its policy says what a level allows (`publicLink`, `mcp`, `download`, `index`, `outside`). It never says who reads | `src/domain/classification.ts`, `src/server/classification.ts`                                           | The same levels and policy, on projects and packages |
| An edit carries the version it was made on                                                                                                           | `calendar_event.version`, `src/server/calendar-events.ts`                                                | Extended to compare by field (§6.1)                  |
| A counter in the parent row numbers its children                                                                                                     | `chat_conversation.last_seq`                                                                             | Same for `MPI-0042`                                  |
| A link to a document keeps no title; each reader is told it if they may open it                                                                      | `viewItems` in `src/server/chat-items.ts`                                                                | Same for linked documents                            |
| Documents change owner and id when transferred, and leave rows to purge                                                                              | `WITH_DOCUMENT` in `src/server/transfer.ts`; the purge in `src/server/vault.ts`                          | Two existing lists need `work_document`              |
| `doc_comment` belongs to a document and keeps only the last 500                                                                                      | `src/server/comments.ts`                                                                                 | Not reusable: comments get their own table           |
| A data table holds at most 20,000 rows, without a permission per row                                                                                 | `MAX_ROWS` in `src/domain/vault/table.ts`                                                                | Packages are not a `.tabla`                          |
| A version of a document may go: 200 are kept                                                                                                         | `KEEP` in `src/server/history.ts`                                                                        | Evidence must hold on to its version (§2.6)          |
| People of other instances have a closed list of permissions, in the code and in a database check                                                     | `GUEST_PERMISSIONS`, `src/domain/federation/guests.ts`; `guest_role_limit`, `0094_federation_people.sql` | They stay out of projects until somebody decides it  |

## 1. Domain model

One table of work packages. A task, a bug, a risk, a phase and a milestone are rows of
`work_package`; what changes is their **type**, which brings the form, the workflow and how it is
planned. Projects, the tracker, «Mis tareas» and Kanban are queries over that table.

```mermaid
erDiagram
  app_org ||--o{ project : owns
  project ||--o{ project : "parent of"
  project ||--|{ project_code : "is or was called"
  project ||--o{ project_member : has
  project_role ||--o{ project_member : "says how far"
  user ||--o{ project_member : is
  work_team ||--o{ project_member : is
  app_org ||--o{ project_member : is
  app_org ||--o{ work_team : has
  work_team ||--o{ work_team_member : has
  user ||--o{ work_team_member : is
  work_flow ||--|{ work_flow_version : "is published as"
  work_flow ||--o{ work_type : governs
  project ||--o{ project_type : uses
  work_type ||--o{ project_type : "is used as"
  work_flow_version ||--o{ project_type : "is in force in"
  project_type ||--o{ work_package : types
  work_package ||--o{ work_package : "parent of"
  work_package ||--o{ work_alias : "was called"
  work_package ||--o{ work_person : involves
  work_package ||--o{ work_relation : "related to"
  work_package ||--o{ work_comment : has
  work_package ||--o{ work_change : "has history"
  work_package ||--o{ work_approval : "waits for"
  work_package ||--o{ work_document : cites
  work_package ||--o{ work_file : holds
  work_type ||--o{ work_type_field : "has a form of"
  work_field ||--o{ work_type_field : "is in"
  project_version ||--o{ work_package : "found in, aimed at"
  project ||--o{ work_view : "is seen as"
```

| Concept                                                     | How                                                                                                          | Why                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Portfolio, program, project, subproject                     | `project.kind` and `parent_id`. A subproject is a project inside a project                                   | One table, one list of members, one access rule          |
| Phase, milestone, deliverable                               | Types of package                                                                                             | They have dates, people and dependencies like the rest   |
| Members                                                     | `project_member`: a person, a team or a whole organization, with a role. Several roles add up                | «Developer and QA» is two rows                           |
| Teams                                                       | **New** `work_team`, inside an organization                                                                  | See below                                                |
| States, priorities, severities, resolutions, project states | One catalogue, `work_choice`, told apart by `kind`. A state has a `category` (open, active, done, cancelled) | The code asks for the category, never the name           |
| Author, assignee, responsible, team                         | Columns of the package: one of each                                                                          | They are filters and columns of every view               |
| Collaborators, reviewers, approvers, watchers               | `work_person`: many of each                                                                                  |                                                          |
| Relations                                                   | `work_relation`, one row per pair, read both ways («blocks» / «blocked by»). Parent is a column              | No pair of rows that can disagree                        |
| Scheduling dependencies                                     | Table of [scheduling](PROJECTS-SCHEDULING.md); the package page shows them beside the relations              | They need a type, a lag and no cycles; «causes» does not |
| Versions                                                    | `project_version` (phase 3)                                                                                  | A bug needs «found in» and «fixed in»                    |
| Sprints                                                     | `project_sprint` and `work_package.sprint_id`, phase 8. Not created now                                      | Additive later                                           |
| Saved views and boards                                      | `work_view`: a query and how it is shown                                                                     | A board is a view with columns                           |
| Templates                                                   | A project with `template = true`, and a copy function                                                        | No second model to maintain                              |

**Why teams are new.** Using `app_org` as a team would give access nobody asked for. Joining an
organization opens its workspace, its calendar and, through the trigger `space_chat_joined`
(`0079_notices.sql`), its chat channel; joining one below also joins those above (`setOrgMember`,
`src/server/orgs.ts`); and only `orgs.manage` may do it. A team is a list of people who can be made a
member of a project at once. Being in it gives nothing else, and leaving the organization ends it ✔.

**Hierarchy rules**, checked on the server:

- A portfolio goes at the top or in a portfolio; a program at the top or in a portfolio; a project anywhere.
- No cycles: the move takes one advisory lock and walks up the parents. `orgs.ts` has the same problem
  and `wouldCycle` (`src/domain/orgs.ts`) already solves it.
- **Access does not come down from the parent.** Making a subproject offers to copy the members.
- A project with others inside is not deleted ✔.
- What a parent adds up counts each package once, and only in projects the reader reaches (§3.5).

## 2. Tables

Additive and repeatable (`if not exists`, `on conflict do nothing`), as the rest of `migrations/`.
**The next free number is 0103.** If another change takes it first, these shift.

| Migration (new)       | Phase | Holds                                                                                                    |
| --------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| `0103_projects.sql`   | 1     | Extension row, permissions, catalogue, roles, projects, codes, teams, members, history, `project_access` |
| `0104_work.sql`       | 2     | Flows, types, packages, aliases, people, relations, comments, document links                             |
| `0105_tracker.sql`    | 3     | Custom fields, versions, approvals, files, evidence, reserved packages                                   |
| `0106_work_views.sql` | 4     | Saved views and boards                                                                                   |

Flows are in phase 2 on purpose. There is one, «Simple», with every move allowed, and packages change
state through the same function from the first day. Phase 3 adds the editor, not a second way.

### 2.1 Phase 1: `0103_projects.sql`

```sql
insert into app_plugin (id, name, description, enabled, built_in) values
  ('proyectos', 'Proyectos', 'Proyectos, tareas e incidencias', false, true) on conflict (id) do nothing;
insert into app_permission (key, label, description, area, sort) values
  ('projects.use', 'Usar', 'Entrar en los proyectos en los que participa', 'Proyectos', 80),
  ('projects.create', 'Crear', 'Crear proyectos y dirigirlos', 'Proyectos', 81),
  ('projects.admin', 'Configurar', 'Equipos, tipos, estados, flujos, campos y roles de proyecto', 'Proyectos', 82)
on conflict (key) do nothing;
insert into app_role_permission (role_id, permission_key) values
  ('admin', 'projects.use'), ('admin', 'projects.create'), ('admin', 'projects.admin'),
  ('miembro', 'projects.use') on conflict do nothing;
-- Every list an administrator edits: states, priorities... One table, told apart by kind.
create table if not exists work_choice (
  id text primary key,
  kind text not null check (kind in ('project_state', 'status', 'priority', 'severity', 'resolution')),
  name text not null, color text not null default '', position integer not null default 0,
  -- Of a state: what it means to the code, whatever it is called.
  category text check (category in ('open', 'active', 'done', 'cancelled')),
  archived boolean not null default false,
  check ((kind in ('status', 'project_state')) = (category is not null))
);
create table if not exists project_role (
  id text primary key, name text not null unique,
  level smallint not null check (level between 1 and 3), -- 1 read, 2 work, 3 manage
  position integer not null default 0, archived boolean not null default false
);
insert into project_role (id, name, level, position) values
  ('direccion', 'Dirección', 3, 0), ('integrante', 'Integrante', 2, 1),
  ('calidad', 'Calidad', 2, 2), ('lectura', 'Lectura', 1, 3) on conflict (id) do nothing;
create table if not exists project (
  id text primary key, org_id text not null references app_org(id) on delete restrict,
  parent_id text references project(id) on delete restrict,
  kind text not null default 'project' check (kind in ('portfolio', 'program', 'project')), name text not null,
  description text not null default '', goals text not null default '', scope text not null default '',
  state_id text not null references work_choice(id), priority_id text references work_choice(id),
  lead_id text references "user"(id) on delete set null,
  visibility text not null default 'members' check (visibility in ('members', 'org')),
  level text not null default 'internal' check (level in ('public', 'internal', 'confidential', 'restricted')),
  start_date date, end_date date, labels text[] not null default '{}', template boolean not null default false,
  modules jsonb not null default '{}'::jsonb, last_number bigint not null default 0,
  created_by text references "user"(id) on delete set null, created_by_name text not null default '',
  created_at bigint not null, updated_at bigint not null, archived_at bigint,
  version integer not null default 1, check (parent_id is distinct from id), check (end_date >= start_date)
);
create index if not exists project_org on project (org_id);
-- The organizations that may have projects; none written: all of them.
create table if not exists project_org_enabled (
  org_id text primary key references app_org(id) on delete cascade
);
create index if not exists project_parent on project (parent_id) where parent_id is not null;
-- MPI, FHIR... A code is never given to another project, not even when its own is deleted.
create table if not exists project_code (
  code text primary key check (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  project_id text references project(id) on delete set null, current boolean not null default true,
  created_at bigint not null
);
create unique index if not exists project_code_current on project_code (project_id)
  where current and project_id is not null;
create table if not exists work_team (
  id text primary key, org_id text not null references app_org(id) on delete cascade, name text not null,
  lead_id text references "user"(id) on delete set null, created_at bigint not null, archived_at bigint
);
create unique index if not exists work_team_name on work_team (org_id, lower(name));
create table if not exists work_team_member (
  team_id text not null references work_team(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade, added_at bigint not null,
  primary key (team_id, user_id)
);
create index if not exists work_team_member_user on work_team_member (user_id);
create table if not exists project_member (
  id text primary key, project_id text not null references project(id) on delete cascade,
  role_id text not null references project_role(id), user_id text references "user"(id) on delete cascade,
  team_id text references work_team(id) on delete cascade, org_id text references app_org(id) on delete cascade,
  added_at bigint not null, check (num_nonnulls(user_id, team_id, org_id) = 1)
);
create unique index if not exists project_member_one
  on project_member (project_id, role_id, coalesce(user_id, team_id, org_id));
create index if not exists project_member_user on project_member (user_id) where user_id is not null;
create index if not exists project_member_team on project_member (team_id) where team_id is not null;
create index if not exists project_member_org on project_member (org_id) where org_id is not null;
-- What happened in a project. It is only added to; see work_change_kept.
create table if not exists work_change (
  id bigint generated always as identity primary key,
  project_id text not null references project(id) on delete cascade, at bigint not null,
  actor_id text references "user"(id) on delete set null, actor_name text not null default '',
  via text not null default 'web' check (via in ('web', 'api', 'mcp', 'rule', 'git', 'import')),
  kind text not null,
  -- [{field, from, to}]
  changes jsonb not null default '[]'::jsonb
);
create index if not exists work_change_project on work_change (project_id, id desc);
create or replace function work_change_kept() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    -- Only with its project or its package, never by itself.
    if pg_trigger_depth() < 2 then raise exception 'work_change is only added to'; end if;
    return old;
  end if;
  -- The account went away, or somebody took out what should never have been written.
  if (to_jsonb(new) - 'actor_id' - 'project_id') = (to_jsonb(old) - 'actor_id' - 'project_id')
    or (new.kind = 'redacted' and new.changes = '[]'::jsonb and new.id = old.id and new.at = old.at)
  then return new; end if;
  raise exception 'work_change is only added to';
end;
$$ language plpgsql;
drop trigger if exists work_change_kept on work_change;
create trigger work_change_kept before update or delete on work_change
  for each row execute function work_change_kept();
-- The projects a person reaches and how far: 1 read, 2 work, 3 manage. The only rule there is.
create or replace function project_access(person text)
returns table (project_id text, level integer) as $$
  with recursive mine(id) as (
    select m.org_id from app_org_member m where m.user_id = person
    union
    select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
  ),
  given(project_id, level) as (
    select m.project_id, r.level from project_member m join project_role r on r.id = m.role_id
      where m.user_id = person
    union all
    -- Whoever left the organization of a team is no longer of the team.
    select m.project_id, r.level from work_team_member t
      join work_team w on w.id = t.team_id and w.archived_at is null
      join mine on mine.id = w.org_id
      join project_member m on m.team_id = t.team_id join project_role r on r.id = m.role_id
      where t.user_id = person
    union all
    select m.project_id, r.level from mine join project_member m on m.org_id = mine.id
      join project_role r on r.id = m.role_id
    union all
    select p.id, 1 from mine join project p on p.org_id = mine.id where p.visibility = 'org'
    union all
    select p.id, 3 from project p where
      exists (select 1 from app_admin a where a.user_id = person)
      or exists (select 1 from app_user_role u where u.user_id = person and u.role_id = 'admin')
  )
  select g.project_id, max(g.level)::integer from given g group by g.project_id
$$ language sql stable;
```

The starting rows of `work_choice` (project states, priorities) and, in 0104, of states, severities,
types and the flow «Simple» are left out here; they are plain `insert … on conflict do nothing`.

### 2.2 Phase 2: `0104_work.sql`

```sql
create table if not exists work_flow (
  id text primary key, name text not null, archived boolean not null default false
);
-- A published version is never changed: another one is made.
create table if not exists work_flow_version (
  flow_id text not null references work_flow(id) on delete restrict, number integer not null,
  state text not null check (state in ('draft', 'published')), definition jsonb not null,
  author_name text not null default '', created_at bigint not null, published_at bigint,
  primary key (flow_id, number)
);
create unique index if not exists work_flow_draft on work_flow_version (flow_id) where state = 'draft';
create table if not exists work_type (
  id text primary key, name text not null, description text not null default '', icon text not null default '',
  color text not null default '',
  -- How it is planned; and whether the tracker lists it.
  planning text not null default 'work' check (planning in ('work', 'summary', 'milestone')),
  issue boolean not null default false, template text not null default '',
  flow_id text not null references work_flow(id), position integer not null default 0,
  archived boolean not null default false
);
-- The types a project uses, each on one version of its flow: every package of that type is on it.
create table if not exists project_type (
  project_id text not null references project(id) on delete cascade,
  type_id text not null references work_type(id), flow_id text not null, flow_number integer not null,
  primary key (project_id, type_id),
  foreign key (flow_id, flow_number) references work_flow_version(flow_id, number)
);
create table if not exists work_package (
  id text primary key, project_id text not null references project(id) on delete cascade,
  number bigint not null, type_id text not null, parent_id text, title text not null,
  description text not null default '', acceptance text not null default '',
  status_id text not null references work_choice(id), priority_id text references work_choice(id),
  severity_id text references work_choice(id), resolution_id text references work_choice(id),
  author_id text references "user"(id) on delete set null, author_name text not null default '',
  assignee_id text references "user"(id) on delete set null,
  responsible_id text references "user"(id) on delete set null,
  team_id text references work_team(id) on delete set null,
  -- Null: its project's. The stricter of the two counts.
  level text check (level in ('public', 'internal', 'confidential', 'restricted')), start_date date,
  end_date date, deadline date, labels text[] not null default '{}',
  -- Custom fields, by the id of the field.
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  position double precision not null default 0, created_at bigint not null, updated_at bigint not null,
  -- Set while its state is of the kind done or cancelled.
  closed_at bigint, deleted_at bigint, version integer not null default 1, unique (project_id, number),
  unique (project_id, id), foreign key (project_id, type_id) references project_type(project_id, type_id),
  foreign key (project_id, parent_id) references work_package(project_id, id) on delete set null (parent_id),
  check (parent_id is distinct from id), check (end_date >= start_date)
);
create index if not exists work_package_board on work_package (project_id, status_id, position)
  where deleted_at is null;
create index if not exists work_package_recent on work_package (project_id, updated_at desc, id)
  where deleted_at is null;
create index if not exists work_package_parent on work_package (project_id, parent_id)
  where parent_id is not null;
create index if not exists work_package_assignee on work_package (assignee_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_responsible on work_package (responsible_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_team on work_package (team_id, project_id)
  where closed_at is null and deleted_at is null;
create index if not exists work_package_author on work_package (author_id, updated_at desc)
  where deleted_at is null;
create index if not exists work_package_labels on work_package using gin (labels);
create index if not exists work_package_title on work_package using gin (lower(title) gin_trgm_ops);
-- The numbers a package had in other projects: they still lead to it.
create table if not exists work_alias (
  project_id text not null references project(id) on delete cascade, number bigint not null,
  package_id text not null references work_package(id) on delete cascade, primary key (project_id, number)
);
create index if not exists work_alias_package on work_alias (package_id);
create table if not exists work_person (
  package_id text not null references work_package(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role text not null check (role in ('collaborator', 'reviewer', 'approver', 'watcher')),
  added_at bigint not null, primary key (package_id, user_id, role)
);
create index if not exists work_person_user on work_person (user_id, role);
create table if not exists work_relation (
  id text primary key, from_id text not null references work_package(id) on delete cascade,
  to_id text not null references work_package(id) on delete cascade,
  kind text not null check (kind in ('blocks', 'relates', 'duplicates', 'implements', 'fixes',
  'verifies', 'replaces', 'causes', 'affects', 'requires', 'delivers')), note text not null default '',
  author_id text references "user"(id) on delete set null, created_at bigint not null,
  unique (from_id, to_id, kind), check (from_id <> to_id)
);
create index if not exists work_relation_to on work_relation (to_id, kind);
create table if not exists work_comment (
  id text primary key, package_id text not null references work_package(id) on delete cascade,
  reply_to text references work_comment(id) on delete set null,
  author_id text references "user"(id) on delete set null, author_name text not null default '',
  body text not null, created_at bigint not null, edited_at bigint, deleted_at bigint
);
create index if not exists work_comment_package on work_comment (package_id, created_at);
-- Documents and folders of Grafito, by their id: no title is kept, each reader is told it if they
-- may open it (as in chat messages, migration 0077).
create table if not exists work_document (
  id text primary key, project_id text not null references project(id) on delete cascade,
  package_id text references work_package(id) on delete cascade,
  owner_id text not null references "user"(id) on delete cascade,
  kind text not null check (kind in ('document', 'portfolio')), doc_id text not null,
  purpose text not null default 'reference' check (purpose in ('reference', 'evidence', 'deliverable')),
  added_by text references "user"(id) on delete set null, added_at bigint not null
);
create unique index if not exists work_document_one
  on work_document (project_id, coalesce(package_id, ''), owner_id, doc_id, purpose);
create index if not exists work_document_package on work_document (package_id) where package_id is not null;
create index if not exists work_document_doc on work_document (owner_id, doc_id);
alter table work_change add column if not exists package_id text references work_package(id) on delete cascade;
-- The version the change left the package in; null: it did not change its version.
alter table work_change add column if not exists version integer;
create unique index if not exists work_change_version on work_change (package_id, version)
  where version is not null;
create index if not exists work_change_package on work_change (package_id, id desc) where package_id is not null;
```

### 2.3 Phase 3: `0105_tracker.sql`

```sql
create table if not exists work_field (
  id text primary key, name text not null,
  type text not null check (type in ('text', 'long', 'integer', 'decimal', 'percent', 'money', 'date',
  'datetime', 'boolean', 'select', 'user', 'team', 'project', 'package', 'document', 'url', 'email', 'minutes')),
  multiple boolean not null default false, options jsonb not null default '{}'::jsonb,
  archived boolean not null default false
);
-- The form of a type; with a project, what that project adds or changes to it.
create table if not exists work_type_field (
  id text primary key, type_id text not null references work_type(id) on delete cascade,
  project_id text references project(id) on delete cascade, field_id text not null references work_field(id),
  section text not null default '', position integer not null default 0,
  required boolean not null default false, hidden boolean not null default false, shown_when jsonb
);
create unique index if not exists work_type_field_one
  on work_type_field (type_id, coalesce(project_id, ''), field_id);
create index if not exists work_package_fields on work_package using gin (fields jsonb_path_ops);
create table if not exists project_version (
  id text primary key, project_id text not null references project(id) on delete cascade, name text not null,
  state text not null default 'open' check (state in ('open', 'released', 'closed')), due_date date,
  released_at bigint, created_at bigint not null, unique (project_id, name)
);
alter table work_package add column if not exists found_version_id text references project_version(id) on delete set null;
alter table work_package add column if not exists target_version_id text references project_version(id) on delete set null;
create index if not exists work_package_target on work_package (target_version_id)
  where target_version_id is not null;
-- Only for its own people and who manages the project: a vulnerability not told yet.
alter table work_package add column if not exists reserved boolean not null default false;
create table if not exists work_approval (
  id text primary key, package_id text not null references work_package(id) on delete cascade,
  transition_id text not null, flow_id text not null, flow_number integer not null,
  -- The version of the package asked about: changed since, it has to be asked again.
  package_version integer not null, asked_by text references "user"(id) on delete set null,
  asked_at bigint not null,
  state text not null default 'waiting' check (state in ('waiting', 'approved', 'rejected', 'void')),
  ended_at bigint, foreign key (flow_id, flow_number) references work_flow_version(flow_id, number)
);
create unique index if not exists work_approval_waiting on work_approval (package_id) where state = 'waiting';
create table if not exists work_approval_vote (
  approval_id text not null references work_approval(id) on delete cascade, user_id text not null,
  user_name text not null default '', approves boolean not null, note text not null default '',
  at bigint not null, primary key (approval_id, user_id)
);
-- A screenshot or a log put in a package, as a file of a chat message (chat_file, 0077).
create table if not exists work_file (
  id text primary key, package_id text references work_package(id) on delete set null,
  comment_id text references work_comment(id) on delete set null,
  uploader_id text references "user"(id) on delete set null, storage_key text not null unique,
  name text not null, mime text not null default '', size bigint not null default 0, created_at bigint not null
);
create index if not exists work_file_package on work_file (package_id);
create index if not exists work_file_loose on work_file (created_at) where package_id is null;
-- Evidence of one version of a document.
alter table work_document add column if not exists version_id text;
alter table work_document add column if not exists sha256 text;
```

### 2.4 Phase 4: `0106_work_views.sql`

```sql
create table if not exists work_view (
  id text primary key,
  -- Null: over every project the person reaches.
  project_id text references project(id) on delete cascade,
  -- Null: of the project, for all in it.
  owner_id text references "user"(id) on delete cascade, name text not null,
  kind text not null check (kind in ('list', 'table', 'board')), query jsonb not null default '{}'::jsonb,
  layout jsonb not null default '{}'::jsonb, position integer not null default 0, updated_at bigint not null,
  version integer not null default 1, check (project_id is not null or owner_id is not null)
);
create index if not exists work_view_project on work_view (project_id) where project_id is not null;
create index if not exists work_view_owner on work_view (owner_id) where owner_id is not null;
```

### 2.5 Custom fields: the options, measured

100,000 packages in 100 projects, six custom fields each. PGLite, one connection, median of nine runs.

| Question                                      | JSONB in the row, GIN index                        | One row per value, two indexes               |
| --------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| Equal to, over all                            | 4.4 ms (GIN)                                       | 2.4 ms                                       |
| Between two numbers, one project (1,000)      | 2.2 ms                                             | not measured                                 |
| Between two numbers, over all                 | **103 ms**, reads all                              | 9.6 ms                                       |
| First 50 by a custom number, one project      | 3.2 ms                                             | not measured                                 |
| First 50 by a custom number, over all         | **85 ms**, reads all                               | 0.9 ms                                       |
| Space                                         | 9.5 MB of index; the values go in a table of 31 MB | 73 MB more                                   |
| Write a package with 6 fields                 | 1 row                                              | 7 rows                                       |
| Show a table of 50 packages with their fields | nothing more to read                               | another query, turned from rows into columns |

- **Only JSONB**, common fields too: dates, people and states would lose their keys and checks. No.
- **One row per value**: wins only when sorting or cutting by range across every project at once.
- **Hybrid (chosen)**: what every type has is a column; what an administrator adds goes in
  `work_package.fields`, by the id of the field, with a GIN index `jsonb_path_ops`.

How each filter is written:

| Filter                    | SQL                                                                                     | Index                              |
| ------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------- |
| Equals, or has the option | `fields @> '{"<id>": "x"}'`, or `["x"]` when it takes several                           | `work_package_fields`              |
| Between numbers           | `case when jsonb_typeof(fields->'<id>') = 'number' then (fields->>'<id>')::numeric end` | First by project, then reads those |
| Between dates             | `fields->>'<id>'`, kept as `YYYY-MM-DD`, compared as text                               | Same                               |
| Is empty                  | `not fields ? '<id>'`                                                                   | Same                               |

If a real installation needs ranges across everything on far more packages, the way out is a side table
**calculated** from `fields`, only for the fields marked for it. It needs no change of the model, so it
is not built until a measurement asks for it.

Rules for fields: the id never changes and the name may; the **type does not change once it has
values**; a field is archived, not deleted; a write merges by key (`fields - removed || patch`), so two
people on different fields do not undo each other. Default values and `shown_when` are data from a
closed list, never code.

Other timings of the same run: `project_access` 2.5 ms; «Mis tareas» 2.8 ms; board of a project (500
cards) 2.0 ms; latest 50 across a member's 10 projects 29 ms; the same for an administrator over all
100,000, 54 ms; count by state over all, 48 ms.

### 2.6 Identifiers, moving, archiving and deleting

**Numbering.** `update project set last_number = last_number + 1 … returning last_number` in the
transaction that inserts the package. The row lock puts creations of one project in order; if the
insert fails the number goes back. `unique (project_id, number)` is the safety net. `MPI-0042` is
`code || '-' || lpad(number, 4)`: it is built, not stored, so changing the code rewrites no package.

**Codes are unique in the whole installation**, not per organization: a commit, a chat message or a
search says `MPI-0042` with nothing around it. A code lives in `project_code` for ever: old codes keep
leading to their project, and that of a deleted project cannot be taken ✔.

**Finding one.** `resolveRef` (new) takes a UUID or a text like `mpi-42`, looks for the code, then the
number in `work_package`, then in `work_alias`. Not found and not allowed give the same answer.

**Moving to another project.** The package and all inside it go together, in one transaction ✔:

1. It takes «work» in both projects. If the destination is less strict, it takes «manage» in the origin,
   as `refuseLowering` does with folders.
2. Each type must be used in the destination; the database refuses it otherwise ✔. States that do not
   exist there need a choice first.
3. New numbers there; the old ones go to `work_alias` and lead to the package for ever.
4. Version, sprint and team are cleared when they are not of the destination. Assignee and responsible
   are cleared if they do not reach it, and the answer says so.
5. `project_id` also changes in `work_document` and `work_change`: who stays behind stops seeing it.

**Archive and delete.**

| What                           | How                                                                                                                                                | Who                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Project                        | `archived_at`: read only, out of the lists, back at any time                                                                                       | Manage                                       |
| Project, for good              | Only if archived and with nothing inside; repeats its code to confirm; audited                                                                     | Manage                                       |
| Package                        | `deleted_at`: a trash, restored with its number. Its children go with it or up one level, as chosen                                                | Work: own ones without children. Manage: any |
| Package, for good              | A sweep some days later, or by hand                                                                                                                | Manage                                       |
| Type, state, field, flow, role | `archived`; never deleted while something uses it                                                                                                  | `projects.admin`                             |
| Account                        | People columns go to null; the author's name stays, as in `calendar_event`. A project left without anybody to manage it shows up in Administración |                                              |
| Organization                   | `deleteOrg` (`src/server/orgs.ts`) **refuses** while it owns projects, as it does with documents; the key says so too                              |                                              |

**Documents.** `work_document` keeps owner, id and purpose. Unlinking touches no document. It joins
`WITH_DOCUMENT` (transfer) and the purge list. Phase 3 evidence can fix a `version_id` with its
`sha256`; the pruning in `history.ts` must then skip versions cited as evidence, or it would delete them.

**Files put in a package** (screenshots, logs) follow `chat_file`: stored once, encrypted and scanned
like the rest, opened by whoever sees the package. If they went to somebody's vault, each screenshot
would need sharing by hand.

### 2.7 What scheduling and resources take from here

- From the package: `id`, `project_id`, `parent_id`, `start_date`, `end_date`, `deadline`, `closed_at`,
  `assignee_id`, `team_id`, `version`, and the `planning` of its type (`work`, `summary`, `milestone`).
- From the project: `org_id`, `start_date`, `end_date`.
- Dates are `date`: a day, without hour or zone. `src/lib/db.ts` already gives them as `YYYY-MM-DD` in
  both databases; a test that opens PGLite by itself must set that parser.
- Mode, duration, effort, restrictions, progress and real dates are columns or tables of that note.
- **One way to write**: the scheduler calls `applyChanges` (new, §6.1) with the version each package
  had, and gets all or nothing. It never updates `work_package` itself.
- Workload must add up only what the reader reaches (§3.5).

## 3. Permissions

### 3.1 New permissions: three

| Key               | For                                                                  | Given at first to      |
| ----------------- | -------------------------------------------------------------------- | ---------------------- |
| `projects.use`    | Enter; see and do what one's project roles allow                     | Administrador, Miembro |
| `projects.create` | Make projects, which one then manages                                | Administrador          |
| `projects.admin`  | The catalogue: roles, teams, types, states, flows, fields, templates | Administrador          |

The assignment suggests 28 keys. In Grafito a permission opens a module (`calendar.use`, `chat.use`)
and the grant on each thing says how far. `work_packages.assign` as a key for the installation would
mean «assign in every project», which nobody wants. What those 28 separate is covered by the role in
the project and by the transitions. Budgets, people's hours and workload across projects are other
people's private data and earn a key of their own when they arrive ([scheduling](PROJECTS-SCHEDULING.md)).

`projects.admin` **does not open projects**: it edits the catalogue. The ceiling in
`src/server/admin-ceiling.ts` covers the three keys without changes, because it compares keys.

### 3.2 Roles in a project

`project_role` has a **level**, which is what the code asks, and a **name**, which the workflows ask.

| Level    | May                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------- |
| 1 read   | See the project, its packages, comments and history; watch                                     |
| 2 work   | Also create, edit, comment, relate, link documents, assign, and the transitions of their roles |
| 3 manage | Also members, types in use, versions, shared views, classification, archive, delete            |

At first: Dirección (3), Integrante (2), Calidad (2), Lectura (1). «Calidad» can do the same as
«Integrante» except where a transition names it. Changing the level of a role reaches every project
that uses it: it says how many before, and it is audited.

- Nobody gives a role above their own level in that project.
- The last member who manages cannot be taken out nor leave.
- Teams are edited by `projects.admin` and by whoever runs the organization (`administeredOrgs`,
  `src/server/share-admin.ts`). **Not by the team's lead**, who would be letting people into projects.

### 3.3 The rule

A person may do something with a package when **all** of this holds, in this order:

1. The extension is on (`extensionActive`), the session or token is valid (`requireLease`, `apiCaller`)
   and their role has `projects.use`.
2. `project_access(person)` gives the project, at the level asked for. That level is the highest of:
   their own roles; those of their teams, while they are in the team's organization; those given to
   their organizations; read, if the project is visible to its organization; manage, if they are a
   system administrator.
3. If the package is `reserved`: they manage the project, or they are its author, assignee,
   responsible, in its team or in `work_person`.
4. The door allows that level of classification (§3.4).
5. To change state: the transition is theirs (§4).

Points 2 and 3 are **one SQL condition**, added by the single function that builds package queries
(§5.4). Points 1 and 4 belong to each door. A write asks again inside its transaction.

A system administrator runs every project without being in it: the list, the views over all projects,
the filters and the calendar show them all from the start, and «En los que participo» narrows the
list. The project they make has no members until they add some; anybody else who makes one is its first
member. They need no role for a step or an approval of a flow, but what the step asks for is still
asked of them, and `notBy` still keeps out whoever did the work. What is sent to people (notices, «Por
aprobar», the people a rule tells) goes on by who takes part. Opening a project they are not in is
written in the audit.

### 3.4 Classification

`project.level`, and `work_package.level` when a package is stricter. The strictest counts (`stricter`,
`src/domain/classification.ts`) and the policy is the one there is (`readPolicy`, which already adds
what a Hub closes).

| Action of the policy | Here                                                                              |
| -------------------- | --------------------------------------------------------------------------------- |
| `mcp`                | Not allowed: for an assistant it does not exist, neither listed nor counted       |
| `download`           | Not allowed: out of CSV and other exports, which say how many were left out       |
| `index`              | Not allowed: its text goes neither to the content index nor to Grafeno (phase 10) |
| `outside`            | For federation (phase 11). Guests do not enter projects today                     |
| `publicLink`         | Nothing of a project has a public link                                            |

- Lowering a level takes «manage», and it is audited.
- A linked document keeps **its own** level. A strict document does not raise the package: its title is
  not in it, unless somebody writes it.
- Titles, descriptions and comments are plain text in PostgreSQL. Encrypting files
  (`docs/adr/0001-file-encryption.md`) does not cover them, and the interface must not suggest it.

### 3.5 What assigning does not give, and how nothing leaks

**Assigning gives no access.** Only who already reaches the project can be chosen, so the list of
candidates comes from its audience and never from all the people. It checks that the account exists,
is not a guest, has `projects.use` and reaches the package. It opens no linked document: whoever
cannot open one sees «Documento sin acceso», with no title or owner. Being responsible gives no
«manage». Being an approver lets one vote, not edit.

**Losing access** needs no cleaning: every query asks at that moment. The name stays in the package,
marked «sin acceso», so somebody reassigns it.

| Place                                       | Rule                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Lists, counts, boards, groups, exports      | The same condition, applied **before** counting. No totals are stored                             |
| Totals of a portfolio                       | Only of what the reader reaches, and it says «de lo que puedes ver»                               |
| Another person's tasks                      | Only those in projects both reach. No «and 5 more»                                                |
| Autocomplete of people, labels and versions | Only from projects reached                                                                        |
| Relation to a package out of reach          | Not shown. If it fixes a date, «depende de algo que no puedes ver»                                |
| Parent project out of reach                 | Not named                                                                                         |
| Unknown identifier, or not allowed          | The same 404                                                                                      |
| Live events                                 | Only ids, and only to who reaches the project **now** (§6.2)                                      |
| Bell                                        | Asked per person before writing it. If the package is reserved or restricted, only its identifier |

## 4. Workflows

### 4.1 Definition

A published version is one JSON document in `work_flow_version`. It is read whole, never searched
inside, and never changes, so rows per transition would add joins and no benefit. `src/domain/projects/flow.ts`
(new, no database) reads it, checks it and says what is allowed; server and browser use the same code.

```json
{
  "start": "nuevo",
  "statuses": ["nuevo", "en-progreso", "en-revision", "en-pruebas", "aprobado", "cerrado"],
  "transitions": [
    {
      "id": "a-revision",
      "name": "Enviar a revisión",
      "from": ["en-progreso"],
      "to": "en-revision",
      "roles": ["integrante"],
      "people": ["assignee"],
      "require": { "fields": ["resolution_id"], "comment": false, "evidence": 0 }
    },
    {
      "id": "aprobar",
      "name": "Aprobar",
      "from": ["en-pruebas"],
      "to": "aprobado",
      "roles": ["calidad"],
      "notBy": ["assignee"],
      "require": { "comment": true, "evidence": 1, "childrenClosed": true },
      "approval": { "votes": 1, "roles": ["calidad"] }
    },
    {
      "id": "reabrir",
      "name": "Reabrir",
      "from": ["cerrado"],
      "to": "en-progreso",
      "require": { "comment": true }
    }
  ],
  "readOnly": { "aprobado": ["title", "description", "fields.f-causa"] }
}
```

- `roles` and `people` widen: any of them is enough. With none, anybody who works in the project.
- `notBy` narrows and always wins: nobody approves their own work.
- **Managing the project does not skip a transition.** Who manages can take the role «Calidad», and
  the history shows it. An exception nobody sees is worse than one more click.
- Every condition is from a closed list. There are no expressions or scripts.

### 4.2 A transition on the server

`transition(tx, person, packageId, transitionId, {version, comment, fields, resolution})` (new) is the
only code that writes `status_id`. Board, form, REST, MCP and rules call it. An edit that carries a
state is refused.

```mermaid
sequenceDiagram
  participant C as Board, form, REST or MCP
  participant S as transition()
  participant D as PostgreSQL
  C->>S: package, transition, version, comment, fields
  S->>D: begin, the package for update, its project_type for share
  S->>D: project_access, reserved
  S->>S: from, roles, people, notBy
  S->>S: fields, comment, evidence, children
  alt something is missing
    S-->>C: 422 and the list of what is missing
  else it needs approval
    S->>D: work_approval (waiting), history
    S-->>C: waiting for approval
  else
    S->>D: state, closed_at, version + 1, history, comment
    S-->>C: the package
  end
  S-)C: after the commit, live event and bell
```

**Approvals.** The package stays in its state while it waits, one approval at a time. The last vote
needed makes the transition in the same transaction, checking everything again. A rejection ends it and
asks for a comment. The approval remembers the package version it was asked on: if the description,
fields, files or evidence change meanwhile, it becomes void and is asked again. A comment does not.

**Evidence** is a `work_document` with that purpose or a `work_file`. Whoever approves must be able to
open it. Having evidence approves nothing.

### 4.3 Publishing and moving live packages

`project_type` says which version each type uses in each project, so all packages of a type are always
on the same one. A version per package would give a board whose columns depend on the card.

1. Publishing makes version N+1. Projects stay on theirs until they are moved.
2. Moving shows what will happen, per project: how many packages are in states that no longer exist,
   and asks where each of those states goes.
3. Each project moves in one transaction, holding its `project_type` row: states, version in force and
   one history entry per changed package. Approvals waiting become void. If one project fails, it stays
   as it was and the report says so.
4. History keeps the names it had. It is never rewritten.

**Checks before publishing.** _Stops it_: no start state; a state or role that does not exist or is
archived; a transition to a state outside the flow; two transitions with one id; a state that cannot be
reached from the start; a state from which no closed state can be reached; a required field that no type
of the flow has; a transition nobody can make (its only role is also in `notBy`); an approval asking
for more than ten votes. _Warns_: a role no project has given yet; a closed state with no way back.

Only `projects.admin` publishes. It is audited, with the difference between versions.

The editor of phase 3 is a **matrix**, states by states, with a panel for each transition. The drawing
is Mermaid, which Grafito already has. Dragging states on a canvas comes later, on the same JSON.

## 5. Tracker, projects and views

### 5.1 Forms and tracker

The form of a type is its fixed columns, those that apply, plus its `work_type_field` rows by section.
A project can add fields, make one required or hide one. It cannot make optional what the type
requires. The server checks with the same function as the browser; an unknown field is an error.

Types at first: Tarea, Fase, Hito, Entregable, Error, Incidente, Solicitud, Requerimiento, Riesgo. The
other twelve of the assignment are made in Administración in a minute, and a list of 21 on the first
day helps nobody. A subtask is a package with a parent, not a type.

The **tracker** is the view of types with `issue = true`, with severity beside priority, and:

- _Triage_: open, with nobody assigned or without priority, oldest first.
- _Duplicate of…_: relation `duplicates` and the transition that closes it, in one step.
- _Reopen_: a transition of the flow. The history says how many times.
- _Errors_: component, environment, steps, expected, obtained and cause are custom fields that come
  ready. Versions are columns, because the roadmap counts by them.
- _Risks_: probability and impact are choices and the level is calculated when read. The screen says
  it is an estimate.
- Logs: a warning when a file or text looks like it carries a password or a token. It warns, it does not
  promise.

### 5.2 Projects and templates

Making one asks for name, code (proposed from the name), organization and parent. One must be in the
organization. It starts private.

**From a template**: new ids, code and numbers; packages in the start state; dates moved by the
difference between the two starts; relations inside it kept. People are not copied, only the roles to
fill. Documents are linked, not copied, and only those the person can open. No comments, history, files
or approvals. Phase 1 copies settings, types and modules; packages arrive in phase 2. «Duplicate» is
the same function.

### 5.3 Views

| View                 | What it is                                                                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mis tareas**       | One query with eight groups: assigned, responsible, created, to review, to approve, watching, collaborating, closed. «Today», «this week», «late» and «blocked» are filters |
| **A person's tasks** | The same with another person: only in projects both reach (§3.5)                                                                                                            |
| **A team's tasks**   | `team_id`, or assigned to its people                                                                                                                                        |
| **Table**            | Columns, order, groups, tree, edit in the cell, several at once, CSV                                                                                                        |
| **Kanban**           | The same query in columns: state, person, team, priority, type, version or a choice field                                                                                   |

- _Late_: open, and its `deadline`, or else its `end_date`, is before today **in the zone of the
  reader**. _Blocked_: open, with a `blocks` from an open package. Neither is stored.
- **Drag a card** to another state: the browser asks for the transitions from there. None, it goes back
  and says why; one that asks for nothing, it is done; if it needs something, or there are two, the form
  opens. On other boards dragging is an edit of that field. No WIP limit is skipped in silence: it warns,
  and the board can be set to refuse.
- **Order of cards**: `position`, one per package, a number between its neighbours as in `data_row`. It
  neither raises the version nor goes in the history.
- **Type**: it changes in its cell like the state or the priority, and for several at once. Only the
  types of the project that the person may make are offered. The server checks it as in its page: the
  new type has to have the state it is in, and once started only who runs the project moves it to one
  that follows other rules.
- **Several at once**: up to 200, each one with its own check and transaction. The answer lists what
  was done and what was not, with the reason.
- A shared view keeps the query, never results: each reader sees theirs.

`TableBoards.tsx`, `TableView.tsx` and `WidgetCharts.tsx` (`src/components/vault/`) read data tables
with all their rows in the browser. Their look and small parts can be used; the views cannot, because
these are paged by the server.

In the interface: a new view `{ kind: "projects" }` in `WindowView` (`src/domain/vault/windows.ts`),
`src/routes/projects.tsx` (new) like `calendar.tsx`, and `/w/MPI-0042` (new) to open a package. Texts in
Spanish with their English in `src/domain/i18n/en.ts`.

### 5.4 One query for everything

`src/server/projects/query.ts` (new) turns a `WorkQuery` into SQL. Lists, boards, counts, CSV, REST
and MCP use it, and nothing else reads `work_package` in bulk.

```ts
type WorkQuery = {
  projects?: string[];
  inside?: boolean; // and their subprojects
  where: { field: string; op: Op; value: Json }[]; // all of them
  text?: string; // title or identifier
  sort: { field: string; down?: boolean }[];
  group?: string;
  after?: string;
  limit?: number; // 50, at most 200
};
```

- `field` is looked up in a closed list of columns or in `work_field`; it is never put in the SQL.
  Values are always parameters.
- `project_access` goes first as a materialized step. Pages go by the last row seen, not by `offset`.
- A board asks for the first 50 of each column and the counts in one query.
- Descriptions are not in lists.

## 6. Concurrency, history and automation

### 6.1 Two people at once

Every change goes through `applyChanges(tx, changes, {actor, via})` (new). Each one carries the version
it was made on:

1. The row is read `for update`. Same version: it is applied.
2. A newer one: `work_change` says which fields changed since. **Others: it is applied. The same: 409**,
   with the current value and who changed it, and the person chooses.
3. The version goes up by one, and the history row is written in the same transaction.
   `unique (package_id, version)` makes it impossible to change without leaving a trace, or twice ✔.

So one moves a date and another writes the description, and neither is told off. The description is one
field: two people on it do get the 409. Writing it together, as notes are, is not in the MVP.

| Operation                         | Lock                                                                      |
| --------------------------------- | ------------------------------------------------------------------------- |
| Number, last manager              | The row of the project                                                    |
| Move inside a project             | Advisory, per project; walks up the parents to avoid a cycle              |
| Move between projects             | Advisory of both, in order of id                                          |
| Hierarchy of projects             | Advisory, one                                                             |
| Transition against change of flow | `project_type`: shared against exclusive                                  |
| Rescheduling many                 | All rows in order of id; one version that does not match cancels it whole |

### 6.2 Live

The connection there is (`src/server/chat-hub.ts`, `/api/chat/stream`) carries a new event
`{type: "work", projectId, packageId, version}`: no title, no values. Two small changes: an audience
`{project}`, resolved among those connected as `openMembers` does with an organization; and adding
`work` to the events heard without the chat permission, or whoever lacks `chat.use` hears nothing.
The browser asks for that package if it shows it and its version is older. That covers events repeated
or out of order; `resync` covers a lost connection.

### 6.3 History is not the audit

|      | History (`work_change`)                     | Audit (`audit_event`)                                                                                                 |
| ---- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| For  | Whoever sees the package                    | Administration                                                                                                        |
| Says | Field, before, after, who, when, from where | Action, result, target. **Never values**                                                                              |
| Kept | As long as the package                      | `audit_retention_days`                                                                                                |
| Gets | Every change, comment, link, approval       | Creating, archiving and deleting projects; members and roles; level; flows; exports; denied; every MCP call, as today |

It is only added to: a trigger refuses changing or deleting it ✔. It goes with its package, and an
account that goes leaves it without the link to it ✔. Whoever administers the database can still
disable the trigger. For a password somebody pasted there is one exit: _redact_, which empties the
entry, leaves it marked, takes «manage» and is audited ✔.

Comments: own ones are edited, marked with the time, with the text before in the history; deleting one
leaves the gap. They are Markdown through `MarkdownView`, which already cleans it. Mentions only offer
who sees the package. In a ticket of the [service desk](#612-service-desk-phase-12) a comment may be **public**: written for
whoever asks too. It has a column of its own, everybody in the project reads both kinds, and it is not changed later.

### 6.4 Automation, phase 9

**Built**: the rules (`0115_rules.sql`, `src/domain/projects/rules.ts`, `src/server/projects/rules.ts`). Who manages a project has
them in **Reglas**.

- **Event.** While a project has a rule on, a trigger of the database writes a row in `work_event` for each entry of the history
  of a package that creates, changes, moves or plans it, and for each comment, in the same transaction. No door has to remember it.
  Every 5 s (`rules-loop.ts`) each server takes some with `for update skip locked` and a lease of two minutes.
- **When**: created, a field changes, its state changes, somebody comments, so many days before or after its date, or a day of the
  week. The dates are looked at every ten minutes, in the time zone of the project; from the day the rule was turned on, and three
  days back at most if the server was off.
- **Only if**: the `where` of a `WorkQuery` over that package, as it is when its turn comes. No second language. There is no «me».
- **Then**: a closed list, ten at most: move to a state, assign, team, priority, label, deadline, comment, create another package,
  tell somebody. They go through the same functions a person uses. No code, SQL or commands anywhere.
- **All or nothing, and once.** What a rule does with an event is one transaction, and starts by writing `work_rule_run`, unique by
  rule and event. What clashes with somebody else is tried again after 1, 4, 16 and 64 minutes; what is not allowed is written as
  refused, with its reason. The bell rings after the transaction.
- **No loops.** Each event carries the rules that led to it. A rule never acts twice in one chain, and a chain ends at five. Rules
  look at an event in the order they were made, so one sees what the one before did. More than 200 runs of a rule in an hour stop it.
- **Whose permission.** The access of who saved it last or turned it on, asked on each run and without what their role in the
  installation adds. If they no longer manage the project, cannot use projects or are gone, the rule stops and who manages it is
  told. In the history it is «Regla: name», with `via = 'rule'`.
- **Workflows hold.** A rule takes a transition only if that transition says so (**También las reglas automáticas**), and has to
  meet what it asks for. Where a vote is needed it asks for it; it never votes.
- **Reserved packages.** What a rule creates out of one is reserved too.
- **Trying it** does it for real on up to 20 packages of the last 50 changes and undoes each transaction. It uses the packages as
  they are now, and says so.
- **Versions.** Each time it is saved is a version that never changes. The log keeps 90 days, with the version that acted.
- **Limits**: 50 rules in a project, and 200 packages for a date or a day of the week. Templates do not copy rules.

### 6.5 Notices, phase 9

**Built** (`0116_work_notices.sql`, `src/domain/projects/told.ts`, `src/server/projects/work-notices.ts`), over the bell that there
was. Every notice of a package goes through `tellPeople`, which asks who reaches it, and then through `sortOut`, which looks at what
each person chose.

- **Classes**: assigned, mentions, comments, state, approvals, dates, due, blocked and rules. Each one with the bell on or off, and
  mail never, at once or in the summary. Without a choice, the bell and no mail.
- **Not twice.** The same thing by the same person within ten minutes, not read yet, is one notice, and one line of a mail.
- **Together.** What goes at once waits two minutes for what comes with it. The summary goes once a day from seven in the morning, in
  the time zone of the installation, and only if there is something. Several packages due the same day are one notice.
- **Dates.** Every half an hour: what is due tomorrow and what was due and is not done, in the time zone of each project, once for each
  date. Three days back at most.
- **Waiting.** When one package starts to keep another waiting, or the last that did is finished, who has the one that waits is told, if
  they may know of the other.
- With the mail not set up, or refused for two days, what waited is dropped and nothing is sent late.

### 6.6 Webhooks, phase 9

**Built** (`0117_work_hooks.sql`, `src/domain/projects/hooks.ts`, `src/server/projects/work-hooks.ts`, `src/server/outgoing.ts`).

Whoever configures the projects approves an address; a rule tells it with one more action. The delivery is written in the transaction of
the rule, so it goes only if the rest was done, and trying a rule sends nothing.

```
POST <the address>
webhook-id: msg_…            the same each time it is tried
webhook-timestamp: <seconds>
webhook-signature: v1,<base64 of HMAC-SHA256(secret, id.timestamp.body)>

{"type": "work_package.rule", "timestamp": "…",
 "data": {"rule": "…", "note": "…", "project": "ABC", "ref": "ABC-0042", "url": "…",
          "title": "…", "type": "…", "status": "…", "status_category": "…", "priority": "…",
          "start_date": "…", "end_date": "…", "deadline": "…"}}
```

- The key is what follows `whsec_`, in base64. The secret is shown once and kept encrypted; `GRAFITO_ENCRYPTION_KEY` turns with it.
- From `title` on, only for a package that is not reserved, in a project and with a level that is public or internal. There are never
  names of people.
- **Where it may go.** Only `https`, with a valid certificate, or one of the authority that was pasted. The address is looked up each
  time, checked, and that same one is used; this machine, its services and link-local addresses never are, and those of the network of
  the server only if it was allowed. Redirects are not followed.
- **When it fails**: again after 1 and 5 minutes, half an hour, two hours and twelve hours, and then it is given up; it can be sent
  again by hand. A `410`, or ten given up in a row, turns the address off and says why. What it answers is not kept, only its number.
- What is sent and the clock of the rules go apart: a slow answer does not hold the rules.

### 6.7 GitHub and GitLab, phase 9

**Built** (`0118_work_repos.sql`, `src/domain/projects/code.ts`, `src/server/projects/code-hook.ts`,
`src/routes/api/projects/hook/$id.ts`).

Who manages a project links a repository in **Ajustes → Repositorios** and writes the address and the secret, shown once, in the
webhook of GitHub or GitLab. From then on `POST /api/projects/hook/:id` takes:

|                                             | GitHub                                | GitLab        |
| ------------------------------------------- | ------------------------------------- | ------------- |
| Branches and commits                        | `push`                                | Push          |
| Pull and merge requests, and their approval | `pull_request`, `pull_request_review` | Merge request |
| Issues                                      | `issues`                              | Issues        |
| Pipelines                                   | `workflow_run`                        | Pipeline      |
| Releases                                    | `release`                             | Releases      |
| Deployments                                 | `deployment_status`                   | Deployment    |

- **Signature.** GitHub: `X-Hub-Signature-256` over the raw body. GitLab: the signing token (`webhook-signature`, five minutes of
  margin) when one was written, and then nothing else is taken; without one, the plain token, for servers before 19. Nothing is read
  of a call without any of them, and what is answered never says what was found.
- **Once.** The digest of the body is kept 30 days. What is older than what is known changes nothing, so an order that got lost or a
  repeated delivery leaves things as they were.
- **Which repository.** The first delivery fixes its id; later ones have to bring it, whatever its name is.
- **What is linked.** The packages of the project, by any code it ever had, named in the branch, the title, the description or the
  message. A pipeline and a deployment go also with the packages of their commit and their branch, and a release with those of the
  version of its name. Links are kept only when they lead to the server of the repository.
- **Rules.** «Pasa algo en el código» sets a rule off when something changes to that state. The state of a package changes only if its
  flow has a transition that lets rules make it.
- **Versions.** If it was asked, a release gives the open version of its name as released, with the access of who asked for it.

Not here: looking for what was missed while the server was off, and writing anything in the repository.

### 6.8 Security findings, phase 9

**Built** (`0119_findings.sql`, `src/domain/projects/findings.ts`, `src/server/projects/findings.ts`,
`src/routes/api/projects/findings/$id.ts`).

Who manages a project adds a scanner in **Hallazgos** and gets a token, shown once. Its reports go to
`POST /api/projects/findings/:id?target=…` with `Authorization: Bearer …`, up to 20 MB:

| Format                                 | What is read                                                | What is missing                            |
| -------------------------------------- | ----------------------------------------------------------- | ------------------------------------------ |
| Grype, `-o json`                       | Vulnerabilities, by their CVE when they have one            | No longer seen                             |
| Trivy, `--format json`                 | Vulnerabilities, failed checks, and where there are secrets | No longer seen                             |
| SARIF 2.1                              | Results that are not suppressed, by rule and file           | No longer seen                             |
| Alertmanager, and Grafana in its shape | Alerts, by their fingerprint                                | Nothing: each one says when it is resolved |

```sh
grype my-image -o json | curl --fail --data-binary @- \
  -H "Authorization: Bearer $GRAFITO_TOKEN" "https://grafito.example/api/projects/findings/ID?target=my-image"
```

It answers `{"found":…,"fresh":…,"gone":…,"back":…,"made":…}`. In Alertmanager it is a `webhook_configs` with the token in
`http_config.authorization.credentials`. The scanner may also be a repository linked with GitHub (6.7): then it takes
`dependabot_alert` and `code_scanning_alert`, already signed.

- **One of each.** The key is the tool, the target, the vulnerability and the component. Write always the same `target` for the same
  thing: without it, the name that the tool gives is taken, without tag nor digest.
- **Packages.** From the severity that was chosen, each finding makes one package, reserved, with the access of who saved the scanner.
  If they no longer manage the project it is said, and none is made. Up to 50 for each report, the gravest first; the rest, with the
  next one or by hand. One that was deleted is not made again by itself.
- **No longer seen, or seen again.** It goes to the history of its package. The package stays as it is: who works on it checks it.
- **Who sees them.** The list, who manages the project. In a package, whoever sees that package.

Not here: running a scanner, asking GitHub for the alerts from before, and SonarQube or Acunetix by their own API.

### 6.9 Calendar and chat, phase 9

**Built** (`0120_work_chat.sql`, `src/server/projects/work-calendar.ts`, `src/server/projects/chat-link.ts`,
`src/components/calendar/WorkCalendars.tsx`, `src/components/chat/WithRefs.tsx`).

- **In the calendar**, under **Proyectos**: **Mis tareas**, shown from the start, and each project, team and organization, for whoever
  turns them on. A package goes from its start to its end; its deadline apart, if it is another day. The projects and organizations also
  bring their sprints and the date of their versions. One that is in several is drawn once.
- **They are read each time**, with the access of who looks: no event is made, a change in the package is seen at the next reading (two
  minutes, or on coming back), and what is reserved or no longer theirs is not there. They are not dragged: pressing one opens its
  package. Who administers the system sees here only their own projects. Up to 1500 at once, and it says so when there are more.
- **The chat of a project** is a group or a channel that exists, chosen by who manages the project and is in it. Being in one gives
  nothing of the other: who is not in the chat is told that there is one, without its name.
- **«Avisar en el chat del proyecto»**, an action of the rules: `name of the rule: ABC-0042`. It writes while who answers for the rule is
  in that chat and may write there, and never of a reserved package. It is a note of the system, as «somebody made the group»: those are not encrypted.
- **`ABC-0042` in a message** is a link for whoever reaches that project. The browser finds them, with the codes of the projects of who
  reads: the server is not told what the message says.
- **Its card** is asked for by the reference alone (`workCards` in `src/server/links.functions.ts`): what the message says stays closed. The server does
  learn which packages somebody looks at, as when they open them, and answers only those they reach; for the rest it says nothing, not even that they
  exist. Named in code or in an address there is no card, and a message shows three at most. What is done from it goes through the functions of the
  package, with its rights, its flow and its history.
- **A message becomes a task or a comment** only because somebody asks for it, and the dialog says that its text leaves the chat.

Not here: the dates of an approval (it has none), a copy for other calendars (ICS), and tasks out of a meeting. The meetings of a project
are the calls of its chat.

### 6.10 Graph and assistants, phase 10

**Built** (`0121_work_graph.sql`, `0122_work_proposal.sql`, `src/server/graph/work-model.ts`, `work-sync.ts`,
`src/server/projects/around.ts`, `src/server/projects/proposals.ts`, `src/server/mcp/tools/projects-write.ts`, `projects-plan.ts`).

- **One namespace for all the projects** (`grafito-.projects`), with ids and kinds of edge only: no title, name nor text goes to
  Grafeno. Triggers write what changed in a queue, a pass copies it some seconds later, and a queue entry only goes when it was
  copied. If Grafeno loses its data, `heal()` notices and it is copied whole again. GrafenoDB itself needed no change.
- **Grafeno says what is next to what; PostgreSQL, who may see it.** Each node found is asked for again with the access of who looks,
  and what they may not see is left out with its edges. No permission is read from the graph, and with Grafeno off only this view stops.
- **«Relaciones»** starts from oneself, and from any package or project: people, teams, organizations, versions, repositories,
  documents. The same as the drawing is in a list. **«Qué destaca»** names what is blocked, what nobody has, teams that wait for each other
  and projects tied together. It says nothing of how anybody works.
- **Checked**: **Administración → Monitorización y logs → Grafo → Comprobar** works out the edges again from the tables and compares how many there are.
- **An assistant writes as its person**, `via: mcp` in the history: make and change packages, take a step, comment, relate, cite a
  document, log their own time. What would move other packages of the plan is answered as a preview and not written.
- **A plan is proposed, not applied** (`propose_work_plan`): up to 100 packages, changes and dependencies. In **Planificación → Propuestas** a person
  sees what it would do: it is the change itself, made with their access and undone. They apply all of it, if it still says the same, or discard it.
  A proposal cannot delete, close, approve, reserve nor give access. It is kept 90 days.

### 6.11 Between instances, phase 11

**Built** (`0123_projects_shown.sql`, `0124_project_guests.sql`, `src/server/projects/figures.ts`, `src/server/projects/elsewhere.ts`,
`src/server/federation/work-door.ts`, `src/components/projects/work/Citations.tsx`). It goes through the federation that exists
([FEDERATION.md](FEDERATION.md)): the messages between a node and its Hub, and the passes with which a browser asks another instance.

- **Every project belongs to its instance.** Nobody changes it from another, and no date of one depends on one of another: a citation
  never reaches the planner.
- **A Hub sees figures, when it asks**, with **Ver las cifras de los proyectos que se muestran** delegated (`federation.projects.read`), of the projects that who runs them chose to
  show. Progress, counts, dates, open incidents and risks: no package, person nor description. The titles of milestones only if the project says
  so. They are worked out at the node each time, in pages of 100, and the Hub keeps nothing. What is reserved, or of a level that does not go
  to other instances, is taken out before counting. The node may stop any of them, and its record says each time that the Hub asked.
- **Remote administration** is the one there is: the delegated operations. A Hub cannot create, close nor change a project.
- **Somebody of another instance may take part to look**, never more: `project_access` gives them level 1 whatever brings them, they are not given
  packages, and a project has to have another manager. Their list of permissions is as before, without `projects.use`: **Proyectos** does not open for them.
- **A package cites others of another instance** (**En otras instancias**), up to 20. Here only their ids are kept. The browser of
  whoever looks asks there for the title, the state and the date, with what that person may see there. One that is hidden and one that does
  not exist give the same answer.

Not here: figures kept over time at the Hub (it would own a copy), projects shared by several Hubs, plans or dependencies across instances, and
search of the packages of another instance.

### 6.12 Service desk, phase 12

**Built** (`0125_desk.sql`, `0126_desk_sla.sql`, `src/server/desk/`, `src/domain/desk/`, `src/components/projects/desk/`,
`src/components/desk/`, `src/routes/desk/`). A ticket **is** a work package, with its states, people, files, rules and permissions;
`desk_ticket` only adds who asks, through where, and the link they have.

- **A queue** takes requests in a project, as packages of one of its types, for one of its teams. Who saves it answers for it: what comes
  in is done with their access, asked each time, and if they stop managing the project it waits and the queue says why. Never as them: the
  history says **Solicitante**, whose name and address are kept in `desk_requester`, where they can be erased for good along with
  what they asked and never confirmed. The original mail stays in the mailbox, and the description of the ticket as they wrote it: whoever
  erases somebody looks at those too.
- **Who asks has no account.** An address, of that project only. It opens nothing in Grafito but its tickets, each by a link of 192
  random bits that is found by its hash, and that ends 90 days after closing.
- **By mail.** The mailbox is one of whoever saves the queue, already connected in Mail, and the mail service brings its messages as
  always; the app looks at each one once, by its `Message-ID` (`desk_mail`), and never at those from before. What cannot be taken is held
  with its reason and tried again. It becomes:
  - _nothing_, if a program wrote it (`Auto-Submitted`, lists, bounces, our own address);
  - _an answer_, if it names a mail that we sent, whose id nobody else knows, or has the reference in its subject and its sender was
    checked; and in both cases only from the address that asked;
  - _a ticket_ otherwise.
- **Who sends it** is believed only by the top `Authentication-Results` with the name of the server written in the queue: DMARC, or an
  aligned DKIM. Without it the ticket says that it was not checked, and nothing automatic is sent to that address.
- **By its portal**, `/desk/<name>`: a form with the fields of the type that were chosen, except those of people and documents. It
  counts when the address confirms it, with a button, since programs open the links of a mail. Three a day for each address.
- **What goes out** is only what is written as public, one comment by mail, with its author and the link. It is queued with the
  comment, sent from the mailbox of the queue or the mail of the installation, tried six times, and the ticket says what became of it. A
  package or a project whose classification has no public links sends nothing, and its links are closed.
- **Loops**: every mail says that a program sent it, one acknowledgement for each person in ten minutes, 20 mails an hour from an
  address and 300 in a queue; past that they are held.
- **Deadlines** (`desk_clock`): until the first public answer and until it is closed, by priority, in the hours of the calendar of the
  project, stopped in the states that are chosen. All is worked out from the states it went through, which the database writes, so no door can
  forget it; what a closed one took does not change later. Little left (80 %) and none left are told once each, in the history and as an
  event for the [rules](#64-automation-phase-9), which are what escalates.
- **How it went**: from 1 to 5, once, when it is closed.

Not here: files in the portal (they can go by mail), several mailboxes for a queue, reports of how the deadlines are met, answers written beforehand, and
tickets that turn into others. A mail is kept as plain text: its HTML is not.

### 6.13 Imports and exports, phase 13

**Built** (`0127_imports.sql`, `src/server/imports/`, `src/domain/imports/`, `src/components/projects/imports/`,
`src/domain/projects/xlsx.ts`, `src/server/projects/export.ts`). In the tab **Importar** of a project, for who manages it.

- **From where**: a table, CSV (commas, semicolons or tabs, in UTF-8 or UTF-16) or XLSX, up to 20 MB, 50,000 rows and 200 columns; or a
  project of OpenProject by its API v3, which is only read, with the key of a person: what they do not see there does not come.
- **What is read stays in rows** (`work_import_row`) for thirty days after it ends, and the file is not kept. So there is nothing for the
  backups to miss, and going on after being cut is writing the rows that are left: each one in a transaction of its own.
- **A person says what the words mean.** Columns, types, states, priorities, people and fields are proposed when they are called the same,
  and looked at before anything is written. What has no place here is counted and told, and never guessed. People are only those who already
  take part: an import gives nobody access and makes no accounts.
- **Once.** `work_import_item` knows which package is each thing of a source: bringing it again brings what is new. What has changed there
  waits in the report, to be compared and taken field by field; its state is never taken, since here it follows its flow.
- **As it was there.** The first state, the dates of making and closing, and the names of who wrote come as they were; names are only text, so nobody
  is made to say anything here. Dates are manual, and links move nothing until somebody plans. The approvals of there are not approvals here.
- **Limits.** A table brings up to 50 million characters. The other server has 10,000 pages, and 20 in a row with nothing, to end;
  each import waits for its turn behind the others, and one that fails five times for no known reason stops.
- **What people here did stays.** Undoing leaves what somebody changed, commented, logged hours on or attached a file to. Hours of
  somebody with an account follow the rules of any others: no day to come, and 24 hours a day. Names of who has no account here end in
  «(OpenProject)», so that they are not taken for somebody of the same name.
- **In silence.** No rule, notice or webhook hears it (`grafito.quiet_import`, inside its transactions).
- **Undoing** puts in the trash what nobody has touched since; the rest stays, and the report lists it.
- **From OpenProject** come packages, what is inside what, relations, versions, its own fields, comments, files and hours. Hours of who is
  not here keep their name and are of nobody. Internal comments are not brought, since fewer people see them there. Its key is sealed, goes only
  to the address that was checked, and is deleted when it ends. Files pass the antivirus, the space of who brings them and their checksum.
- **Files that are not trusted.** ZIPs have limits of entries, size and ratio, counted while they are unpacked; XML with a `DOCTYPE` is refused;
  the value of a formula is read, never the formula.
- **Out**: lists and hours as CSV or XLSX, where no cell can be a formula; the whole project as JSON, with what ties its packages, sent page by
  page without a file in the server. In all of them, only what who asks may see and download, and how many were left out.

What does not come from OpenProject: members and roles, workflows, the history of each package, boards, meetings, wiki and budgets, and
its relations of inclusion. When a package was closed is not told: its last change is taken.

**JTrac**: only by a table. Its Excel export is an old `.xls`: saved again as CSV or XLSX it brings what its columns say, and so it is a partial
import, without its files nor its history. A reader of its own waits for a real export to be tried with. Not here either: reading Microsoft
Project or ICS, PDF, and bringing back the JSON of Grafito, since moving between installations is of the backups.

## 7. REST and MCP

### 7.1 REST

What there is: files in `src/routes/api/v1/`, `apiCaller` and `requirePermission`, `zod`, errors
`{ "error": "…" }`, `limit` without pages, and read-only tokens stopped by method. So `/api/v1/…`, not
`/api/projects/v1` as the assignment sketches.

| Route (new)                                                                               | Phase |                                                                   |
| ----------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------- |
| `GET /api/v1/projects`, `GET /api/v1/projects/:ref`                                       | 4     | `:ref` is an id or a code                                         |
| `GET /api/v1/projects/:ref/members`                                                       | 4     |                                                                   |
| `GET /api/v1/work-packages?project=&assignee=me&status=&q=&after=&limit=`                 | 4     | The `WorkQuery`; also answers for «me» and for another person     |
| `GET /api/v1/work-packages/:ref`                                                          | 4     | With relations, documents and the transitions the caller may make |
| `GET /api/v1/work-packages/:ref/history`                                                  | 4     |                                                                   |
| `POST /api/v1/work-packages`, `PATCH /api/v1/work-packages/:ref`                          | 4     |                                                                   |
| `POST /api/v1/work-packages/:ref/transitions`, `…/comments`, `…/relations`, `…/documents` | 4     |                                                                   |
| `POST /api/v1/projects`, `PATCH /api/v1/projects/:ref`                                    | 4     | Members only from the interface at first                          |

- `PATCH` takes a strict `zod` object: an unknown property is a 400. State, number, project and author
  are not in it.
- **Version**: `version` in the body, or `If-Match`; answers carry `ETag`. Without it, 428. Conflict,
  409 with the fields.
- **Repeats**: `POST` accepts an `id` made by the client, as chat messages do. Sent twice by the same
  person it gives the same package. If that id belongs to anything else, 409 and nothing more.
- **Errors** add `code` and `fields` to `error`; who reads only `error` notices nothing.
- **Limits**: 200 per page, 50,000 characters per description. `src/server/api.ts` has no limit of
  requests; a counter per token like `src/server/federation/limiter.ts` is needed
  before phase 4 ends.

### 7.2 MCP

What there is: `src/server/mcp/tools/*.ts`, each tool with **one** permission and `writes` or
`destructive`; parameters only text, number or boolean (`types.ts`); what others wrote goes under
`untrusted_content`; `noteAccess` on every call.

There are some 80 tools already, and every client loads all their descriptions. The 32 of the assignment
become sixteen: filters of one list, not tools.

| Tool (new)                                                            | Phase | Covers, from the assignment                              |
| --------------------------------------------------------------------- | ----- | -------------------------------------------------------- |
| `list_projects`, `read_project`                                       | 4     | list_projects, read_project, members, dashboard          |
| `list_project_options`                                                | 14    | The ids the others ask for: organizations, types, people |
| `list_work_packages`                                                  | 4     | my tasks, a person's, late, blocked, risks, milestones   |
| `read_work_package`                                                   | 4     | With history, relations and possible transitions         |
| `create_project`, `create_work_package`, `update_work_package`        | 10    | create, subtask, milestone, assign                       |
| `transition_work_package`                                             | 10    |                                                          |
| `comment_work_package`, `link_work_packages`, `link_project_document` | 10    | comment, relate, link a document                         |
| `log_work_time`                                                       | 10    | One's own time                                           |
| `read_project_schedule`, `read_workload`, `simulate_schedule_change`  | 10    | schedule, critical path, load                            |
| `read_work_calendar`, `set_work_calendar`                             | 14    | Working days, not of people                              |
| `set_project_member`                                                  | 14    | A role in a project, by who runs it                      |
| `propose_work_plan`                                                   | 10    | Plans that a person applies                              |

- Schedule, critical path, workload and proposals belong to [scheduling](PROJECTS-SCHEDULING.md). A proposal is saved
  apart and only a person applies it, in the interface.
- Titles, descriptions, comments, labels and values are `untrusted_content`; ids, dates, numbers and
  states are not.
- The policy `mcp` of the level is applied **in the query**, so it also holds for counts.
- `vaultTools` filters by permission, not by extension. It needs a small change so these do not appear
  while Proyectos is off. Each one checks it when it runs as well.
- `create` takes an `id` too. No tool deletes, takes members out, changes levels or approves:
  **an assistant does not vote**. History says `via: mcp`.
- Visitors of other instances have a closed list of tools (`visitor.tools`), so they do not get these.

## 8. Threats and tests

### 8.1 Threats

| Threat                                                     | What stops it                                                                             | What remains                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Opening somebody else's package by its id (IDOR)           | One condition in the only query; same 404                                                 | A code already taken says that some project has it. Gaps in the numbers say something was deleted or is reserved |
| Another organization's data                                | `project_access` starts from the person; no route takes an organization as proof          |                                                                                                                  |
| Raising oneself: giving roles, or through a team           | No role above one's level; teams edited from outside the project; ceiling for permissions | Who edits teams decides who enters the projects of a team. Audited                                               |
| Raising oneself by being assigned or responsible           | Those columns are not read by `project_access`                                            | In a reserved package they do open **that** package, to who is already in the project                            |
| Skipping the workflow: drag, `PATCH`, several at once, MCP | One function writes the state; `PATCH` refuses it                                         |                                                                                                                  |
| Approving one's own work                                   | `notBy`; one vote per account; void if it changes                                         | Two accounts of one person, or two who agree                                                                     |
| Tampering with a flow in use                               | Published ones are not changed; only `projects.admin`; audited                            | Whoever has that key can publish a lax flow                                                                      |
| Reading documents through a link                           | Title and opening asked per reader                                                        | What somebody writes in the package by hand                                                                      |
| Leaks by counts, groups, autocomplete, exports             | The condition goes before counting; nothing stored                                        | Who had access remembers it; a file already downloaded                                                           |
| Leaks by bell or live events                               | Only ids; the audience is asked each time                                                 | A notice already given keeps its title up to 90 days (`KEEP_MS`, `src/server/notices.ts`)                        |
| Changing or deleting history                               | Trigger; no route does it                                                                 | Whoever administers the database                                                                                 |
| SQL injection through filters, order or custom fields      | Closed lists of names; values as parameters                                               |                                                                                                                  |
| XSS in descriptions, names, labels                         | `MarkdownView` with DOMPurify; the rest is text; colours and icons from a list            | A fault in a library                                                                                             |
| CSRF                                                       | `sameSite` in `apiCaller`; server functions as today                                      |                                                                                                                  |
| Formulas in CSV                                            | `toCsv` in `src/domain/vault/table.ts`, which already marks them as text                  |                                                                                                                  |
| Instructions hidden in a comment, for an assistant         | `untrusted_content`; tools that do little; no votes or deletions                          | An assistant may still be fooled into a wrong change: it is in the history and can be undone                     |
| Two at once: number, last manager, vote, cycle             | Locks of §6.1 and unique indexes                                                          |                                                                                                                  |
| Abuse: thousands of packages, heavy queries                | 200 at once, page limit, a counter per token, a number of filters                         | An authorised person can fill a project                                                                          |
| Files with a virus or passwords                            | The same upload, antivirus and encryption as the rest; a warning                          | Detection is never complete                                                                                      |
| Rules: doing more than their author, loops                 | §6.4: access asked on each run, chains, a limit per hour                                  | Who manages a project can make many changes with one                                                             |
| The extension off, but a door open                         | Every door asks `extensionActive`; one test goes through all of them                      | Up to 5 s in other replicas after switching it off (`CHOSEN_MS`)                                                 |

Labour data: a person's tasks are visible to who shares projects with them, and no screen adds them up
as a measure of the person. `src/server/personal-data.ts` must include what one wrote and has
assigned, and `docs/PRIVACY.md` the new tables.

### 8.2 Tests

Unit tests like those of `tests/server/`, with the real migrations in PGLite; `tests/e2e/` against the
test stack. The ones about several connections need the PostgreSQL of that stack.

| Phase | Unit                                                                                                                                                                                                                                   | End to end                                                                                                                                                                 |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `project_access` against a simple second version of the rule over random trees of organizations, teams and roles (as `workspace-access-fuzz.test.ts`); last manager; cycles; codes; the migration twice, and over a database with data | Make a project and a subproject, add people and a team, see it with four accounts; switch the extension off and try every door                                             |
| 2     | Numbers, move with aliases, merge by field, history equal to the changes, references, document out of reach, transfer and purge of a linked document                                                                                   | 50 creations at once give 50 numbers in a row; two people edit; losing access removes it from an open window                                                               |
| 3     | Flows: every check of §4.3, every requirement, approvals and void ones, moving versions; forms; each type of field                                                                                                                     | Only QA approves, also through REST and by dragging; triage, duplicate, reopen                                                                                             |
| 4     | `WorkQuery`: each field and operator, pages without repeats, hostile names; counts equal to lists for each account                                                                                                                     | Mis tareas, table, board on a phone and with the keyboard; REST and MCP with a read-only token and a restricted package; 100,000 packages with 100 people on PostgreSQL 16 |

In every phase: typecheck, lint, the suites there are, and a restore of a backup that keeps
identifiers, relations and history.

### 8.3 Load, phase 14

Measured in December 2026 with `tests/e2e/projects-load.mjs`, which fills a database of its own and asks through the API. The app had 2
processors and 1 GB; PostgreSQL 16 and the program that asks were on the same computer of 16 threads. Ten requests at once, without a pause.
These are measurements of one computer, and not a promise.

| What is asked            | 100,000 packages, 100 projects, 1,000 people: median / 95% / per second | 1,000,000 packages, 1,000 projects, 10,000 people |
| ------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------- |
| My tasks                 | 53 / 69 ms / 186                                                        | 56 / 77 ms / 174                                  |
| List of a project        | 70 / 89 ms / 141                                                        | 75 / 97 ms / 131                                  |
| List of a large project  | 87 / 110 ms / 115                                                       | 105 / 140 ms / 95                                 |
| One package              | 64 / 74 ms / 157                                                        | 76 / 108 ms / 126                                 |
| A change                 | 82 / 100 ms / 120                                                       | 93 / 119 ms / 105                                 |
| A new package            | 61 / 74 ms / 160                                                        | 68 / 87 ms / 143                                  |
| The load of a person     | 91 / 118 ms / 119                                                       | 66 / 101 ms / 140                                 |
| The load of everybody    | 197 / 244 ms / 49                                                       | 208 / 295 ms / 46                                 |
| The plan of a project    | 195 / 240 ms / 50                                                       | 209 / 258 ms / 47                                 |
| The plan of a large one  | 1.2 / 1.5 s / 8                                                         | 1.4 / 1.7 s / 7                                   |
| Late, in every project   | 138 / 161 ms / 72                                                       | 0.9 / 1.2 s / 10                                  |
| A word, in every project | 81 / 106 ms / 132                                                       | 1.0 / 1.2 s / 13                                  |
| All mixed, 10 at once    | 62 / 132 ms / 139                                                       | 79 / 195 ms / 63                                  |
| All mixed, 100 at once   | 0.5 / 1.3 s / 134                                                       | 0.9 / 2.1 s / 73                                  |

None failed. The app used about one processor and 140 to 230 MB; PostgreSQL, 4 to 5 processors and 1.6 to 1.9 GB. The database of a million was 4.3 GB.
The large plan had 5,263 packages in the first column.

- **What was changed to get there**: the children of a package are looked for inside its project, so an index answers; the list and the progress of some
  projects only read those; and PostgreSQL does not compile queries (`jit = off`, `src/lib/db.ts`), which cost more than they took.
- **What remains slow**: looking at every project at once with a million packages, for who reaches all of them, sorts everything they see. It is about a
  second; inside a project it is not noticed.
- **Not measured**: Grafeno with a million packages, federation of many institutions, the network, and several instances of the app with projects.
  The drawing of the Gantt is measured in [scheduling](PROJECTS-SCHEDULING.md).

### 8.4 Restore, accessibility and the review of security, phase 14

- **Restore** (`tests/e2e/projects-restore.e2e.mjs`): a real backup of the service `backup` is restored in another database and compared with the one it came from: every
  row of the tables of projects, packages, workflows, plan, hours, baselines, rules and service desk, who reaches what, the triggers, the constraints and
  the indexes. The history still refuses to be changed. Files are not in those tables: they are of the backup of MinIO, as the rest
  ([Operations](OPERATIONS.md#restore-to-a-point-in-time)). The projection of Grafeno is made again, not restored.
- **Accessibility** (`tests/e2e/projects-accessibility.e2e.mjs`): axe-core looks for faults of WCAG 2.2 A and AA in 17 screens, on a desk in light and dark and on a phone.
  An automatic look finds only part of the faults: nobody has tried them with a screen reader yet, and it is not a declaration of conformity.
- **OpenProject**: its reader was tried with a real server, version 18.0, bringing its sample project: 14 packages, what is inside what, five links, estimates, hours, a comment and a file.
  A field of its own was only tried with the server made for the tests.

## 9. Roadmap and decisions

### 9.1 Phases

New code goes in `src/domain/projects/`, `src/server/projects/`, `src/server/projects.functions.ts` and
`src/components/projects/`. Sizes compare pieces with each other: S small, M medium, L large.

| Phase                 | Pieces                                                                                                                                                                                                                     | Accepted when                                                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Projects**       | 0103 **M** · access and members **M** · projects, hierarchy, codes **M** · teams **S** · window, list, page **M** · templates of settings **S** · Administración: roles and lists **S**                                    | Off, nothing changes for anybody. On, projects and subprojects are made with people, teams and organizations. An outsider gets 404 at every door. Deleting accounts and organizations leaves nothing broken |
| **2. Packages**       | 0104 **M** · `applyChanges`, history **L** · numbers, alias, move **M** · page of a package **L** · comments, mentions, bell **M** · documents, with transfer and purge **M** · live **S** · templates with packages **S** | Tasks and subtasks have an identifier that survives a move. Two people do not undo each other. The history says who, when, before and after. Linking opens no document                                      |
| **3. Tracker, flows** | 0105 **M** · flow engine **L** · approvals, evidence **M** · matrix editor, versions **L** · fields and forms **L** · tracker, triage, versions **M** · files **M**                                                        | Types, states and flows are made without code. «Only QA approves» holds at every door. A flow changes with live packages and none is left in a state that does not exist                                    |
| **4. Views**          | 0106 **S** · `WorkQuery` **L** · Mis tareas, person, team **M** · table with editing, several at once, CSV **L** · Kanban **L** · basic counts **S** · REST **M** · four reading MCP tools **S**                           | Each view shows the same package. Each count opens the list that makes it. No account sees anything of a project it does not reach. The times with 100,000 packages are measured and written down           |

A simple list of packages goes in phase 2, on the first piece of `WorkQuery`; phase 4 completes it.

**Files that exist and change**: `permissions.ts` and `notices.ts` (`src/domain/`), `vault/windows.ts`,
`i18n/en.ts` and `en-mcp.ts`; in `src/server/`: `chat-hub.ts`, `transfer.ts`, `vault.ts`,
`history.ts` (phase 3), `orgs.ts`, `personal-data.ts`, `accounts.ts`, `mcp/tools.ts`; the taskbar and
the desktop; `README.md`, `ARCHITECTURE.md`, `docs/PRIVACY.md` and `docs/SECURITY.md`. `extensions.ts` needs
nothing: an extension with no service already works (`NO_SERVICE`).

### 9.2 Decisions taken

Each one takes the recommended option, as the owner asked. The owner has
not reviewed them one by one: they are approved, or changed, with the design document. The last column
says what changing it later costs.

| #   | Decision                                                                                | Why                                                                           | To change it later                                     |
| --- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | At first only Administrador makes projects                                              | Codes are for ever, and few hands keep them tidy                              | Give `projects.create` to more roles                   |
| 2   | System administrators reach every project                                               | As workspaces and calendars; a project is never left with nobody to manage it | One branch of `project_access`, and `passes` in a flow |
| 3   | Running an organization does not give its projects                                      | A project may be private from them too                                        | One more branch of `project_access`                    |
| 4   | Subprojects do not take the members of the parent; copying them is offered              | Nobody gets access that no one looked at                                      | Costly: it changes who sees what already exists        |
| 5   | A code is unique in the whole installation                                              | `MPI-0042` has to be enough in a commit or a chat                             | Costly: references already written would be ambiguous  |
| 6   | Managing a project does not skip a workflow; a system administrator needs no role in it | They can take the role, and the history shows it                              | A «force» transition, audited                          |
| 7   | Types and flows are common, and each project picks                                      | Fewer screens and rules in phase 3                                            | An `org_id` column                                     |
| 8   | Screenshots and logs go with the package                                                | As in the chat: whoever sees the package opens them                           | Moving the files already stored                        |
| 9   | People of other instances stay out until phase 11                                       | Their list of permissions is closed on purpose                                | The list in the code and in the database               |
| 10  | A deleted package is kept 30 days, adjustable                                           | Enough to notice a mistake                                                    | A setting                                              |
| 11  | REST and four reading MCP tools in phase 4, not 10                                      | The same query, and it tests the permissions through another door             | Leave them for phase 10                                |
| 12  | Nine types on the first day                                                             | The rest are made in Administración                                           | More rows in the migration                             |

### 9.3 Risks

- **One forgotten condition leaks a project.** That is why one file queries packages in bulk, and a
  test should fail if another one names `work_package` in a `from`.
- **Forms, flows and views can grow without end.** Closed lists, no expressions, a matrix instead of a canvas.
- **`project_access` runs in every request.** 2.5 ms measured with 100 projects. With thousands, the
  administrator's branch is the one to look at.
- **Measured in phase 14** (§8.3). Not measured: custom fields used by real people.
