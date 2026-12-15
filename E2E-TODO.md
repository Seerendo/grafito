# E2E follow-up after removing the tree view

State on 2026-12-15, after commits `7665aa2` and `6e1c5d8` (both deployed). Test stack:
`docker compose -p grafito-e2e -f docker-compose.test.yml` on http://127.0.0.1:18080. Restart
`app gateway` between suites; start `grafeno clamav collabora latex` (and the mail services)
before running. Do not pass `--test-timeout=60000`: it caused false failures.

## Passing

- [x] desktop (8), desktop-explorer (7), desktop-windows (10)
- [x] bulk-import, extensions, latex, mcp, office-new, office-reopen, pdf-viewer, table-drawing, webdav

## To fix

- [x] **trash** (8): passes once it launches Chrome.
- [ ] **no-ocr** (1 of 2 fail): T23–T27, `no-ocr.e2e.mjs:155` reads an empty text where it
      expects `escaneo-contrato` (the scanned file's name, likely read from the old tree).
- [ ] **pdf-signatures** (9 of 11 fail): in the first test, after the owner draws a box, the
      radio to choose the signer (`getByRole("radio", { name: /e2esig-signer/ })`,
      `pdf-signatures.e2e.mjs:411`) never shows. The rest cascade from it; one sign-in got
      a 429 (rate limit) from the many retries. Reproduce with a screenshot after the draw:
      the PDF now opens in a document window, so the draw may land on the window frame or
      the assign dialog may render elsewhere.
- [ ] **uploads**: "a dropped folder uploads in the background, pauses, resumes elsewhere and
      reports" times out.
- [ ] **vault-pages**: "deleted sample documentation does not come back" times out (desktop
      right-click delete in `deleteSamples`).
- [ ] **security**: GRAF-14 "changing the password ends the other sessions" times out
      (likely waits for an element of the old tree or top bar).
- [ ] **mail**: T57 (recipients from the Zimbra directory) and T65 (MCP: new mail, drafts,
      Agenda) fail; check whether the mail services were up.
- [ ] **admin-tools**: "extensions blocked from upload and from indexing" times out.
- [ ] **auth-providers**: LDAP and Keycloak sign-ins fail; start the `auth-test` profile
      (OpenLDAP, Keycloak) before judging.

## App bug seen

- [ ] A long right-click menu (a portfolio's has ~17 items) ran past the bottom of the screen
      in a screenshot (`RowContextMenu.tsx`, the measure in `useLayoutEffect`). It has
      `max-h` and scroll, so check whether the placement is measured before all items
      arrive.

## When done

- [ ] Add a TEST.md round, commit, push and deploy (after the user approves).
