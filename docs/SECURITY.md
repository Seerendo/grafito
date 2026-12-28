# Security

How Grafito defends itself, and what was checked by attacking a running copy
(October 2026, the test stack with two users).

## Reporting a vulnerability

Do not open a public issue. Use **Report a vulnerability** in the repository's
[Security tab](https://github.com/Seerendo/grafito/security/advisories/new): only
the maintainer sees it. Say the version, what an attacker needs and how to
reproduce it, with test data only.

Fixes are made for the latest version. The report is answered there, and the
advisory is published once a version with the fix is out, with credit if you
want it.

## Report

| Area                  | Attack tried                                                                                                                                                                                                                  | Result                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Signing secrets**   | Forge a file link and an Office editor (WOPI) token with the example `BETTER_AUTH_SECRET` from `docker-compose.yml`, which was public in the repository                                                                       | ❌→✅ **Fixed.** With nothing but that value, someone with no account downloaded another user's file and got an editor token with write access. They also needed the owner and document ids, which appear in links of anything shared with them. Now a missing or public example value is replaced by a random secret for each installation (`server/install-secrets.ts`). The same forgery then gets 403 and 401 |
| Stored XSS in notes   | `<script>`, `<img onerror>`, `<svg onload>`, `javascript:` links (any case), payloads in `[[…]]`, code, tables, tags and the note title                                                                                       | ✅ nothing runs: the Markdown renderer emits no raw HTML, links only allow `http(s)` and `mailto`, and React escapes text                                                                                                                                                                                                                                                                                         |
| XSS in Mermaid        | HTML labels with `onerror`, `click … "javascript:…"`                                                                                                                                                                          | ✅ nothing runs (`securityLevel: "strict"`). An `<img>` in a label still loaded an outside image, a tracking pixel in a shared note: ❌→✅ images are now forbidden in labels                                                                                                                                                                                                                                     |
| XSS in comments       | HTML, `javascript:` links and `<script>` in a comment, seen by the owner and the guest                                                                                                                                        | ✅ shown as plain text                                                                                                                                                                                                                                                                                                                                                                                            |
| Malicious uploads     | An SVG with a script and a filename made of HTML; an HTML page; an HTML page renamed `.png` with type `image/png`                                                                                                             | ✅ only images, video, audio and PDF are shown inline. Everything else is a download with `default-src 'none'` and, for HTML, SVG, XML and JS, `sandbox`. `nosniff` stops the fake PNG from being read as HTML                                                                                                                                                                                                    |
| Access control (IDOR) | From another user's session: read, edit and delete a note through `/api/v1/notes/:id`; fetch a file without a signature or with a forged one; save a drawing that isn't theirs; reuse a valid share for a document outside it | ✅ 404, 403 or refused every time. `grantedDocOwner` and `editableTarget` check that the document belongs to the share                                                                                                                                                                                                                                                                                            |
| SQL injection         | `' OR 1=1--`, `UNION SELECT …`, `%` and `_` in search                                                                                                                                                                         | ✅ every query is parameterized (tagged templates or `$1`). `LIKE` patterns escape their wildcards, and Grafeno search gets only words of letters and digits, never query syntax                                                                                                                                                                                                                                  |
| CSRF                  | A cross-site POST, as a browser sends it                                                                                                                                                                                      | ✅ 403 «Petición de otro sitio» (`Sec-Fetch-Site`). Cookies are `SameSite=Lax` too                                                                                                                                                                                                                                                                                                                                |
| Login brute force     | 12 wrong passwords in a row                                                                                                                                                                                                   | ✅ Better Auth answers 429 from the 4th                                                                                                                                                                                                                                                                                                                                                                           |
| SSRF                  | SSO and LDAP test addresses pointing to Grafito's services or link-local addresses                                                                                                                                            | ✅ refused (`server/internal-host.ts`, with its tests)                                                                                                                                                                                                                                                                                                                                                            |
| Path traversal        | Storage keys outside the user's prefix or with `..`                                                                                                                                                                           | ✅ refused (`ownsKey`)                                                                                                                                                                                                                                                                                                                                                                                            |

## November 2026 review

A source review listed 23 findings (GRAF-01 to GRAF-23). Each one below was
reproduced on the test stack where it could be, fixed, and checked again by
`tests/e2e/security.e2e.mjs`. The same test was also run against a build
without the fixes. It failed there, so it catches each flaw.

| Finding                            | What could happen                                                                                                                                                                                                                         | Now                                                                                                                                                                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GRAF-01                            | Before the first administrator existed, anyone reaching the address could create it, and two forms sent together made **two** administrators (reproduced)                                                                                 | «Primera vez» asks for the installation code written in the app log (or `GRAFITO_SETUP_CODE`); creation is serialized                                                                                                                                                        |
| GRAF-02                            | Any anonymous page load deleted an administrator row left `chosen = false` by an old migration (reproduced)                                                                                                                               | The deletion is gone; migration `0041` marks every administrator chosen                                                                                                                                                                                                      |
| GRAF-03                            | A share of one folder let a crafted search read the owner's whole vault (reproduced: a private note's text came back)                                                                                                                     | Search covers only the caller's own vault                                                                                                                                                                                                                                    |
| GRAF-08                            | The anonymous Git webhook read any body size before checking anything                                                                                                                                                                     | It needs a signature header and the link first, and reads at most 1 MB (413)                                                                                                                                                                                                 |
| GRAF-09                            | Office saves, drawings, embedded data, Git imports and form attachments were stored without the antivirus                                                                                                                                 | They are scanned like uploads                                                                                                                                                                                                                                                |
| GRAF-10                            | A signed file link kept working for an hour after the share was withdrawn (reproduced)                                                                                                                                                    | Links issued through a share carry it, and the file is served only while the share still covers it                                                                                                                                                                           |
| GRAF-11                            | The Office editor kept reading a shared file for up to ten hours after the share was withdrawn                                                                                                                                            | Every read checks the share again                                                                                                                                                                                                                                            |
| GRAF-12                            | WebDAV lockouts counted the first `X-Forwarded-For` hop, which the client writes (rotating it avoided the lockout)                                                                                                                        | The last hop, the one the gateway adds                                                                                                                                                                                                                                       |
| GRAF-13                            | A forged `Host`/`X-Forwarded-Host` let sign-in store a callback to another site, an open redirect after the provider (reproduced: accepted)                                                                                               | Redirect fields must be paths on this site (`lib/auth/redirect-guard.ts`)                                                                                                                                                                                                    |
| GRAF-14                            | Changing the password left the other sessions open (the client asked for that)                                                                                                                                                            | The other sessions end; this device stays signed in                                                                                                                                                                                                                          |
| GRAF-15, GRAF-17                   | The AI address check let through Compose services (Grafeno, Collabora, ClamAV, gateway, backup), link-local addresses such as `169.254.169.254` and the IPv6 form of loopback; the SSO and LDAP tests had no check and followed redirects | All refused for the AI; the SSO/LDAP tests refuse Grafito's services and link-local addresses (LAN providers and the test Keycloak/OpenLDAP still work) and do not follow redirects                                                                                          |
| GRAF-05                            | A secret sealed with the public example key stayed readable with it                                                                                                                                                                       | On start, such secrets are sealed again with the installation key and the example stops being accepted                                                                                                                                                                       |
| GRAF-19, GRAF-20                   | CI actions by movable tag; pull requests wrote the Docker build cache                                                                                                                                                                     | Actions pinned to commits; pull requests only read the cache                                                                                                                                                                                                                 |
| GRAF-21                            | Dependency advisories were never checked                                                                                                                                                                                                  | `npm audit`: better-auth 1.7.26 (an OAuth state could sign in as another user, critical), PDF.js 6.5 (JavaScript from a malicious PDF), nodemailer 10.6, node-forge 1.4.3, zod 4.6.7, unpdf 2.2. Remaining advisories are in Excalidraw's bundled Mermaid and in build tools |
| GRAF-22                            | Someone administering a child folder through a share could change the access of a share of a parent folder                                                                                                                                | Only shares of that folder or below                                                                                                                                                                                                                                          |
| GRAF-23                            | An editor of one shared folder could file **any** object of the owner into that folder and read it (reproduced: the owner's private file showed up there)                                                                                 | An upload into someone else's share is tied to the person and the folder it was started for (`upload_claim`)                                                                                                                                                                 |
| GRAF-04, GRAF-06, GRAF-07, GRAF-16 | Postgres, MinIO, Elasticsearch (since removed), Redis and Collabora's console listen on the server's loopback with example or no credentials                                                                                              | Open: see Known limits                                                                                                                                                                                                                                                       |

## Defenses in place

- **Sessions:** Better Auth with `__Host-` cookies (`Secure`, `SameSite=Lax`),
  or a bearer token where the cookie isn't kept. Server functions and the REST
  API refuse cross-site requests (`isolation.server.ts`, `sameSite` in
  `server/api.ts`). Sign-in is rate limited. A new password needs 8 characters,
  checked by the server; a shorter one set before still signs in.
- **Personal tokens** (`gft_…`): only their hash is stored. Each one can be
  limited to REST, MCP or WebDAV, to reading, and to 30, 90 or 365 days. Those
  made without limits, and the ones from before limits existed, never expire.
- **Leaving a shared computer:** the browser keeps a copy of the vault after
  signing out, to open faster. **Salir y olvidar este equipo** removes it, once
  the server has every change.
- **Files:** read through short-lived HMAC-signed links
  (`server/file-links.ts`). The Office editor gets a signed token for one
  document and one person. Storage headers are passed through from a closed
  list.
- **Secrets:** `BETTER_AUTH_SECRET` and `GRAFITO_ENCRYPTION_KEY` come from the
  environment or, when missing or set to a public example value, from
  `GRAFITO_SECRETS_DIR` (the `grafito_secrets` volume in Docker). They're kept
  out of the database, so a database dump doesn't include the key that
  decrypts what it holds sealed: mail accounts, Git tokens, the SMTP password
  and the LDAP, OAuth and SSO secrets. Instances starting at once agree on one
  key. A key that can't be stored, or that isn't the one the database was
  sealed with, stops new secrets from being saved instead of sealing them with
  a key that would be lost (`server/install-secrets.ts`,
  `server/secret-rotation.ts`).
- **Encrypted files** (off until Administración → Seguridad turns it on): each
  file has its own key, sealed with a master key that is kept out of the
  database and of the storage. An object changed, cut or swapped in the storage
  doesn't open. Without the master key nothing is stored plain instead
  ([docs/adr/0001-file-encryption.md](adr/0001-file-encryption.md)).
- **Networks:** the services that open other people's files (`latex`,
  `collabora`) cannot reach the database, Redis or MinIO. Containers run
  without extra capabilities and can't gain privileges. `/wopi/` answers only
  inside the stack unless `GRAFITO_WOPI_PUBLIC=true`.
