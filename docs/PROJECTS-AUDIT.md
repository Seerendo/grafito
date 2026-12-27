# Projects & Tracker: audit of the repository

> Part of [Projects & Tracker: design](PROJECTS-DESIGN.md), Phase 0 (2026-12-27). What Grafito already has, read at commit `838abd7`.
> Where it differs from the design, the design decides.

Read-only audit. Nothing was built, run or tested: every statement comes from reading the code, and
line numbers are those of the commit below. "Proposal" marks what does not exist yet. The data model
of work packages, workflows, permissions matrix and scheduler belong to the other notes; here only
the constraints that Grafito puts on them.

Marks used: **REUSE** (as is), **EXTEND** (change existing code), **NEW** (nothing to build on).

---

## 1. Baseline

| Item            | Value                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------- |
| Branch / commit | `main` at `838abd756956fb5d4ab3f5c7505b0a3cb6d53f02` (2026-12-27, equal to `origin/main` when read) |
| Working tree    | clean                                                                                               |
| Version         | `package.json` 0.1.1, AGPL-3.0-only                                                                 |
| Audit date      | 2026-12-27                                                                                          |
| Migrations      | 102 files, last `migrations/0102_federation_update.sql`; the next free number is 0103               |
| Database        | PostgreSQL 16 (`docker-compose.yml:13`); PGLite when there is no `DATABASE_URL` and in tests        |
| Tests           | 178 `*.test.*` files, run by Node; 73 `tests/e2e/*.e2e.mjs` run by hand                             |

### Relevant dependencies

| Area        | What there is                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| App         | React 19, TanStack Start / Router, Nitro 3 beta, Vite 8, Tailwind 4, zustand 5, zod 4, lucide                                     |
| Data        | `pg`, `@electric-sql/pglite`, `redis`, `kysely` (Better Auth only; the app writes SQL)                                            |
| Auth        | Better Auth 1.7                                                                                                                   |
| Graph       | `@grafenodb/client`, pinned to 0.7.0 in `package.json:40`. This checkout has 0.6.0 in `node_modules`: run `npm ci` before phase 1 |
| Dates       | `ical.js` for calendars. No date library of our own                                                                               |
| Drawing     | `mermaid`, `three`, `d3-force-3d`, `@cosmos.gl/graph`, `jspdf`, `html2canvas-pro`                                                 |
| **Missing** | No Gantt, drag and drop, virtual list or chart library, and no job queue. Charts are our own SVG (section 2.8)                    |

Dependencies move deliberately: npm versions are held back except for security fixes
(`.github/dependabot.yml`), and `package.json` has overrides. Each new library needs a reason,
a licence compatible with AGPL-3.0 and a clean `npm audit`.

### CI and security checks

- `.github/workflows/ci.yml`: `npm ci`, format check, typecheck, lint, tests, build, then the image.
- `.github/workflows/security.yml`: `npm audit --audit-level=high`; Grype over the images. Push, PR
  and weekly.
- Also `compose.yml`, `images.yml`, `release.yml`. Actions are pinned by commit.
- **E2E is not in CI.** Neither is a run against a real PostgreSQL 16, nor an upgrade of a populated
  old database. The assignment asks for all three; see risks.

---

## 2. The architecture that matters

### 2.1 Layers and conventions: REUSE

`routes → components → app → domain`, and `components/app → server → lib` (`ARCHITECTURE.md`,
"Layer dependencies").

- `src/domain/` is pure and ESLint forbids it to import other layers (`eslint.config.mjs`,
  `no-restricted-imports`). It uses relative imports with `.ts`, so Node runs its tests directly.
- `src/server/*.functions.ts` are the RPC functions; the logic is in sibling modules that take `sql`.
- SQL is written by hand through `Sql` (`src/lib/db.ts`): tagged template, `.query`, `.transaction`.
  Inside a transaction only the given `sql` may be used. The pool has 15 connections by default
  (`GRAFITO_DB_POOL`). `bigint` arrives as number and `date` as `'YYYY-MM-DD'` text.
- Arrays are passed as `any(string_to_array(${ids.join("\n")}, E'\\n'))` (example:
  `src/server/chat-hub.ts:116`).

**Projects:** `src/domain/projects/` (identifiers, transitions, the scheduler, all pure),
`src/server/projects/`, `src/server/projects.functions.ts`, `src/components/projects/`,
`src/app/projects/`. One command module must be the only writer: UI, REST, MCP and calendar call it.

**Could break:** a scheduler in `domain` can run in browser and server alike; if it imports anything
of `lib` the lint fails. That is a good guard and should stay.

### 2.2 Server functions, sessions and leases: REUSE

Pattern: `createServerFn({method}).middleware([authMiddleware]).validator(zod).handler`, then
`requireLease(context.userId)` (`src/server/lease.ts:193`, returns `sql`), then the profile and
`allows(profile, key)`. `src/server/calendar.functions.ts` is the cleanest example to copy.

- `authMiddleware` (`src/lib/auth/middleware.ts:7`) sets `userId` and asserts same site.
- Answers are `{ok: true, …} | {ok: false, error}` with a Spanish sentence, translated on the client.
- `revokeUser` / `revokeAll` (`lease.ts:61,69`) end sessions and close the event stream.
- Guests end with their visit: `visitGoesOn` (`lease.ts:122`), `requireVisit` (`src/server/api.ts:117`).

