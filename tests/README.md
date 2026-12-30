# Tests

Tests mirror the production folders: `tests/domain/` tests `src/domain/`,
`tests/server/` tests `src/server/`, and `tests/scripts/` tests `scripts/`.
Keep executable tests and test-only fixtures here, outside production source.

`tests/server/modules.test.ts` stops when something new has no module: say it in `src/domain/modules/catalog.ts`. When something
that was there is taken out on purpose, say why in its `DECIDED`. `MODULES_ADD=1` adds what is new to `modules-start.json`.

Run everything with `npm test`, or a focused suite with
`node --experimental-strip-types --test tests/server/ai/engine.test.ts`.
The project targets Node 26 (`.nvmrc`). Imports in executable TypeScript tests must use
relative paths with `.ts` extensions, because Node does not resolve Vite aliases.
`npm run typecheck` checks production code and tests separately.

Use deterministic fakes for provider calls and temporary directories for files.
Do not require real credentials or a running external service in unit tests.
Test observable behavior, permissions, failures and cancellation rather than
implementation details. Live provider checks belong in explicitly invoked scripts.

`tests/e2e/` holds browser tests that need the local test stack, a running dev
server and Playwright (not a project dependency), so `npm test` does not run
them. The test stack publishes its own ports (gateway `127.0.0.1:18080`, Postgres
`127.0.0.1:15432`), never the 8080 and 5432 of a real installation, so a test
can run beside one and never writes into it. `pdf-signatures.e2e.mjs` explains how to start them; it seeds and resets
its own `e2esig-` rows. `admin-tools.e2e.mjs` runs against the test stack's
gateway (`http://127.0.0.1:18080`), writes only `e2eadm` rows and restores the
extension settings it changes. `uploads.e2e.mjs` resets the `e2eup-user` vault and
drops folders the way a browser hands them over (filesystem entries), so empty
folders are covered. `vault-pages.e2e.mjs` creates fresh `e2evp-` members
each run. Run each file and each browser on its own: sign-in is rate limited
on the gateway, and one combined run hung. `security.e2e.mjs` checks the
fixes of the November 2026 security review (one test per finding; GRAF-01 needs
a throwaway instance on an empty database, see its header).
`auth-providers.e2e.mjs` signs in through the test stack's OpenLDAP and
Keycloak (`auth-test` profile) and restores the provider settings it changes.
`note-pdf.e2e.mjs` downloads a note with a table, code, math and a Mermaid diagram as PDF. `latex.e2e.mjs` needs the `latex` service: it creates, edits and compiles a
LaTeX document. `office-new.e2e.mjs` needs the `collabora` service: a Spanish member creates a blank .docx, .xlsx and .pptx from the folder button and an English one from the right-click menu; each file opens in the editor with its language's defaults, takes typing, saves with Ctrl+S and gets a new version and indexed text (fresh `e2eof-` members). `extensions.e2e.mjs` stops and starts the test stack's
`grafeno` and `latex` containers (`E2E_COMPOSE` says how): an extension cannot
be turned on without its service, pauses while it is down and resumes with it,
catching up. `bulk-import.e2e.mjs` (T01–T12, T08c holds the reading of a subfolder and sees the first files on the server meanwhile), `trash.e2e.mjs` (T13–T21c, T21c times listing and emptying a trash of 3,500 documents) and
`no-ocr.e2e.mjs` (T22–T27) share `vault-harness.mjs`: one fresh member per file
and a new destination portfolio per test, and the order in which answers
arrive is controlled by holding them (`gate`), never by sleeping. `trash.e2e.mjs`
restarts the test stack's `app` container and `no-ocr.e2e.mjs` reads its
compose project (`E2E_COMPOSE`). `mcp.e2e.mjs` calls `/api/mcp` with fresh
`e2emcp-` tokens. `webdav.e2e.mjs` talks WebDAV to the gateway as a
file manager does, as a fresh `e2edav-` member (no browser needed). `mail.e2e.mjs` (email module, T01–T41) needs the test stack's
`imap-test` Dovecot, the `smtp-test` Mailpit (sending, its API on
`127.0.0.1:18025`), the `caldav-test` Radicale (Agenda, `127.0.0.1:18443`), the
`zimbra-test` stand-in for Zimbra's SOAP directory and `mail-sync`: `mail-seed.mjs` resets and seeds the
synthetic IMAP mailboxes through `127.0.0.1:1993`, with TLS checked against the
test CA in `.data/imap-test/certs` (not versioned). `scheduled-mail.e2e.mjs`
needs the same services and runs three `mail-sync` for a while.
`table-references.e2e.mjs`, `calendar.e2e.mjs`, `calendar-mcp.e2e.mjs`, `chat.e2e.mjs` (also with `--scale app=2`), `share-people.e2e.mjs`,
`admin-people.e2e.mjs`, `space.e2e.mjs`, `api.e2e.mjs` (the whole REST API with a token, no
browser) and `everyday.e2e.mjs` (public links, forms, CSV, table views, search, graph, keyboard,
account and Git webhook) need only the app. `load.mjs` fills a database of its own with a million people and
measures many requests at once: its header says how to run it. `projects-load.mjs` does the same with projects.