- **Gateway log:** no query strings, public link tokens or referrers, which
  carry access tokens.
- **Backups:** encrypted when `BACKUP_PASSWORD` is set, and
  `grafito-backup check` proves one can be restored (docs/OPERATIONS.md).
- **MCP** (`/api/mcp`): only a personal `gft_` token signs in, never a
  browser session, so another site can't use someone's cookies against it.
  The role needs `api.use`; each tool needs its own permission and is not
  even listed without it, and every call goes through the same access checks
  as the app (no other person's private vault, read-only shares stay
  read-only). Deleting needs `confirm` with the exact name, on top of the
  client asking the person. The request body is limited to 1 MB. Text others
  wrote (shared documents and workspaces, comments, mail) comes back under
  `untrusted_content`, with a notice that it is data and not instructions. A
  client that ignores the notice is not protected by it.
- **MCP for people of other instances** (`/api/federation/mcp`, off unless an
  administrator allows it for that instance): it takes only a `gfa_` key, made
  during a visit, that opens nothing else and lasts 30 days at most. Five tools,
  all of them reading, named one by one. The person, their instance, the last
  visit (7 days) and the levels of the documents are looked at on every call.
  What is read leaves for the company of the assistant
  ([docs/FEDERATION-MCP-DESIGN.md](FEDERATION-MCP-DESIGN.md)).