**Extend:** errors have no machine code. Projects needs at least `conflict`, `forbidden`, `invalid`
and `blocked` next to the sentence, because a 409 must carry the present state and version.

### 2.3 Migrations: REUSE, with one hard limit

- `migrations/NNNN_name.sql`, one transaction each, noted in `_migrations` by file name.
- Applied by `scripts/migrate.mjs` and when the app starts, under an advisory lock
  (`src/lib/db.ts:171-205`), and by PGLite (`:254`).
- `refuseNewerData` (`scripts/migration-plan.mjs`, used at `src/lib/db.ts:183,254`): an older app
  refuses to start on a database that a newer one changed. **There is no downgrade: after the first
  projects migration, going back means restoring a backup.**
- `tests/scripts/migration-plan.test.mjs` fails if a migration in `tests/scripts/migrations.txt` was
  renamed or deleted. Add ours to the list when they are published.
- `tests/server/server-functions.ts` applies all the migrations in PGLite and runs the real server
  functions. **This is the harness for the engine.**

**Could break:** PGLite only loads `pg_trgm`. Range exclusion constraints that need `btree_gist`
(reservations of people or equipment) would not run there. Either check it with a query under a lock
or add the extension to both sides.

**Rule for projects:** only additive migrations; no backfill that locks a big table when starting.

### 2.4 Extensions: EXTEND

**Registry.** Table `app_plugin(id, name, description, enabled, built_in)`
(`migrations/0002_admin.sql:32`), with rows inserted by migrations: `mermaid`, `grafo`, `vinculos`,
`git`, `latex`, `correo`, `videollamadas`.

**Server** (`src/server/extensions.ts`): `probe(id)` `:49` (health; default "no service" `:64`),
`extensionChosen` `:128` (cache of 5 s, `:125`), `extensionActive` `:148`, `setExtension` `:193`.
Turning off keeps the data.

**Client** (`src/app/plugins.ts`): `usePluginEnabled` `:22` assumes yes while unknown;
`usePluginActive` `:31` assumes no. Projects must use the second. A module hook joins it with the
permission: `src/app/calls/available.ts` is the pattern.

**Admin:** the switches are in `src/components/admin/AdminScreen.tsx:713`, behind `plugins.manage`.
`ExtensionsBoard.tsx` is about _file_ extensions; do not confuse them.

What it does **not** do, and the assignment expects:

1. **It is one global switch.** Nothing enables an extension by organization, workspace or role.
2. **There is no central gate.** Each entry point asks by itself: `calls.functions.ts:58`,
   `mailbox.functions.ts:83`, `latex.functions.ts:79`, `mcp/tools/mail.ts:48`,
   `mail/scheduled.ts:253`. One that forgets stays open.
3. **A missing row means "on".** Without the row, projects would be active.
4. MCP still lists the tools of an extension that is off; they fail when called.
5. `listPlugins` (`src/server/admin.functions.ts:416`) answers without a session: the name and state
   of the extension are public.
6. `ROADMAP.md` §8 has a "real extension system" as a future item. This is not it.

### 2.5 Global roles and permissions: EXTEND

- Constants in `src/domain/permissions.ts`; each needs its row in `app_permission`, added by migration.
- One role for each person (`app_user_role`), roles in `app_role`, grants in `app_role_permission`.
- `src/server/profile.ts`: `readUserProfile`, `allows`; grants are cached for 5 s.
- `src/server/admin-ceiling.ts`: nobody grants what they do not have.
- **RBAC is only global. There is no engine of roles per object.** Access to content uses its own
  lists: shares, workspaces, calendars, conversations.

Three traps for the new keys:

1. **Two lowercase words.** Federation validates permissions with `/^[a-z]+\.[a-z]+$/`, 40 at most
   (`src/domain/federation/operations.ts:22-25`). `work_packages.read` or `projects.members.manage`
   would be refused. Use few and short: for example `projects.use`, `projects.create`,
   `projects.manage`. The fine ones (transition, approve, see costs) are _project_ permissions and do
   not go in `app_permission`.
2. **The reach of the Hub.** `WITHIN_REACH` (`src/domain/federation/capabilities.ts:40`) lists what a
   Hub may handle; `aboveCeiling` (`:63-69`) puts anybody with another permission out of its reach.
   **Granting `projects.use` to the `miembro` role by migration, without adding it there, would stop
   the Hub from managing every ordinary member.** Decide both in the same change.
3. **Guests.** `GUEST_PERMISSIONS` (`src/domain/federation/guests.ts`) and the constraint
   `guest_role_limit` (`migrations/0094_federation_people.sql:112`) are a closed list, compared by
   `tests/server/federation/guests.test.ts`. Guests cannot use projects until all three change.

System administrators pass over the limits of workspaces. The assignment wants confidential projects:
they see those too, and it is audited (D1).

### 2.6 Organizations: REUSE. Groups and teams: NEW

- `app_org(id, name, parent_id)` is a tree; `app_org_member(org_id, user_id)` is many to many.
- Membership has **no role inside**: there is no "head of the organization" to ask for approval.
- It goes upwards: members of a child count as members of the parent (`membersAmong`,
  `src/server/chat-hub.ts:103`; `orgMembers` in `src/server/notify.ts`).
