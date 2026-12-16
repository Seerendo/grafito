# E2E follow-up after removing the tree view

State on 2026-12-15, after commits `7665aa2` and `6e1c5d8` (both deployed). Test stack:
`docker compose -p grafito-e2e -f docker-compose.test.yml` on http://127.0.0.1:18080. Restart
`app gateway` between suites; start `grafeno clamav collabora latex` (and the mail services)
before running. Do not pass `--test-timeout=60000`: it caused false failures.

## Passing

- [x] desktop (8), desktop-explorer (7), desktop-windows (10)
- [x] bulk-import, extensions, latex, mcp, office-new, office-reopen, pdf-viewer, table-drawing, webdav

## Fixed (TEST.md, round 104)

- [x] **trash** (8): launches Chrome.
- [x] **no-ocr** (2): files without text are left out of the index on purpose.
- [x] **pdf-signatures** (11): draws inside the window, and no longer needs a dev server.
- [x] **uploads** (3): the upload panel covered the account button (app bug).
- [x] **vault-pages** (3): the active note did not open from its icon (app bug).
- [x] **security** (8): GRAF-14 waits for the sign-in limit.
- [x] **mail** (51): needs `zimbra-test` running.
- [x] **admin-tools** (4): uses the folder window's file input.
- [x] **auth-providers** (3): needs the `auth-test` profile; the Keycloak realm accepts port 18080.
- [x] The long right-click menu fits above the taskbar (app bug).

## Open

- [ ] **pdf-viewer**: «the linked table of contents» fails about half the time at the outline
      entry («Capitulo 4»); seen in TEST.md, round 106, also on the code before it.