- **Git sync** (optional, docs/GIT.md): access tokens are encrypted with
  `GRAFITO_ENCRYPTION_KEY`. The server only calls github.com, gitlab.com and
  the hosts the administrator lists in `GRAFITO_GIT_HOSTS`, and doesn't follow
  redirects, so a user can't use it to reach internal addresses. Webhooks are
  checked against the link's secret in constant time.
- **Headers:** a Content Security Policy on every page
  (`lib/security-headers.ts`), `X-Frame-Options: DENY`, `nosniff` and a strict
  referrer policy.
- **Second factor** (optional, local accounts): Better Auth's two-factor plugin,
  with codes from an authenticator app (TOTP) and ten recovery codes of one use.
  The secret and the codes are encrypted with `BETTER_AUTH_SECRET`. The right
  password alone opens no session. Five wrong codes end that sign-in, and ten in
  a row lock the codes for fifteen minutes. LDAP, OAuth and SSO accounts use
  their provider's. Personal tokens don't ask for it
  (`lib/auth/two-factor.server.ts`).
- **WebDAV** (`/dav`, `server/dav/`): HTTP Basic with the local password (not
  for whoever has a second factor), or
  a personal API token (`gft_…`). A wrong password is a generic 401: the
  answer does not say whether that account uses LDAP or has no local
  password. Twenty failures from one address in ten minutes get 429. A
  session cookie from another site is still 403. The tree is the caller's
  vault plus what was shared with them. An administrator's role does not
  open another person's private documents, and a read-only share stays
  read-only. `Depth: infinity` is refused. Locks are per process.