- `src/server/orgs.ts`: `moveOrg` `:191`, `deleteOrg` `:211`. Deleting removes the children too, and is
  refused while a workspace keeps documents.

**There is no table of groups or teams.** What exists are organizations and chat groups
(`chat_conversation.kind = 'group'`), which give no permissions. Nor is there a mapping of the groups
of the identity provider (`ROADMAP.md` §3). Teams, their members, leads and capacity are new.
**Decided (D5):** teams of an organization, usable by several projects, and not chat groups.

**Could break:** `deleteOrg` does not know about projects. Use `on delete restrict`, and add to its
refusal the case "this organization has projects"; a cascade would destroy history. After `moveOrg`,
who inherits access changes: read membership when asked, do not copy it.

### 2.7 Workspaces: REUSE by reference

A workspace is the vault of an internal account (`workspace.owner_id`), **one for each
organization**, shared with it (`src/server/workspace.ts:15,128`). Triggers create its calendar and
its chat channel. Access by folder: `workspace_access`, `workspace_default_access`, the view
`workspace_effective_access`; by document: `workspace_doc_access`, `workspace_doc_default`
(`src/server/workspace-access.ts`).

**Consequence:** "the workspace of the project" is not a workspace of Grafito. A project belongs to an
organization and may point to **one folder** of that workspace, `(owner_id, portfolio_id)`. Creating
one workspace for each project would add internal accounts, calendars and channels.

**Do not synchronize** project members with folder access in the MVP: two sources of truth for
permissions. Show instead who cannot open the folder, and let its administrator give access.

### 2.8 Tables and applications on tables: NOT the engine; their widgets, REUSE

`.tabla` keeps rows in `data_row.cells` (jsonb); `.aplicacion` draws pages over tables.

| Need                                                | Table today                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Volume                                              | 20,000 rows and 100 fields (`src/domain/vault/table.ts:207-208`)                           |
| Reading                                             | The whole table goes to the browser, which filters and sorts                               |
| Permissions                                         | Those of the document: none by row, field or transition                                    |
| Concurrency                                         | `updateCell` (`src/server/table.ts:451`): the last write wins; `alone` `:323` takes a lock |
| History                                             | The last 40 changes of each row (`data_row_history`)                                       |
| Changes                                             | The browser asks every 10 s                                                                |
| Relations, workflow, approvals, dates by dependency | No                                                                                         |

**Conclusion: a table application cannot be extended into the engine**, and it would inherit limits
that are fine for tables. What can be reused is the drawing:

- `WidgetGrid<T extends Card>` (`src/components/vault/WidgetGrid.tsx:40`): grid of cards that move.
- `Columns`, `Ring`, `Heat` (`WidgetCharts.tsx:39,208,301`); `Indicator`, `Gauge`, `Funnel`,
  `Waterfall`, `Areas` (`WidgetFigures.tsx:49-394`). `Indicator` takes the `Widget` type of tables:
  a small adapter is needed.
- `pivot<Row>` (`src/domain/vault/pivot.ts:163`): pure and generic.
- `TableBoards.tsx` (kanban): a visual reference only; it is tied to the table types.

**Dashboards of projects: EXTEND the drawing, NEW the data.** Aggregates are computed on the server,
_after_ the permission filter; sending the rows for `pivot` would leak and not scale. Later, an adapter
can expose projects as a read-only source of applications. An import from `.tabla` is useful too.

### 2.9 Documents, portfolios and versions: REUSE by reference, with a hold for evidence

- `vault_doc` and `vault_portfolio` have the key `(user_id, id)`: **an id alone does not identify a
  document**. A reference is `(owner_id, doc_id)`.
- Ownership changes when a document is transferred or moved between vaults (`src/server/transfer.ts`,
  `src/server/shared-move.ts`): references break unless those two also update ours.
- Access is decided by `src/server/share.ts`: `mayReadDocument`, `mayWriteDocument`,
  `grantedDocOwner`, `readableShared`. Never copy those rules.
- **`viewItems` (`src/server/chat-items.ts:44`) is the pattern to copy**: it keeps only
  `{kind, ownerId, id}`, and for each reader resolves the title and how to open it, or nothing if they
  may not see it.
- Upload: `src/server/upload-target.ts` and `/api/files/uploads`, with size limits, quota and antivirus.

**Versions are not evidence today** (`src/server/history.ts`):

- 200 are kept for each document (`KEEP`, `:13`); older ones are deleted with their files (`:70`).
- Edits of one author within 10 minutes are saved over the same version (`GROUP_MS`, `:10`): the same
  version id can change its content.
- Purging from the trash deletes them all (`src/server/vault.ts:1495`), and retention may too
  (`src/server/retention.ts`).

"This package was approved with version X" therefore needs something **NEW**: a _hold_ that pruning,
grouping, purging and retention respect, with a hash of the content; or a frozen copy as evidence. The
hold is less duplication and touches four places; the copy is simpler and uses space. **Decided
(D6): the copy** for formal approvals and the plain reference for the rest.

**Signatures exist: REUSE.** `doc_signature` (`migrations/0030_signatures.sql`,
`src/server/signature.ts`) asks a person to sign or decline a version of a document, and keeps its
SHA-256 (`fingerprint`). PDF ones are signed on a copy (`signature-copy.ts`). An approval that needs a
signed document should link to that, not invent another signature. Its rows also go when the document
is purged (`vault.ts:1507-1511`), and it does not approve packages or changes of plan: those approvals
are new.

