# Grafito architecture

Grafito is a Markdown notes vault. It has `[[wiki]]` links, tags, portfolios,
attached files, Mermaid diagrams, a relationship graph and PDF export. On top of
that it has an administrator, roles and an administration panel.

Contributor folder conventions and the architecture review are in
[docs/MAINTENANCE.md](docs/MAINTENANCE.md); test execution is documented in
[tests/README.md](tests/README.md).

## Stack

| Layer               | Technology                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| Framework           | [TanStack Start](https://tanstack.com/start) (React 19, SSR and server functions)                              |
| Routing             | TanStack Router, file-based routes in `src/routes/`                                                            |
| Styles              | Tailwind CSS v4 (`src/styles.css`, themes through `data-theme`)                                                |
| Client state        | zustand (`src/app/vault/store.ts`), cached in `localStorage`                                                   |
| Authentication      | Better Auth: local username and password, plus LDAP, OAuth and OIDC                                            |
| Relational database | Postgres (`DATABASE_URL`), or embedded PGLite (`.data/pglite` in development, in memory in a production build) |
| Search              | Grafeno (`GRAFENO_URL`), a full-text index per vault; Postgres is read by id only                              |
| Files               | MinIO / S3 (`S3_*`), or the `file_blob` table in Postgres                                                      |
| Sessions            | Redis (`REDIS_URL`) holds session deadlines, or Postgres does                                                  |
| Graph               | Grafeno (`GRAFENO_URL`) stores the links; cosmos.gl draws them on the GPU                                      |
| Build               | Vite 8 and Nitro (`node-server` preset; `NITRO_PRESET=vercel` for Vercel)                                      |

Every external service is optional. When its variable is missing, Grafito falls
back to the local resource listed above (see `.env.example` and
`src/server/platform.ts`).

## How it starts

- **Docker (the intended way):** `docker compose up -d --build` starts
  Postgres, Redis, MinIO, Grafeno and the app at `http://127.0.0.1:8080`.
  - The image is a two-stage **production build**: the first stage runs
    `npm run build`, and the final stage only carries `.output/` and runs
    `node .output/server/index.mjs` as the `node` user (see
    [Installation secrets](#installation-secrets)).
  - The image is about 356 MB, and the app uses about 50 MB of memory.
  - Every service has `restart: unless-stopped`.
- **Locally without Docker:** `scripts/launch-guard.mjs` blocks `npm run dev`
  unless `GRAFITO_FROM_DOCKER=1` or `GRAFITO_INTERNAL_DEV=1` is set. The second
  one uses PGLite and no external services.
- `.claude/launch.json` (not versioned) starts Vite directly, without the
  guard, for the editor preview.

| Script                    | What it does                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run dev`             | Development server on `0.0.0.0:8080`                                                      |
| `npm run build`           | `vite build` (output in `.output/`), then `db:migrate`                                    |
| `npm start`               | Runs the production build (`.output/server/index.mjs`)                                    |
| `npm run db:migrate`      | Applies `migrations/*.sql` to `DATABASE_URL`, if set                                      |
| `npm run typecheck`       | `tsc --noEmit`                                                                            |
| `npm test`                | `tests/**/*.test.mjs`, then `tests/**/*.test.ts` (Node's test runner with type stripping) |
| `npm run lint` / `format` | ESLint / Prettier                                                                         |

GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, lint, tests and the
build on every push and pull request, then builds the Docker image.

## Folders

```text
grafito/
├── migrations/          Versioned SQL (applied once, by file name)
├── public/              Static assets: favicon, icon, PWA manifest, OG image
├── scripts/             Node utilities: launch guard and migrations
├── tests/               Tests mirroring domain, server and scripts
├── dev/                 Test fixtures for external sign-in (Keycloak realm, LDAP users)
├── docs/OPERATIONS.md   Runbook: backups, restore, secret rotation, incidents
├── src/
│   ├── routes/          Routes (file = URL), kept as thin as possible
│   ├── components/      React UI, grouped by screen or area
│   ├── app/             Client state and services (store, theme, profile)
│   ├── domain/          Pure logic, no React and no I/O (testable)
│   ├── server/          Server functions and external integrations
│   ├── lib/             Cross-cutting infrastructure: auth, database, errors
│   ├── router.tsx       Creates the router (`getRouter`), with the error and 404 pages
│   ├── start.ts         Global request middleware: security headers on every response
│   ├── routeTree.gen.ts Generated by TanStack Router (do not edit)
│   └── styles.css       Tailwind and theme tokens
├── vite.config.ts       Vite, TanStack Start, Nitro and PGLite startup
├── docker-compose.yml   Services for development and deployment with Docker
└── Dockerfile           App image
```

### Layer dependencies

```text
routes ─▶ components ─▶ app ─▶ domain
                │         │
                ▼         ▼
             server ─▶ lib (auth, db)
```

- `domain/` imports nothing from the app: only types and pure functions.
- `app/` (client) uses `domain/` and calls `server/` through server functions.
- `server/` runs only on the server. Components reach it only through
  `createServerFn`, which Vite turns into RPC calls.
- `lib/auth/*.server.ts` and `lib/auth/server.ts` must never reach the browser.

### `src/routes/`

| File                                                                       | URL                                                              | Content                                                                                                                 |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `__root.tsx`                                                               | —                                                                | HTML document, `<head>`, flash-free theme script, `SessionWatch`                                                        |
| `index.tsx`                                                                | `/`                                                              | `AccessGate` and `VaultApp`                                                                                             |
| `login.tsx`                                                                | `/login`                                                         | `AccessGate` and a redirect to `/`                                                                                      |
| `account.tsx`                                                              | `/account?section=…`                                             | `AccountScreen`; the section (profile, email, mailboxes, preferences, password, api) is in the address                  |
| `admin.tsx`                                                                | `/admin`                                                         | `AdminScreen`                                                                                                           |
| `api/auth/$.ts`                                                            | `/api/auth/*`                                                    | Better Auth handler                                                                                                     |
| `shared/index.tsx`                                                         | `/shared`                                                        | `AccessGate` and the list of items shared with me (kept for direct links)                                               |
| `shared/$shareId.tsx`                                                      | `/shared/<id>`                                                   | `AccessGate` and the read-only viewer                                                                                   |
| `p/$token.tsx`                                                             | `/p/<token>`                                                     | Public viewer by link, **without a session** (skips `AccessGate`)                                                       |
| `api/v1/*.ts`                                                              | `/api/v1/…`                                                      | Vault REST API (see [REST API](#rest-api))                                                                              |
| `api/mcp.ts`                                                               | `/api/mcp`                                                       | MCP server (JSON-RPC, personal token)                                                                                   |
| `api/mail/attachments/$id.ts`                                              | `/api/mail/attachments/:id`                                      | A downloaded mail attachment, with a link signed for its owner (10 min)                                                 |
| `api/mail/oauth/callback.ts`                                               | `/api/mail/oauth/callback`                                       | Back from Google or Microsoft: forwards code and state to `/account?section=mailboxes`                                  |
| `mail.tsx`, `mail.index.tsx`, `mail.calendar.tsx`                          | `/mail?box=…&folder=…&account=…`, `/mail/calendar?view=…&date=…` | Correo electrónico and its Agenda (`components/mail/`); the mailbox, the Agenda's view and date are in the address      |
| `calendar.tsx`                                                             | `/calendar`                                                      | Opens the desktop with the calendar's window (`calendar` in `domain/vault/windows.ts`)                                  |
| `chat.tsx`                                                                 | `/chat?conversation=…`                                           | Opens the desktop with the chat's window (`components/chat/`)                                                           |
| `api/live.ts`, `api/chat/stream.ts`                                        | `/api/live`, and its old name `/api/chat/stream`                 | What an open browser hears of the bell, the calls, the projects and the chat, as server-sent events (see [Chat](#chat)) |
| `api/chat/files.$id.ts`                                                    | `/api/chat/files/<id>?t=…`                                       | A file sent in a conversation, with a pass for one person and that conversation (1 h)                                   |
| `calls.tsx`                                                                | `/calls?call=…`                                                  | Opens the desktop with the window of the video calls (`components/calls/`)                                              |
| `projects.tsx`                                                             | `/projects?project=…&tab=…`                                      | Opens the desktop with the window of the projects (`components/projects/`)                                              |
| `api/calls/hook.ts`                                                        | `/api/calls/hook`                                                | Who enters and leaves the calls, said and signed by LiveKit                                                             |
| `api/calls/recordings.$id.$step.ts`                                        | `/api/calls/recordings/<id>/parts`, `/beat`, `/end`              | What the recorder hands over, with the secret of that recording                                                         |
| `cuenta.tsx`, `correo.tsx`, `acceso.tsx`, `compartidos/*`, `formularios/*` | the old Spanish paths                                            | Redirects to `/account`, `/mail`, `/access`, `/shared`, `/forms` (links already sent keep working)                      |
| `api/files/$id.ts`                                                         | `/api/files/<id>`                                                | A document's file: signed link, public `token`, or API token / session                                                  |
| `api/files/uploads*.ts`                                                    | `/api/files/uploads`, `…/part`, `…/complete`                     | Chunked upload (start, parts, finish or abort). Finish scans with ClamAV when scanning is on (the default).             |
| `dav/index.ts`, `dav/$.ts`                                                 | `/dav`, `/dav/…`                                                 | WebDAV (`PROPFIND`, `GET`, `PUT`, `DELETE`, `MKCOL`, `MOVE`, `LOCK`, `UNLOCK`). No page.                                |

### `src/components/`

| Folder     | Content                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/`      | Reusable pieces with no business logic (listed below)                                                                                                                                                                                                                                                                                                      |
| `chrome/`  | Shared frame: `ChromeHeader` (search, account menu), `AppFrame` (header and content) and `SettingsNav` (section sidebar that collapses to an icon rail; the state is kept in `localStorage`; used by Administration and Account)                                                                                                                           |
| `brand/`   | Brand mark (`Mark`)                                                                                                                                                                                                                                                                                                                                        |
| `access/`  | `AccessGate`: first run, sign-in and the forced password change                                                                                                                                                                                                                                                                                            |
| `account/` | `AccountScreen`, split into sections like Administration: `ProfileForm` (account details), `PasswordForm` (password) `ApiTokens` (the MCP address and personal tokens, `api.use`) and `components/mail/MailAccounts` (Cuentas de correo, with the Correo extension on), hidden without the permission.                                                     |
| `admin/`   | Administration screen and its boards: `Boards` (users, roles, monitor, logs), `AuditBoard` (exportable audit), `AiBoard`, `OrgsBoard` (organizations) and `AuthBoards` (LDAP, OAuth, SSO)                                                                                                                                                                  |
| `session/` | `SessionWatch`: watches the session deadline and signs out when it expires                                                                                                                                                                                                                                                                                 |
| `share/`   | `SharedViewer` (reusable read-only viewer; inside the vault it has no index of its own, `index={false}`, and with no document open shows `SharedBoard`, the page of a shared portfolio or workspace: its portfolios, documents and recent ones), `shared-tree.ts` (walks a shared item) and `ShareScreens` (`/shared`, a shared item, and the public view) |
| `vault/`   | The vault (listed below)                                                                                                                                                                                                                                                                                                                                   |

The `ui/` pieces:

- `TextField`.
- `SearchField`: search box that doesn't take focus on its own.
- `Select`: dropdown with its own arrow.
- `Switch`: a theme-safe toggle that stays visible in every theme, including
  Folleto. Off is an `inset` track with a `line` border and a `muted` knob; on
  is an `accent` track with an `accent-fg` knob.
- `OptionGrid`: section cards for mobile.
- `Modal` (with a `wide` variant).
- `TextAction`: an action shown as text, such as "Eliminar".
- `UsageMeter`: usage meter with a percentage.

The `vault/` pieces:

- `VaultApp`: the layout.
- `Sidebar`: the directory. `SharedSection` inside it adds the **Compartidos
  conmigo** root, and a **Papelera** entry opens `TrashBoard`. Opening a note,
  file or portfolio unfolds its ancestors and scrolls that row into view
  (`domain/vault/nav.ts`: `expandTo` in the personal tree, `sharedExpandKeys`
  under **Compartidos conmigo** and **Espacios de trabajo**). Folding a folder
  by hand stays until the next time you open something else.
- `HistoryDialog`: a note's versions, a line diff (`domain/diff.ts`) and
  restore. It is used for own notes and for shared notes with edit access.
- `EditorPane`, `MarkdownView`, `ContextPane`, `GraphView`, `CommandPalette`,
  `FileView`, `MermaidDiagram`, `NotePdf` and `HomeBoard` (recent documents).
- `ShareDialog` and `ShareMirror` for sharing.
- `VaultMirror` and `VaultSync` for server sync.
- `ingest-files.ts` for imports: drops (with empty folders) and the personal
  upload destination.
- `UploadQueuePanel` shows background uploads (`app/upload-queue.ts`):
  progress, pause, resume, cancel and the summary.

### `src/app/` (client)

| File                       | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vault/store.ts`           | Vault zustand store (notes, portfolios, files), cached in `localStorage` per user (`grafito.v2:<userId>`). `openVaultFor(userId)` opens it and `closeVault()` closes it.                                                                                                                                                                                                                                                                                                                                           |
| `vault/seed.ts`            | Sample notes for the first use, grouped under the «Documentación» portfolio. Only a server vault with nothing in it receives them; once deleted, `pushVault` refuses them (`dropDeletedSamples` in `domain/vault/migrate.ts`) and the browser drops them                                                                                                                                                                                                                                                           |
| `upload-queue.ts`          | Background uploads: one job per drop or selection; folders first, one at a time, then three files at a time; pause/resume/cancel, a summary of what did not upload (`domain/vault/upload-batch.ts`). A dropped folder is read in pieces of 100 files (`streamEntries` in `domain/vault/dropped-entries.ts`): the job starts with the first one and takes the others as they are read (`BatchProgress.append`). Destinations are the personal vault (`ingest-files.ts`) or an editable share (`shared-actions.ts`). |
| `vault/sync.ts`            | Syncs the vault with the server (revisions and per-document fingerprints), in bounded pushes (`domain/vault/sync-batches.ts`)                                                                                                                                                                                                                                                                                                                                                                                      |
| `vault/pending-deletes.ts` | Deletions made in the browser and not yet confirmed by the server (`grafito.deletes:<userId>`): the only deletions a sync sends, shown in the trash as pending or failed                                                                                                                                                                                                                                                                                                                                           |
| `theme.ts`                 | Theme catalog, applying and cycling themes, and a startup script generated from `THEMES`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `account-profile.ts`       | Profile of the signed-in account (name, initials, role)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `files.ts`                 | Chunked upload (`uploadVaultFile`) with progress (`useUploads`), signed view and download links (`useFileLinks`, cached for 50 minutes and retried while a new upload syncs), and `downloadFile`                                                                                                                                                                                                                                                                                                                   |
| `shares.ts`                | What the current user has shared (`useMyShares`, `visibilityMap`, `publicUrl`)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `shared-view.ts`           | The shared-with-me item open in the vault (`useSharedView`): a document, or with none the page of one of its portfolios (`portfolioId`). While it is open, nothing of the Carpeta Personal is highlighted in the directory. Opening an own note, the Carpeta Personal or signing out closes it.                                                                                                                                                                                                                    |
| `trash-view.ts`            | Whether the trash fills the main area (`useTrashView`), with the same closing rules                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `directory-pick.ts`        | Directory selection (`useDirectoryPick`), shared by the sidebar and the portfolio pages. **Seleccionar** on right-click starts it without opening the row, so Ctrl/Shift can extend it while another document stays open.                                                                                                                                                                                                                                                                                          |
| `permissions.ts`           | Client-side permissions: `can()`, `useCan()`, `usePermissions()`. `AccessGate` loads them and the `SessionWatch` pulse refreshes them.                                                                                                                                                                                                                                                                                                                                                                             |
| `actor.ts`                 | Name of whoever creates or edits notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `plugins.ts`               | Flags of the enabled plugins                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `vault-hold.ts`            | Remembers which administrator holds the vault open                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `leave.ts`                 | Sign out: revokes the session, clears local state and signs out of Better Auth                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### `src/domain/` (pure logic)

| File                  | Responsibility                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `vault/types.ts`      | Model types (Document, Portfolio, VaultFile, GraphEdge…)                                                                         |
| `vault/links.ts`      | `[[wiki]]` links, tags, headings, word count                                                                                     |
| `vault/graph.ts`      | Graph node type and click intent (links come from Grafeno, see `server/graph/`)                                                  |
| `vault/portfolios.ts` | Portfolio tree                                                                                                                   |
| `vault/migrate.ts`    | Migrates old vaults: the v1 format and `nestSamplePortfolios` (moves the sample portfolios into «Documentación», once)           |
| `session.ts`          | Allowed session lengths                                                                                                          |
| `orgs.ts`             | Organizations: `childOrgs`, `orgSubtree`, `orgPath`, `wouldCycle`                                                                |
| `share.ts`            | Sharing: `Visibility`, and `coveredBy` / `coveredByAll` (what a note, or a portfolio with its sub-portfolios, covers)            |
| `permissions.ts`      | Vault permission keys (`PERMISSION`), and which one applies to deleting or exporting by document kind                            |
| `dav.ts`              | WebDAV paths, names and whether a role or a share may do an operation                                                            |
| `audit-export.ts`     | Audit rows as CSV (with a BOM) or JSON, and the retention bounds (7–3650 days)                                                   |
| `clamav.ts`           | How a clamd reply becomes allow or reject                                                                                        |
| `diff.ts`             | Line diff for the version history (common prefix and suffix, then LCS; very large changes fall back to "all removed, all added") |

### `src/server/` (server only)

| File                                                                                  | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `admin.functions.ts`                                                                  | Server functions for setup, administration, users, roles, plugins, backends and the index                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `session.functions.ts`                                                                | Session pulse, session length, own account and storage usage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `lease.ts`                                                                            | Session "lease" with a deadline (Redis or Postgres). A sign-in after the deadline gets a new lease instead of being kicked out.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `background.ts`                                                                       | Starts the background loops once per process, on the first request of any kind (`start.ts`): email notices, Git sync, the content index and the graph copy                                                                                                                                                                                                                                                                                                                                                                                                         |
| `platform.ts`                                                                         | Administrator constants and backend detection from environment variables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `profile.ts`                                                                          | A user's profile and permissions (`allows()`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `share.ts`                                                                            | Sharing data: items, grants, published copies, and reading by user or by link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `access-trace.ts`                                                                     | Expiry and revocation: closed windows in `access_grant_log`, openings in `access_event` (at most one per person and channel each hour, kept 180 days)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vault.ts` / `vault.functions.ts`                                                     | Server-side vault: sync (`pushChanges` / `pullChanges`) and operations for the API and MCP                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `api.ts` / `api-tokens.ts` / `api-tokens.functions.ts`                                | REST API: authentication (token or session), responses and personal tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `crypto.ts`                                                                           | AES-256-GCM with `GRAFITO_ENCRYPTION_KEY`. `open()` also accepts `GRAFITO_ENCRYPTION_KEY_PREVIOUS` during a rotation and reports `stale`, so callers re-encrypt.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `history.ts` / `history.functions.ts`                                                 | Version history (`recordVersion`, grouping, retention of 200 versions per note), editing shared notes with conflict detection (`editSharedDoc`), and the trash functions                                                                                                                                                                                                                                                                                                                                                                                           |
| `mcp/`                                                                                | MCP server: `protocol` (JSON-RPC), `access` and `corpus` (what the token's owner can open and change), `tools` (split into `tools/account.ts`, `tools/notes.ts`, `tools/organize.ts`, `tools/tables.ts` and the read-only `tools/graph.ts`)                                                                                                                                                                                                                                                                                                                        |
| `mail/`                                                                               | Email accounts: `settings` (limits, OAuth apps and trusted hosts from the environment, sealed secrets, IMAP and SMTP host checks), `accounts`, `compose` (vault documents and dropped files as attachments, sending), `directory` (recipients: contacts and Zimbra's GAL), `calendar` (CalDAV Agenda), `web` (checked HTTPS to a mail server's web side), `messages`, `archive`, `queue` (Postgres jobs with leases), `store` (idempotent upserts and cursors), `worker` (the mail-sync process), `providers/` (`imap`, `gmail`, `microsoft`). See docs/MAILBOX.md |
| `calendar.ts` / `calendar-events.ts` / `calendar-alerts.ts` / `calendar.functions.ts` | Calendars and what each person may do in them; events, series (one row with its rule, a changed day in a row of its own) and `.ics`; alerts on screen and by email; server functions. Dates and rules without a database in `domain/calendar/`; the views, shared with the mail's Agenda, in `components/calendar/`. Scheduled mail is `mail/scheduled.ts`, sent by `mail-sync`                                                                                                                                                                                    |
| `chat.ts` / `chat.functions.ts` / `live-hub.ts` / `live-stream.ts`                    | Conversations, members, messages and unread marks; who is listening and what they are told, here and in the other replicas; server functions (see [Chat](#chat))                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chat-files.ts` / `chat-items.ts` / `vault-choices.ts`                                | Files sent in the chat and their sweep; documents and folders in a message, as each reader may see them; what a person can pick from their vault and what is shared with them                                                                                                                                                                                                                                                                                                                                                                                      |
| `chat-keys.ts`                                                                        | The keys of the encrypted conversations, always closed: who may have which. They are made and opened in `app/chat/keys.ts` with `domain/chat-crypto.ts`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `chat-backup.ts`                                                                      | Who may save a copy of a conversation. The browser writes the notes (`app/chat/backup.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `calls.ts` / `calls-loop.ts` / `calls.functions.ts`                                   | The video calls: who may enter, how many fit, who is in them and what they are told; the review every 30 s; server functions (see [Video calls](#video-calls))                                                                                                                                                                                                                                                                                                                                                                                                     |
| `projects/` / `projects.functions.ts`                                                 | The projects: who reaches them, members, teams, common lists, history; server functions (see [Projects](#projects))                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `livekit.ts`                                                                          | LiveKit: its key, the passes, its administration and what it tells                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `call-recordings.ts` / `call-storage.ts`                                              | A recording from its first part to the document it ends as; where it is kept                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `notices.ts` / `notices.functions.ts`                                                 | The notices of the bell: kept for whoever is away and told through the live connection (`live-hub.ts`). `notify.ts` rings it for what is shared and commented                                                                                                                                                                                                                                                                                                                                                                                                      |
| `index/` / `index.functions.ts`                                                       | Background content index (`run.ts`) and the query used by search and by `search_notes` (`query.ts`). Monitorización → Indexación reads the status and can reindex.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `orgs.ts` / `orgs.functions.ts`                                                       | Organizations: data and functions (`orgs.manage` permission)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `auth.functions.ts`                                                                   | Administration → Authentication (`authState`, `saveAuthProvider`, `testLdap`, `testSso`), plus `authMethods` (public: which buttons the sign-in shows)                                                                                                                                                                                                                                                                                                                                                                                                             |
| `share.functions.ts`                                                                  | Sharing server functions: `myShares`, `shareUsers`, `setShare`, `revokeShareGrant`, `revokePublicShare`, `shareTrail`, `publishShared`, `sharedWithMe`, `sharedDocContent` and `publicDocContent` (the last one without a session). Trees come from `GET /api/shared/:id/tree` and `GET /api/public/:token/tree`                                                                                                                                                                                                                                                   |
| `redis.ts` / `storage.ts`                                                             | Redis and MinIO/S3 clients (health and capacity)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `blobs.ts`                                                                            | File bytes: S3 multipart upload via `aws4fetch` (parts of 8 MiB), get with `Range`, put, delete; or the same operations on `file_blob` in Postgres. `maxUploadBytes()` reads `GRAFITO_MAX_UPLOAD_MB`.                                                                                                                                                                                                                                                                                                                                                              |
| `audit.ts` / `audit.functions.ts`                                                     | Structured audit (`audit_event`): who did what, the retention sweep, and Administración → Auditoría. Administration changes also keep the short `app_log` line.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `file-rules.ts` / `file-rules.functions.ts`                                           | Extensions blocked from upload or from indexing (`upload_blocked_ext`, `index_blocked_ext` in `app_setting`, permission `security.manage`); rules in `domain/file-extensions.ts`, enforced by `api/files/uploads`, WebDAV and the indexer.                                                                                                                                                                                                                                                                                                                         |
| `setup-code.ts`                                                                       | Installation code required to create the first administrator (`GRAFITO_SETUP_CODE`, or `SETUP_CODE` in `GRAFITO_SECRETS_DIR`, written to the log while setup is pending).                                                                                                                                                                                                                                                                                                                                                                                          |
| `secret-rotation.ts`                                                                  | On start, seals again with the current key the Git tokens and SMTP password that open only with the previous key, then stops accepting the public example key.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `upload-target.ts`                                                                    | Upload destinations and `upload_claim`: an upload into someone else's share belongs to the person and folder it was started for.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `latex.ts` / `latex.functions.ts`                                                     | LaTeX documents: read, save a new version (owner or editor through a share) and compile through the `latex` service (`LATEX_URL`); the PDF preview is not stored. UI in `components/vault/LatexView.tsx`, template in `domain/vault/latex.ts`.                                                                                                                                                                                                                                                                                                                     |
| `clamd-socket.ts`                                                                     | clamd over TCP (`INSTREAM`, `PING`), with no app imports so tests can drive a fake clamd.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `clamav.ts` / `clamav.functions.ts`                                                   | ClamAV `INSTREAM` scan, on by default at `clamav:3310`. Administración → Seguridad stores the server, port and timeout (`clamav_*` in `app_setting`, permission `security.manage`). Until that screen is saved, the built-in address applies. A hit or a silence deletes the object.                                                                                                                                                                                                                                                                               |
| `dav/`                                                                                | WebDAV at `/dav`: Basic password or API token (or the same-site session), in-memory locks, and the caller's vault plus shares. An administrator does not see another person's private documents.                                                                                                                                                                                                                                                                                                                                                                   |
| `files.ts`                                                                            | File keys (`vault/<userId>/<uuid>`, `ownsKey`), conversion of incoming data URLs (`storeIncomingFile`), one-time migration of legacy files (`migrateLegacyFiles`), text extraction for MCP and the API, the safe HTTP response (`fileResponse`), and deleting a user's files                                                                                                                                                                                                                                                                                       |
| `file-links.ts` / `files.functions.ts`                                                | HMAC-signed, one-hour links to a file (owner, expiry, download flag), and the server function that issues them for own files                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `comments.ts` / `comments.functions.ts`                                               | Comments on a document, and notes on a phrase of a PDF (a comment with an `anchor`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `signature.ts` / `signature.functions.ts` / `signature-stamp.ts` / `signature-p12.ts` | PDF signature rectangles (`doc_signature`, migrations 0030 and 0033). An image is stamped with pdf-lib, or a `.p12` writes a detached PKCS#7 signature once the owner types its password. The rectangle shows a QR code and the certificate name. Neither the image, the certificate, nor the password is stored. Not a qualified signature. See [Signature trail](#signature-trail).                                                                                                                                                                              |
| `zip.ts` / `export.ts` / `export.functions.ts`                                        | A streamed `.zip` writer without dependencies (stored entries, data descriptors, UTF-8 names), a portfolio or the whole vault as its entries, and the signed five-minute link to download it                                                                                                                                                                                                                                                                                                                                                                       |
| `graph/` / `graph.functions.ts`                                                       | The graph in Grafeno: the vault model (`model.ts`), the background copy from Postgres (`sync.ts`, `graph_sync`), reads with access checks (`read.ts`), and the server functions for the graph, mentions, public links and Monitorización → Grafo. See [docs/GRAPH.md](docs/GRAPH.md).                                                                                                                                                                                                                                                                              |
| `git/` / `git.functions.ts`                                                           | Git sync: GitHub and GitLab REST clients (`git/providers.ts`), the sync engine and its timer (`git/sync.ts`), and the dialog's server functions                                                                                                                                                                                                                                                                                                                                                                                                                    |

### `src/lib/`

| File                                                 | Responsibility                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `db.ts`                                              | `getSql()` over Postgres or PGLite, type normalization, and migrations on PGLite                                                                             |
| `error-component.tsx`                                | Default router error screen                                                                                                                                  |
| `not-found.tsx`                                      | 404 page for unknown routes                                                                                                                                  |
| `security-headers.ts`                                | Content Security Policy and the other security headers (`src/start.ts` applies them)                                                                         |
| `auth/server.ts`                                     | `getAuth()`: Better Auth with email/password and the enabled external providers. It is cached and rebuilt when the configuration changes (`invalidateAuth`). |
| `auth/providers.server.ts`                           | Provider configuration (`auth_provider`): reading, saving, masked secrets, allowed domains                                                                   |
| `auth/ldap.server.ts` / `auth/ldap-plugin.server.ts` | LDAP verification (`ldapts`) and the `POST /api/auth/ldap/sign-in` endpoint                                                                                  |
| `auth/provision.server.ts`                           | Creates external accounts: default role and a unique username                                                                                                |
| `auth/external.ts`                                   | Client: `ldapSignIn`, `signInWithProvider` and provider error messages                                                                                       |
| `auth/client.ts`                                     | Better Auth browser client and `signOut()`                                                                                                                   |
| `auth/password.ts`                                   | `signInWithPassword` and `changePassword`, shared by sign-in and account                                                                                     |
| `auth/bearer.ts`                                     | Session token in `sessionStorage`, as a fallback for the cookie                                                                                              |
| `auth/cookies.ts`                                    | Session cookie names                                                                                                                                         |
| `auth/use-current-user.ts`                           | The `useCurrentUserState` / `useCurrentUser` hooks                                                                                                           |
| `auth/gates.tsx`                                     | `RedirectToSignIn`                                                                                                                                           |
| `auth/middleware.ts`                                 | `authMiddleware` for server functions (injects `context.userId`)                                                                                             |
| `auth/verify.server.ts`                              | Server-side session resolution and `UnauthorizedError`                                                                                                       |
| `auth/isolation.server.ts`                           | Blocks cross-site requests using Fetch Metadata                                                                                                              |
| `auth/pglite-dialect.ts`                             | Kysely dialect so Better Auth can use PGLite                                                                                                                 |

### `migrations/`

- Migrations are applied in order by file name. The `_migrations` table records
  which ones already ran, keyed by file name (see `scripts/migration-plan.mjs`).
- On Postgres, `npm run db:migrate` applies them. On PGLite, `src/lib/db.ts`
  applies them on first access.
- Never edit a migration that was already applied. Add the next number instead,
  for example `0010_*.sql`.

| File                          | Tables                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_auth.sql`               | Better Auth schema: `user`, `session`, `account`, `verification`                                                                                                                                                                                                                                              |
| `0002_admin.sql`              | `app_admin`, roles, permissions, backends, plugins, `doc_index`                                                                                                                                                                                                                                               |
| `0003`–`0005`                 | Settings, session leases, profiles, per-user roles, logs                                                                                                                                                                                                                                                      |
| `0006_share.sql`              | `share_item`, `share_grant`, `published_doc`, `published_portfolio` and the `notes.share` permission                                                                                                                                                                                                          |
| `0007_orgs_auth.sql`          | `app_org`, `app_org_member`, `share_org_grant`, `auth_provider`, `app_user_role.source` and the `orgs.manage` / `auth.manage` permissions                                                                                                                                                                     |
| `0008_vault_api_ai.sql`       | `vault_state`, `vault_doc`, `vault_portfolio`, `api_token`, `ai_provider`, `ai_credential` and the `ai.use`, `ai.manage`, `api.use` permissions                                                                                                                                                               |
| `0009_ai_local_per_user.sql`  | The Ollama / LM Studio address becomes per user (`ai_credential.base_url`)                                                                                                                                                                                                                                    |
| `0013_user_preferences.sql`   | `app_profile.locale` (interface language)                                                                                                                                                                                                                                                                     |
| `0014_last_seen_autosave.sql` | `app_profile.first_login_at` and `last_seen_at` (Users list), and `vault_doc_version.autosave` (only Office autosaves are grouped)                                                                                                                                                                            |
| `0015_ai_conversations.sql`   | `ai_conversation`: saved AI chat conversations per user                                                                                                                                                                                                                                                       |
| `0034_ai_memory.sql`          | `ai_conversation.memory` and `memory_until`: compressed memory of a chat                                                                                                                                                                                                                                      |
| `0035_content_index.sql`      | `content_index` (which revision of each document is indexed) and `index_run` (what the background pass is doing)                                                                                                                                                                                              |
| `0036_audit.sql`              | `audit_event` (who, what, outcome, target) and `audit_retention_days` (365). Existing `app_log` rows are copied in once.                                                                                                                                                                                      |
| `0037_clamav.sql`             | Permission `security.manage` for Administración → Seguridad                                                                                                                                                                                                                                                   |
| `0041_admin_chosen.sql`       | Every administrator row counts as chosen (no anonymous clean-up of administrators any more)                                                                                                                                                                                                                   |
| `0042_upload_claim.sql`       | `upload_claim`: who started each upload into another person's share, and for which folder                                                                                                                                                                                                                     |
| `0043_ocr.sql`                | `ocr_text`: recognized text per document and file version (removed by 0045)                                                                                                                                                                                                                                   |
| `0046_trash_links.sql`        | `trash_link`: manual links taken out of documents and portfolios when their target went to the trash, put back on restore                                                                                                                                                                                     |
| `0045_remove_ocr.sql`         | OCR removed: documents indexed with OCR text are indexed again without it, the `ocr` extension row and `ocr_text` go                                                                                                                                                                                          |
| `0016_mail.sql`               | Email: permission `mail.manage`, `app_profile.notify_changes`, `app_temp_access` (one-time temporary passwords), `app_secret_note` (secret notes without Redis) and `mail_notice` (pending change notifications)                                                                                              |
| `0012_file_versions.sql`      | `vault_doc_version.file_key` and `file_size`: versions of files saved by the Office editor                                                                                                                                                                                                                    |
| `0011_file_storage.sql`       | `vault_doc.file_key` and `file_size`, and `file_blob` (bytes when there is no object storage)                                                                                                                                                                                                                 |
| `0010_history_trash_edit.sql` | `share_item.access` (read / edit), `deleted_at` on `vault_doc` and `vault_portfolio` (trash), and `vault_doc_version` (seeded with the current version of every note)                                                                                                                                         |
| `0047_remove_ai.sql`          | Removes the AI assistant: drops `ai_conversation`, `ai_profile`, `ai_credential`, `ai_provider` and the `ai.use`, `ai.manage` permissions; `api.use` becomes «API y MCP»                                                                                                                                      |
| `0048_mail.sql`               | Email accounts: `mail_account`, `mail_folder`, `mail_sync_state`, `mail_message`, `mail_message_location`, `mail_attachment`, `mail_archive_reference`, `mail_job`, `mail_worker`, `mail_oauth_state`, `mail_profile`; permissions `mailbox.use` and `mailbox.manage`; the Correo electrónico extension (off) |
| `0049_mail_personal.sql`      | Email accounts are set up by each person in the Account: drops `mailbox.manage`, clears the administrator pause and profiles of accounts (the `mail_profile` table stays)                                                                                                                                     |
| `0050_mail_send.sql`          | Sending mail: `mail_account.smtp_host` and `smtp_port` (an IMAP account's SMTP server)                                                                                                                                                                                                                        |
| `0051_mail_more.sql`          | Signatures, the web server and CalDAV address of an account, `mail_contact` (recipients by name, filled from existing mail), `mail_calendar` (the CalDAV calendars found and which show)                                                                                                                      |
| `0052_mail_meetings.sql`      | Who sends an account's invitations (`calendar_scheduling`: its CalDAV server or Grafito by mail), arrival index for `wait_for_mail`, the whole history by default (accounts at the old 30 days look back again)                                                                                               |
| `0053_mail_flags.sql`         | Spam and trash folders sync by default (existing accounts turned on and due now)                                                                                                                                                                                                                              |
| `0054_mail_threads.sql`       | Conversations: index on mail_message (account_id, thread_id); IMAP threads from References                                                                                                                                                                                                                    |
| `0071_calendar.sql`           | Calendars (`calendar`, one per person at first and one per workspace), who they are shared with (`calendar_user_grant`, `calendar_org_grant`), what each person shows (`calendar_pref`), `calendar_event` and the scheduled mail (`mail_scheduled`)                                                           |
| `0072_people_search.sql`      | Indexes to find people by a piece of their name or login                                                                                                                                                                                                                                                      |
| `0076_chat.sql`               | Permission `chat.use`; `chat_conversation` (direct, group, or the channel of a workspace's organization), `chat_member` (role, read up to, muted) and `chat_message`, numbered within its conversation                                                                                                        |
| `0077_chat_attachments.sql`   | What goes with a message (`chat_message.extras`) and the files sent (`chat_file`)                                                                                                                                                                                                                             |
| `0078_chat_more.sql`          | Answers (`chat_message.reply_to`), reactions (`chat_reaction`) and the index that finds words in messages                                                                                                                                                                                                     |
| `0079_notices.sql`            | `notice`: what the bell of the taskbar tells each person; joining an organization starts the unread count of its channel                                                                                                                                                                                      |
| `0080_chat_keys.sql`          | End-to-end encryption: `chat_identity`, `chat_key`, and the number of the key of each conversation and message                                                                                                                                                                                                |
| `0081_chat_backup.sql`        | `chat_backup_request`: who asked to save a copy of a conversation, and until when they may                                                                                                                                                                                                                    |
| `0083_calls.sql`              | Permissions `calls.use` and `calls.record`; `call_room`, `call_person`, `call_message` (until the call ends), `call_recording` and `call_recording_part`                                                                                                                                                      |
| `0084_data_changed.sql`       | `data_meta.changed_at`: when the pages of an application, or the views of a table, last changed, for the file retention                                                                                                                                                                                       |
| `0085_graph_settle.sql`       | `graph_sync`: up to where the copy to Grafeno is whole, and what it has to look at again                                                                                                                                                                                                                      |
| `0086_workspace_download.sql` | `workspace_download`: whether what is in a folder of a workspace may be downloaded, for everyone or per person                                                                                                                                                                                                |
| `0087_chat_posting.sql`       | `chat_posting`: who may only read, write, or also attach in the channel of a workspace, for everybody or per person                                                                                                                                                                                           |
| `0103_projects.sql`           | The extension `proyectos`, off, and its three permissions; `project`, `project_member`, `project_role`, `project_code`, `project_org_enabled`, `work_team`, `work_team_member`, `work_choice`, `work_change`; `project_access()` and `project_managed()`                                                      |
| `0104_work.sql`               | `work_package` and what hangs from it: `work_alias`, `work_person`, `work_relation`, `work_comment`, `work_document`; `work_flow`, `work_flow_version`, `work_type`, `project_type`; the states, severities, resolutions, types and the flow there are at first                                               |

## Access flow

1. `AccessGate` calls `accessState()`. If there is no administrator yet, it
   shows "Primera vez" (first run).
2. After creating the administrator or signing in, it forces a password change
   if `mustChangePassword` is set.
3. With a valid session, `VaultApp` opens that user's vault (`openVaultFor`)
   and renders nothing until it is loaded. `VaultSync` keeps it in sync with
   the server. `SessionWatch` sends a periodic pulse and signs out when the
   configured deadline passes.
4. Server functions use `authMiddleware`, which checks the request origin
   (`isolation.server.ts`) and the session (`verify.server.ts`).

**Focus ring:** after a click, `app/input-modality.ts` sets
`<html data-modality="pointer">` and the focus ring stays off, even when a key
is pressed later. Without it, the browser draws the ring on the clicked row as
soon as any key is pressed. Tab turns the ring back on.

**One session per browser.** All tabs share it:

- The bearer token (`lib/auth/bearer.ts`) lives in `localStorage`. It is the
  fallback where the `__Host-` cookie isn't kept (plain http on a network).
- `SessionSync` writes the signed-in user id to `grafito.session-user`.
  Another tab hears it through the `storage` event. An empty value (sign-out or
  an expired session) sends every tab to the sign-in screen and drops the
  token. A different user reloads the tab, so a browser never shows two
  accounts at once.
- `lib/uuid.ts` and `lib/clipboard.ts` cover `crypto.randomUUID` and
  `navigator.clipboard`, which browsers only offer on `https://` and
  `localhost`.
- `trustedOrigins` is a function (`lib/auth/server.ts`). It accepts the
  `Origin` of a request sent to that same host (`Host`, or
  `X-Forwarded-Host`), so the server's IP and a proxy's domain work without
  being listed. `BETTER_AUTH_TRUSTED_ORIGINS` adds other sites. Better Auth's
  "Invalid origin" is shown as a message naming that variable.
- Because that trust follows headers the client can write, `api/auth/$`
  refuses redirect fields (`callbackURL` and friends) that are not paths on
  this site (`lib/auth/redirect-guard.ts`), and public email sign-up
  (`lib/auth/signup-guard.ts`). Since Better Auth 1.7 the SSO provider is a
  social provider (`signIn.social`, `/callback/sso`); the old
  `/oauth2/callback/sso` is rewritten to it.

## Known gaps

- Without `DATABASE_URL`, a production build (the image or `npm start`) runs
  on PGLite in memory: it works, but everything is lost when the process
  stops. It is for a quick try only; an installation needs Postgres. In
  development (`npm run dev` with `GRAFITO_INTERNAL_DEV=1`) PGLite keeps its
  files in `.data/pglite`. The build ships PGLite's `.data` and `.wasm` files
  (`traceDeps` in `vite.config.ts`).
- Uploads that never reach a document (an abandoned tab mid-upload) leave
  orphan objects. A periodic sweep is on the roadmap.
- MinIO's capacity shows in the storage panel because the compose file sets
  `MINIO_PROMETHEUS_AUTH_TYPE=public`, reachable only inside the Docker
  network and on `127.0.0.1`.

## Role permissions

Roles and their permissions are managed in Administration → Roles (table
`app_role_permission`). They are enforced in three layers:

1. **Server:**
   - Administration functions check the actor's permission (`allows()` in
     `server/profile.ts`).
   - Vault functions filter by `context.userId` and check write and delete
     permissions.
2. **Vault store** (`app/vault/store.ts`): every action that modifies the
   vault checks `can()` before changing anything. That covers create, edit,
   rename, delete, move, link, upload, import, edit mode and the graph. This is
   the lock that keyboard shortcuts and drag and drop can't bypass.
3. **Interface:**
   - Hidden without permission: the graph, "new note", portfolios, upload,
     link, and menu actions.
   - Disabled without permission: Edit, Split, task checkboxes and the title
     (read-only).
   - Without `notes.read`, the vault shows a notice.

`sessionPulse` returns the permissions every 12 seconds, so a role change takes
effect without signing in again. If editing or the graph is revoked, the view
falls back to Read and the graph closes by itself. The initial administrator
always has every permission, and their role can't be changed (in the interface
or on the server).

## Sharing

Every note and portfolio is **private** by default. If their role has
`notes.share`, the owner can change that with "Compartir…" (Share…), from the
editor's "more actions" menu or by right-clicking in the directory.

| Visibility | Who sees it                                                          | How                                                                                                                                                  |
| ---------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private    | Only the owner                                                       | No row in `share_item`                                                                                                                               |
| Shared     | The chosen users and organizations, with `access` = `read` or `edit` | In their directory, under the **Compartidos conmigo** root (`vault/SharedSection`). Items open in the main area. `/shared` remains for direct links. |
| Public     | Anyone with the link, without a session                              | `/p/<token>` (random 192-bit token), always read-only                                                                                                |

- **Editing:** with `edit` access, `editSharedDoc` writes to the owner's vault
  through `updateNote` (with the editor as author), only if the note is still
  at the version the editor opened (`baseUpdatedAt`). Otherwise it returns the
  current version, and the viewer offers to keep theirs or overwrite. The
  editor's role also needs `notes.edit`. The owner's browser receives the
  change through sync.
- Sharing a portfolio includes its sub-portfolios and documents.
- The directory and the editor mark shared (👥) and public (🌐) items, including
  ones that inherit the status from a portfolio.

Shared content is read straight from the owner's server vault (`vault_doc`,
`vault_portfolio`), so edits and the owner's changes show up immediately. The
older **published copy** (`published_doc`, `published_portfolio`) is only a
fallback for owners without a server vault:

- **Publishing:** `ShareMirror` refreshes it about 2.5 seconds after each change
  by the owner.
- **Coverage check:** the server recomputes what each item covers
  (`domain/share.ts`) and drops anything extra the client sends.
- **Revoking:**
  - Making an item private deletes its copy and records every open grant and the public link as revoked.
  - Deleting a shared note or portfolio removes its share item the same way.
  - **Revocar** on a person or organization ends that grant at once. **Revocar enlace** clears the public token, so the old URL stops opening. Saving as public again mints a new token.
  - Each grant and each public link can expire: never, in 1, 7, 30 or 90 days, or at the end of a chosen day (UTC). An expired row is retired on the next read. The same applies to a table form's public link.
  - **Actividad** lists who had access (from when, until when, and whether it is still open, revoked or expired) and recent openings.
- **Access:** the server only serves an item to its owner, to its grantees,
  or, if it is public, to whoever has the token.
- **Share mail:** after a new user or organization grant is stored,
  `deliverNotice` (`server/notify.ts`) emails them `/shared/:id` when
  SMTP is on. People who already had access, a public link, and a private
  item are not emailed. A missing address or a mail failure does not undo
  the share.

Limitations:

- Recipients see the last version the owner published from their browser.
  Edits made offline are published when the owner reconnects.
- Shared files are served from storage through signed links (see
  [Files](#files)).

### Loading shared items and workspaces at scale

A workspace can hold thousands of documents, so opening one no longer reads
or sends their text:

- `server/vault-index.ts` keeps, per owner and in memory, the portfolios and
  each document's metadata (title, portfolio, file, manual links and the
  `[[titles]]` it names), without the text. It is tied to the owner's
  `vault_state.revision`: when that changes, only rows with a higher `rev` are
  read, like device sync. `subtree`, `portfolioLineage` and coverage checks
  (`covers`, used on every shared save and file request) read from it.
- The tree (`SharedTree`) travels packed (`domain/share-pack.ts`): one compact
  JSON row per document instead of one serialized object each. Each document's
  row is cached until the document changes, so rebuilding the tree of
  thousands of notes after a save is cheap.
- `GET /api/shared/:id/tree` (and `GET /api/public/:token/tree` for a public
  link, without a session) serves it, gzipped once per version, with an ETag
  (the version and what the person sees). An unchanged tree is a 304. A
  version lasts at most 10 minutes, so cached signed file links never expire.
  During 15 s it is served without checking the revision; after creating or
  deleting something the client asks with `?fresh=1` (`app/shared-open.ts`).
- With Redis, the built tree is shared by all app instances
  (`redisTreeState` and the rest in `redis.ts`): one instance builds a version
  and the others take it, so every instance sends the same body and ETag and
  a browser re-downloads the tree only when it really changed.
- Documents arrive `lazy` (empty `content`): `SharedViewer` asks for the text
  when one is opened (`sharedDocContent`, `publicDocContent`); the links
  panel uses `wikiLinks`, and the graph and mentions come from Grafeno. The directory reuses a tree read less than
  30 s ago when opening a document.
- `portfolioAccess` asks for one person's level in one query (it used to build
  the full member list, with every member of each invited organization), and
  `checkSpace` reads limits and usage once instead of per level.

Other measures for many users: `descendantIds` and the shared index are
linear (they were quadratic with deep trees); named prepared statements in
`lib/db.ts` (planning cost more than running the permission queries); a
10-second cache of verified sessions per credential (`sessionUser` in
`verify.server.ts`; the lease is still checked on every request); gzip in the
gateway for text; indexes for organization grants and the trash (migration
0025). For several app instances: presence in Redis (`redisTouchPresence`),
`claimJob` (`server/jobs.ts`) so periodic jobs run once per round, an advisory
lock around migrations, and `GRAFITO_DB_POOL`.

## Organizations

Administration → Users and permissions → Organizations (`orgs.manage`
permission).

- **Hierarchy:** organizations can have sub-organizations, with no cycles.
  Deleting one deletes its sub-organizations. It is refused while the workspace
  of any of them keeps documents, in its trash too.
- **Members:** each organization has its own members.
- **Sharing:** when a note or portfolio is **shared** with an organization, its
  members and the members of all its sub-organizations see it. The server
  resolves this by walking up from the user's organizations to the roots (a
  recursive query in `server/share.ts`).

## External authentication

Administration → Authentication (`auth.manage` permission). Each provider has
three settings:

- Whether it is enabled.
- The role for new accounts (Member by default).
- The allowed email domains (empty means any).

Secrets are stored in `auth_provider` and never go back to the browser. Saving
with an empty secret keeps the previous one.

| Provider                         | How people sign in                                          | Details                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LDAP / Active Directory          | The «Directorio (LDAP)» tab on the sign-in screen           | The service account searches with the filter (`{{username}}`, escaped), then binds with the person's DN. Has a «Probar conexión» (test connection) button. |
| OAuth: Google, GitHub, Microsoft | A «Continuar con…» button                                   | Better Auth social providers. The panel shows the callback URL to register.                                                                                |
| SSO (OpenID Connect)             | A button with the configured label (for example «Keycloak») | `genericOAuth` with discovery (`<issuer>/.well-known/openid-configuration`) and PKCE. Has a «Probar emisor» (test issuer) button.                          |

On first sign-in, `provision.server.ts` creates the account with the default
role and sets `app_user_role.source` to the provider. The Users list shows it as
a badge.

The Users list also shows each person's first sign-in and last activity
(`app_profile.first_login_at` and `last_seen_at`). `requireLease` updates them
on authenticated requests, at most once a minute per person.

An external account **never** takes over an existing account just because the
email matches. Better Auth uses `disableImplicitLinking`, and LDAP rejects it
with «Ya existe otra cuenta con ese correo» ("another account already uses that
email"). LDAP accounts without an email use `<uid>@ldap.grafito.app`.

The contact email of an external account is the provider's. The
`session.create.after` hook calls `syncExternalEmail`, which copies it to
`app_profile.contact_email` on every sign-in (empty for the synthetic
addresses). Account → Correo shows it read-only. The server functions that
write that field (`saveMailPreferences`, `updateAccount`, `updateVaultUser`)
skip it when `app_user_role.source` isn't `local`.

To test locally, use any reachable LDAP directory or OpenID Connect provider.
`dev/auth-test/` has a sample Keycloak realm and LDAP users. The test services
themselves aren't in `docker-compose.yml`: they live in a local test compose
that isn't versioned.

**Lockfile:** after `npm install <package>` with a different npm than the
image's (Node 26.15.1 / npm 11), regenerate `package-lock.json` like this so the
`Dockerfile`'s `npm ci` doesn't fail:

```bash
docker run --rm -v "$PWD:/app" -w /app node:26.15.1-bookworm-slim npm install --package-lock-only
```

## Server-side vault and sync

Since migration 0008, each user's vault lives in Postgres (`vault_doc`,
`vault_portfolio`). The browser keeps a copy so it can open instantly.
`app/vault/sync.ts` syncs the two:

- **Revisions:** every server-side change gets the user's next revision
  (`vault_state.revision`). Deletions stay as tombstones.
- **Merging:** the browser remembers the last revision it received and a
  fingerprint of each document as last synced. It pulls what is new and pushes
  what changed locally.
  - **Notes:** the first local edit since the last sync records `base`, the
    server version it starts from (`mark` in `app/vault/store.ts`). The push
    carries it.
  - If the server's note changed since `base` (a person it's shared with, the
    MCP or the API, another tab), `pushChanges` merges both with `merge3`
    (`domain/vault/merge.ts`): a line-based three-way merge where lines changed
    on only one side are taken from that side.
  - If both changed the same lines, nothing is written. The note comes back in
    `conflicts`, the editor shows **Usar la suya** / **Guardar la mía**
    (`keepTheirs` / `keepMine` in `sync.ts`), and the note isn't pushed until
    then.
  - A merged note is pulled again, so every tab ends up with the same text.
  - Files, and notes cached before `base` existed, keep "the newest wins".
- **Shared notes:** a person with edit access saves through `editSharedDoc`,
  sending `baseUpdatedAt` and `baseContent`. If the note changed meanwhile, it
  is merged the same way, or reported as a conflict.
- **Who is editing:** each open editor (in Editar or Dividir mode, or a shared
  note being edited) calls `notePresence` every 10 seconds
  (`app/presence.ts`). `server/presence.ts` keeps it in memory for 30
  seconds, so with several Grafito instances each one only knows its own
  callers.
- **Who has it open:** `ViewersNow`, in the heading of every kind of document, says it and asks for
  it with `docViewers` (`app/viewers.ts`): every 4 seconds in company, 8 when others may open it
  and 30 otherwise, only with the tab in sight. It is a list apart from the one above
  (`touchViewers`, shared through Redis by `redisBeat`), without carets. Closing it says so at once;
  otherwise it lasts 45 seconds.
- **When it syncs:**
  - When the vault opens.
  - At once after a deletion.
  - 1.5 seconds after each change.
  - Every 20 seconds.
  - When the tab regains focus.
  - Right after MCP or the API changes something.
- **First time in a browser:**
  - If the server already has the vault and the browser only has the sample
    one, the server's vault is adopted.
  - If the browser had saved notes (older versions), the two are merged and
    whatever is missing is uploaded.
- **Permissions:** the server rejects changes from users without write
  permission, and deletions without the delete permission.
- **Deletions are explicit:** deleting records the ids in
  `app/vault/pending-deletes.ts`; a push sends those and forgets them once
  the server took them. A document the server has that is missing from the
  browser's copy is read again (a full pull), never deleted: when the vault
  outgrows `localStorage`, `persist` drops the copy instead of leaving an
  older one behind, and the next visit loads the vault from the server.
- **Nothing comes back from an old copy:** `pushVault` does not bring back a
  folder or document that is in the trash (or was purged) because a browser
  sent it again; a document edited after its deletion still does (newest
  wins), and so does the sample when the person restores it. What it refuses
  comes back in `dropped`, and the browser drops it.
- **Pushes are bounded:** at most 100 documents or about 2 MB of them, 500
  folders and 1000 deletions per push; folders go first, deleted folders
  before deleted documents.
- **Imports:** a background upload stores each folder (`importFolder`), note
  (`importNote`) and file (`/api/files/uploads/complete` with `doc`) on the
  server under an id the browser chose, idempotently, before it shows it.
  The file's document is stored in the same request that finishes the upload,
  after the antivirus; if that fails the object is deleted. Those items are
  recorded as synced (`markKnown`), so no push sends them again, and a viewer
  can open them at once.
- **Viewers:** an own file whose document the server does not have yet waits
  for the next sync (`onSynced`), and says so; missing, forbidden, empty and
  failed links, PDF download, invalid PDF and rendering errors, and Office
  sessions each have their own message.
- **Links of deleted items:** deleting takes the manual links other
  documents and portfolios had to it out of them, on the server, and keeps
  them in `trash_link`; restoring it puts them back (and a source restored
  later gets its links to live targets back). Purging drops them.
- **Races:** an imported folder gets an id derived from its parent and name
  (`importFolderId`), so two tabs importing the same folder at once write one
  row; an imported document's id is claimed with one insert, so a document
  sent twice at once is stored once and the second upload's object deleted.
- **Backpressure:** a 503 on finishing an upload (antivirus overloaded or out
  of time) makes the job send one file at a time and send that file once
  more, under the same document id.
- **Trash:** a portfolio restored from the trash brings back what was deleted
  with it (same deletion time or later); what was deleted on its own before
  keeps its own entry. Purging a portfolio removes exactly what it shows.
- **Events:** `server/telemetry.ts` writes one JSON line per event (imports
  with the job's id, pushes, slow or missing file reads, viewer failures,
  trash listing, restore and purge, the trash delay): ids, counts, sizes and
  durations only.

## Installation secrets

`server/install-secrets.ts` runs before the first request (global middleware
in `start.ts`) and in `getAuth`. If `BETTER_AUTH_SECRET` or
`GRAFITO_ENCRYPTION_KEY` are missing, or hold the example values older
`docker-compose.yml` files shipped, it uses random ones kept in
`GRAFITO_SECRETS_DIR` (the `grafito_secrets` volume in Docker), not in the
database. The old example encryption key becomes `GRAFITO_ENCRYPTION_KEY_PREVIOUS`
so existing ciphertext still opens. See docs/SECURITY.md.

The image runs the app and mail-sync as the `node` user, not root.
`docker/app-entrypoint.sh` starts as root only to hand the secrets folder
(`GRAFITO_SECRETS_DIR`, by default `/app/.data/secrets`) to `node`, since
installations made before it wrote their secrets as root with mode 0600, then
drops privileges. mail-sync mounts the folder read-only and waits until it can
read the files (`adoptInstallSecrets`).

## Comments

`doc_comment` (migration 0018) holds comments on a note or file.
`server/comments.functions.ts` lets the owner and anyone the document is shared
with (`editableTarget` or `grantedDocOwner`, read-only included) list and add
comments. The author or the owner can delete one. `purgeTrash` deletes them
with the document. `app/comments.ts` keeps them per document in a zustand
store shared by `components/vault/Comments.tsx` and the PDF viewer, and
re-reads them every 20 seconds while visible.

**Notes on a PDF.** A comment can carry an `anchor` (migration 0020): the
same `TextAnchor` as a linked phrase (`domain/vault/anchor.ts`), stored as
JSON. Right-click a selection in `PdfView` and choose **Nota** or **Vincular**.
The menu is not shown on selection: a long paragraph used to miss the popup,
and a selection that crosses pages is clipped to the page under the pointer.
The composer and the note bubble are placed with `placePopup`
(`domain/vault/popup.ts`) inside the scroller's visible frame: a selection
near an edge flips the box to the other side and then clamps it, so the
viewer's border does not cover it. The box is not moved again while the page
scrolls. Embedded annotation markers (the 20px badge) are clamped onto the
page.

Anchored comments are highlighted in yellow and open in a bubble; the comments
panel shows the quoted phrase, and clicking it focuses the PDF there
(`useComments.focusPdf`). The PDF file is never changed. Annotations the
file already has (`page.getAnnotations()`, anything with text except links,
form fields and popups) are listed read-only with a marker on the page.

**Find in a PDF.** Ctrl+F or ⌘F (when focus is not in a field outside the
viewer) opens a bar: the query, “n de total”, previous and next. It scans each
page with `getTextContent` (case-insensitive) and highlights matches on the
text layer. If that layer's text does not line up with the scan, the page
still scrolls. Escape closes the bar unless a note composer or note bubble
has focus. Enter goes to the next match and Shift+Enter to the previous one.

## Signature trail

Signatures exist only on PDFs. Migration 0030 adds `doc_signature`. Migration
0033 adds the rectangle (`page`, `box_x`, `box_y`, `box_w`, `box_h`) and
`doc_signature_file` (the file key after the latest stamp). A PNG or JPEG is
a visual mark. A `.p12` or `.pfx` is the signer's own certificate: Grafito
asks for its password, checks it, and writes a detached PKCS#7 signature
(`adbe.pkcs7.detached`) into that rectangle. The rectangle shows a QR code
on the left and, beside it, "Firmado electrónicamente por", the certificate
name and the time. The QR repeats the name, the time and the certificate
fingerprint. It is not a link to a trust service. Download serves the file
bytes unchanged, so a PDF reader can check the signature. It is not a
qualified electronic signature, and not an eIDAS or trust-service seal. The
image, the `.p12` and the password are used once and are not stored. Public
`/p/` and `/f/` viewers stay a plain `PdfView` (there is no session).

Printing is in the browser (`app/print.ts`). Each viewer says how its document prints with
`usePrinter(docId, …)`, and the heading and Ctrl+P use whatever is there. The sheet is laid out in a
hidden frame that runs no scripts: notes, emails and applications as text on white paper, PDFs as
pictures of their pages at 200 dpi, since browsers disagree on printing a PDF inside a page. Office
files get `Action_Print` sent to Collabora. A viewer registers only with a download link, and a
shared note its classification keeps in travels marked `kept` in the packed tree. Headings use the
`compact:` variant of `styles.css`, measured on their own container and not on the screen.

- The owner, or someone who can edit the PDF, draws one rectangle per person
  (`placeSignatureBox`). The rectangle goes on a copy of the PDF
  (`signature-copy.ts`, migration 0068): `signedOn` answers the document
  itself when it is such a copy or already carries a stamp, else the current
  copy of that same file, made and shared like the original if there is none
  (a partial unique index keeps two simultaneous requests on one). `signPdfBox`
  does the same for a request left on an original by an earlier version, so a
  stamp never replaces an original's file. `signatureState` names the copy, and
  the viewer opens it. The picker is `signatureAudience`
  (`domain/signature-people.ts` keeps the owner and the caller, and drops
  workspace accounts). It is not every user in the system. In a personal
  folder it is the people who can already open that document — a direct share
  of the file, or a portfolio share that covers it, including members of an
  invited organization — plus the owner, who can be given a rectangle and
  sign it. In a workspace it is the organization members who can open that
  document (`workspaceDocumentReaders`), plus administrators and
  whole-share editors (`share_grant` `admin` or `edit`). It is not the whole
  organization: a grant on the workspace root would otherwise list everyone.
  The person placing the rectangle is included, so they can sign their own
  box. `placeSignatureBox` rejects a signer outside that list. Grafito does
  not share the document in order to ask. A pending rectangle for the same
  person can be moved. A signed one cannot be drawn again. **Quitar** deletes
  only a pending rectangle.
- The person signs once (`signPdfBox`), with a PNG or JPEG or with a `.p12`.
  An image is drawn by `signature-stamp.ts` (pdf-lib) in the crop box
  (`domain/signature-box.ts` maps the on-screen rectangle for rotations 0,
  90, 180 and 270) and the image bytes are discarded. A certificate is opened
  by `signature-p12.ts` with the password the person just typed. A wrong
  password is refused and nothing is written. The appearance is a QR code
  and the name, then the private key signs the PDF. The password and the key
  are dropped. A later certificate signature is appended, so a reader can
  still check the earlier ones. An image is refused once a certificate
  signature is present, because rewriting the file would make a reader
  report it as altered. `doc_signature_file` remembers the latest key, so a
  later person's stamp does not mark earlier rows as stale. Replacing the
  file any other way does. The earlier file version stays in the history.
- Who can read the PDF sees the rectangles and the list (**Firmas**). A
  signed rectangle leaves the image visible and shows the name. The bar
  re-reads every 20 seconds, and a new stamp reloads the PDF for whoever has
  it open. Pending requests are listed on the Carpeta Personal page.
- Notes and other files have no signature bar and no **Firmas…** menu.
  `requestSignatures` (a confirmation without a rectangle) remains on the
  server, but the list only returns rows that have a page.
- `purgeDoc` deletes the rows and `doc_signature_file` with the document.

## Space and portfolio permissions

Migration 0022. Only files count: `vault_doc.file_size` of `kind = 'file'`,
trash included, versions excluded. `vault_doc.uploaded_by` says who uploaded
a file (empty: the vault owner), so a file someone added to another person's
shared portfolio counts for them.

- **Limits** (`server/space.ts`): `space_user` (or `app_setting
.space_default_user`), `space_portfolio` (the portfolio and its
  subportfolios) and `space_member` (a user inside a portfolio). `checkSpace`
  checks the uploader's total and, for the target portfolio and every one
  above it, the portfolio's and the uploader's share. It runs when an upload
  starts (declared size) and when it completes (real size; the object is
  deleted if it doesn't fit), and again in `addSharedFile`. `checkShares`
  (`domain/space.ts`) keeps every member share, and their sum, within the
  portfolio's.
- **Access levels:** `read`, `edit`, `admin`, on the share item and optionally
  per grant (`share_grant.access`, `share_org_grant.access`). The effective
  level is the highest among the user's direct and organization grants
  (`grantedItem`, `sharedWith`, `portfolioMembers`). `writeShare` keeps
  per-grant levels when the owner saves the share again.
- **Adding to a shared portfolio** (`edit` or `admin`): uploads take
  `shareId` and `portfolioId` (`server/upload-target.ts`); the object key is
  under the owner (`vault/<owner>/…`) and `mayUpload` lets the uploader send
  its parts. `createSharedNote` and `addSharedFile`
  (`server/space.functions.ts`) write into the owner's vault, whose browsers
  get it with the normal sync.
- **Who manages what:** the owner and `admin` members split a portfolio's
  space and change direct members' levels (`SpaceDialog`); the system
  administrator (`space.manage`) also sets personal and portfolio limits
  (`QuotaBoard`).
- **Personal and workspace space are apart:** a file in a workspace's vault
  counts there and never for its uploader (`userUsage`, `uploadedBy`,
  `checkSpace`). The system administrator sets the workspace's total
  (`workspace.bytes`); its administrators set the limits of its people and of
  the folders inside (`maySetLimit`).

## Workspaces

Migration 0024, and 0032 for per-folder access. A workspace is the vault of an
internal account (`workspace.owner_id`, a `user` row with no password or
provider, hidden from user lists) shared with its organization
(`share_org_grant`). The share item's access is `read` (0032 also rewrites
older rows that were `edit`), so a member of the organization sees the
workspace and not what is inside. Its administrators are direct grants with
`admin`: only they can edit, create and delete by default, and only they see
who has access. `SpaceDialog` lists no one unless the caller administers the
workspace. An administrator grants `read` or `edit` on one portfolio in
`workspace_access` (`setWorkspaceAccess`) and can replicate that grant, or
its removal, onto the portfolios inside it (`descendantIds`).
`visibleWorkspace` (`domain/workspace-view.ts`) keeps the root and the
ancestors of a granted portfolio as shells (the path, no documents) and
includes documents only in granted portfolios. The full tree stays in the
shared-tree cache; `limitWorkspaceTree` filters a copy for that reader and
puts `folderAccess` in the packed body, so the ETag changes when the grants
do. A direct `edit` grant on the share still sees and edits the whole tree.
`workspace.bytes` is its total; `workspaceChildren` finds the nearest
workspaces below, whose totals must fit in it (`checkWorkspaceBytes`), and
`workspaceOwnLimit` (what is left) is the root portfolio's limit in
`portfolioLimit`. `userUsage` leaves workspaces out and `checkSpace` skips
the personal limit for them. Renaming the organization renames the account,
the root portfolio and the share. `sharedWith` marks workspace shares so the
directory lists them apart (`SharedSection workspaces`). Creating and
uploading use `mayWriteInPortfolio`: an administrator or a whole-share editor
anywhere, anyone else only in portfolios granted `edit`. A subportfolio they
create is granted back to them. Deleting a portfolio requires `edit` on it
and on every descendant, so a hidden child is not removed. Inside the vault
(`SharedViewer` with `index={false}`) the outline, links and comments are the
existing context pane; the viewer's own aside stays only on the standalone
shared and public screens. A folder from the computer, with its subfolders,
uploads to the Carpeta Personal or to a writable workspace portfolio
(`folderPlan` in `domain/vault/folders.ts`). A drop on a workspace or on a
portfolio under **Compartidos conmigo** is taken by that row
(`SharedSection`) when the user can edit it, and does not fall through to
the Carpeta Personal. A document share, or a portfolio they cannot edit, is
refused. Uploads (`uploadFile`, `uploadToShared`, `uploadFolderToShared`)
are stored and listed without opening the new document. Creating a note,
a drawing or a table still opens it.

Migration 0065 adds two things. `workspace_default_access` gives the whole
organization one permission on a portfolio (`setWorkspaceOrgAccess`, the
"Toda la organización" field of `SpaceDialog`); a person's own row in
`workspace_access` still wins, and `none` keeps one person out. The view
`workspace_effective_access` joins both, and every reader of folder access
(`workspaceGrants`, `workspaceFolderLevel`, uploads, signatures) reads it.
A replicated grant is stored with `inherit`, and the trigger
`workspace_inherit_access` copies those rows onto every portfolio created
later below it, so documents still uploading into new subfolders are born
with that access. Migration 0067 does the same when a portfolio is moved
(`workspace_inherit_moved`), without touching what it already had.

`server/shared-move.ts` moves documents and folders inside a share: it asks for edit access to
all that moves and to the destination, and checks the classification and the limits of the
folders that are entered, then writes everything in one transaction.

The access is written by `server/workspace-access.ts`, each change to a whole tree in one
statement. `setWorkspaceDefault` over a tree also removes the `read` and `edit`
rows that people had only inside it (rows from before 0065 among them), so the
organization's permission is what everyone gets; a row in the top portfolio
wins inside too, and `none` rows stay. `copyWorkspaceAccess` leaves every
portfolio inside with exactly the rows of the top one
(`replicateWorkspaceAccess`, the button of `SpaceDialog`): permissions given
before without `inherit` are never widened by a migration, because nothing
says whether whoever gave them meant the subfolders. `grantFolderCreator`
writes no row for a creator who already edits.

A document can have an access of its own (migration 0069): `workspace_doc_access`
per person and `workspace_doc_default` for everyone. There is one rule, in this
order: the person's row in the document, the document's default, the portfolio's
(the person's, then the organization's), nothing. It is written twice, once for
questions about one document and once for whole trees, and a unit test keeps both
in step: `workspace_document_level` in SQL and `documentLevel` in
`domain/workspace-view.ts`, over the rows `workspaceGrants` reads. Without rows
of its own a document has exactly its portfolio's access. Everything that opens
a workspace document goes through it: the limited tree, `grantedDocOwner` and
`editableTarget` (`share.ts`: opening, files, history, comments, drawings,
tables, Office), `readableShared` (search), WebDAV, MCP, signatures, properties,
the trash and change notices. `visibleWorkspace` shows a document whose
portfolio is hidden in the nearest visible one; classification still uses the
real one, which never leaves the server. A file link given through a share
carries the person it was given to (`u`, signed) and asks again on every use, so
withdrawing access also ends links already given; an open note learns it from
`notePresence`. The trigger `workspace_document_moved` keeps a move from
widening anyone's access, whichever code moves the document. Programs that save
over WebDAV by putting a new file in the place of the old one would lose its
access: `replaceDocumentAccess` passes it on when a document is moved over
another or takes a name the same person left free less than two minutes ago
(`dav/vacated.ts`, in memory like the locks); coming from another folder, each
person keeps the lower of both (`workspace_document_narrow`, migration 0070). What
a document gives everyone is for the organization's members only. A grant with
`inherit` and the apply button also reach documents (`grantWorkspaceFolders`,
`setWorkspaceDefault`, `copyWorkspaceAccess`); the signing copies follow their
original (`withSigningCopies`).

A system administrator (`isSystemAdmin` in
`server/profile.ts`: `app_admin` or the `admin` role) is an administrator of
every workspace without being a member (`grantedItem`, `sharedWith`,
`portfolioAccess`), and no per-person limit applies to them (`userLimit`,
`checkSpace`, `setMemberSpace`); folder and workspace limits still do.
Search (`searchDocuments`) also looks in the vaults of workspaces and shares
the caller can read and keeps only the hits `readableShared` allows.

### Right-click from a page's own buttons

`components/ui/use-auto-context-menu.tsx` builds a context menu from the
buttons of the area that was right-clicked: those of the row under the
pointer (`li`, `tr`, `[data-menu-row]`) or, elsewhere, the ones not inside a
row. Each item clicks its button, so every admin sub-page and the trash get
right-click actions without a second list to maintain. `data-menu-label`
renames an item, `data-menu-skip` leaves a part out (the breadcrumb), and a
row's own menu (which stops the event) still wins. Only actions make it in:
buttons that are a whole row, multi-line cards, and tabs, switches, radios,
pressed, selected, expandable or current buttons are left out, since a
click already does that.

### Trash, menus and graph of a workspace

`deleteSharedDoc` and `deleteSharedPortfolio` (`server/workspace-trash.functions.ts`)
send a document, or a portfolio with all it contains (never the shared
portfolio itself), to its owner's trash. In a workspace that requires `edit`
on the document's portfolio, and on every portfolio inside a deleted one. In any trash, `listTrash` (`server/vault.ts`) shows a deleted
portfolio once, top-most, with its documents counted and hidden;
`restoreTrashItem` brings it back with what was inside (and its deleted
parents), and `purgeTrash` purges every id it is given (or the whole trash).
`TrashBoard` selects several rows. A plain click on the only selected row,
or on empty space, clears the selection. **Eliminar** sends every selected
id and then drops them from the selection, so **Recuperar {n}** counts what
is left. For a workspace that trash is the internal account's, so `myWorkspaceTrashes`,
`workspaceTrashList`, `…Restore` and `…Purge` let its administrators (and
`space.manage`) use it; `TrashBoard` shows one tab per workspace. Right-click
menus use `components/ui/ContextMenu.tsx` and `use-context-menu.tsx`; the
directory's shared rows call `app/shared-actions.ts`, the same actions as the
viewer's buttons. `VaultApp` draws the graph of the open shared tree
(`asDocuments` in `share/shared-tree.ts`) when there is one. Workspace
administrators must belong to the organization or a sub-organization
(`orgMemberIds`).

## Links to portfolios and shared items

Migration 0023 gives `vault_portfolio` a `links_json` (synced like a
note's; `pushChanges` only overwrites it when the browser sends it, so the
API and Git keep it). Its `description` column is no longer used. A `ManualLink` may carry
`target: "portfolio"` and `shareId` (the target belongs to someone else and
is reached through that share). `app/shared-links.ts` caches the shared
trees (two minutes), resolves those targets for the graph, the context pane
and the portfolio page, and `pruneShareLinks` drops a link when the server
says there is no access (`fetchSharedTree` returns `null`) or the target is no
longer in the share. A network error never prunes. In the graph
(`graphExtras` in `GraphView`), portfolios with or behind a link are
diamonds and shared targets have a dashed border; `[[wiki]]` links still
only resolve to the owner's own notes. The edges themselves come from
Grafeno (`useGraphEdges` in `app/graph.ts`); the browser only adds these
nodes.

An editable document or note inside a workspace or another shared portfolio
can be linked the same way, when the role has `links.manage` and the person
can edit that portfolio (`setSharedLink`, `server/shared-link.ts`). The
destination is another document, note or portfolio in the same share. The
link is written on the owner's `vault_doc.links_json` and does not carry the
viewer's `shareId`. `linkKept` keeps a portfolio target in the published tree
(a portfolio id is not a document id). A public `/p/` viewer has no
**Vincular**. The shared graph draws document-to-document edges; portfolio
targets show in the context pane.

## Graph (Grafeno)

The graph, the links between documents and **Menciones** are read from
Grafeno, a graph engine, instead of being computed in the browser from every
document. Postgres stays the source of truth; Grafeno holds one namespace per
vault with the links already resolved. Details: [docs/GRAPH.md](docs/GRAPH.md).

- **Copy:** `nextRevision` (every vault write) nudges `server/graph/sync.ts`,
  which writes the records whose `rev` is newer than `graph_sync.rev`
  (migration 0038), re-reading 20 revisions back because a revision is
  reserved before its rows are written, and once more a minute after a change
  for the writes that took longer (migration 0085). One replica copies at a time
  (`claimJob`). A vault Grafeno lost is copied again, and namespaces of
  deleted owners are dropped, every five minutes.
- **Model:** ids become UUIDs (`nodeId`); links point at a `Title` node
  (wiki) or a `Ref` node (manual), and each document points at its own
  `Title` (`titled`) and `Ref` (`is`), so a link resolves whenever its target
  appears, is renamed or comes back from the trash.
- **Reads:** a vault's edges are one GQ query (`ALL_EDGES`), kept per owner
  until `graph_sync` moves. A share's edges are its owner's, filtered to the
  records the reader's tree shows: asking Grafeno for thousands of ids is far
  slower than reading the whole namespace. Mentions read adjacency
  (`neighbors` into the `Ref` and the `Title`). Edges travel packed
  (`domain/graph-pack.ts`).
- **Off:** with the **Grafo** plugin paused, no `GRAFENO_URL`, or the engine
  not answering (health checked every 10 s), `useGraphAvailable` is false:
  the graph button, **Ctrl+G**, the graph of shares and public links and the
  **Menciones** section hide. A failed query keeps the graph; only a network
  failure turns it off.
- **SDK:** `@grafenodb/client` is pinned to one version in `package.json`, so two
  builds of the same commit are the same.
  `grafenoReachable` uses `connect()`, so an SDK that does not speak the
  engine's API turns the graph off with a reason (`grafenoProblem`).
- These server functions are POST: a GET server function carries the
  session token in its URL.
- **Drawing:** `GraphGpu` (cosmos.gl, WebGL2) runs the force layout and the
  drawing on the GPU and labels a sample of the visible points on a 2D canvas
  on top. `GraphView` keeps the toolbar, the node card and the 2D canvas as
  the fallback without WebGL2 (`app/webgl.ts`). Its graph data is memoized,
  because zooming re-renders it many times a second.
- **Communities and importance:** `server/graph/analysis.ts` writes direct
  `linked` edges in Grafeno and runs Louvain and PageRank on them, at most
  every 30 s per changed vault, and keeps the result in `graph_analysis`
  (migration 0039). `graphEdges` sends it packed with the links
  (`packAnalysis`), only for the records the reader sees. `GraphGpu` colours
  the twelve largest communities, sizes nodes by PageRank and pulls each
  community together with cosmos.gl's cluster force.
- **3D:** `Graph3d` (three.js) draws notes, files and portfolios as three
  instanced meshes and every link as one `LineSegments`; `graph3d.worker.ts`
  runs d3-force-3d with a community pull off the main thread and posts
  positions back as a `Float32Array`. Colours come from `graph-paint.ts`,
  shared with `GraphGpu`. Both load on demand.
- **Orphans, bridges, related:** orphans are counted in `GraphView` from the
  links it has. The analysis also runs betweenness (sampled) and stores it as
  `bridge`; `GraphView` highlights the top 2 % with `highlightedPointIndices`.
  `graphIncoming` returns `related` beside the mentions: `RELATED` runs
  `algo.linkPrediction` (Adamic-Adar) on the `linked` edges for one document.
  Migration 0040 makes stored analyses run again to gain `bridge`.
- **Entorno and Camino:** `neighbourhood` and `shortestPath` in
  `domain/vault/graph.ts` walk the links the browser already has, in either
  direction (breadth first). `GraphGpu` highlights a path with cosmos.gl's
  `highlightedPointIndices` and `highlightedLinkIndices`.

## Editor colors

`components/vault/HighlightLayer.tsx` draws the note under the editor's
`<textarea>`, colored by `domain/vault/md-highlight.ts` (line by line, with
fenced code; the spans always add up to the original text). The textarea
keeps its text transparent, so the cursor, selection, shortcuts and `[[`
autocomplete stay native. Both share `EDITOR_TEXT` (font, padding, wrapping,
`scrollbar-gutter`) and the layer follows the textarea's scroll. Colors are
CSS variables in `styles.css` mixed with the theme's text color; bold uses a
text shadow, not a heavier weight, so glyph widths never change.

## Editor undo

The note editor is a `<textarea>` controlled by React over a colored layer
(`HighlightLayer`). The browser's own undo fails there: each change made by
code (toolbar, `[[…]]` suggestions, sync) rewrites the value and breaks its
history, so Ctrl+Z undid something else and the text fell out of step with its
colors. `domain/vault/undo.ts` keeps full states (text and selection):
typing within a second in the same line is one step, every change by code is
its own step. `EditorPane` records before each change, handles Ctrl+Z /
Ctrl+Y / Ctrl+Shift+Z itself, and starts over when the note changes from
outside (another device), so undoing never reverts someone else's text.

## Downloading a portfolio

`server/export.ts` turns a portfolio and its subportfolios (or the whole
vault, `all`) into `.zip` entries: a folder per portfolio, `<title>.md` per
note and each file as is, with names made safe and unique per folder.
`server/zip.ts` streams them without compression, reading each file from the
store as it goes, so memory stays flat; it stops at 4 GB or 65,535 entries
(no ZIP64). The app asks `portfolioZipLink` for a signed link (`signToken`,
five minutes, carrying what the role may export) and opens
`GET /api/portfolios/:id/download`, which also accepts a personal API token.

Of a share or a workspace, a folder, a document or a selection:
`planShared` starts from the tree the person is shown (`sharedTreeForUser`), so
nothing they cannot see or download enters, and what hangs from a nearer folder
because its own is hidden goes there too. `sharedZipLink` signs who asks and
`POST /api/shared/:id/download` takes the choice in a form, which may be
thousands of ids, and looks at everything again.

Whether a workspace lets people download is `workspace_download` (migration
0086, `server/workspace-download.ts`): a yes or no per folder, for everyone or
for one person. The person's nearest row going up counts first, then everyone's
nearest, then yes. The role and the classification are asked besides, and
whoever runs the workspace always may. `mayTakeDocument` asks it for file links
(on every use), Office exports and mail attachments, `mayDownload` for WebDAV,
and the tree of the workspace leaves out the download link; moving something
to a folder that lets it out is refused.

## Git sync

Optional (plugin `git`, off by default; permission `git.sync`, admin only).
See docs/GIT.md for the behavior. Migration 0021 adds `git_link` (a portfolio
or `all` per user, provider, server, repository, branch, folder, direction,
encrypted token, webhook secret, last commit) and `git_link_file` (each synced
path with its document, Git blob id, the document's `updated_at`, title and
portfolio at that moment, and the note's text as the merge base).

- **Providers** (`server/git/providers.ts`): GitHub (git data API: blobs, a
  tree on the parent's, a commit, then a non-forced ref update, so a moved
  branch fails and is retried) and GitLab (`/repository/commits` with
  actions, after checking the head). No redirects are followed and only
  github.com, gitlab.com and the hosts in `GRAFITO_GIT_HOSTS` are called, so a
  user can't point the server at an internal address.
- **Engine** (`syncLink` in `server/git/sync.ts`): compares each document and
  path with its `git_link_file` row. Paths stay the same while a document's
  title and portfolio don't change. Remote content is compared by Git blob
  id (`gitBlobSha`), local content by `updated_at`, so an idle sync is one
  API call. Pulled changes go through `updateNote` / `replaceFile` /
  `createNote` (history, notifications, revisions for the browsers). Notes
  changed on both sides go through `merge3`; a failed merge or a file keeps
  the repository's version as a «(Git)» copy. Rows for pushed changes are
  saved only after the commit, so a failed commit is retried without losing
  or duplicating anything. It refuses to run if the branch or the whole
  folder disappears after a sync, instead of trashing everything.
- **Timer** (`startGitSync`, started with the session lease like the mail
  notifier): every 30 seconds it runs the links that are `pending` or older
  than `GRAFITO_GIT_SYNC_MINUTES`. One run per link at a time.
- **Webhook** (`/api/git/hook/:id`): GitHub's `X-Hub-Signature-256` (HMAC of
  the body) or GitLab's `X-Gitlab-Token`, compared in constant time; marks
  the link pending and runs it.

## Data tables (phases 1 to 3)

- **A document like any other:** a table is a `.tabla` file
  (`domain/vault/table.ts`, created by upload like a drawing), so portfolios,
  sharing, workspaces, moving, the trash and manual links work unchanged.
  `FileView` opens it in `components/vault/TableView.tsx`. A public share of
  the document shows a notice (the grid needs a session). A **form** has its
  own link, `/f/:token` (`routes/f/$token.tsx`), which only inserts a row.
- **Data in Postgres** (migration 0026, `server/table.ts`): `data_field`
  (columns: type, options, position) and `data_row` (`cells` as `jsonb`, one
  key per column) per owner and document. A cell is written alone
  (`cells || jsonb_build_object(…)`), so concurrent edits of different cells
  don't overwrite each other. Deleted rows keep a tombstone so clients learn
  about them; purging the document from the trash deletes its data.
- **Column types:** text, **identifier** (unique in the column; empty cells
  may repeat; comparison trims and ignores case), number, date, **time**
  (`HH:MM`, 24-hour), select, checkbox, vault link, **relation** (row ids of
  another table, `options.tableId`), **file** (vault documents created from
  an upload in the table's portfolio) and formula. A new table has no
  columns until someone adds one. Columns already named Nombre are left as
  they are.
- **Right-click** on the table (grid, board, gallery or calendar) lists the
  toolbar actions, including the four views. A text field keeps the browser
  menu.
- **Forms** (migration 0027, `data_form`, invites in 0031): one per table.
  `fields` is the columns it asks for. Turning on **Enlace público** and
  saving creates `public_token` and opens `/f/:token` for as long as the
  expiry says (or with no expiry). Anyone with that link adds one row and
  cannot see the table. It does not require an account. Separately, the form
  can be sent to users or organizations (`data_form_invite`). They get an
  email, when SMTP is on, with `/forms/:inviteToken`. That page asks
  them to sign in and shows only the questions. The invite token is not the
  public one: forwarding it does not open the form for someone who was not
  invited. Mail is best-effort; saving the form or the share does not fail
  when SMTP is off or a person has no address. Without a session, sending is
  limited (`server/form-limit.ts`): 5 rows and 10 files a minute per address
  (the last `X-Forwarded-For` entry, the one the gateway adds) and 60 rows a
  minute per form, in each instance's memory. Public submissions and public
  attachments (up to 6 MB, stored like any file) do not require a session
  and never return existing rows. Identifier and time are allowed on the
  public and invited pages; vault links, relations and formulas are not.
- **Search:** Grafeno is the search engine for what is uploaded to the
  vault; Postgres never answers a text query on documents and holds no text
  index on them. Mail, the short log and the audit stay out of Grafeno.
  `indexTable` writes cell text to `data_meta.search_text`. A background
  pass (`server/index/run.ts`, started with the first request) sends notes to
  Grafeno in batches, one request per owner, and files one at a time after
  extracting their text (kept in `doc_index.body`, read by id only), into
  one namespace per vault, `text~grafito-doc-<owner>`, with a full-text index
  (`simple` analyzer) and node ids equal to the documents' ids
  (`server/index/grafeno-text.ts`). Each vault keeps a mark, `index_state.rev`, so a pass reads only
  what changed above it; the mark follows a minute behind (`server/index/mark.ts`), since a
  revision is reserved before its document is written; a full check against `content_index` runs every half
  hour. The text is the note, the cells, or the
  file itself: PDF, Word (`.docx`), Excel, PowerPoint and OpenDocument. Only
  what the panel allows is indexed (Fuentes → Notas y referencias, Seguridad → Subir sin indexar); a file with no text Grafito reads (a photo, a scan, the
  old binary `.doc`, a damaged file) is skipped, done for its revision with
  no error, and counted under **Omitidos**. While Grafeno is missing or does
  not answer nothing is indexed: the documents wait and the pass resumes by
  itself. `queryContent` (`server/index/query.ts`) sends the phrase to
  Grafeno (its words in order, the last as a prefix while it is being
  typed), which returns the documents best first; Postgres is then read by
  id for their metadata and text, and each occurrence is shown with the
  words around it. The header search and the command palette ask
  `searchDocuments`; `search_notes`, `list_notes`, `GET /api/v1/notes?q=` and
  the mail attachment picker use the same engine, limited to what that
  person can open. A rename finds the notes linking to the old title through
  Grafeno too. Without Grafeno searches say they are unavailable (a
  reference by its exact title still resolves). **Reindexar** under
  Monitorización y logs → Indexación clears the marks and walks everything
  again. See [docs/GRAPH.md](docs/GRAPH.md#search).
- **MCP:** `query_table`, `add_table_row`, `set_table_cell` and
  `delete_table_row` live in `server/mcp/tools/tables.ts`, gated by
  `notes.read` / `notes.edit`.
- **Access** (`server/table.functions.ts`): one's own table, or one in
  something shared with edit (or read) access, with the same checks as a note
  (`editableTarget`, `grantedDocOwner`); reading needs `notes.read`, changing
  `notes.edit`. Values are cleaned per type on the server (`cleanCell`).
- **Live:** the view polls `tableChanges` every 10 s (rows changed since its
  last read, deleted ones and the columns).
- **Vault links:** `syncTableLinks` turns link cells, file cells and the
  target of a relation column into the table document's manual links
  (`links_json`, with a new revision), so they show in the graph and in
  Mentions. `data_meta` remembers which links came from cells, so links added
  by hand with **Vincular** are kept.
- **View:** the grid draws only the visible rows (fixed row height). Search,
  per-column filters and sorting run in the browser over the loaded rows
  (up to 20,000). CSV import and export happen in the browser too. The
  toolbar switches to a **kanban** (group a select column; drag a card to
  change it), a **gallery** of cards or a **month calendar** (a date
  column). The choice is stored in `data_meta.layout` (migration 0028).
- **Applications:** a `.aplicacion` file (`domain/vault/app.ts`) has no data:
  its design (pages, cards, filters) is JSON in `data_meta.layout` of its own
  document, with a revision that goes up on each save, so a save made from an
  older one is refused (`server/app.ts`). `appOpen` returns the design and the
  columns of its tables; `appRows` the rows of one table with only the columns
  asked for, and unlike `tableOpen` it writes nothing and does not index. Each
  table is checked against the share the application was opened through. A table of another vault
  carries its `ownerId` in the design, and `server/app-tables.ts` looks for a share that gives it to
  whoever opens the application, not to whoever made it. The
  browser (`AppView.tsx`, `use-app-tables.ts`) asks for one table at a time,
  draws a chart when it comes into sight, filters in memory and does not poll.
  A slicer is a filter that is also a component: `filtersOf` joins both, and its
  choices are kept with those of the page. Pictures are data URLs of a few known
  types inside the design, so whoever can open the application needs no other
  file. `readsOf` (`domain/vault/pivot.ts`) says which columns each kind of
  chart reads; what was chosen for another kind is neither asked for nor sent.
  A published one (`app_link`, migration 0082; `server/app-link.ts`) has its own
  token and route, `/a/:token` (`routes/a/$token.tsx`), which draws `AppView` with
  the token in place of a session. The link keeps the design of when it was
  published, so whoever edits without being able to share publishes nothing.
  `publicAppTable` takes a table and never columns: the server works out which ones
  the published pages show (`columnsShown`) and sends those, with formulas already
  computed and references replaced by names, without ids, authors or times. The
  classification of the application and of each table is checked at each request;
  rows are kept a minute per link and table, and requests are limited per address
  (`form-limit.ts`). Expiry and history go through `access-trace.ts`, scope `app`.
  Copies and transfers rename the tables in it as they do in relations
  (`table-ids.ts`). The tables chosen for it are kept as `{ tableId }`, so they
  are renamed too. A page with a `canvas` (`domain/vault/app-canvas.ts`,
  `AppCanvas.tsx`) has a `spot` in each item: `x` and `w` in 48ths of its width,
  `y` and `h` in rows of 16 pixels, and later items are drawn on top; without a
  canvas they flow in `WidgetGrid`. Text is stored as blocks of runs
  (`domain/vault/app-text.ts`), never as HTML: the editor (`AppRichText.tsx`)
  lets the browser edit and reads the result into blocks, which are cleaned
  again on the server. Agents read and write it with signs (`# `, `**`), and
  designs from before, kept that way, are converted when read.
- **Formulas:** a column of type `formula` stores an expression in
  `options.formula` (`domain/vault/formula.ts`), not a cell value. It can
  name other columns in the same row (`{Precio} * {Cantidad}`), with
  `si`, `redondear`, `hoy`, `dias`, `vacio`, `largo`, `contiene`, `y`, `o`
  and `no`. The result is computed when the table is shown, searched,
  indexed or returned by the API. A cycle or a bad expression is an error
  on that column only.
- **Row history:** `data_row_history` keeps the last 40 changes of each row
  (create, cell update, delete), with the previous and next value of the
  cells that changed, not a copy of the table. Older rows are deleted on
  the next change. It is written when a row changes, not on a timer. The
  clock on a row opens them. Purging the document deletes the history.
- **REST** (same bearer token as the notes API): `GET/POST /api/v1/tables`,
  `GET /api/v1/tables/:id`, `POST …/rows`, `PATCH/DELETE …/rows/:rowId`,
  `GET …/rows/:rowId/history`, `POST …/fields`. Cells are keyed by column
  name. Formula columns come back already computed and cannot be patched.

## Drawings (Excalidraw)

- **A file like any other:** a drawing is a `.excalidraw` file
  (`domain/vault/drawing.ts`), so links, sharing, versions and the trash work
  unchanged.
- **Viewing and editing:** `components/vault/DrawingView.tsx` loads
  `@excalidraw/excalidraw` only in the browser. `import.meta.env.SSR` keeps it
  out of the server build, because it reads `window` when loaded.
- **Reading:** a drawing is read with `readDrawing`, not through its signed
  link. Each save writes a new object, and grouped autosaves delete the
  previous one, so a link from a moment ago may point to a deleted object.
- **Saving, almost in real time:** `saveDrawing` (`server/drawing.ts`) runs
  0.6 seconds after a change, and at least every 2 seconds while changes keep
  coming. Saves are queued, never two at once.
  - Only real changes count (`getSceneVersion`, images, canvas color). Panning
    or zooming doesn't save.
  - Pending changes are saved on unmount and when the tab is hidden.
  - On `pagehide` they go to `POST /api/drawings/:id` with `keepalive`, up to
    64 KB, so a reload doesn't lose them.
  - As with the Office editor, each save is a new object and a file version
    (`replaceFile`, grouped as autosave).
- **Menu:** Grafito passes its own `MainMenu`: export image, search, help,
  clear and canvas color, without Excalidraw's links or loading and saving
  loose files.
  - Below about 730 px, Excalidraw switches to its mobile layout, for example
    in the center between both panels. There, `styles.css` keeps that menu at
    the bottom with a capped height, instead of covering the canvas.
- **Fonts:** `vite.config.ts` copies the 14 MB of fonts to
  `public/excalidraw/` (not versioned), and `EXCALIDRAW_ASSET_PATH` points
  there. Nothing is loaded from a CDN.
- **No unmounting:** after a save the file gets a new key. `useFileLinks` keeps
  the previous signed links until the new ones arrive, so the drawing (or the
  Office editor) stays mounted. Its link cache is keyed by document and file
  key, so it never hands out a link to an earlier version. Before this, the view unmounted for a moment
  and lost the text being typed.
- **MCP** reads a drawing's text elements, not its JSON (`fileText`).

## Full screen

`app/fullscreen.ts`:

- `VaultApp` hides the top bar, the directory, the details panel and the mobile
  tab bar.
- It requests the browser's full screen for the whole document, not just the
  editor, so dialogs still show.
- It locks Escape with `navigator.keyboard.lock` where supported (Chrome,
  Edge). The page then gets Esc: the first one closes a dialog, the next one
  leaves full screen.
- Dropping files: `FileDropShield` in `VaultApp` covers the window while
  files are dragged, so the open document never keeps the drop. The Office
  editor's frame covers the whole window in full screen and a drag can enter
  it directly; the shield also listens inside that frame (same address as
  Grafito through the gateway) and rises from there.

## Version history and trash

- **Versions** (`server/history.ts`): `writeDoc` records a version whenever a
  note's title or text changes, whether the change comes from the owner's
  browser, a shared editor, the API or MCP.
  - Consecutive changes by the same author within 10 minutes are merged into
    one version.
    - For Office files, only the editor's autosaves are merged
      (`vault_doc_version.autosave`, migration 0014). Each save the person
      makes keeps its own version.
  - A restore always creates its own version, so it can be undone.
  - Each note keeps its latest 200 versions.
- **Trash:** a deletion sets `deleted` and `deleted_at` and keeps the content.
  Browsers still receive it as a tombstone.
  - `restoreFromTrash` brings the note back with a new revision, and recovers
    deleted parent portfolios (or moves the note to the root if they are
    gone). The trash board stays open. A click selects a row; Ctrl/Cmd toggles
    and Shift selects a range. **Recuperar {n}** restores that selection and
    stops at the first error.
  - `purgeTrash` clears the content and the versions.
  - Deleting the document that is open lands on its portfolio, or on Carpeta
    Personal if it lived at the root (`landingAfterDelete`). Deleting something
    else leaves the open document where it is. `deleteMany` applies that once
    for the whole selection.
  - Items older than 30 days are purged when the trash is listed or something
    is deleted.
  - Legacy tombstones (from before migration 0010) have no `deleted_at` and
    never appear in the trash.

## Files

**Links from a phrase of a PDF.**

- PDFs are shown with PDF.js (`pdfjs-dist`, loaded only when a PDF opens) in
  `components/vault/PdfView.tsx`.
  - Its modern build calls recent built-ins without fallbacks; a browser that lacks one of
    them (`modernPdfJs` in `domain/pdf-support.ts`: an Edge or Chrome a few versions behind,
    an older Safari) loads the legacy build and its worker instead.
  - Each page gets a canvas plus PDF.js's text layer, so text can be selected.
  - **Nota** and **Vincular** are on the right-click menu of that selection.
  - Ctrl+F searches the text of the PDF. The find bar and the right-click menu are described under [Comments](#comments).
  - Pages are drawn as they come near the view.
  - The text-layer CSS (`.textLayer`) is copied from `web/pdf_viewer.css` into
    `styles.css`.
- **Anchor:** a manual link may carry `anchor: { page, exact, prefix, suffix }`
  (`domain/vault/anchor.ts`): the selected text plus 32 characters on each
  side, like the web-annotation `TextQuoteSelector`.
- **Finding the phrase again:** `locate` picks the occurrence whose
  surroundings match best, so a repeated phrase stays put and small edits
  around it don't break it. A phrase that is gone isn't highlighted, and the
  link stays in **Vínculos**.
- **Identity:** `linkKey` tells links apart by target plus anchor. A document
  can therefore have several anchored links to one target, and also a
  whole-file link to it.
- **Where anchors show:**
  - **Vínculos** lists the phrase and its page.
  - **Menciones** lists it too. Clicking it sets `focusAnchor`, and the viewer
    scrolls to the phrase and flashes it.
  - The graph keeps one edge per pair.

File bytes no longer travel inside notes. A file document carries
`{ name, mime, key, size }`; the bytes live in MinIO / S3 under
`vault/<userId>/<uuid>`, or in `file_blob` when no object storage is
configured.

- **Upload:** the browser sends the file to `/api/files/uploads` in 8 MiB
  parts. That becomes an S3 multipart upload, or appends to the Postgres row.
  The upload is capped by `GRAFITO_MAX_UPLOAD_MB` (100 MB with S3, 20 MB
  without). The client then creates the document with the returned key, and
  sync sends it. The server rejects keys outside the user's own prefix.
- **Viewing and downloading:** the app asks the server for **signed links**
  (`server/file-links.ts`): an HMAC over document, owner, expiry (one hour)
  and download flag. The permission check happens when the link is issued
  (`notes.read` to view, `files.download` to download; for shared content, the
  share grant).
  - Links work in `<img>`, `<iframe>` and `<video>` even without the session
    cookie (plain http outside localhost).
  - Public links use the share token instead.
  - API clients can use their token or session directly.
- **Response headers** (`fileResponse`):
  - Images, PDF, audio and video are served inline. Everything else is an
    attachment.
  - SVG, HTML, XML and JavaScript are always attachments with a
    `sandbox` CSP, so an uploaded file can't run script in Grafito's origin.
  - All files are served with `nosniff` and support `Range`.
- **Legacy files:** older vaults kept files as data URLs (`file_data`, plus the
  browser cache).
  - On a user's first sync, `migrateLegacyFiles` moves them to storage and
    bumps their revision, so browsers drop the cached bytes.
  - A browser that still sends a data URL (old cache, sample notes) has it
    stored by `storeIncomingFile`.
- **Deletion:** purging from the trash deletes the object. Deleting a user
  deletes their objects.
- **Backups:** `pg_dump` covers documents and, without S3, the bytes. The
  `backup-files` service copies the bucket after each dump without deleting, so
  older dumps still find their files. Both run `docker/backup/grafito-backup`,
  which encrypts with `BACKUP_PASSWORD` and can check a copy by restoring it.

## Office editor (WOPI)

On by default in `docker-compose.yml` (the `collabora` service). It is
turned off by setting `COLLABORA_URL` to empty (`server/office.ts`,
`docs/OFFICE.md`).

- **Gateway** (`docker/gateway.conf.template`, the `gateway` service on port 8080):
  nginx sends `/browser/`, `/hosting/` and `/cool/` to Collabora and the rest
  to the app. With `COLLABORA_URL=same-origin` the editor URL is the page's
  own origin plus Collabora's path, so the CSP needs nothing beyond `'self'`.
  The gateway rewrites Collabora's `data-host` and CSP to the page's address
  (`ws://` or `wss://`), taken from the `Origin` of the POST that opens the
  editor. Docker DNS is resolved per request, so the app and Collabora can be
  recreated or stopped without restarting it.
- **Own address** (any other `COLLABORA_URL`): `server/office-reach.ts`
  derives the editor host and reports settings the browser would block.

- **`officeSession`** (`office.functions.ts`):
  - Checks access (own file, or a share via `editableTarget` /
    `grantedDocOwner`).
  - Signs a 10-hour token with `signToken` (`server/file-links.ts`). The token
    carries document, owner, editor, write flag, browser origin and share id.
  - Returns the editor URL from Collabora's `/hosting/discovery`, rewritten to
    the page's origin (`same-origin`) or the public `COLLABORA_URL`, with
    `WOPISrc` and `lang`.
- **WOPI endpoints:**
  - `routes/wopi/files/$id.ts` implements `CheckFileInfo`.
  - `$id.contents.ts` implements `GetFile` and `PutFile`.
  - `PutFile` stores a new object, calls `replaceFile` (`server/vault.ts`) and
    records a file version (`recordFileVersion`; the original is the
    baseline).
  - When editing through a share, the share is checked again on every save.
- **Client:** `components/vault/OfficeEditor.tsx` opens the editor in an iframe
  through a POST form. The CSP allows Collabora's origin in `frame-src` and
  `form-action` (`lib/security-headers.ts`).
- **Browser state:** a pushed file document can't change its storage key.
  Only the server changes file contents.
- **New files:** `domain/vault/office-blank.ts` writes a blank `.docx`,
  `.xlsx` or `.pptx` (the smallest complete OOXML package, authored here, in
  a stored ZIP with fixed timestamps) in the interface language: A4 and
  `es-ES` or Letter and `en-US`, `Hoja1` or `Sheet1`, a 16:9 deck with a
  title slide and a title-and-content layout. `createOffice`
  (`components/vault/ingest-files.ts`) hands it to `ingestExternalFiles` like
  an upload, so it gets the same sync, ClamAV scan and baseline version, and
  selecting it opens the editor. The folder's **Nuevo archivo de Office**
  button and the row menu offer it only with `files.upload` and when
  `officeStatus` says the editor is on.

## Languages (i18n)

The interface is in Spanish and English.

- **`domain/i18n.ts`:** `translate(locale, text, vars)`. The Spanish text is
  the key, and `domain/i18n/en.ts` is the English catalog.
  - `{0}`-style variables fill in values.
  - The same keys work as patterns to translate messages the server sends
    already assembled (errors, log entries).
  - Missing translations fall back to Spanish.
- **`app/i18n.ts`:** the client provides `t()`, `useLocale()`, `setLocale()`
  and `intl()` (date and number formats).
  - The language is stored in the `grafito-locale` cookie.
  - `routes/__root.tsx` reads that cookie on the server and the client
    (`createIsomorphicFn`), so the first render matches and hydrates cleanly.
  - Changing the language remounts the app (`<Outlet key={locale}>`).
- **Account preference:** Account → User preferences saves it in
  `app_profile.locale` (migration 0013). `AccessGate` applies it after
  sign-in.
- **Server:** messages stay in Spanish and are translated where the client
  displays them (`t(error)`).
- **Not translated:** content (notes, including the sample notes) and
  technical names.
- **Adding a language:**
  1. Add it to `Locale` and `LOCALES`.
  2. Create its catalog next to `en.ts`.
  3. Register the catalog in `catalogs`.

## Designs and themes

The look has two independent axes:

- **Theme** (`app/theme.ts`): colors, fonts and the theme's own radii.
  - Sixteen themes, kept with the account.
  - Each has a light and a dark tone. The person chooses the theme's own, light,
    dark or the system's; it is stored after the theme (`papel:dark`) and applied
    as `<html data-tone>`.
  - Applied as `<html data-theme>` by the boot script, with no flash.
- **Design** (`domain/design.ts`), for the whole installation: `modern`
  («Cristal», the default; it was called «Moderno», and the id stays so stored
  settings keep working) or `classic` («Clásico»).
  - The administrator chooses it in Administration → Appearance → Design. It
    is stored in `app_setting.ui_design` (`server/design.ts`, cached 15 s).
  - The root route reads it on the server (`createIsomorphicFn`) and renders
    `<html data-design>`, so the first paint is already correct.

**Classic** is the base interface. **Cristal** is a separate CSS layer,
`src/design-modern.css`, active only under `html[data-design="modern"]`.

- **What Cristal changes:** shapes, depth, spacing and layout:
  - floating glass panels,
  - pill controls,
  - an accent glow,
  - a segmented Edit / Split / Read control,
  - blurred overlays.
- **What it keeps from the theme:** colors and fonts always come from the
  theme's tokens, so every theme works in both designs.
- **No `@layer`:** the rules sit outside any `@layer`, so they win over
  Tailwind utilities without `!important`.
- **Targets:** components expose stable `data-ui` markers: `shell`, `topbar`,
  `panes`, `sidebar`, `rail`, `workspace`, `editor`, `modebar`, `context`,
  `context-slot`, `inspector`, `dialog`, `popover`, `overlay`, `auth`,
  `auth-card`, `fab`, `tabbar`, `toast`. Use these instead of utility
  classes when styling a design.

**Text and cursors** (`styles.css`, both designs):

- Reading text can be selected and copied.
- The pointer is the arrow, except in editable fields (text cursor) and on
  controls (hand).
- The caret is hidden everywhere except in editable fields.
- Buttons, menu items, switches and draggable rows aren't selectable, so
  clicking them doesn't start a selection.
- **No stray text cursor** (`app/blank-click.ts`, installed once by the root
  route): browsers move the text selection to the nearest spot on any click,
  often the end of a field or its label, and some draw a blinking bar there.
  - A click on blank space (top bar, gaps between panels or between form
    fields, a dialog's background) or on a text field's label doesn't move the
    selection and releases the focused field. Labels of text fields no longer
    focus them; checkboxes and the pill-shaped search fields
    (`label[data-field]`) still do.
  - When focus moves to something that isn't a text field (a button, a
    selector), a caret left parked between elements is removed.
  - Opening the vault clears a stray caret carried over from another screen.
  - Reading text (`article`), drawings, draggable rows and scrollbars are left
    alone, so text can still be selected.

## Security headers

`src/start.ts` registers a request middleware that adds these headers to every
response (`lib/security-headers.ts`):

- **Content-Security-Policy:**
  - Scripts and styles come from the same origin, plus inline (TanStack Start
    inlines its SSR state and the theme script).
  - Images can be `https:`, `data:` or `blob:`.
  - Frames can be `data:` or `blob:` (PDF previews).
  - `object-src 'none'`, `frame-ancestors 'none'`.
- **`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.**
- **`Referrer-Policy`, `Permissions-Policy` (camera, microphone and screen only
  for Grafito itself) and
  `Cross-Origin-Opener-Policy`.**

Moving to nonces is on the roadmap.

## REST API

Authentication:

- `Authorization: Bearer gft_…`: a personal token from Account → API. Only its
  SHA-256 hash is stored.
- Or the browser session, from the same site only.

Every operation checks the role's permission.

| Method and path                                                | Permission                      | What it does                                                           |
| -------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------- |
| `GET /api/v1/me`                                               | —                               | User, role and permissions                                             |
| `GET /api/v1/portfolios`                                       | `notes.read`                    | Portfolios                                                             |
| `POST /api/v1/portfolios` `{ name, parentId? }`                | `portfolios.manage`             | Creates a portfolio                                                    |
| `GET /api/v1/notes?portfolio=<id\|root>&q=<text>&limit=<n>`    | `notes.read`                    | Notes and files (without content)                                      |
| `POST /api/v1/notes` `{ title, content?, portfolioId? }`       | `notes.create`                  | Creates a note                                                         |
| `GET /api/v1/notes/:id`                                        | `notes.read`                    | The note, or for a file its metadata and its text if it is a text file |
| `PATCH /api/v1/notes/:id` `{ title?, content?, portfolioId? }` | `notes.edit`                    | Updates a note. Renaming updates `[[links]]`.                          |
| `DELETE /api/v1/notes/:id`                                     | `notes.delete` / `files.delete` | Deletes it                                                             |
| `GET /api/v1/notes/:id/file`                                   | `files.download`                | Downloads the file                                                     |
| `GET /api/v1/tables`                                           | `notes.read`                    | Tables in the vault                                                    |
| `POST /api/v1/tables` `{ title, portfolioId? }`                | `files.upload`                  | Creates an empty table                                                 |
| `GET /api/v1/tables/:id`                                       | `notes.read`                    | Fields, rows and calculated formulas                                   |
| `POST /api/v1/tables/:id/rows` `{ cells }`                     | `notes.edit`                    | Adds a row (cells by column name)                                      |
| `PATCH /api/v1/tables/:id/rows/:rowId` `{ cells }`             | `notes.edit`                    | Changes cells                                                          |
| `DELETE /api/v1/tables/:id/rows/:rowId`                        | `notes.edit`                    | Deletes a row                                                          |
| `GET /api/v1/tables/:id/rows/:rowId/history`                   | `notes.read`                    | Recent row changes                                                     |
| `POST /api/v1/tables/:id/fields` `{ name, type?, … }`          | `notes.edit`                    | Adds a column                                                          |

Errors: JSON `{ "error": "…" }` with status 400, 401, 403, 404 or 409.

## Email accounts

See [docs/MAILBOX.md](docs/MAILBOX.md): the mail-sync worker (`src/mail-worker`, built
by `vite.mail.config.ts` into `.output-mail/main.mjs` and run from the same image),
the Postgres job queue, the providers' sync strategies, the data model and the
security measures.

## Chat

`domain/chat-format.ts` (how a message is written), `domain/chat.ts` (types, unread, how an event changes what is shown), `server/chat.ts` (data),
`server/live-hub.ts` (delivery, of the core), `app/live.ts` and `app/chat/live.ts` (always loaded), `app/chat/store.ts` and
`components/chat/` (downloaded when the window opens).

- **Transport.** Each browser holds one answer that never ends (`/api/live`, server-sent
  events), read with `fetch` because the session may travel in a header. Measured with 1,000 open
  browsers: 44 ms of CPU per second and 85 KB each, against 955 ms per second when each one asks
  every 5 seconds. A message is heard by the first in about 30 ms and by all 1,000 in about 150.
  WebSocket would add a protocol to the gateway and to every proxy for a direction that is not
  needed: what a browser says is an ordinary server function.
- **One per browser.** Over HTTP/1.1 a browser opens six connections to a site, so one tab holds
  the stream (Web Locks) and passes it on to the others (`BroadcastChannel`). At an address without
  HTTPS there are no locks: each tab holds its own only while it is on screen.
- **Replicas.** An event goes at once to who listens in this process, and through Redis
  (`grafito:chat`) to the others. Nothing is queued: a browser that comes back is greeted with its
  marks (`hello`) and reads the rest again; when the connection with Redis comes back everybody
  does (`resync`). What arrives before the greeting is said after it.
- **Unread costs no count.** Messages are numbered inside their conversation by the same statement
  that writes them, so what is unread is `last_seq - read_seq`. The same numbers put events in
  order, tell repeated ones apart and show when one is missing.
- **No repeats.** The browser names each message before sending it; sent again, it is the same row.
- **Who may write** in a workspace's channel is in `chat_posting` (migration 0087,
  `server/chat-posting.ts`): a level for everybody and one per person, which counts before it.
  `requirePosting` asks for it on sending, changing, reacting, uploading and starting a call.
- A workspace's channel has no list of members: who is in it is asked of the organization each
  time. `chat_member` only keeps what each one read and muted there.
- **Files** go through the vault's uploads with `chat` (limits, space, antivirus) and live under
  `chat/<person>/<uuid>`, so no document can name one. `chat_file` says whose they are; without a
  message (never sent, deleted, past the retention, of a group that is gone) they are swept a day
  later, bytes included. A picture's measures are stored, so its room is kept before it arrives.
- **What is kept** (`readKeep`: days, and messages per conversation) is swept every minute by one
  replica, in batches. Messages are numbered without gaps, so those past the limit are the ones up to
  `last_seq - limit`: nothing is counted, and the messages of a
  conversation under it are not even read.
  `first_seq` moves with them, and unread marks never count what is gone.
- **Emojis** (`domain/emojis.ts`) are downloaded when the picker is first opened. The server takes
  any single emoji as a reaction, up to 30 different ones in a message.
- **Items of Grafito** are kept as a kind, an owner and an id, never a title: `viewItems` tells each
  reader the title and the window that opens it, with the same rules as what is shared with them.
- **Search** uses a trigram index over the text without accents or capitals (`chat_plain`), and only
  looks in the conversations the person is in. The latest messages are read first: a word that is
  everywhere would make the index bring half of what was ever written.
- **Who is there** is asked, not announced: telling everybody of everyone who comes and goes would
  grow with the square of them. The window asks every 30 seconds while it is on screen, about those
  it has a direct conversation with. Who is **writing** passes through the hub without touching the
  database beyond checking who is in the conversation, at most every 3 seconds.
- **From far back.** A search or a quote loads a piece around the message (`later`), and going down
  loads the rest; meanwhile what is new is not added, as it would leave a hole.
- An open stream checks its session and its permission every few minutes, and is closed at once
  when the session is ended by an administrator.

## Video calls

`domain/calls.ts` (limits, how much picture each one gets, the order of the seats),
`server/calls.ts` (data), `server/livekit.ts`, `server/call-recordings.ts`, `app/calls/live.ts`
(always loaded: it rings), `app/calls/session.ts` and `components/calls/` (downloaded with LiveKit's
library when the window opens) and `docker/call-recorder` (Go).

- **The media does not go through the app.** Browsers send it to LiveKit, which hands it out. The app
  opens the room, gives each person a pass for it that lasts two minutes, and hears from LiveKit who
  is in (`/api/calls/hook`, signed). Every 30 seconds `tendCalls` puts right what was not heard.
- **Who is in a call** is `call_person.state`. The identity in LiveKit is the person's id, so a
  second device takes the place of the first, and a place counts once. Places are counted in a
  transaction with a lock: two people cannot take the last one.
- **What the call says** (people, hands, chat, recording, the door) goes through the hub of the chat
  as `call` events, to those who are in it. They need no permission of the chat.
- **How much it sends** is bounded by `planFor`: a browser subscribes to every sound and only to the
  pictures it draws (`look`), and asks for the size it draws them at. `refusal` counts the same
  numbers against the upload limit.
- **The session lives outside React**, so minimizing the window does not hang up. LiveKit
  reconnects by itself; when it gives up, or lost the room because it started again, the browser
  enters again from the beginning.
- **Recording.** The recorder enters the room hidden, copies the picture (VP8) and mixes the sound
  (Opus) into a WebM, without decoding the picture. It asks for the parts to be stored one by one, 8 MB
  each, from its disk; the app writes them as parts of one object of MinIO and never has more than
  one in memory. The space is checked with each part and every 10 seconds, and the answer tells the
  recorder to stop. Without news of it for a while `tendRecordings` closes the file with the parts
  that arrived. The first part is sent again at the end, with the duration and the index in it.

## Projects

An extension (`proyectos`), off at first. [docs/PROJECTS-DESIGN.md](docs/PROJECTS-DESIGN.md) says what is built, what comes and why.

- **One rule for access**: the SQL function `project_access(person, passing)` gives the projects a person reaches and how far
  (1 read, 2 work, 3 manage). Every query joins it. `passing = false` leaves out what only a system administrator reaches, to
  know when to audit it. `project_managed(project, without)` says whether somebody is left who manages it.
- **A write** (`server/projects/*.ts`) runs in a transaction: it holds the row of the project, **then** asks for the level, changes
  it and adds a row to `work_change`, which a trigger keeps from being edited. `project.version` refuses who comes late.
- **Doors** (`projects.functions.ts`, `packages.functions.ts`): each one goes through `door()` (`projects/door.ts`), which asks for
  the extension, the session and the permission.
- **A work package** is held by `holdPackage` (its project shared, its row, then the level). `changePackage` is the only code that
  writes its fields and `transition` the only one that writes its state, by the rules of `domain/projects/flow.ts`. Each raises
  `version` and leaves one row of `work_change` with it; a change made on an older version stands unless somebody changed the same
  field since. Moving (`projects/package-moves.ts`) keeps the old numbers in `work_alias`.
- **Live**: `tellWork` sends `{type: "work", projectId, packageId, version}` by the connection of the chat to who reaches the
  project now. It carries no title: the window reads it again.
- `tests/server/projects-together.test.ts` runs several people at once on the PostgreSQL of `GRAFITO_TEST_DATABASE_URL` (CI has
  one), in a database of its own; without it, it is skipped.

## Federation

With `FEDERATION_MODE` empty none of this runs. With `hub`, this Grafito governs others; with `node`, one Hub
governs it, as far as its administrator delegates. [docs/FEDERATION.md](docs/FEDERATION.md) is the guide and
[docs/FEDERATION-DESIGN.md](docs/FEDERATION-DESIGN.md) says why.

- **Who calls**: only the node, by HTTPS to `/api/federation/v1/*` of the Hub (`server/federation/door.ts`).
  Every message is signed (`signing.ts`) by a key kept outside the database (`instance-key.ts`).
- **Hub** (`hub.ts`, `status.ts`, `asking.ts`, `policies.ts`, `recovery.ts`): the nodes, what they report, what
  is asked of them, the policies, and its return from a backup.
- **Node** (`node.ts`, `poll.ts`, `inbox.ts`, `received.ts`): the link, the request always held, what is
  approved and done here, and what each policy changes. `server/remote.ts` is the ceiling of what a Hub
  can do.
- **People of other instances** (`introductions.ts` on the Hub, `peers.ts` and `visits.ts` on each instance,
  `lib/auth/federation-plugin.server.ts`): the browser carries a token signed by their instance. They have the source
  `federation` and a role `guest:<instance>`, whose limit is in the database (migration 0094); `assertLease` ends
  their visit, and `server/guests.ts` says whom they find. A new list of people has to ask it.
- **Rules without I/O** in `domain/federation/`; the screens in `components/admin/federation/`.
- **Light Hub** (`FEDERATION_HUB_PROFILE=light`): `domain/federation/light.ts` lists what it answers, and
  `src/start.ts` refuses the rest. A new module of server functions is out of it until it is listed.

## MCP server

Grafito has no AI assistant of its own (removed with migration 0047, which
drops `ai_conversation`, `ai_profile`, `ai_credential` and `ai_provider` and the
`ai.use` / `ai.manage` permissions). The vault is reached by external
assistants through MCP.

- **Endpoint** (`routes/api/mcp.ts`): `POST /api/mcp`, Streamable HTTP
  answered as plain JSON (no server-sent events; `GET` and `DELETE` are 405).
  `server/mcp/protocol.ts` handles `initialize` (protocol versions
  2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05: the client's if known,
  otherwise the newest), `ping`, `tools/list` and `tools/call`; notifications
  get 202 with no body, and batches are answered item by item. It is pure and
  tested in `tests/server/mcp/protocol.test.ts`.
- **Sign-in:** only a personal `gft_` token as `Authorization: Bearer`
  (`api_token`, the same as the REST API). A browser session is refused, so
  another site cannot drive it with someone's cookies. The role needs
  `mcp.use` («Asistentes (MCP)»), otherwise 403. A missing or unknown token is 401
  with `WWW-Authenticate: Bearer`.
- **Tools** (`server/mcp/tools.ts`, grouped in `tools/account.ts`,
  `tools/notes.ts`, `tools/organize.ts`, `tools/tables.ts` and
  `tools/graph.ts`): each one declares the permission it needs, and
  `tools/list` only shows those the role has; a call to one that is not listed
  is a JSON-RPC error. Each declares whether it writes and whether it is
  destructive, which become the `readOnlyHint` and `destructiveHint`
  annotations.

| Tool                                                                                                               | Permission          | What it does                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoami`                                                                                                           | `mcp.use`           | Name, login, role and permissions of the token's owner                                                                                                           |
| `list_portfolios`, `list_notes`, `search_notes`, `read_note`                                                       | `notes.read`        | What the person can open; search over titles and the index; read in windows                                                                                      |
| `create_note`, `update_note`                                                                                       | `notes.create/edit` | Create; change text or title (renaming updates `[[links]]`, as in the app)                                                                                       |
| `note_outline`, `markdown_guide`                                                                                   | `notes.read`        | A note's sections (anchor, offset, length); Grafito's Markdown syntax in short                                                                                   |
| `update_note_section`                                                                                              | `notes.edit`        | Replace one section's body (under its heading, to the next of its level)                                                                                         |
| `create_portfolio`, `update_portfolio`                                                                             | `portfolios.manage` | Create; rename or move within the Carpeta Personal (not inside itself)                                                                                           |
| `move_document`                                                                                                    | `notes.edit`        | Move to another portfolio of the same space (own vault, or the same editable share)                                                                              |
| `delete_note`, `delete_file`, `delete_portfolio`                                                                   | `*.delete`, manage  | To the trash; `confirm` must repeat the exact name                                                                                                               |
| `list_trash`, `restore_from_trash`                                                                                 | `notes.read/edit`   | The person's own trash, and restoring an item (a portfolio with its contents)                                                                                    |
| `list_versions`, `read_version`                                                                                    | `notes.read`        | Saved versions of a document the person can open; a note version's text                                                                                          |
| `list_comments`, `add_comment`                                                                                     | `notes.read`        | Comments, as in the app: readers of a share may comment                                                                                                          |
| `link_documents`, `link_pdf_phrase`                                                                                | `links.manage`      | A manual link from an editable document; a link anchored on a PDF phrase                                                                                         |
| `create_table`, `query_table`, `add_table_row`, `set_table_cell`                                                   | upload, read, edit  | Tables by column name; formulas already calculated                                                                                                               |
| `publish_app`                                                                                                      | share               | Gives an application its public link, republishes its design with the same one, sets its expiry or takes it away; answers with the columns anyone will see       |
| `create_app`, `read_app`, `set_app_tables`, `save_app_page`, `save_app_card`, `remove_app_page`, `remove_app_card` | upload, read, edit  | Pages and components of an application by the names of tables and columns, and their place on its canvas; removing asks first                                    |
| `delete_table_row`                                                                                                 | `notes.edit`        | Deletes a row (kept in its history); `confirm` must repeat the row id                                                                                            |
| `create_office_file`                                                                                               | `files.upload`      | A blank `.docx`, `.xlsx` or `.pptx` from `domain/vault/office-blank.ts` (quota checked, stored like an upload), in the account's language unless `language` says |
| `create_latex`, `update_latex`, `save_latex_pdf`                                                                   | upload, edit        | A `.tex` document, whole or changed by one piece, with whether it compiles and the end of the log; its PDF as a file. Offered while the LaTeX extension is on    |
| `graph_overview`, `graph_neighbors`, `graph_path`, `graph_related`                                                 | `graph.view`        | Read-only walks over Grafeno's links within what the person can open                                                                                             |

- **What it can open** (`server/mcp/access.ts`, `server/mcp/corpus.ts`): the
  person's own vault, items shared with them, and workspace folders granted
  to them. A document outside that set is reported as not found; the tools
  never read another person's private vault, and being an administrator does
  not bypass that. Each result is marked read or edit. A read-only share, or
  a workspace folder granted as read, can be read and commented, and the write
  tools refuse it. Writes go through the same checks as the app
  (`editableTarget`, `uploadTarget`, `mayWriteInPortfolio`), into the owner's
  vault, signed «Name (MCP)». Creating a folder in a workspace the person does
  not see entirely grants them that new folder, as when they create it from
  the app. The pure rules are tested in `tests/server/mcp/access.test.ts`.
- **Finding things:** the tools accept an id, an exact title or a part of a
  title that matches only one document; portfolios by id, name or path
  («Proyectos › Atlas»). On a miss, the answer lists close matches; two
  documents with the same title are not collapsed to the first one.
- **Searching one portfolio:** `search_notes` takes `portfolio_id` (id, name or
  path) and looks in that portfolio and those inside it; `root` is the whole
  own vault. `list_notes` lists one level. Grafeno does not know where a
  document is, so `queryContent` asks for every match (up to 5,000) when its
  best ones fill the limit, and keeps those of the portfolio before cutting.
  The answer says where it looked (`searched_in`); a portfolio that is not
  found is an error, never a search of everything.
- **How much text comes back:** `search_notes` and a `list_notes` query read
  the index (`doc_index.body`, or `data_meta.search_text` for a table) and
  return at most four short passages. `read_note` and `read_version` return at
  most 4,000 characters per call (`domain/read-slice.ts`), with `next_offset`
  to continue. For a file that is already indexed, the window comes from the
  index; otherwise the text is extracted (`server/files.ts` → `fileText`:
  plain text, Office and OpenDocument, PDF with text). A table is refused and
  `query_table` suggested.
- **Deleting:** the client should ask the person first (the tools are marked
  destructive), and the server checks it too: `delete_note`, `delete_file` and
  `delete_portfolio` refuse unless `confirm` repeats the item's name
  (`confirmsName` in `access.ts`, case and spacing aside); `delete_table_row`
  wants the row id. A shared delete follows the app's rules (a portfolio
  share, edit access on every descendant, and the share root stays). Carpeta
  Personal cannot be deleted.
- Results are JSON text in one `text` content item; a refusal or a miss is
  `isError: true` with `{ "error": "…" }`.