- **Sign-in providers:** the LDAP and SSO connection tests refuse Grafito's
  own services, link-local addresses and the server itself (`localhost`,
  `127.0.0.1`, `::1`). If the directory or identity provider really runs on
  the same machine, set `GRAFITO_LOCAL_PROVIDERS=true` in the app's
  environment. A name that resolves to one of those addresses is not detected.
- **Antivirus:** Compose always starts ClamAV. Scanning is on by default at
  `clamav` port `3310`. Administración → Seguridad (permission
  `security.manage`) can change the server, the port and the timeout, or
  turn scanning off. A finished upload is sent to clamd when scanning is on.
  So are Office saves, drawings, Git imports and form attachments. A
  detection deletes the object and returns 422. If clamd does not answer in
  time, the upload is refused (503) and the object is deleted. With scanning off,
  nothing is scanned. Note text is not sent to the scanner.
- **Administration by others:** a role with `users.*`, `roles.manage` or
  `auth.manage` works within its own permissions. It gives only roles and
  permissions it has, also as the role of new accounts from a provider, and
  does not touch the account or the role of somebody who has more. The initial
  administrator and the Administrador role have no such limit
  (`server/admin-ceiling.ts`, `tests/server/admin-ceiling.test.ts`).
- **Audit:** sign-ins and refused ones, password changes, administration
  changes, uploads, downloads, WebDAV changes, rejected files, tokens created
  and revoked, each MCP call (the tool and the document's id) and requests
  refused by the API, MCP, WebDAV or a file link are stored in `audit_event`.
  Passwords, file bodies, searches and note text are not. Refusals from one address are
  kept up to 30 a minute per process. Reading and exporting it needs `monitor.view`. Rows older
  than the retention setting are deleted.
- **Deletion:** a file deleted for good is written down in `blob_deletion`
  before MinIO is asked to remove it, and asked again until it is gone. The
  backups drop their copy once no kept dump needs it (docs/OPERATIONS.md).

## LaTeX service

- `latex` runs `pdflatex` (or `xelatex`) with `-no-shell-escape` and
  `openin_any`/`openout_any` set to paranoid, in a fresh folder per
  compilation, as a non-root user, with a time and size limit. `\write18` and
  `\input{/etc/passwd}` are refused with both engines (checked). LuaLaTeX is
  not offered, because its Lua code can read files outside those limits.
  BibTeX and biber only see the compilation folder's files and the
  container's own. It holds no Grafito data and has no published port; the
  app only sends it the source of a document the caller can read, one
  compilation per person at a time.

## Email accounts

- Account passwords and OAuth tokens are sealed with
  `GRAFITO_ENCRYPTION_KEY`, never sent back to the browser or logged; OAuth
  uses PKCE and a single-use state that the person's own session completes.
- Every mail query filters by the signed-in person; attachment links are
  signed for their owner and expire in ten minutes; administrators have no
  view of anyone's accounts or messages.
- IMAP hosts are resolved once and the connection goes to the checked
  address: loopback, link-local, cloud metadata and Grafito's own services
  are refused, private addresses only for hosts in `MAIL_TRUSTED_HOSTS`,
  ports 993 and 143 only, certificates always validated.
- HTML mail is cleaned and shown in a sandboxed iframe without scripts or the
  app's origin, with its own CSP; remote images wait for the person.
- Downloaded attachments pass ClamAV (a scanner failure refuses the file).
- MCP sees an account only when its owner allows it, and returns mail text
  as untrusted content; no MCP tool sends mail.
- Directory (Zimbra) and calendar (CalDAV) requests pass the same host
  checks over HTTPS (443/8443), with checked redirects and capped answers.
- Sending attaches only documents the person may download or export, read
  on the server; SMTP hosts pass the same checks as IMAP hosts; every send is
  audited without its text. Details: [MAILBOX.md](MAILBOX.md).

## Known limits

- The CSP allows inline scripts, because of the server-rendered state
  (moving to nonces is in ROADMAP.md).
- Without `BACKUP_PASSWORD`, the copies in `./backups` are not encrypted and
  leave the secrets volume out (see docs/OPERATIONS.md).
- Collabora's admin console is blocked at the gateway, and its port only
  listens on the server. Still change `COLLABORA_ADMIN_PASSWORD`.
- Postgres, MinIO and Redis publish their ports on the server's loopback
  (127.0.0.1), with the example passwords unless `.env` sets others. Anything running on the server can
  reach them (GRAF-04, GRAF-06, GRAF-07, GRAF-16). Set `POSTGRES_PASSWORD`,
  `S3_SECRET_KEY`, `REDIS_PASSWORD` and `COLLABORA_ADMIN_PASSWORD` in `.env` before the first
  start; changing them later needs the services' own procedure.
- A signed file link reaches anyone who holds it while the share lasts; one
  person removed from a share with several people keeps a link they already
  have for up to an hour.
- Uploaded files are stored as they are until an administrator turns on their
  encryption, and the ones from before until it is asked for too. Notes, extracted
  text and the graph are always readable in Postgres and Grafeno. Encrypt the
  disk too (LUKS, BitLocker), and the backups' destination.
- Encrypted files don't protect from whoever controls the running app, or has
  both the storage and the `grafito_secrets` volume.
- A folder's [classification](../README.md#classifying-folders) closes public
  links, MCP, downloads and search, not reading: who can open a document can
  copy it, the REST API still gives a note's text to its owner, and a folder
  linked with Git is still sent to its repository.
- WebDAV locks live in one process. Several app instances do not share them,
  and a restart drops them.
- A project's classification is a label for now: it does not limit who opens it, as its roles do. The names of the
  organizations are seen by whoever manages a project, to add them.
- A service desk of a project takes what anybody on the internet writes. Its limits, what it believes of a sender and what goes out are in
  [docs/PROJECTS-ENGINE.md](PROJECTS-ENGINE.md#612-service-desk-phase-12). If the queue does not have the name of the server that checks senders,
  or that server lets a forged `Authentication-Results` with its name through, a sender may be false: do not give data by mail to who was not checked.
- Bringing a project from OpenProject makes the server ask an address that a person wrote. It has to be public and have a valid certificate, unless
  whoever configures the projects allows one of the internal network, and the key goes to no other.
- [Video calls](CALLS.md#security) are encrypted up to the server, not end to end,
  and so is their chat.
- There is no second factor yet. With LDAP or SSO, use the provider's.
- Opening a document in the app is not audited, only downloading it. A refusal
  inside the app's own screens is not either.
- Rows a stranger sent through a form of your own table are not marked as
  others' text over MCP.