**Attachments of packages should be vault documents**, not a new store of blobs (see backups, 2.21).

### 2.10 Calendar: EXTEND, by reading

- `calendar` belongs to a person or to an organization; access through `calendarFor`
  (`src/server/calendar.ts:158`) with levels `manage | edit | read` (`:14`).
- `calendar_event` has `version`; a change that arrives late fails with `MOVED`
  (`src/server/calendar-events.ts:33,572,610`).
- **It already mixes sources that are not its rows**: scheduled mail with the pseudo calendar
  `scheduled` (`src/server/calendar.functions.ts:61,120,177-193`) and calendars of mail accounts
  (`calendarMailEvents`, `:204`).
- Preferences (`setPreference`, `calendar.ts:220`) are kept by calendar id, with no foreign key.

So project dates are a third source, computed when read: no copies in `calendar_event`, and nothing to
keep in step. Detail in 3.3.

### 2.11 Chat: REUSE for links; a project channel needs a decision

- `chat_conversation.kind` is `direct | group | space`. The space channel is the one of the
  organization's workspace, one for each.
- **Direct chats and groups are encrypted end to end** (`migrations/0080_*`): the keys are made by the
  browsers. The server can neither read nor write in them. Space channels are not.
- Messages carry items by reference (`ChatItem`, `src/domain/chat.ts:35`), resolved for each reader.
- Calls hang from the conversation (`call_room`), and a recording becomes a vault document.

| Project channel          | For                                                | Against                                                                                           |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A normal `group`, linked | No change in chat; encrypted                       | The server cannot post notices in it; only a browser adds members; members drift from the project |
| New kind `project`       | Members come from the project; the server can post | Not encrypted end to end; changes to constraints, membership, posting, federation, export         |

**Decided (D7):** MVP with an _optional link_ to an existing conversation; the `project` kind later, if
wanted, and saying in the UI that it is not encrypted end to end.

### 2.12 Notices and mail: EXTEND, and it is the weakest base

- `notice(...)` (`src/server/notices.ts:25`) writes in the bell and tells the browser. It never fails
  towards its caller, excludes the actor, and **is not in the transaction of what caused it**.
- Kinds: `NOTICE_KINDS` and `SAYS` (`src/domain/notices.ts:8,49`), a sentence with an actor `{0}` and a
  title `{1}`. The database does not constrain the kind.
- The title is stored as text and **not checked again** when read: whoever loses access still sees it.
- Kept 90 days (`sweepNotices`, `:122`). Targets are an item, a view or an address.
- Mail: `src/server/notify.ts` batches document edits, runs every 60 s, and sends by locale.

**Missing:** preferences by kind or project (only `app_profile.notify_changes`), no removal of
duplicates, no grouping, no digest, no retry of a lost notice, no outgoing webhooks (`ROADMAP.md` §5).
A replan that moves 300 packages would put 300 notices in the bell.

### 2.13 Real time: EXTEND

- One SSE stream for each browser, `/api/chat/stream`, shared by its tabs (`src/app/chat/live.ts`).
- `tell(audience, event)` (`src/server/chat-hub.ts:161`), with `{people}` or `{org}` (`:31`), and Redis
  between replicas. Without Redis it only reaches the browsers of the same process.
- Events are **not stored**: after a cut the browser receives `resync` and asks again.
- **The trap:** `deliver` (`:137`) treats as chat every event that is not `notice`, `notices`,
  `resync` or `call`, and does not send it to whoever lacks `chat.use`. A `project` event must be added
  there, or people without chat never see changes.
- In the client, `takeEvent` passes every event to `onChatEvent` listeners: projects can subscribe.

`src/server/presence.ts` (30 s beats) can say who has a package open.

### 2.14 Concurrency control today: mixed

| Where                     | How                                                                           |
| ------------------------- | ----------------------------------------------------------------------------- |
| Calendar events           | `version`, and `where id and version`; late means error                       |
| Design of applications    | `rev` and `for update` (`src/server/app.ts:44-75`)                            |
| Notes                     | Base text and merge; else `StaleNote` 409 (`src/server/vault.ts:642-644`)     |
| Table cells               | Each cell alone, the last write wins                                          |
| Tables, calls, federation | Advisory locks by transaction                                                 |
| Vault synchronization     | Revision by owner (`nextRevision`, `vault.ts:89`)                             |
| Chat messages             | Number in order, and an id made by the client so that a retry does not repeat |

REST has neither `ETag`/`If-Match` nor `Idempotency-Key`.

**Proposal:** `version` in each entity like the calendar, a 409 that carries the present state, a
command id for retries, and one advisory lock by project for what touches many packages (replanning,
moving a branch, giving numbers). `NoteConflict` shows how to present a conflict; reuse the idea for
the description, not for dates or state.

### 2.15 Jobs: REUSE the lease, NEW the queue

- `startBackgroundJobs` (`src/server/background.ts:12`) starts loops in the app process.
- `claimJob` (`src/server/jobs.ts:7`): one replica does each round.
- Mail has a real queue with leases and retries: `src/server/mail/queue.ts` (`enqueue`, `claim`,
  `extendLease`, `finish`, `requeue`). It belongs to mail and to its worker.

**There is no general queue, event bus or outbox.** Projects needs its own outbox, written in the
transaction of the change and read with `for update skip locked`; copy the shape of the mail queue.

### 2.16 Git: REUSE pieces, later

`src/server/git/sync.ts` and `providers.ts` mirror notes between a folder and a repository through REST
and a webhook (`/api/git/hook`). Nothing knows about issues, commits or pull requests. Reusable: the
list of allowed hosts (`GRAFITO_GIT_HOSTS`), sealed tokens and signed webhooks.

### 2.17 Audit: REUSE for security, NEW for history

`recordAudit`, `logActivity` (`src/server/audit.ts:44,104`). Texts are cut and rows are deleted after a
retention (365 days by default, `:122`). **It cannot be the history of a project**: that must be a table
of its own, append only, with who, when, before and after. To audit: creating or deleting projects,
members and roles, exports, approvals, changes of classification, what agents and tokens do.

### 2.18 Classification and encryption: EXTEND

- Levels `public | internal | confidential | restricted` **on folders** (`folder_class`); each level
  closes channels: public link, MCP, download, index, outside (`src/server/classification.ts:27-142`).
  It does not limit reading. The Hub can set a minimum policy.
- Projects: a level on the project, evaluated with the same `readPolicy(sql)`. This gives MCP, index,
  export and federation the same rules as documents.
- The encryption at rest covers **only the bytes of files**, and only when turned on (`SECURITY.md`,
  "Known limits"). Titles, descriptions and comments of packages will be readable in PostgreSQL, in
  Grafeno and in backups, like notes today. Say it in the documentation.

### 2.19 Search and Grafeno: EXTEND, with care

- One graph namespace for each vault; `graphPass` (`src/server/graph/sync.ts:237`) follows revisions.
  Text search uses its own namespaces: `putTexts`, `deleteTexts`, `findTexts`
  (`src/server/index/grafeno-text.ts:115,141,169`).
- What Grafeno returns is checked again against PostgreSQL. Projects must do the same.
- **`heal()` (`graph/sync.ts:196-226`) deletes every namespace with Grafito's prefix that is not of a
  known vault.** A namespace `grafito-project-…` would disappear within minutes. The same happens in
  `dropOrphanTextNamespaces` (`grafeno-text.ts:229-236`). Both must learn about projects _before_ the
  first projection.
- No edges between namespaces: a document in the graph of a project is a reference node, resolved for
  each reader.
- If Grafeno is down there is no text search. Finding `PRJ-123` must use PostgreSQL.

### 2.20 REST and MCP: EXTEND

**REST.** Routes in `src/routes/api/v1/`; `apiCaller`, `requirePermission`, `failure`, `apiError`
(`src/server/api.ts:80,122,35,30`). Tokens `gft_` with surfaces, read only and expiry
(`src/domain/token-scope.ts`). Missing: pagination with a cursor, limit of requests, `If-Match`,
idempotency, error codes, OpenAPI, and tokens limited to a project.

**MCP.** Tools in `src/server/mcp/tools/`, contract `Tool` (`tools/tool.ts`): one permission, `writes`,
`destructive`, `run`. Joined in `ALL_TOOLS` (`src/server/mcp/tools.ts:26`), filtered by permission,
read only and visitor (`:75-82`). Limits:

- Parameters are only `string | number | boolean` (`src/server/mcp/types.ts:11`): no lists or objects.
  "Create ten packages" or "these dependencies" need the type to grow.
- **There is no "propose and a person confirms".** `destructive` only asks the client to ask.
- Content of others is marked as not trusted; descriptions and comments of packages need the same mark.

### 2.21 Federation: EXTEND

- Capabilities with approval `none | optional | always` (`capabilities.ts`), some limited to
  organizations (`limitable`, `:74`).
- The report of the node carries **figures only, never names nor titles** (`report.ts:6`). A section
  that the Hub does not understand is left out (`:54`): an old Hub tolerates a new node.
- Operations are a closed list (`OPERATIONS`, `operations.ts:69`). Queries give 100 rows a page and are
  **never stored on the Hub**; commands take 16 KB and return 8 KB (`:244-245`). The node executes them
  in `src/server/remote.ts`.
- A light Hub refuses modules that are not on its list (`light.ts:31,55`): projects stays out alone.
- People of another instance are guest accounts. A project between institutions is a later phase.

### 2.22 Backups and restore: REUSE, if attachments are documents

- `docker/backup/grafito-backup` does a whole `pg_dump`: **new tables are included alone**.
- The script knows by name the tables with keys of files: `vault_doc`, `vault_doc_version`,
  `mail_attachment`, `chat_file`, `blob_crypto` (`:165-175`, `:235-241`). A new table of blobs that is
  not added there would have its files taken as orphans, and **evidence could be deleted**.
- The check after a restore counts people and documents (`:231`): add projects and packages.
- Grafeno is not saved; it is rebuilt. After a restore its marks may be ahead: the projection needs a
  complete rebuild.

### 2.23 Personal data and deleted accounts: EXTEND

- Export: `planPersonalData` (`src/server/personal-data.ts:264`) and the table in `docs/PRIVACY.md`.
- Deleting an account (`src/server/accounts.ts`) ends in `delete from "user"`. With `on delete cascade`
  the history of projects would go with the person. Follow `doc_comment`
  (`migrations/0018_*`): `author_id … on delete set null` plus `author_name`.
- Before deleting: warn about projects without a manager and packages without an assignee.

### 2.24 Translations: REUSE

The Spanish text is the key; English in `src/domain/i18n/en.ts` (already 3,600 lines), `en-mcp.ts` and
`en-federation.ts`. Proposal: `en-projects.ts`, registered in `src/domain/i18n.ts`. States and types
that a project defines are data of the user and are not translated; the initial templates are.

### 2.25 Desktop: EXTEND, known path

A module is a window. To touch, as calls did:

| File                                                                                                 | What                                                                              |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `src/domain/vault/windows.ts:8,43,68,107,253,258`                                                    | `WindowView`, `ProjectsPlace`, `sameTarget`, `nextFrame`, its parser, `parseView` |
| `src/components/vault/DesktopWindows.tsx:572-580`                                                    | Lazy import and drawing                                                           |
| `desktop-icons.ts`, `window-label.ts`, `Taskbar.tsx`, `CommandPalette.tsx` (`src/components/vault/`) | Icon, title, bar, commands                                                        |
| `src/app/desktop-launch.ts:54`                                                                       | Address that opens it                                                             |
| `src/routes/projects.tsx` (NEW)                                                                      | Entry, as `src/routes/calls.tsx`                                                  |

At most 20 windows (`:65`), 320 px the narrowest (`:58`). On phones they fill the screen: the Gantt
needs another view there. Base controls in `src/components/ui`. The layout is saved: an unknown view
is dropped by `parseView`, so turning the extension off is safe.

### 2.26 Comments: NEW table, ideas reused

`doc_comment` belongs to a document and keeps the last 500, 4,000 characters each
(`src/server/comments.ts:6-8`). A tracker cannot lose comments: its own table, with edits and mentions.

---

## 3. Integration proposal

### 3.1 Extension on and off

1. Migration: row `proyectos` in `app_plugin`, `enabled = false`, and its permissions.
2. One gate, `openProjects(userId)`: lease, extension active, `projects.use`. **Every** server function,
   REST route and MCP tool goes through it, and a test lists the exports and fails if one does not.
3. The jobs (outbox, projection, reminders) also ask, and stop when off.
4. Client: `useProjectsAvailable()`, a copy of `src/app/calls/available.ts`.
5. MCP: hide the tools when off. It is a general improvement of `tools.ts`; at least for ours.
6. Off means: no window, no API, no notices, no dates in the calendar, no projection. The data stays,
   and stays in backups and in the export of personal data.
7. By organization: a table of ours with the organizations that may create projects, checked in the
   same gate. Do not change the meaning of `app_plugin` for the other extensions.

### 3.2 Notices

- The change, its history and one outbox row are written **in the same transaction**.
- A job reads the outbox, computes who should know _with the permissions of now_, applies preferences,
  removes duplicates by `(person, kind, package, window of time)` and calls `notice()`.
- New kinds, few: assigned, mentioned, state changed, approval asked, approval answered, due soon,
  overdue, plan changed (one for each replan, with the number of packages, not one for each).
- Target: a new kind `work-package`, resolved when opened. In the title, the identifier and the name;
  only the identifier in confidential projects.
- Preferences by person and project. Digest by mail: a daily job, on the base of `sendMail`.
- Webhooks: later, from the same outbox, signed, and with the protection of `internal-host.ts` and
  `pinned-request.ts` against internal addresses.

### 3.3 Calendar

- `calendarEvents` adds a third source: `projectEvents(sql, profile, from, to)`, with milestones,
  deadlines and own packages. Pseudo calendars `project:<id>`, with colour and visibility through
  `setPreference`.
- Filtered by project permission on every read; within the `MAX_EVENTS` limit.
- Moving one in the calendar calls the command of the package with its `version`; if the date comes
  from the scheduler, it is not movable there.
- Meetings of a project: real events of a calendar, linked by reference.
- **Outside the first phase, on purpose:** the export of calendars, calendars seen from other
  instances and the calendar tools of MCP. They must not receive project dates by accident: a test
  for each.
- Working days and holidays belong to the scheduler, not to `calendar`.

### 3.4 Documents

- Link `(owner_id, doc_id)` with its type (requirement, deliverable, evidence, minutes) and who added it.
- To link one must be able to read it (`mayReadDocument`). To see it, a resolver like `viewItems`; if
  the reader has no access: "document without access", with no title.
- **Linking gives no access.** The UI offers to share it, through the normal way.
- Update the references when the owner changes: `transfer.ts:25-41` has a list of the tables that go
  with a document (`WITH_DOCUMENT`), where ours fits; check `shared-move.ts` too.
- Purging a document leaves the link as "deleted", with the name that the evidence had.
- Attaching: uploaded to the project folder, as a normal document. Approvals: see 2.9.
- In a document, "used in PRJ-12" only for packages that the reader can see.

### 3.5 Chat

- `ChatItem` gains the kind `work-package`, in `viewItems` and `itemsToSend` (`chat-items.ts:44,140`).
- `PRJ-123` in a message: detected by the browser when drawing, since the server cannot read encrypted
  chats; then one call resolves the visible ones.
- "Create a package from this message": the browser sends the text that the person chooses, and says
  that it leaves the encrypted chat.
- Calls: the link of the conversation, and the recording as a document.

### 3.6 Grafeno projection

- PostgreSQL is the truth; Grafeno, a copy that can be deleted. No decision reads from it.
- Its own pass and marks by project, not `graph_sync`, whose rows are owners of vaults.
- One namespace for each project, with a name that `heal()` recognizes; teach it and
  `dropOrphanTextNamespaces` first, with a test that the namespace survives a round.
- Nodes: project, package, milestone, risk, person (id only), reference to document. Edges: hierarchy,
  dependency, blocks, assigned, mentions, uses.
- Operations that can be repeated, with deterministic ids as in `graph/model.ts`; "Rebuild" in Admin.
- Text: title, description and comments through `putTexts`; nothing if the classification closes
  `index`. Filter by the visible projects _before_ asking, and check again afterwards.
- With the `grafo` extension off or without Grafeno, projects works whole, without graph or text search.

### 3.7 REST

- `/api/v1/projects`, `/api/v1/projects/{id}/work-packages`, `/api/v1/work-packages/{id}`,
  `…/transitions`, `…/relations`, `…/comments`. The assignment writes `/api/projects/v1`; the
  convention of the repository is `/api/v1`, and it is kept (D8).
- From the first day, for these routes: cursor, `ETag` and `If-Match` (428 without it, 409 when late),
  `Idempotency-Key` in creations, errors with `{error, code}`, and a limit by token. The counter
  exists: `redisCount` (`src/server/redis.ts:75`), and `limiter` in memory
  (`src/server/federation/limiter.ts`).
- Tokens by project: later. Until then a token reaches what its owner reaches; say it when creating it.

### 3.8 MCP

- `src/server/mcp/tools/projects.ts`, English names and Spanish descriptions as the rest. Few:
  `list_projects`, `read_project`, `search_work_packages`, `read_work_package`, `create_work_package`,
  `update_work_package`, `comment_work_package`, `propose_plan_change`.
- `ToolSpec` grows to lists and simple objects, with validation by zod in the tool.
- **Proposals (NEW):** what changes many packages, dates or approvals is saved as a proposal with its
  differences and base versions. A person applies it in Grafito, with their own permissions; if the
  base moved, it is computed again. An agent never approves nor applies.
- The project classification closes `mcp`. Texts of others are marked as not trusted.
- Every write is noted with the token and the person, in the history as well as in the audit.

### 3.9 Real time

- Event `{type: "project", projectId, seq, changed: [ids]}`, **without titles**: the browser asks for
  what it may see. `seq` grows by project; a gap, or `resync`, means asking "changes since".
- Audience: members of the project, computed after the commit. With many, only those connected.
- Changes in `ChatEvent` (`src/domain/chat.ts:156`) and in `chat-hub.ts:137`, with a test of a person
  without `chat.use`. Group the changes of a replan in one event.
- Without Redis and with several replicas: the open window also asks every so often.

### 3.10 Federation

- Capability `federation.projects.read`, no approval, limited by organization (`limitable`). Never
  given alone when updating.
- Section `projects` in the report: active, late, at risk, milestones due. **Figures only.**
- Queries `projects.list` and `projects.milestones`, when somebody of the Hub looks: name, state,
  progress, dates. Never descriptions, comments or people. They are not stored.
- The node decides which projects are reportable, off by default, and `outside` of the classification
  wins. Commands from the Hub: none in this version.
- Portfolio of the Hub: joins the answers in memory and says which nodes did not answer.
- Update `docs/FEDERATION*.md` and test a new node with an old Hub, and the reverse.

### 3.11 Backups

- No blobs outside the vault. If there are ever any: both lists of `grafito-backup` in the same change.
- The check counts projects and packages.
- Restore test: with packages, history, evidence and approvals; then rebuild Grafeno and compare.
- The outbox after a restore may send old notices again: discard those older than some hours.

### 3.12 Order that the audit suggests

1. Row of the extension, gate, permissions (with `WITHIN_REACH` and guests decided), window, history,
   `version`, outbox.
2. Engine and tracker, with REST using the same commands.
3. Notices, real time, documents, calendar.
4. Gantt and scheduler.
5. Text and graph; MCP reading, then proposals.
6. Federation, webhooks, Git, project channel.

---

## 4. Summary: reuse, extend, new

| Area                             | Verdict                       | What could break                               |
| -------------------------------- | ----------------------------- | ---------------------------------------------- |
| Layers, server functions, leases | REUSE                         | An entry without the gate                      |
| Migrations                       | REUSE                         | No downgrade; PGLite without `btree_gist`      |
| Extensions                       | EXTEND                        | Without a row it is on; global switch          |
| Global roles                     | EXTEND                        | The Hub loses the members (`WITHIN_REACH`)     |
| Roles by project                 | NEW                           | Two sources of truth with workspaces           |
| Organizations                    | REUSE                         | `deleteOrg` and `moveOrg` do not know projects |
| Teams                            | NEW                           | Confusing them with chat groups                |
| Workspaces, documents            | REUSE by reference            | Transfers and moves change the key             |
| Signatures of documents          | REUSE by link                 | Deleted with the document                      |
| Versions as evidence             | NEW                           | Pruned, saved over and purged today            |
| Tables, applications             | Not the engine; REUSE widgets | Aggregates computed before the permissions     |
| Calendar                         | EXTEND                        | Dates that leave through export or federation  |
| Chat                             | EXTEND                        | Encrypted groups: the server does not write    |
| Notices                          | EXTEND, large                 | Flood, lost ones, titles without access        |
| Real time                        | EXTEND                        | `chat-hub.ts:137`                              |
| Jobs                             | REUSE lease; NEW outbox       | Two replicas, notices repeated                 |
| Audit                            | REUSE; NEW history            | Retention deletes it                           |
| Classification                   | EXTEND                        | Channel that does not ask                      |
| Grafeno                          | EXTEND                        | `heal()` deletes the namespace                 |
| REST                             | EXTEND                        | Late writes that win                           |
| MCP                              | EXTEND; NEW proposals         | Agents that apply without a person             |
| Federation                       | EXTEND                        | Names in the report                            |
| Backups                          | REUSE                         | Blobs outside the known tables                 |
| Personal data                    | EXTEND                        | History deleted in cascade                     |
| Windows, translations            | REUSE / EXTEND                | Gantt on phones                                |
| Gantt, scheduler, resources      | NEW                           | Weight of the library                          |

---

## 5. Risks and decisions

### Risks

| #   | Risk                                                                             | Answer proposed                                                                         |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| R1  | An entry that does not check extension or project                                | One gate, and a test that goes over all the exports                                     |
| R2  | The Hub stops managing members because of a new permission                       | Change `WITHIN_REACH` with the migration, with a test on the `miembro` role             |
| R3  | Projection deleted by `heal()`                                                   | Teach it first; test                                                                    |
| R4  | Evidence that disappears or changes                                              | Frozen copy or hold; never a bare version id                                            |
| R5  | Flood of notices with a replan                                                   | Outbox, grouping, one notice for each replan                                            |
| R6  | Names seen by people without access (notices, chat, calendar, graph, dashboards) | Resolve for each reader; a table of tests person by channel                             |
| R7  | Late writes that win                                                             | `version` compulsory in all the ways in                                                 |
| R8  | No way back after the migration                                                  | Backup before; additive migrations; extension off by default                            |
| R9  | The app process does the scheduler, outbox and projection                        | Measure with 10,000 packages; if it holds the process, a worker as mail has             |
| R10 | Pool of 15 connections with large lists and long locks                           | Pages, short transactions, computing outside the lock and checking versions when saving |
| R11 | CI does not see the browser, PostgreSQL 16 nor an upgrade                        | Add at least a job with PostgreSQL 16, and an upgrade from a populated 0102             |
| R12 | Scope: the assignment equals several products                                    | Phases that can be used alone; the extension off until phase 3                          |
| R13 | Text in clear in PostgreSQL and backups                                          | Document it; disk encryption                                                            |

### Decisions taken

The recommended option was taken for each, without asking the user. They can still be changed before
the phase that builds them.

| #   | Question                                            | Decision                                                                                                                                   | Reason                                                                                                  |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| D1  | Do system administrators see confidential projects? | Yes, and it is audited                                                                                                                     | They already pass every workspace; hiding it would be a false promise, since they also run the database |
| D2  | Does a project belong to one organization?          | Exactly one, compulsory; others take part as members                                                                                       | One owner for permissions, federation limits and deletion                                               |
| D3  | Personal projects?                                  | Not in the MVP                                                                                                                             | They would need a second model of ownership                                                             |
| D4  | Who gets the permissions when it is turned on?      | `projects.use` to `miembro`, and into `WITHIN_REACH` in the same change; `projects.create` only to `admin`, who can give it to other roles | Members can take part from the first day, and the Hub keeps managing them                               |
| D5  | Teams of whom?                                      | Of the organization, usable by several projects                                                                                            | Capacity only makes sense across projects                                                               |
| D6  | Evidence: copy or hold?                             | Frozen copy with its hash for formal approvals; reference for the rest                                                                     | It touches none of the four places that delete versions                                                 |
| D7  | Project channel?                                    | Optional link to an existing conversation                                                                                                  | Keeps the encryption between browsers; no change in chat                                                |
| D8  | API address?                                        | `/api/v1/projects`, `/api/v1/work-packages`                                                                                                | It is the convention of the repository                                                                  |
| D9  | Guests of other instances?                          | Not in the first version                                                                                                                   | Three closed lists to change, and a review of security of its own                                       |
| D10 | Turning on by organization?                         | Yes, with a table of ours, in the same gate                                                                                                | `app_plugin` keeps its meaning for the others                                                           |
| D11 | Deleting an organization with projects?             | Refused while it has any; move or delete them first                                                                                        | Same rule as documents of a workspace; no history lost in cascade                                       |
| D12 | How long does the history last?                     | As long as the project                                                                                                                     | The retention of the audit is for security, not for the work                                            |
| D13 | Who sees costs and hours of others?                 | A project permission, off by default, applied on the server also to dashboards and exports                                                 | Least privilege; the detail is for the note on permissions                                              |

### Not verified

- Nothing was executed: neither performance nor the behaviour of upgrades was measured.
- Tests in PGLite do not prove locks between connections: it has only one.
- The line numbers move with `main`; look for the name of the function if they do not match.
