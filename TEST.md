# Grafito tests

This is the log of end-to-end testing with Docker Compose, starting after the
architecture cleanup (see [ARCHITECTURE.md](ARCHITECTURE.md)). The interface is
in Spanish, so on-screen text is quoted as it appears, with a translation where
it helps.

- **Date:** 2026-10-25
- **Environment:** Windows 11, Docker Desktop 29.6.1, Compose v5.3.0, the
  `node:22-bookworm-slim` image (npm 10.9.9)
- **Services:** Postgres 16, Elasticsearch 8.15.3, Redis 7, MinIO (Chainguard)
- **Browser:** built-in browser pane (Chromium), desktop and mobile 375×812

## How it was done

1. Removed the previous build: `docker compose down`, then deleted the
   `grafito-app` image and the local output (`.vercel/`).
2. Ran `docker compose build --no-cache app`.
3. Ran the e2e tests in an **isolated project** with empty volumes, so existing
   data wasn't touched (the `grafito_*` volumes already held an administrator
   and 2 users):

   ```bash
   docker compose -p grafito-e2e up -d --build
   ```

   Afterwards the project was torn down with
   `docker compose -p grafito-e2e down -v`, which deletes only the test volumes.

4. Started the normal stack again (`docker compose up -d`) with the new image:
   - 5 healthy services.
   - `GET /` → 200.
   - The sign-in screen, with existing data intact.

Credentials were used only on the disposable stack: administrator `admin`
(initial password `admin`) and a user `e2e` with the Member role.

## Overall result

| Area                                                               | Result                                        |
| ------------------------------------------------------------------ | --------------------------------------------- |
| Image build                                                        | ✅ (after fixing the lockfile, see finding 1) |
| Service startup and health                                         | ✅                                            |
| Migrations on Postgres                                             | ✅ `0001`–`0005` applied                      |
| First run and forced password change                               | ✅                                            |
| Sign-in, sign-in errors and sign-out                               | ✅                                            |
| Notes: create, edit, links, tags, tasks                            | ✅                                            |
| Replication to the server (Postgres `doc_index` and Elasticsearch) | ✅                                            |
| Search palette                                                     | ✅ (searches titles and tags)                 |
| Administration: backends, storage, monitor, logs                   | ✅ (with notes)                               |
| Users: creating a Member, and the audit log                        | ✅                                            |
| Session length (Redis) and closing sessions                        | ✅                                            |
| Permissions: a Member can't reach administration                   | ✅ UI and server                              |
| Account: profile and email validation                              | ✅                                            |
| Mobile 375×812                                                     | ✅ no horizontal overflow                     |
| Data isolation between users of the same browser                   | ✅ fixed and verified (finding 2)             |

## Cases tested

### Infrastructure

| Case                                                                | Expected                                 | Got    |
| ------------------------------------------------------------------- | ---------------------------------------- | ------ |
| `docker compose -p grafito-e2e up -d --build`                       | 5 healthy services, `minio-init` exits 0 | ✅     |
| `GET /`                                                             | 200                                      | ✅ 200 |
| `/manifest.webmanifest`, `/icon-180.png`, `/favicon.svg`, `/og.jpg` | 200                                      | ✅     |
| `/api/auth/get-session` without a session                           | 200 (`null`)                             | ✅     |
| `_migrations` on an empty database                                  | `0001`–`0005`                            | ✅     |
| `grafito-docs` index in Elasticsearch                               | Created                                  | ✅     |

### Access

| Case                                                                   | Expected                                                                                | Got                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------ |
| An empty database shows "Primera vez" (first run) with `admin`/`admin` | Yes                                                                                     | ✅                             |
| Create the administrator                                               | Goes to "Cambia la contraseña" (change password) **without reloading**                  | ✅ (earlier bug already fixed) |
| New password shorter than 8 characters                                 | "necesita al menos 8 caracteres" (needs at least 8 characters)                          | ✅                             |
| Wrong current password                                                 | "No se cambió. Revisa la contraseña actual." (not changed, check your current password) | ✅                             |
| Valid change                                                           | Enters the vault                                                                        | ✅                             |
| Sign-in with a wrong password                                          | "Usuario o contraseña incorrectos." (wrong username or password)                        | ✅                             |
| Sign-in with a nonexistent user                                        | Same message (doesn't reveal whether the user exists)                                   | ✅                             |
| Member signs in                                                        | Enters the vault                                                                        | ✅                             |
| Sign out                                                               | Back to sign-in, 0 rows in `session`                                                    | ✅                             |

### Vault

| Case                                                | Expected                                              | Got                                                |
| --------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------- |
| "Nueva nota" (new note)                             | Creates "Sin título" (untitled)                       | ✅                                                 |
| Title typed on the keyboard, then Enter             | Saved and replicated                                  | ✅ "Prueba E2E" in Postgres and Elasticsearch      |
| Body with `[[Bienvenida]]`, `#e2e #docker`, `- [ ]` | Link, tags, checkbox, outline and "links in the text" | ✅                                                 |
| Reload                                              | The note persists                                     | ✅ (`localStorage`)                                |
| Palette "Prueba"                                    | Finds the document                                    | ✅                                                 |
| Palette "docker"                                    | Finds the tag                                         | ✅                                                 |
| Palette "end-to-end" (body text)                    | —                                                     | No results: the palette doesn't search note bodies |
| Graph                                               | Renders                                               | ✅ 14 documents · 31 links                         |

### Administration

| Case                                                      | Expected                                 | Got                                                                                                |
| --------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Backends → Check                                          | All three engines respond                | ✅ "Elasticsearch 8.15.3", "MinIO listo. Cubo «grafito»" (MinIO ready, bucket «grafito»), Postgres |
| Storage                                                   | Size per engine                          | ✅ with notes (finding 6)                                                                          |
| System monitor                                            | CPU, memory, load                        | ✅                                                                                                 |
| New user (Member)                                         | Appears in the list                      | ✅                                                                                                 |
| System logs                                               | Records the new user                     | ✅ "Crea a e2e · Usuarios · admin"                                                                 |
| Session → 15 min → "Aplicar y salir" (apply and sign out) | Saves the length and closes all sessions | ✅ `session_ttl_seconds=900`, no `grafito:lease:*` in Redis, 0 sessions                            |
| A Member opens `/admin`                                   | Blocked                                  | ✅ "Sin permiso" (no permission)                                                                   |
| A Member calls `adminState` on the server                 | No administration data                   | ✅ returns empty lists and `isAdmin: false`                                                        |

The server functions without a role check were reviewed:

- `createInitialAdmin` refuses if an administrator already exists.
- `syncDocuments`, `searchDocuments`, `sessionPulse`, `revokeOwnLease`,
  `accountState` and `updateAccount` filter by `context.userId`.
- All other functions check permissions.

### Account and mobile

| Case                | Expected                                    | Got                    |
| ------------------- | ------------------------------------------- | ---------------------- |
| Invalid email       | Browser validation                          | ✅                     |
| Save name and email | "Guardado" (saved), and the initials change | ✅ "MR"                |
| Mobile 375×812      | Bottom bar, no horizontal scroll            | ✅ `scrollWidth = 375` |

### Console and logs

- Expected console errors:
  - 401 ×2, from the two intentionally failed sign-ins.
  - 400, from the change with a wrong current password.
- A 504 "Outdated Optimize Dep" and a failed dynamic import on the first visit:
  Vite's dev-mode optimizer reloads the page once (finding 4).
- Container logs show Better Auth warnings about the weak secret (finding 3)
  and TanStack Router `notFoundError` (finding 7). There were no application
  errors.

## Findings

### 1. Lockfile incompatible with the image's npm (fixed)

- **Symptom:** `docker compose build` failed in `npm ci` with "Missing:
  lru-cache@11.5.3 from lock file".
- **Cause:** `package-lock.json` had been regenerated with npm 11 (local Node 24) while removing dependencies. npm 11 doesn't record `unstorage`'s optional
  peer `lru-cache@^11`, which npm 10 (Node 22, the image's npm) requires.
- **Fix:** regenerated it with the image's npm:

```bash
docker run --rm -v "$PWD:/app" -w /app node:22-bookworm-slim npm install --package-lock-only
```

The resulting lockfile works for `npm ci` with both npm 10 and npm 11.
Recommendation: use Node 22 locally too (for example with `.nvmrc`).

### 2. Users of the same browser shared one vault (**critical, fixed**)

**Problem:**

- The vault was saved in `localStorage` under one global key (`grafito.v2`).
  It was loaded when the store was imported, before the app knew who the user
  was.
- When the administrator signed out and the Member signed in on the same
  browser, the Member saw the administrator's notes.
- `VaultMirror` then replicated them to the Member's index. `doc_index` ended up
  with 14 documents (including the admin's note) under each user.
- This came from the original design, not from the cleanup.

**Fix:**

- `src/app/vault/store.ts`:
  - Each user saves under `grafito.v2:<userId>`.
  - The store starts empty (`owner: null`). `openVaultFor(userId)` loads that
    user's vault, or the sample one if they have none.
  - `closeVault()` saves and unloads it.
  - Only the administrator (`heldAdminId() === userId`) inherits the old shared
    key (`grafito.v2` / `grafito.v1`), once, and the key is then deleted.
- `VaultApp` renders nothing until the loaded vault belongs to the signed-in
  user. `AdminScreen` and the header search open it too.
- `VaultMirror` only replicates when the vault belongs to the current session.
- `leaveApp` and `SessionWatch` close the vault on sign-out or when the session
  expires.

**Verification** (isolated `grafito-e2e` stack, empty database, same browser):

| Step                                                                          | Expected                                            | Got                                                                                   |
| ----------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A browser holds the old shared key (note "Nota heredada"); the admin signs in | The admin inherits it and the shared key is deleted | ✅ only `grafito.v2:<adminId>` remains                                                |
| The admin writes `CONTENIDO-SECRETO-ADMIN`, creates a Member and signs out    | —                                                   | ✅                                                                                    |
| The Member signs in                                                           | Sample vault, without the admin's notes             | ✅ doesn't see "Nota heredada" or the secret content                                  |
| The Member writes `CONTENIDO-MIEMBRO`                                         | Own key `grafito.v2:<memberId>`                     | ✅                                                                                    |
| `doc_index` on the server                                                     | Each user has only their own documents              | ✅ admin: 2 docs (inherited and secret); Member: 14 (sample and own); nothing crossed |
| The Member signs out and the admin returns                                    | The admin's vault, without the Member's note        | ✅                                                                                    |
| Header search on `/cuenta`                                                    | Lists the current user's notes                      | ✅                                                                                    |

`npm run typecheck`, `npm test` and `npm run lint` still pass. The 5 lint
warnings predate this work.

**Data that was already mixed:** an installation where one user replicated
another's notes repairs itself:

- `syncDocuments` deletes and rewrites each user's index on their next sync,
  about 8 seconds after they open their vault.
- In the browser where the administrator signs in first, the administrator
  inherits the old shared vault. Every other account starts with the sample
  vault.

### 3. Weak Better Auth secret in `docker-compose.yml`

`BETTER_AUTH_SECRET: grafito-dev-secret-cambia-esto` triggers length and
entropy warnings. For any real use, generate one (`openssl rand -base64 32`)
and move it out of the compose file, for example into a `.env`.

### 4. The image ran the development server (fixed in round 2)

The `Dockerfile` started `npm run dev`. As a result:

- The first visit reloaded the page (Vite's optimizer).
- The process used about 2.4 GB of memory.
- Code was served unminified.

The right setup is `npm run build` in the image, serving Nitro's output with
the `node-server` preset (it was `vercel` at the time).

### 5. `app` started without its dependencies after a Docker restart (fixed in round 2)

Before this test, the `app` container (from the previous build) was in a
restart loop with `getaddrinfo ENOTFOUND postgres`. Docker Desktop had
restarted, and only `app` had `restart: unless-stopped`, so it came back up
without the other services. Fix: `restart: unless-stopped` on Postgres,
Elasticsearch, Redis and MinIO.

### 6. Incomplete or odd storage panel (partly fixed in round 2)

For Elasticsearch it reported "base 59 GB" when the index takes about 64 kB:
that was the used space on the node's disk. **Fixed:** "base" is now the size
of the index (`/_stats/store`). MinIO still doesn't appear.

### 7. No custom 404 page

A nonexistent URL returns TanStack Router's generic `<p>Not Found</p>` and logs
`notFoundError` warnings. `src/router.tsx` lacks a `defaultNotFoundComponent`.

### 8. Minor notes

- ~~On "Primera vez" the password field is `type="text"`, so the password is
  shown in clear text.~~ Fixed in round 2.
- Users created from administration don't have to change their password on
  first sign-in (the administrator does).
- Elasticsearch stays `yellow`, because the index asks for 1 replica on a
  single node. `number_of_replicas: 0` would fix it.
- The README mentioned "editor" and "reader" roles, but the roles offered are
  Administrator, Anonymous and Member.
- The search palette doesn't search note bodies. Full-text search lives in
  administration.

## Round 2: sign-in, administration and permissions

Tested with the new **production image** on the isolated `grafito-e2e` stack
with an empty database. Afterwards the image was deleted and the normal stack
was recreated with `docker compose up -d --build` (5 healthy services, existing
data intact).

### Slow sign-in, or sign-in that "keeps loading"

**Cause 1, the session lease:**

- `assertLease` (`src/server/lease.ts`) deleted **all** of a user's sessions
  when their previous lease had expired, including the session just created by
  signing in.
- This happened whenever someone closed the browser without signing out and
  their deadline passed.
- The sign-in got in for a moment, then the pulse (12 seconds) kicked it out.
  The second attempt worked because the old lease was gone by then.
- Reproduced: right after signing in, 0 sessions remained.

**Fix:** if there is a session created after the deadline, only older sessions
are deleted and a new lease is granted.

**Cause 2, the image in development mode:**

- Vite dev compiled each module and server function on the first request,
  about 0.8 seconds each.
- It also forced a page reload on the first visit ("Outdated Optimize Dep").

**Fix:** a two-stage `Dockerfile` with a production build (Nitro
`node-server`).

| Measure                                       | Before (dev)                     | After (production)                             |
| --------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| Image                                         | 1.35 GB                          | 356 MB                                         |
| `app` memory                                  | about 2.4 GB                     | about 48 MB                                    |
| Sign-in page load                             | Forced reload on the first visit | 120 ms, no reload                              |
| Create administrator → "Cambia la contraseña" | 665 ms (warm)                    | 462 ms                                         |
| Change password → vault                       | 432 ms                           | 329 ms                                         |
| Sign-in with an expired lease                 | Kicked out after about 12 s      | 211 ms and stays in (1 session, lease renewed) |

Measured per server function (curl, warm):

- `accessState`: about 10 ms.
- `sign-in`: about 170 ms (password hashing).
- `get-session`: about 20 ms.
- `sessionProfile`: about 15–30 ms.

### Cases tested

| Case                                                       | Result                                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| "Primera vez": initial password hidden                     | ✅ `type="password"`                                                                              |
| Storage and monitor: new meter (`ui/UsageMeter`)           | ✅ rounded track with the % written; no longer looks like a text field                            |
| Elasticsearch "base"                                       | ✅ 17 KB, the real index size (previously "59 GB", which was the disk)                            |
| Roles without a fixed "Nuevo rol" (new role) bar           | ✅ the field only appears after clicking "Nuevo rol"                                              |
| Users: search                                              | ✅ "lect" → only "Lector Uno"; doesn't grab focus on open (focus on `BODY`)                       |
| Users: "Eliminar" (delete) as text                         | ✅ red text link → "¿Eliminar? Sí · No" → deleted                                                 |
| Administrator's role                                       | ✅ the form shows a fixed "Administrador" without a selector (the server already refused changes) |
| Logo from administration, with a note open earlier         | ✅ goes back to `/` with no note open                                                             |
| Directory: collapse                                        | ✅ the button is on the directory bar (« arrow); the header no longer has it                      |
| Collapsed directory                                        | ✅ leaves a 36 px rail with a » arrow to expand it                                                |
| Member with only "Notas → Leer" (notes → read)             | ✅ details below                                                                                  |
| Shortcuts with that role (Ctrl+N, Ctrl+G, Ctrl+E)          | ✅ don't create a note or open the graph or editor                                                |
| Granting "Ver grafo" (view graph) and "Editar" (edit) live | ✅ they appear within 14 s, without reloading                                                     |
| Revoking them live while in edit mode                      | ✅ the editor closes by itself, falls back to read, and the graph disappears                      |

Details for the Member with only "Notas → Leer":

- No graph, new note, new portfolio, upload, import, link or unlink controls.
- Edit and Split are disabled.
- The title is read-only.
- Task checkboxes are disabled.
- "Más acciones" (more actions) shows "Sin acciones para tu rol." (no actions
  for your role).

## Round 3: sharing (private, shared, public)

Production image on the isolated `grafito-e2e` stack with an empty database.
Afterwards the normal stack was recreated with `docker compose up -d --build`.
The `0006_share.sql` migration applied over the existing data with nothing lost
(1 administrator, 2 users).

Test users: the administrator, Ana and Beto (Member; the role includes
`notes.share`).

| Case                                                                 | Expected                                       | Got                                                                                                                |
| -------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Admin: "Más acciones → Compartir…" on «Bienvenida» → shared with Ana | Saved, and the note shows 👥                   | ✅ the dialog lists Ana and Beto; "shared" icon visible                                                            |
| Admin: right-click the «Atlas» portfolio → Compartir… → public       | Generates a `/p/<token>` link                  | ✅ 32-character link with a «Copiar» (copy) button                                                                 |
| Published copy                                                       | Only what is shared                            | ✅ «Bienvenida», plus Atlas's 4 notes and file; nothing else                                                       |
| Admin edits «Bienvenida»                                             | Republished automatically                      | ✅ the new text appears in the copy in about 2.5 s                                                                 |
| Public link **without a session** (0 sessions)                       | Read-only Atlas index                          | ✅ details below                                                                                                   |
| Made-up link                                                         | Notice                                         | ✅ «Este enlace no existe o dejó de ser público.» (this link doesn't exist or is no longer public)                 |
| `/compartidos` without a session                                     | Asks to sign in                                | ✅ shows sign-in and, after it, the list                                                                           |
| Ana: shared with me                                                  | Only «Bienvenida» (Atlas is by link)           | ✅ «Bienvenida · Nota · de Administrador»                                                                          |
| Ana opens the note                                                   | Latest version, read-only                      | ✅ «Compartido por Administrador · Solo lectura» (shared by Administrator, read-only); no Edit, Split or Delete    |
| Beto opens Ana's note URL                                            | Denied by the server                           | ✅ «No existe o ya no está compartido contigo.» (doesn't exist or is no longer shared with you); his list is empty |
| Admin sets Atlas to private                                          | The link stops working and the copy is deleted | ✅ 0 published portfolios; the link shows the notice                                                               |
| Admin deletes «Bienvenida» (shared)                                  | No longer shared                               | ✅ 0 items, 0 grants, 0 published documents                                                                        |

Details for the public link without a session:

- 5 documents.
- The file renders.
- 0 editable fields.
- The title is «Atlas · Grafito».
- «Bienvenida» isn't included.

`npm run typecheck`, `npm test`, `npm run lint` (0 errors, 5 earlier warnings)
and `vite build` pass. The browser bundle contains no server code
(`node:crypto`, sharing SQL).

## Round 4: small fixes

| Case                        | Result                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in screen              | ✅ the username starts empty (it used to be prefilled with «admin») and focused; "Primera vez" keeps `admin`/`admin` on purpose |
| Role selector (`ui/Select`) | ✅ its own arrow 12 px from the edge; text with a 40 px right margin                                                            |
| Sample notes in a new vault | ✅ Atlas, Diario, Inicio, Personal and Taller sit inside «Documentación»                                                        |

Vaults that were already saved don't change: the new layout applies to new
vaults or after «Restaurar notas de ejemplo» (restore sample notes).

## Round 5: editor, details panel, Documentación and first run

| Case                                                                       | Result                                   |
| -------------------------------------------------------------------------- | ---------------------------------------- |
| Click on the line under Edit / Split / Read                                | ✅ details below                         |
| Split's vertical line                                                      | ✅ doesn't fall inside the editor either |
| Details panel                                                              | ✅ details below                         |
| Vault saved before «Documentación» existed (including the administrator's) | ✅ details below                         |
| «Primera vez»                                                              | ✅ details below                         |

Click on the line under Edit / Split / Read:

- Before, the editor started at that exact pixel, so the click placed the
  cursor.
- Now there is a 6 px non-editable margin.
- Checked with `elementFromPoint` on the line and up to 6 px below it.

Details panel:

- Sections are separated by a line, each with an icon, title, counter and a
  sentence explaining what it holds.
- «Escritos en la nota» became «Enlaces en el texto» (links in the text).
- «Vincular» (link) is an action in the header.
- Links to notes that don't exist say «sin crear» (not created).

Vault saved before «Documentación» existed:

- On opening, Atlas, Diario, Inicio, Personal and Taller move inside
  «Documentación».
- A user's own root portfolio («Mi proyecto») isn't touched.
- It applies only once.

«Primera vez»:

- Username and password start empty.
- With a password of 8+ characters it enters directly (346 ms) without asking
  for a change.
- With a short one, or «admin», it still asks for a change.

## Round 6: icon buttons without a hover background

These buttons no longer show a background box on hover; the icon changes color
instead (the logo and the avatar dim):

- The logo, graph and account buttons.
- Collapse and expand the directory.
- New portfolio.
- Close, pin and more actions on the note.
- The graph controls.

The open graph is marked only with the accent color. List and menu rows keep
their background, because it shows which row is being chosen. Checked in the
browser: none of those buttons has `hover:bg-*`.

## Round 7: organizations and external authentication (LDAP, OAuth, SSO)

Isolated `grafito-e2e` stack with an empty database and the `auth-test` profile
(Keycloak 26 and OpenLDAP with data from `dev/auth-test/`). Afterwards the
normal stack was recreated: `0007_orgs_auth.sql` applied over the existing data
(1 admin, 2 users).

### Authentication

| Case                                                                      | Result                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| «Autenticación» menu with LDAP, OAuth and SSO                             | ✅                                                                                                      |
| LDAP: «Probar conexión» (test connection) looking up `carla`              | ✅ «Encontrado: Carla Directorio (carla@empresa.test) · uid=carla,ou=people,dc=grafito,dc=test»         |
| SSO: «Probar emisor» (test issuer) `http://keycloak:8080/realms/grafito`  | ✅ issuer and sign-in URL read                                                                          |
| Save: secrets                                                             | ✅ details below                                                                                        |
| Sign-in                                                                   | ✅ «Cuenta de Grafito / Directorio (LDAP)» tabs and a «Keycloak» button                                 |
| LDAP: `diego` (`otro.test`, a domain that isn't allowed)                  | ✅ «Tu dominio de correo no tiene acceso.» (your email domain has no access); no account created        |
| LDAP: wrong password                                                      | ✅ «Usuario o contraseña incorrectos.»                                                                  |
| LDAP: `carla`                                                             | ✅ signs in; account created as Member, `source = ldap`, `ldap` account linked                          |
| SSO: `sofia` in Keycloak (PKCE, callback `/api/auth/oauth2/callback/sso`) | ✅ returns signed in; account created as Member, `source = sso`                                         |
| SSO: `intruso@otro.test`                                                  | ✅ details below                                                                                        |
| OAuth Google/GitHub/Microsoft                                             | ⚠️ configuration and buttons ready; not tested end to end, because each provider needs real credentials |

Saving secrets:

- They are stored in `auth_provider`.
- When the panel reopens, the field comes back empty («guardado; vacío lo
  conserva», saved; empty keeps it).
- The page doesn't contain the secret.

SSO with `intruso@otro.test`:

- Returns to `/login?error=unable_to_create_user`.
- Shows «Tu cuenta no tiene acceso a Grafito (dominio no permitido).» (your
  account has no access, domain not allowed).
- 0 `otro.test` accounts are created.

### Organizations

| Case                                                                | Result                                                                                                          |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Users and permissions → Organizations                               | ✅ new card next to Users and Roles                                                                             |
| Create «Empresa» and its sub-organization «Ventas»; Carla in Ventas | ✅ tree with counters: «1 miembros directos · 1 con sus sub-organizaciones»                                     |
| Share dialog                                                        | ✅ «Organizaciones · incluye sus sub-organizaciones» section with paths («Empresa › Ventas»), followed by Users |
| Share «Bienvenida» only with «Empresa»                              | ✅ `share_org_grant` = Empresa, 0 direct users                                                                  |
| Carla (member of Ventas, a sub-organization of Empresa)             | ✅ sees it under shared with me and opens it read-only                                                          |
| Sofía (no organization)                                             | ✅ empty list; the direct URL answers «No existe o ya no está compartido contigo.»                              |

### Notes

- **Lockfile:** `npm install ldapts` with the local npm 11 broke the lockfile
  for the image's npm 10 again. It was regenerated with the container's npm
  (command in ARCHITECTURE.md → External authentication).
- **Signing out doesn't end the provider session:** after signing out of
  Grafito, Keycloak keeps its session, so the next «Keycloak» sign-in goes
  through without a password. That is normal SSO behavior; global sign-out
  would be a separate improvement.
- **Rate limiting:** Better Auth warns that it can't determine the client IP
  and uses a single counter per route. Behind a reverse proxy, configure
  `advanced.ipAddress.ipAddressHeaders`.

## Round 8: server-side vault, REST API and AI assistant

Isolated `grafito-e2e` stack with an empty database and the `ai-test` profile
(Ollama 0.6.8 with `qwen2.5:1.5b`). Afterwards the normal stack was recreated:
`0008_vault_api_ai.sql` applied over the existing data, with
`GRAFITO_ENCRYPTION_KEY` present.

### Automated tests

`npm test` ran 17 tests:

- The 5 earlier tests.
- 8 adapter tests, using real sample bodies from each API: tools, calls,
  results, URLs and headers for OpenAI, Anthropic, Gemini and Ollama, plus
  readable errors.
- 4 encryption tests: round trip, distinct ciphertexts, tampering detected,
  a different key, and no key.

### Sync

| Case                                                             | Result                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| First sign-in: the vault uploads itself                          | ✅ 13 documents and 6 portfolios in `vault_doc` / `vault_portfolio`, revision 1 |
| A note created by the AI appears in the browser                  | ✅ without reloading (sync after the response)                                  |
| A note created and edited through the API appears in the browser | ✅ browser revision = server revision (4)                                       |
| A browser edit reaches the server                                | ✅ in about 1.5 s (revision 5)                                                  |

### REST API (with a personal token and `curl`)

| Case                                       | Result                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Account → API: create a token              | ✅ 47-character `gft_…`, shown only once; the list shows only the prefix                        |
| `GET /me`, `/portfolios`, `/notes?q=grafo` | ✅                                                                                              |
| `POST /notes` in a portfolio, then `PATCH` | ✅                                                                                              |
| `GET /notes/:id/file` (sample SVG)         | ✅ 200 `image/svg+xml` (previously 404: data URLs with `;charset=utf-8` weren't decoded; fixed) |
| Invalid token / no authentication          | ✅ 401 with a message                                                                           |
| Cookie from another site                   | ✅ 403                                                                                          |
| Malformed JSON                             | ✅ 400                                                                                          |

### AI

| Case                                                                    | Result                                                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Chat with no allowed providers                                          | ✅ «El administrador todavía no ha activado proveedores de IA.» (no providers enabled yet) |
| Admin → AI: the 8 providers; «Probar» (test) on Ollama and LM Studio    | ✅ «Responde. 1 modelos: qwen2.5:1.5b»                                                     |
| Chat with allowed but unconnected providers                             | ✅ «Todavía no has conectado…» (you haven't connected…) with a link to Account             |
| Account → AI: fake ChatGPT key                                          | ✅ real call to OpenAI, «respondió 401. La clave no es válida…»; **not saved**             |
| Connect Ollama and LM Studio                                            | ✅                                                                                         |
| Chat with a provider but no model                                       | ✅ «Selecciona un modelo para empezar.» (pick a model to start) and the input disabled     |
| Ollama: «¿Qué portafolios tengo?» (what portfolios do I have?)          | ✅ uses `list_portfolios` and lists the 6 real ones (15 s, CPU)                            |
| Ollama: create «Resumen IA»                                             | ✅ details below                                                                           |
| LM Studio (OpenAI adapter against `ollama:11434/v1`): read «Resumen IA» | ✅ uses `read_note` and quotes the real content                                            |
| Tool chip                                                               | ✅ opens the note                                                                          |
| Ctrl+B / Esc                                                            | ✅ open and close; inside the editor Ctrl+B makes text bold and doesn't open the chat      |
| Mobile 375×812                                                          | ✅ full-screen panel; button above the bottom bar                                          |
| Conversation after a reload                                             | ✅ kept in the tab                                                                         |

Creating «Resumen IA» with Ollama, in a new conversation:

- The model calls `create_note`.
- The note appears on the server, with author «Administrador (IA)».
- It also appears in the directory.

### Findings

- **Very small models:** with a long history, `qwen2.5:1.5b` once answered
  «nota creada» (note created) without calling the tool, and nothing was in the
  database. In a new conversation it does use the tool. For real work, use a
  7B+ model or a cloud one.
- **Title instead of id:** the model passed a title to `read_note`. The read
  and edit tools now accept an id or an exact title.
- **Claude, Gemini, Grok, DeepSeek and Kimi** weren't tested end to end,
  because no keys were available. Their formats are covered by the tests, and
  the invalid-key error was tested against the real OpenAI API.

## Round 9: switches, AI panel and per-user local instances

| Case                                        | Result                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Switches in Administration → AI             | ✅ details below                                                                                                             |
| Provider list                               | ✅ only the name and the switch (no company line, no «Guardado.»; a notice appears only on failure)                          |
| Administrator and local providers           | ✅ no address field any more: only on/off                                                                                    |
| Account → AI, Ollama                        | ✅ «Conectar» (connect) asks for your instance's address (suggested `http://host.docker.internal:11434`) and an optional key |
| `http://localhost:11434`                    | ✅ rejected: «localhost sería el propio servidor de Grafito…» (localhost would be Grafito's own server)                      |
| `http://postgres:5432`                      | ✅ rejected: «Esa dirección es un servicio interno de Grafito.» (that address is an internal Grafito service)                |
| `file:///etc/passwd`                        | ✅ rejected                                                                                                                  |
| Nonexistent host                            | ✅ «No se pudo conectar…» (couldn't connect); not saved                                                                      |
| `http://ollama:11434` (the user's instance) | ✅ «Conectado. 1 modelos disponibles.»; saved in that user's `ai_credential.base_url`                                        |
| Chat with the user's own instance           | ✅ only Ollama (what's connected) appears; uses `list_portfolios` and lists the 6 portfolios                                 |
| `npm test`                                  | ✅ 20 tests (3 new ones for address validation)                                                                              |
| Migration `0009` over existing data         | ✅ `ai_provider.base_url` dropped, `ai_credential.base_url` created                                                          |

Switches in Administration → AI:

- Before, the knob was `absolute` without `left`, so it slid out of the track.
- Now `ui/Switch` (flex) is used in AI, Plugins, Backends and Authentication.
- Checked by measuring the knob and the track on all three screens.

## Round 10: theme-aware switches, sectioned settings

New image (`grafito-app` was deleted and rebuilt), tested on the isolated
`grafito-e2e` stack with an empty database. Afterwards it was torn down with
`down -v`, and the normal stack came back with its data.

| Case                                         | Result                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Switch on, Folleto theme                     | ✅ `accent` track and a light `accent-fg` knob                                                                  |
| Switch off, Folleto theme                    | ✅ `inset` (cream) track, `line` (black) border and a `muted` (dark gray) knob; before, everything looked black |
| Administration → Plugins and the other cards | ✅ no descriptions («Piezas que se pueden pausar», etc.)                                                        |
| Raíz                                         | ✅ without «Cuatro miradas, sin manual»                                                                         |
| Administration sidebar                       | ✅ collapses to an icon rail and expands (`chrome/SettingsNav`, remembered in `localStorage`)                   |
| Account by sections                          | ✅ account details, password, AI connections and API, with the same collapsible sidebar as Administration       |
| Account without `ai.use` / `api.use`         | ✅ those sections don't appear                                                                                  |
| Account on mobile (375 px)                   | ✅ cards, «Atrás» (back), no horizontal scroll                                                                  |
| `npm run typecheck`, `eslint`, `npm test`    | ✅ no errors; 20 tests                                                                                          |

## Round 11: «Compartidos conmigo» inside the vault

Isolated `grafito-e2e` stack with an empty database: the administrator and a
test user «Lectora» (Member role). The administrator shared the «Atlas»
portfolio and the «Ritual de la mañana» note with her.

| Case                                  | Result                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lectora's directory                   | ✅ «Compartidos conmigo» (shared with me) is a second root, below her own notes (no longer a link to another page)                                  |
| Expand «Atlas»                        | ✅ shows its notes and files (Bitácora de campo, Fuentes, Hipótesis de Atlas, Mapa del proyecto Atlas, Plano del obrador), with the owner alongside |
| Open a shared note                    | ✅ shown in the main area, read-only («Compartido por Administrador · Solo lectura»), and highlighted in the directory                              |
| Open an own note, or click Raíz       | ✅ the shared view closes and the editor / home page returns                                                                                        |
| A single shared note                  | ✅ opens with one click                                                                                                                             |
| Mobile (375 px)                       | ✅ from «Notas», opens the shared note in the «Nota» tab, no horizontal scroll                                                                      |
| Raíz size                             | ✅ 40 px tall (was 56) with a 16 px icon; «Compartidos conmigo» matches                                                                             |
| Collapsing «Compartidos conmigo»      | ✅ remembered in the browser (`grafito.shared-open`)                                                                                                |
| Signing out                           | ✅ closes the shared view (`leaveApp`)                                                                                                              |
| `/compartidos` and `/compartidos/$id` | ✅ still work for direct links                                                                                                                      |

## Round 12: history, trash, shared editing and operations

New image on the isolated `grafito-e2e` stack with an empty database (its
`backup` service scaled to 0). The test used the administrator and a Member,
«Lectora». The administrator shared the «Atlas» portfolio with her with
**Puede editar** (can edit). Afterwards the stack was torn down with `down -v`
and the normal stack was rebuilt: migration `0010` applied over the existing
data.

### Operations and security

| Case                                                           | Result                                                                                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Response headers on `/`                                        | ✅ `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` |
| CSP violations in the console (sign-in, vault, admin, history) | ✅ none                                                                                                                                                         |
| `GET /no-existe`                                               | ✅ status 404, custom page with «Volver a la bóveda» (back to the vault)                                                                                        |
| Internal service ports                                         | ✅ Postgres, Elasticsearch, Redis and MinIO bound to `127.0.0.1` only                                                                                           |
| `backup` service                                               | ✅ wrote `backups/grafito-<date>.dump` on startup                                                                                                               |
| Restore the dump into a scratch database (`pg_restore`)        | ✅ 13 documents; the scratch database was then dropped                                                                                                          |
| MinIO metrics for the storage panel                            | ✅ `minio_cluster_capacity_usable_*` readable without credentials inside the stack                                                                              |
| Encryption key rotation                                        | ✅ unit test: data encrypted with the previous key is read and flagged `stale`; without `GRAFITO_ENCRYPTION_KEY_PREVIOUS` it fails                              |
| `npm test`                                                     | ✅ 26 tests (5 new for the diff, 1 for key rotation)                                                                                                            |

### Interface cleanup

| Case             | Result                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Help texts       | ✅ removed: first-run explanation, AI and API intros, curl example, plugin and permission descriptions, admin AI/auth intros, field hints, details-panel hints, share-dialog descriptions |
| Directory footer | ✅ no «Subir archivo» or «Importar Markdown» buttons; right-click «Subir archivo» accepts several files and imports `.md` as notes                                                        |
| Raíz             | ✅ «Recientes» (recent): the 12 most recently changed documents, with portfolio and date                                                                                                  |

### History

| Case                                                      | Result                                                                                                                                                           |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin edits «Hipótesis de Atlas», then opens «Historial»  | ✅ two versions (seed and edit); diff `+3 −1` with the changed line struck through and the new lines highlighted; unchanged runs folded («4 líneas sin cambios») |
| Restore the older version                                 | ✅ the note reverts and the open editor updates through sync                                                                                                     |
| A restore within 10 minutes of an edit by the same person | ✅ creates its own version (fixed during the round: it used to merge with the edit)                                                                              |

### Trash

| Case                                                        | Result                                                                                                           |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Delete «Ritual de la mañana»                                | ✅ the dialog says it goes to the trash                                                                          |
| Papelera                                                    | ✅ lists it with its portfolio, date and «30 días» left                                                          |
| Recuperar (recover)                                         | ✅ back in «Personal» with its content, and opened                                                               |
| Delete «2026-03-18», then delete it for good from the trash | ✅ «La papelera está vacía.» (the trash is empty); in the database the content is gone and its 0 versions remain |

### Shared editing (as Lectora)

| Case                                                         | Result                                                                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Share dialog                                                 | ✅ «Solo lectura» / «Puede editar»; `share_item.access = edit`                                                                |
| Compartidos conmigo → Atlas → Hipótesis de Atlas             | ✅ bar shows «Puedes editar» (you can edit)                                                                                   |
| Editar → add a line → Guardar                                | ✅ «Guardado»; the bar shows «Lectora» as last editor                                                                         |
| History from the shared view                                 | ✅ Lectora's version with `+2 −0`, then the administrator's versions                                                          |
| Owner's note on the server                                   | ✅ versions by Administrador and Lectora on the owner's document                                                              |
| Conflict: the note changes on the server while Lectora edits | ✅ «Administrador cambió la nota mientras la editabas.» with «Usar la suya» / «Guardar la mía»; «Guardar la mía» saves on top |
| Lectora restores an older version from the shared view       | ✅ new version by Lectora; her previous version stays                                                                         |

## Round 13: files in object storage

New image on the isolated `grafito-e2e` stack with an empty database (both
backup services scaled to 0), with MinIO. A final pass ran without `S3_*`
against the same database.

| Case                                                      | Result                                                                                                                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sample file «Plano del obrador» on the first sync         | ✅ the browser sent it as a data URL; the server stored it in MinIO (719 B), set `file_key`, cleared `file_data`, and the browser pulled the keyed version |
| Image from a signed link                                  | ✅ `/api/files/<id>?o&e&s`, rendered (320 px wide PNG)                                                                                                     |
| Tampered signature                                        | ✅ 403 «El enlace caducó…»                                                                                                                                 |
| Upload a PNG and a 20 MB file (old limit: ~700 KB)        | ✅ 3 parts of 8 MiB to MinIO in about 2 s; progress shown at the bottom of the directory                                                                   |
| Download the 20 MB file                                   | ✅ 200, `attachment`, 20,971,520 bytes                                                                                                                     |
| `Range: bytes=0-99`                                       | ✅ 206 with `content-range`                                                                                                                                |
| Legacy row with `file_data` (inserted by hand)            | ✅ moved to MinIO on the next sync; content readable («Hola desde el formato antiguo.»)                                                                    |
| Public link to «Atlas» without a session                  | ✅ page 200, image 200 through `?token=`; a file outside the share 404; no token 401                                                                       |
| SVG response headers                                      | ✅ `attachment`, CSP with `sandbox`, `X-Frame-Options: SAMEORIGIN`                                                                                         |
| Lectora opens the shared «Plano del obrador»              | ✅ image from a link signed for the owner; separate signed download link                                                                                   |
| Lectora deletes her own copy and purges it from the trash | ✅ object removed from MinIO (5 → 4), `file_key` cleared                                                                                                   |
| Without MinIO (no `S3_*`): upload a 10.5 MB text file     | ✅ 2 parts appended to `file_blob`; download identical byte for byte                                                                                       |
| `npm test`                                                | ✅ 30 tests (4 new for signed links)                                                                                                                       |

Fixed during the round:

- The sync validator still required `dataUrl`, so new key-only file
  documents were rejected.
- A failed link request was cached for 50 minutes. Now only successful links
  are cached, and the viewer retries while a new upload syncs.

After the round, the normal stack was rebuilt:

- Migration `0011` applied.
- Both backup services running.
- The one older file in your data moves to MinIO the first time its owner
  opens Grafito.

## Round 14: Office editor (Collabora) and English interface

Isolated `grafito-e2e` stack with the `office` profile
(`collabora/code:26.04.4.2.1`, `COLLABORA_URL=http://127.0.0.1:9980`).

### Office

| Case                                                                   | Result                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collabora starts and publishes `/hosting/discovery`                    | ✅ `docx` has `edit` and `view` actions                                                                                                                                                                                                |
| Upload a `.docx` (generated by hand, 916 bytes) → «Abrir en el editor» | ✅ the editor opens inside the vault, in Spanish, in «Editando» (editing) mode                                                                                                                                                         |
| Type in the document and save                                          | ✅ `PutFile` stored a new object (5,145 bytes); the history has the original (916) and the saved version (5,145)                                                                                                                       |
| History of the file                                                    | ✅ lists both versions, with the file size instead of a diff                                                                                                                                                                           |
| Same document with the interface in English                            | ✅ Collabora opens in English (`lang=en`)                                                                                                                                                                                              |
| Collabora warnings `CLONE_NEWUSER` / `coolmount`                       | ⚠️ harmless without extra privileges; `mount_jail_tree=false` added                                                                                                                                                                    |
| Grafito opened as `http://localhost:8080` (reported after the round)   | ❌→✅ the browser blocked the editor («127.0.0.1 refused to connect»): Collabora's `frame-ancestors` only allowed `127.0.0.1`. The default is now `localhost:*` (`127.0.0.1` is always allowed); the frame loads from `localhost:8080` |

Editing an Office file through a share (as another user) wasn't run end to
end. The permission path (`editableTarget`, checked again on every save) is
the same one tested for notes.

### English interface

| Case                                                                                                                   | Result                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Account → «Preferencias de usuario» → English                                                                          | ✅ the whole interface switches immediately; `<html lang="en">`; the `grafito-locale` cookie is set; saved in `app_profile.locale` |
| Reload in English                                                                                                      | ✅ the server renders in English (cookie); no hydration errors                                                                     |
| Scan of visible text (vault, editor, menus, share dialog, trash, graph, command palette, AI chat, every admin section) | ✅ no Spanish interface text left; only note content and tags (which are content)                                                  |
| Server messages (errors, log entries, AI tool chips)                                                                   | ✅ translated through patterns («Elimina a Lectora» → «Deletes Lectora»)                                                           |
| Back to Spanish                                                                                                        | ✅                                                                                                                                 |
| `npm test`                                                                                                             | ✅ 35 tests (4 for translation, 1 for signed tokens)                                                                               |

## Round 15: Modern design, Classic option and text selection

Tested on the development server (`.claude/launch.json` → `grafito-design`,
PGLite, port 3100) and then on the production image in the isolated
`grafito-e2e` stack with Collabora.

| Case                                                                                           | Result                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default design                                                                                 | ✅ the server renders `<html data-design="modern">` (development and production)                                                                                                                               |
| Administration → Apariencia → Diseño                                                           | ✅ two cards (Moderno, Clásico) with miniatures in the current theme's colors; switching applies immediately and survives a reload (stored in `app_setting`)                                                   |
| Classic                                                                                        | ✅ identical to the previous interface (the Modern layer is scoped to `data-design="modern"`)                                                                                                                  |
| Modern: vault, home, note, menus, share dialog, AI chat, graph, admin, forms, account, sign-in | ✅ floating glass panels, pill controls with an accent glow, segmented Edit / Split / Read control, blurred overlays                                                                                           |
| Modern with the light themes (Papel, Folleto)                                                  | ✅ readable; one apparent glitch was a color transition caught mid-change while switching themes by hand, and the color transition was removed from directory rows                                             |
| Mobile (375 px), Modern                                                                        | ✅ floating panel and floating tab bar, no horizontal scroll                                                                                                                                                   |
| Switches in all 10 themes × 2 designs, on and off                                              | ✅ the knob stays inside the track; contrast between knob and track ≥ 2:1 at rest                                                                                                                              |
| Text selection                                                                                 | ✅ paragraphs, headings and panel text are selectable (`user-select: auto`); before, almost nothing could be selected                                                                                          |
| Cursor audit (reading, split view, admin; both designs)                                        | ✅ no element outside an editable field shows the text cursor or a caret                                                                                                                                       |
| Office: selecting a `.docx`                                                                    | ✅ the editor opens directly, with no button; after closing it from the editor, «Abrir en el editor» reopens it                                                                                                |
| Office with a dark theme (reported after the round)                                            | ❌→✅ Collabora followed the theme's dark mode and the text was dark on a dark page. `color-scheme: light` on the iframe wasn't enough on its own (see Round 16): the editor URL now asks for the light theme. |
| Office right after uploading a document                                                        | ❌→✅ the editor opened before the document reached the server («Ese documento no se puede abrir en el editor»). It now retries for a few seconds; a freshly uploaded `.docx` opens directly.                  |
| Untranslated headings in the command palettes («Notas», «Acciones», «Documentos», «Etiquetas») | ✅ translated                                                                                                                                                                                                  |
| `npm run typecheck`, `eslint`, `npm test`, `vite build`                                        | ✅ no errors; 35 tests                                                                                                                                                                                         |

## Round 16: menus, panels, Office versions, sign-in dates and local AI

Production image in the isolated `grafito-e2e` stack with Collabora, Grafito
theme (dark), Modern design unless stated. LM Studio was running on the host
(outside Docker) at `localhost:1235`.

| Case                                                                                 | Result                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Right-click a directory row near the bottom                                          | ❌→✅ the menu was cut off by the directory panel (in Modern, its `backdrop-filter` traps `position: fixed`). It now renders in `<body>`, is measured, and opens upward or leftward when it doesn't fit                                              |
| Right-click on the Raíz page (recent documents, and the empty space)                 | ✅ same menu as the directory; «Renombrar» opens the rename dialog                                                                                                                                                                                   |
| Profile button                                                                       | ✅ no hover or dimmed state, with the menu open or closed (opacity 1, no background or shadow)                                                                                                                                                       |
| Details panel (outline, links, mentions)                                             | ✅ collapses to a right-hand rail and expands again; works in Modern and Classic                                                                                                                                                                     |
| Collapse the directory, the account menu or the admin menu, then leave and come back | ✅ they come back expanded (the state is no longer kept in the browser)                                                                                                                                                                              |
| Administration → Usuarios                                                            | ✅ each user shows «Primer ingreso» and «Última conexión» with date and time; migration 0014 fills them from existing sessions                                                                                                                       |
| Office: good edit, save, random words, save, restore the good version                | ❌→✅ before, the second save replaced the first one (10-minute grouping) and the open editor kept showing the random words. Now each manual save is its own version, and the editor reloads with the restored content (7 words, no random words)    |
| Office: unsaved changes when restoring                                               | ✅ the editor saves them first (`Host_VersionRestore` → `Pre_Restore_Ack`) as their own version, then the restore is applied; 7 versions in the end, none lost                                                                                       |
| Office with a dark theme, again                                                      | ❌→✅ still dark on some loads: Collabora follows the system's dark mode when it has no explicit preference. The editor URL now carries `ui_defaults=UITheme=light` (`{"darkTheme":"false"}` in the page); light on every load, also after a restore |
| Ollama removed from `docker-compose.yml`                                             | ✅ the `ai-test` profile and its volume are gone                                                                                                                                                                                                     |
| LM Studio on the host at `http://localhost:1235/v1`                                  | ✅ the container reaches it via `host.docker.internal`; Cuenta → Conexiones de IA connects (2 models), the address is kept as typed, and the chat answered with `google/gemma-4-e4b`                                                                 |
| `localhost` still rejected without the alias, and internal services always           | ✅ `local-url.test.ts`                                                                                                                                                                                                                               |
| `npm run typecheck`, `eslint`, `npm test`                                            | ✅ no errors; 36 tests                                                                                                                                                                                                                               |

## Round 17: profile button and AI chat

Production image in the isolated `grafito-e2e` stack, LM Studio on the host at
`localhost:1235` with `google/gemma-4-e4b`. The app window was in the
background, so the page couldn't be painted; the checks were driven by script
and read from the page.

| Case                                                  | Result                                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile button opened with the mouse, closed with Esc | ❌→✅ the button kept focus, and the next key drew the accent focus ring around it. It now lets go of focus when its menu closes (only when opened with the mouse; with the keyboard it keeps focus and its ring) |
| Model picker                                          | ✅ a small «Elegir modelo» button under the message box; it opens upward with each connected provider and its models; the chosen model is shown and kept after a reload                                           |
| Two messages in one conversation                      | ✅ the second answer uses the first («Verde»)                                                                                                                                                                     |
| New conversation, same question                       | ✅ answers «no lo sé»: each conversation keeps its own context                                                                                                                                                    |
| History                                               | ✅ lists both conversations (title and date); opening the first brings back its 4 messages                                                                                                                        |
| Reload the page                                       | ✅ the open conversation and the model come back                                                                                                                                                                  |
| Delete a conversation                                 | ✅ asks for confirmation and removes it from the list and the server                                                                                                                                              |
| Click outside the panel                               | ✅ `data-state="closed"` right away, unmounted after 200 ms, and the chat button reappears; opening animates the other way                                                                                        |
| `npm run typecheck`, `eslint`, `npm test`             | ✅ no errors; 36 tests                                                                                                                                                                                            |

## Round 18: chat box, history placement, profile menu and drag cursor

Production image in `grafito-e2e`, LM Studio on the host. The app window was in
the background again, so the checks read computed styles and the page by script.

| Case                                          | Result                                                                                                                                                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat message box                              | ❌→✅ the text field drew its own focus ring inside the box, so it looked like two boxes. Now it's a single box (`data-ui="composer"`): text, model and send inside one border, with focus shown on that border; the field's outline is `none` |
| History placement                             | ✅ the history list takes the messages area; the message box with the model stays below                                                                                                                                                        |
| Profile menu (Administración, Cuenta, Salir)  | ✅ no hover highlight on the options (no `hover:` classes and no hover rules left for them)                                                                                                                                                    |
| Pointer over notes and files in the directory | ✅ hand pointer (`cursor: pointer`), like Raíz; the grabbing hand only while the mouse button is held to drag (`active:cursor-grabbing`)                                                                                                       |
| `npm run typecheck`, `eslint`, `npm test`     | ✅ no errors; 36 tests                                                                                                                                                                                                                         |

## Round 19: email (SMTP), one-time access for new users and change notifications

Production image in `grafito-e2e` with Mailpit (`--profile mail-test`). The
app window was in the background, so the pages were driven by script. Test
accounts and passwords only, on the throwaway stack.

| Case                                                                                                                      | Result                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administración → Correo electrónico: server `mailpit`, port 1025, security «Ninguna», sender, Grafito address; **Probar** | ✅ «Correo de prueba enviado.»; Mailpit got «Grafito: correo de prueba» from «Grafito <grafito@example.test>»; after saving, «El correo está activo.»               |
| New user form                                                                                                             | ✅ fields Nombre, Usuario, Correo, Rol (no password)                                                                                                                |
| Create «ana» with `ana@example.test`                                                                                      | ✅ «Se envió el acceso a Ana Prueba. Vence …»; the list shows «Acceso enviado: vence …»; Mailpit got «Tu acceso a Grafito» with the username and a `/acceso#…` link |
| Where the note is stored                                                                                                  | ✅ one `grafito:note:<hash>` key in Redis, none in `app_secret_note`; `app_temp_access` keeps only the password hash                                                |
| Open the link                                                                                                             | ✅ shows the username and a 16-character password; the token is removed from the address bar; the Redis key is gone                                                 |
| Reload the note page                                                                                                      | ✅ «Esta nota ya no existe»                                                                                                                                         |
| Sign in as ana with the temporary password                                                                                | ✅ goes straight to «Cambia la contraseña» with the current password filled in                                                                                      |
| Second sign-in with the same temporary password                                                                           | ✅ refused: 403 `TEMP_ACCESS_USED`                                                                                                                                  |
| Ana sets her own password                                                                                                 | ✅ she enters the vault; `app_temp_access` is empty                                                                                                                 |
| **Reenviar acceso**                                                                                                       | ✅ «Tu nuevo acceso a Grafito» (says the previous one no longer works); Ana's own password stops working (401)                                                      |
| Temporary password past its expiry                                                                                        | ✅ refused: 403 `TEMP_ACCESS_EXPIRED`                                                                                                                               |
| Email dates                                                                                                               | ❌→✅ they were in the server's zone (UTC) without saying so; they now include the zone, and `TZ` can be set for the `app` service                                  |
| Admin edits a note shared with Ana (edit)                                                                                 | ✅ one pending notice, only for Ana (not for the admin who changed it); after the quiet period, Ana got «Cambios en «Bienvenida»» listing «por Administrador»       |
| Admin edits a private note                                                                                                | ✅ a version is recorded; no notice                                                                                                                                 |
| Email off, create «beto»                                                                                                  | ✅ «No se envió el correo: El correo no está configurado.» and the one-time link to hand over, with Copy                                                            |
| Secret note unit tests                                                                                                    | ✅ read once, nothing readable stored, wrong token, expired and cancelled                                                                                           |
| `npm run typecheck`, `eslint`, `npm test`, `vite build`                                                                   | ✅ no errors; 39 tests                                                                                                                                              |

## Round 20: text fields, dropdowns and dialogs

Development server (`grafito-design`), Modern design, Grafito theme, with the
window visible.

| Case                                                                            | Result                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typing in Filtrar, the command palette, a note title and the note body          | ❌→✅ an accent outline (and, in Modern, a highlighted border) appeared around the field while typing. Text fields no longer draw a focus ring or change their border; the text cursor is enough. Buttons and switches keep their keyboard focus ring |
| Note body in Modern                                                             | ❌→✅ the Modern focus ring still won by specificity; the rule now matches with or without a design (`:is(html, html[data-design])`), computed outline `none`                                                                                         |
| New portfolio dialog: click the dialog's empty space                            | ❌→✅ the click left a text cursor in the empty space; now it leaves none                                                                                                                                                                             |
| Filtrar: text cursor next to the magnifier (reported after the round)           | ❌→✅ the cursor sat right against the icon and was hard to see; the field now has more room (`gap-2.5` and `pl-1`), also in the admin search fields                                                                                                  |
| New portfolio dialog: click the dialog's empty space (reported after the round) | ❌→✅ the blinking cursor stayed in the field. Now an empty-space click takes the focus out of the field (`blur`), the cursor disappears and the typed text stays                                                                                     |
| Dropdowns (e.g. Cuenta → Preferencias → Idioma)                                 | ✅ the list opens with rounded corners, the theme's surface and border, rounded options and the chosen one in the accent color (`appearance: base-select`, Chrome and Edge 135+; other browsers keep the native list)                                 |
| `npm run typecheck`, `eslint`, `npm test`                                       | ✅ no errors; 39 tests                                                                                                                                                                                                                                |

## Round 21: email settings layout, stray cursor, Esc and blank new notes

Development server (`grafito-design`) with the window visible.

| Case                                      | Result                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administración → Correo electrónico       | ❌→✅ the form was a narrow column; it now fills the width like the other settings panels, with two columns per group (server, sender, links, test)                                                                                                                                                         |
| Click a blank part of the top bar         | ❌→✅ the browser put the text selection inside the Filtrar label (the nearest text spot), so a cursor blinked there. Blank clicks on the app frame (top bar, gaps between panels, directory header) no longer move the selection and release any focused field (`app/blank-click.ts`, shared with dialogs) |
| Select a note, press Esc                  | ❌→✅ it went to Raíz but the row kept a focus border (Esc is a key press, so the browser drew the focus ring on the clicked row). The row now lets go of focus                                                                                                                                             |
| New note                                  | ✅ starts with an empty body (no «# Sin título» line); the title is «Sin título»                                                                                                                                                                                                                            |
| New note left blank (Esc)                 | ✅ removed when leaving it; it never reached the server (not back after a reload, not in the trash)                                                                                                                                                                                                         |
| New note with text, then Esc              | ✅ kept and synced («Idea guardada» is there after a reload)                                                                                                                                                                                                                                                |
| `npm run typecheck`, `eslint`, `npm test` | ✅ no errors; 39 tests                                                                                                                                                                                                                                                                                      |

## Round 22: two new designs, labels, stray cursor and Collabora

Development server (`grafito-design`) with the window visible; production
build checked for the new CSS.

| Case                                                                                                 | Result                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account or Administration → click the Grafito logo                                                   | ❌→✅ a cursor blinked in Filtrar: the logo text kept a text caret that the browser carried into the vault. The logo no longer takes a caret, and the vault clears a stray one when it opens; back in the vault there is no selection at all                  |
| Administration → Correo electrónico (and LDAP, OAuth…): click a field's label or the space beside it | ❌→✅ it focused the field with the cursor at the end of its text. Labels of text fields no longer do that; checkboxes and the search pills still do                                                                                                          |
| Design picker                                                                                        | ✅ four cards with miniatures in the current theme: Cristal (was «Moderno»), Empresarial, Amigable, Clásico; each with a one-line description, which also fills the card (it had an empty band)                                                               |
| Empresarial, Grafito theme (dark) and Papel (light)                                                  | ✅ ruled frame, flat surfaces, 6px corners, 24px sans-serif titles, neutral active row, underline tabs, sentence-case group labels; the primary action in the theme's accent (an ink-coloured version made near-black blocks on light themes and was dropped) |
| Amigable, Grafito, Papel and Terminal                                                                | ✅ the top bar in the theme's accent with its contrast text; avatar and «+» as a veil of the bar (they first came out as near-black blocks); the profile menu keeps its own colours inside the bar                                                            |
| Switches, 4 designs × 10 themes, on and off                                                          | ✅ knob against track at least 2.09:1 everywhere                                                                                                                                                                                                              |
| Phone (375 px), Amigable and Empresarial                                                             | ✅ no horizontal scroll; bar, tabs and tab bar fit                                                                                                                                                                                                            |
| Collabora                                                                                            | ✅ the editor URL now also sends `SavedUIState=false` (the page receives `data-saved-ui-state="false"` and `darkTheme: false`), so the light theme wins over a remembered dark mode                                                                           |
| Production CSS                                                                                       | ✅ `base-select`, `:is(html, html[data-design])`, `color-mix` and the popover exclusion survive the build                                                                                                                                                     |
| `npm run typecheck`, `eslint`, `npm test`, `vite build`                                              | ✅ no errors; 39 tests                                                                                                                                                                                                                                        |

## Round 23: back to two designs, and no cursor beside fields

Development server (`grafito-design`), Papel theme, with the window visible.

| Case                                                                                                                | Result                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Designs                                                                                                             | ✅ Empresarial and Amigable removed (their CSS files, previews and strings); Cristal (was «Moderno») and Clásico remain. An installation saved with a removed design falls back to Cristal |
| Administración → Correo: type in a field, then click just right of it (where the reported screenshot shows the bar) | ❌→✅ the browser left its caret parked after the field, in its label. Now no selection and no focus remain                                                                                |
| Same, clicking the label text, or the gap between two fields                                                        | ✅ no selection, no focus. The first fix missed label text: a scrollbar check misfired on inline elements; it now applies only to elements that scroll                                     |
| Type in a field, then click «Guardar»                                                                               | ✅ no caret left parked beside the field                                                                                                                                                   |
| Clicks inside a field                                                                                               | ✅ it focuses and the cursor shows as usual                                                                                                                                                |
| Filtrar pill (its magnifier)                                                                                        | ✅ still focuses the field                                                                                                                                                                 |
| Note text                                                                                                           | ✅ still selectable (double-click selects a word); clicks on paragraphs aren't cancelled                                                                                                   |
| One guard for the whole app                                                                                         | ✅ replaces the per-screen handlers in the vault, the account and admin frame, and dialogs                                                                                                 |
| `npm run typecheck`, `eslint`, `npm test`                                                                           | ✅ no errors; 39 tests                                                                                                                                                                     |

## Round 24: one highlighted row in the directory

Development server (`grafito-design`).

| Case                                      | Result                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Open a note stored in the root            | ❌→✅ Raíz lit up too (opening it also marks the root as the current folder). Now only the note is highlighted            |
| Click Raíz                                | ✅ only Raíz                                                                                                              |
| Open a note inside a portfolio            | ✅ only the note                                                                                                          |
| With that note open, click its portfolio  | ✅ only the portfolio; the note stays open in the editor                                                                  |
| Open another note                         | ✅ only that note                                                                                                         |
| «+» after choosing a portfolio            | ✅ the new note is created in that portfolio (the current folder still decides where notes go) and only it is highlighted |
| Esc                                       | ✅ nothing highlighted                                                                                                    |
| `npm run typecheck`, `eslint`, `npm test` | ✅ no errors; 39 tests                                                                                                    |

## Round 25: admin menus as icon tiles

Development server (`grafito-design`).

| Case                                              | Result                                                                                                                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administración (overview and submenus)            | ✅ each option is a tile in its own box: a 32px icon centred, the name centred under it; a grid of equal tiles filled from the left (8 options in rows of 4 on desktop; 3 in «Usuarios y permisos») |
| Cristal (Grafito theme) and Clásico (Papel theme) | ✅ both read well                                                                                                                                                                                   |
| Phone (375 px)                                    | ✅ two columns, no sideways scroll                                                                                                                                                                  |
| A two-line name («Monitorización y logs»)         | ❌→✅ its icon sat higher than its neighbour's; the name area now always has room for two lines, so icons line up in every row (measured: same top in each row)                                     |
| Cuenta overview                                   | ✅ uses the same tiles (same component)                                                                                                                                                             |
| `npm run typecheck`, `eslint`, `npm test`         | ✅ no errors; 39 tests                                                                                                                                                                              |

## Round 26: «Raíz» renamed to «Carpeta Personal»

| Case                                                                                                                                                  | Result                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Directory, its page title, the place shown beside documents (home list, palette, search, graph, editor), the trash, the move dialog and the drop hint | ✅ «Carpeta Personal» («Personal Folder» in English); no «Raíz» left in the interface                 |
| The AI assistant                                                                                                                                      | ✅ names it «Carpeta Personal» too                                                                    |
| Layout                                                                                                                                                | ✅ fits in the directory and as the page title; in a narrow window «Nueva nota» wraps under the title |
| `npm run typecheck`, `eslint`, `npm test`                                                                                                             | ✅ no errors; 39 tests                                                                                |

## Round 27: shared session, AI tools, editor on servers, locked email

Test stack (`docker-compose.test.yml`) opened from the LAN address
`http://192.168.100.8:8080` (plain http, no secure cookie) and from
`http://127.0.0.1:8080`.

| Case                                                                                             | Result                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two tabs on localhost; sign out in one                                                           | ✅ the other goes to the sign-in screen at once                                                                                                                                                                  |
| Sign in from the first tab                                                                       | ✅ the second reloads, signed in                                                                                                                                                                                 |
| Two tabs on the LAN address (token, no cookie)                                                   | ✅ the second tab is signed in; signing out in one signs out both and removes the token                                                                                                                          |
| Vault on the LAN address                                                                         | ❌→✅ crashed with "crypto.randomUUID is not a function"; now uses `lib/uuid.ts`                                                                                                                                 |
| Copy buttons on the LAN address                                                                  | ✅ `lib/clipboard.ts` fallback                                                                                                                                                                                   |
| Sign in from an address not in `BETTER_AUTH_URL`                                                 | ❌→✅ showed "wrong password" for Better Auth's "Invalid origin"; now names `BETTER_AUTH_TRUSTED_ORIGINS`, and listing the address lets the sign-in through                                                      |
| Office file on the LAN address, default `GRAFITO_PUBLIC_ORIGIN`                                  | ✅ says to set `GRAFITO_PUBLIC_ORIGIN=192.168.100.8:8080` instead of a blank editor                                                                                                                              |
| Same, with it set                                                                                | ✅ the form posts to `http://192.168.100.8:9980/…`, the page's CSP allows it and Collabora's `frame-ancestors` includes the address. The browser pane didn't render the frame at that address (unverified there) |
| HTTPS page with an `http://` editor, or an `https://` editor without `COLLABORA_SSL_TERMINATION` | ✅ unit tests: each one gives its message (`office-reach.test.ts`)                                                                                                                                               |
| Text of docx, xlsx, pptx (slides in order) and odt                                               | ✅ unit tests (`office-text.test.ts`)                                                                                                                                                                            |
| AI chat with a local model                                                                       | ⚠️ not run: LM Studio and Ollama were off                                                                                                                                                                        |
| LDAP user «carla» signs in                                                                       | ✅ Account → Correo shows `carla@empresa.test`, read-only, with no field to type in                                                                                                                              |
| Saving Account → Correo or Datos de la cuenta, or the admin user form, for an LDAP account       | ✅ the email stays the provider's (server code); the admin field is read-only                                                                                                                                    |

## Round 28: one port for Grafito and the editor (gateway)

Test stack with the `gateway` service and no address variables
(`BETTER_AUTH_TRUSTED_ORIGINS` empty, `GRAFITO_PUBLIC_ORIGIN` at its default,
`COLLABORA_URL=same-origin`). Fresh database.

| Case                                                                                              | Result                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http://127.0.0.1:8080`, `http://192.168.100.8:8080` and `/hosting/discovery` through the gateway | ✅ 200                                                                                                                                                                                                               |
| Collabora's admin console (`/browser/dist/admin/admin.html`) through the gateway                  | ✅ 404                                                                                                                                                                                                               |
| First run and sign-in at `http://192.168.100.8:8080` with no variables                            | ✅ (before: «Invalid origin» unless the address was listed)                                                                                                                                                          |
| Upload a `.docx` and open it at the LAN address                                                   | ✅ the editor loads the document in edit mode (before: blank); its WebSocket upgrades (101)                                                                                                                          |
| Editor page for an http page / an https page (`Origin` header)                                    | ✅ `data-host` is `ws://192.168.100.8:8080` / `wss://notas.ejemplo.test`; `frame-ancestors 'self'`; `connect-src` has that address                                                                                   |
| No `Origin`, `X-Forwarded-Proto: https`                                                           | ✅ `wss://`                                                                                                                                                                                                          |
| Caddy with HTTPS in front of the gateway (`https://localhost:8443`)                               | ✅ pages 200; editor page with `wss://localhost:8443`; the editor's real WebSocket URL replayed through it upgrades (101). The browser pane refuses Caddy's self-signed certificate, so the editor wasn't seen there |
| Sign-in through that proxy: own origin / `Origin: https://evil.test`                              | ✅ reaches the password check (401) / 403 «Invalid origin»                                                                                                                                                           |
| AI chat streaming through the gateway                                                             | ⚠️ not run: LM Studio and Ollama were off                                                                                                                                                                            |
| `npm run typecheck`, `eslint`, `npm test`                                                         | ✅ no errors; 48 tests                                                                                                                                                                                               |

## Round 29: AI chat with a local model

Test stack, LM Studio on the host at `http://localhost:1235/v1` (reached as
`host.docker.internal`), model `google/gemma-4-e4b`.

| Case                                                                             | Result                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect LM Studio in Account → Conexiones de IA                                  | ✅ connected                                                                                                                                                                                                                                                     |
| Model picker                                                                     | ❌→✅ offered LM Studio's embedding model (`text-embedding-nomic-embed-text-v1.5`), which can't chat; embedding models are now left out                                                                                                                          |
| «Crea un portafolio llamado Recetas y dentro una nota…»                          | ✅ creates the portfolio and the note inside it (checked in the database), with the recipe as content                                                                                                                                                            |
| A note in an existing nested portfolio by name («Atlas», inside «Documentación») | ✅ appears under Atlas in the directory                                                                                                                                                                                                                          |
| Read a note by its title and summarize it                                        | ✅                                                                                                                                                                                                                                                               |
| Read an uploaded PDF                                                             | ✅ quotes the file number                                                                                                                                                                                                                                        |
| Read an uploaded Word and Excel file                                             | ❌→✅ their type (`…openxmlformats…`) contains «xml», so they were sent to the model as raw text of the ZIP and it said it couldn't read them; Office files are now read first. It now gives the budget, the person in charge and the sum of the amounts (5,450) |
| `npm run typecheck`, `eslint`, `npm test`                                        | ✅ no errors; 49 tests                                                                                                                                                                                                                                           |

## Round 30: AI chat draft, history, long tool labels and dropdown options

Test stack, LM Studio (`google/gemma-4-e4b`), Cristal design.

| Case                                                                             | Result                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type in the chat, minimize it (Ctrl+B) and open it again                         | ❌→✅ the text was lost; it's now kept in the chat state until it's sent or a new conversation starts                                                                                                                                        |
| Send a message with the history open                                             | ❌→✅ the history stayed over the answer; sending now goes back to the conversation                                                                                                                                                          |
| A tool label with a long note title («Creó «Informe extremadamente detallado…»») | ❌→✅ ran past the panel's edges; it now wraps inside its chip                                                                                                                                                                               |
| Hovering the options of a dropdown                                               | ❌→✅ the Cristal design's focus ring (`html[data-design="modern"] :focus-visible`) beat the rule that removes it from options, so an option under the mouse sometimes got a border; the option rule now wins (checked in the page's styles) |
| Connect LM Studio with one chat model                                            | ❌→✅ said «1 modelos disponibles»; now «1 modelo disponible»                                                                                                                                                                                |
| `npm run typecheck`, `eslint`, `npm test`                                        | ✅ no errors; 49 tests                                                                                                                                                                                                                       |

## Round 31: AI profiles and the focus ring after a click

Test stack, LM Studio (`google/gemma-4-e4b`), Cristal design.

| Case                                                                        | Result                                                                                                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Click a note in the directory, then press a letter                          | ❌→✅ the row matched `:focus-visible` and got a ring; now no outline (measured), until Tab is pressed |
| Tab after that                                                              | ✅ the ring is back on the next row                                                                    |
| Profile picker beside the model                                             | ✅ «General», the profiles, and «Gestionar perfiles»                                                   |
| Create «Documentación» (read-only, with format instructions) and «Análisis» | ✅ saved on the server; the list is sorted by name and shows «Solo lectura»                            |
| «Documentación»: «Crea una nota…»                                           | ✅ declines, and no note is created (checked in the database)                                          |
| «Documentación»: summarize a note                                           | ✅ reads it and answers with a title, a list and a sources line, as its instructions say               |
| «Análisis»: ask about a note                                                | ✅ three sentences and a «Conclusión:» line                                                            |
| Reload the page                                                             | ✅ the chosen profile is still selected                                                                |
| Message bar with the profile picker                                         | ❌→✅ the «Mayús+Enter: nueva línea» hint wrapped onto two lines; removed (no help texts)              |
| `npm run typecheck`, `eslint`, `npm test`                                   | ✅ no errors; 49 tests                                                                                 |

## Round 32: two people editing the same note

Test stack. «e2eadmin» (owner, at `http://127.0.0.1:8080`) shares «Fuentes»
with «carla» (LDAP, edit access, at `http://localhost:8080`, so each tab keeps
its own session). Results checked in `vault_doc` and `vault_doc_version`.

| Case                                                                                                                                                 | Result                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both have the note open to edit                                                                                                                      | ✅ the owner sees «Carla Directorio está editando esta nota» and Carla sees «Administrador está editando esta nota»                                                                                                                                 |
| Carla edits a line; the owner edits the next line and syncs; Carla saves                                                                             | ❌→✅ first a conflict, because the classic three-way merge treats adjacent lines as one block; two lines next to each other (a list) now merge line by line. Carla sees «Guardado junto con los cambios de otra persona» and both changes are kept |
| The owner edits a line; Carla saves a change to another line before his edit reaches the server                                                      | ✅ before, the newest overwrote the other; now the server merges both and the owner's editor receives the merged text                                                                                                                               |
| Same, both on the same line                                                                                                                          | ✅ the server keeps Carla's; the owner gets «Carla Directorio cambió la nota mientras la editabas» with «Usar la suya» / «Guardar la mía», and his text stays in his editor                                                                         |
| «Guardar la mía»                                                                                                                                     | ❌→✅ the warning went away but the server refused the write (the other version was more recent); a note that starts from what the server has is now written whatever its date. The owner's version is on the server and Carla's is in the history  |
| Carla saves on top of an old version that changed the same line                                                                                      | ✅ the warning, not an overwrite                                                                                                                                                                                                                    |
| `merge3` unit tests (separate paragraphs, deleting one paragraph while the other is edited, adjacent lines, same line, insertions in the same place) | ✅ 9 tests                                                                                                                                                                                                                                          |
| `presence` unit tests (others only, leaving, expiry, per note)                                                                                       | ✅ 4 tests                                                                                                                                                                                                                                          |
| `npm run typecheck`, `eslint`, `npm test`                                                                                                            | ✅ no errors                                                                                                                                                                                                                                        |

## Round 33: linking a phrase of a PDF

Test stack. A two-page PDF where «EXP-7781» appears on both pages.

| Case                                                                                                  | Result                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open the PDF                                                                                          | ✅ the new viewer (PDF.js) shows both pages with selectable text; the worker loads under the existing CSP                                                                 |
| Select «EXP-7781» on page 2                                                                           | ✅ «Vincular selección» appears next to it; the dialog shows «EXP-7781» · pág. 2                                                                                          |
| Link it to «Bitácora de campo»                                                                        | ✅ only page 2's occurrence is highlighted (not page 1's); the highlight lines up with the text (within 1 px). «Vínculos» shows «Bitácora de campo · pág. 2 · «EXP-7781»» |
| Hover and click the highlight                                                                         | ✅ hand cursor, the target's title as a tooltip; the click opens the note                                                                                                 |
| «Menciones» of the note                                                                               | ✅ «Contrato de obra · pág. 2 · «EXP-7781»»; clicking it opens the PDF scrolled to the phrase                                                                             |
| Clear the browser's copy and reload                                                                   | ✅ the link comes back from the server (`links_json` keeps the anchor) and is highlighted again                                                                           |
| A second phrase (page 1) to the same note, then remove page 2's                                       | ✅ two separate links; removing one keeps the other                                                                                                                       |
| `anchor` unit tests (context, repeated phrase, edited surroundings, missing phrase, keys, validation) | ✅ 6 tests                                                                                                                                                                |
| `npm run typecheck`, `eslint`, `npm test`                                                             | ✅ no errors                                                                                                                                                              |

## Round 34: portfolio pages, full screen, comments, drawings, MIT

Test stack, Cristal design, «e2eadmin» (owner, `127.0.0.1`) and «carla» (LDAP,
`localhost`).

| Case                                                 | Result                                                                                                                                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Click «Carpeta Personal»                             | ❌→✅ only listed recent documents; now lists its portfolios too (Documentación, 5)                                                                                                                                                                             |
| Click «Atlas» / «Documentación» in the directory     | ✅ the center shows the path, «Nuevo dibujo» / «Nueva nota», and its notes and files / its 5 sub-portfolios with counts                                                                                                                                         |
| Hovering a portfolio in the directory (Cristal)      | ❌→✅ the folder icon touched the edge of the hover pill; the row now has inner padding                                                                                                                                                                         |
| Full screen on a drawing                             | ✅ top bar, directory and details hidden; the drawing takes the screen. (The browser's own full screen needs a real click; not checked here)                                                                                                                    |
| Full screen, «Vincular» open, Esc                    | ❌→✅ the dialog closes and full screen stays; a second Esc leaves full screen and the document stays open                                                                                                                                                      |
| «Nuevo dibujo»                                       | ✅ «Dibujo.excalidraw» in that portfolio, opened in Excalidraw (Spanish, dark like the theme); fonts served by Grafito (200)                                                                                                                                    |
| Type text in a drawing and wait past the autosave    | ❌→✅ the text box closed and the text was lost: after each save `useFileLinks` dropped the file's links for a moment and the drawing unmounted. Now the same view stays (checked with a marker), the text box stays open, and both texts are in the saved file |
| Drawing history                                      | ✅ the original plus the grouped autosaves (2 versions)                                                                                                                                                                                                         |
| Share «Fuentes» read-only with Carla; Carla comments | ✅ no «Editar», a comments panel; her comment shows with name and time                                                                                                                                                                                          |
| The owner sees it under «Comentarios» and replies    | ✅ he can delete both; Carla gets the reply on the next refresh (20 s) and can delete only hers                                                                                                                                                                 |
| The note after commenting                            | ✅ unchanged (same date)                                                                                                                                                                                                                                        |
| `npm run typecheck`, `eslint`, `npm test`            | ✅ no errors                                                                                                                                                                                                                                                    |

## Round 35: Excalidraw drawings, saving and menu

Test stack, a drawing opened in the center (358 px wide, between both panels).
Results checked in what `readDrawing` returns and in the stored object.

| Case                                                     | Result                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Close a drawing after saving and open it again           | ❌→✅ showed the old drawing, or «No se pudo abrir el dibujo». The signed-link cache was keyed by document only, so it kept handing out the previous version's link, and grouped autosaves delete that object. Drawings now load through `readDrawing`, and the cache is keyed by file key too. The reopened drawing has the text |
| Type and close the drawing 100 ms later                  | ✅ saved on unmount; the text is there when reopened                                                                                                                                                                                                                                                                              |
| Keep typing in a text box                                | ✅ saved while still editing (at 1.6 s, then on finishing); the stored file has the text before the box is closed                                                                                                                                                                                                                 |
| Type and reload the page 200 ms later                    | ❌→✅ was lost (the request died with the page); now sent with `keepalive` to `POST /api/drawings/:id` and stored                                                                                                                                                                                                                 |
| Options menu (☰) at 358 px (Excalidraw's mobile layout) | ❌→✅ covered the whole canvas and listed GitHub, Follow us and Discord; now Grafito's own items, 277 of 514 px high                                                                                                                                                                                                              |
| `npm run typecheck`, `eslint`, `npm test`                | ✅ no errors                                                                                                                                                                                                                                                                                                                      |

## Round 36: security test

Test stack with the example secrets from `docker-compose.yml`, «e2eadmin»
(owner) and «carla» (LDAP, a share with edit access). Full report in
docs/SECURITY.md.

| Case                                                                                                                                                                                                   | Result                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forge a signed file link and a WOPI token with the public example `BETTER_AUTH_SECRET`, with no account                                                                                                | ❌→✅ before: the file downloaded (200) and the token opened the document with write access. Now the example value is replaced by a secret for the installation (`/app/.data/secrets`, mode 600): 403 and 401 |
| After that change                                                                                                                                                                                      | ✅ open sessions end once; signing in again works; a legitimate file link still works after restarting the container                                                                                          |
| 13 XSS payloads in a note (raw HTML, `javascript:` links, `[[…]]`, code, table, tag, Mermaid, title), opened by the owner and by the guest                                                             | ✅ nothing runs; the title shows as text                                                                                                                                                                      |
| `<img>` in a Mermaid label                                                                                                                                                                             | ❌→✅ loaded an outside image (no script); images are now forbidden in labels                                                                                                                                 |
| HTML and scripts in a comment                                                                                                                                                                          | ✅ plain text for both users                                                                                                                                                                                  |
| SVG with a script, HTML file, HTML disguised as PNG                                                                                                                                                    | ✅ download with `sandbox`; the PNG stays `image/png` with `nosniff`                                                                                                                                          |
| Carla reads, edits (`PATCH`) or deletes an owner note not shared with her through the API; fetches his file without a signature or with a forged one; saves his drawing, directly or reusing her share | ✅ 404, 403 or refused; the note is unchanged                                                                                                                                                                 |
| `' OR 1=1--`, `UNION SELECT`, `%`, `_` in API search                                                                                                                                                   | ✅ no injection; only her own notes                                                                                                                                                                           |
| Cross-site POST (with `Sec-Fetch-Site: cross-site`)                                                                                                                                                    | ✅ 403                                                                                                                                                                                                        |
| 12 wrong passwords                                                                                                                                                                                     | ✅ 429 from the 4th                                                                                                                                                                                           |
| `install-secrets` unit tests (public values replaced, created once and kept, own secrets untouched, data encrypted with the old example key still opens after upgrading with an empty key)             | ✅ 4 tests                                                                                                                                                                                                    |
| `npm run typecheck`, `eslint`, `npm test`                                                                                                                                                              | ✅ no errors; 72 tests                                                                                                                                                                                        |

## Round 37: graph on Grafeno and the GPU, file drops in full screen

On the test stack (`grafito-e2e`) with Grafeno 0.2.1, real Chrome on an RTX
4060 laptop and real Firefox 160.

| Check                                                                                                                                                                                                                               | Result                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Links from Grafeno against the former in-browser computation, six vaults (14 to 8,000 documents)                                                                                                                                    | ✅ the same links in every vault: 23,996 in the 8,000-document workspace                                                                                            |
| All links of the 8,000-document workspace                                                                                                                                                                                           | ✅ 1.2 s the first time, 130 ms from cache, 697 KB packed (4.3 MB before packing)                                                                                   |
| A new `[[link]]` written in Postgres                                                                                                                                                                                                | ✅ in Grafeno within 4 s                                                                                                                                            |
| A note to the trash and back                                                                                                                                                                                                        | ✅ its 4 mentions disappear and come back                                                                                                                           |
| Grafo paused in Plugins; Grafeno stopped; Grafeno started again                                                                                                                                                                     | ✅ graph and Menciones hide; hide; come back by themselves                                                                                                          |
| A namespace dropped in Grafeno                                                                                                                                                                                                      | ✅ copied again at the next start (54 nodes, 64 edges, as before)                                                                                                   |
| Graph of 8,013 documents and 25,622 links, WebGL2                                                                                                                                                                                   | ✅ 61 fps once laid out (2 fps with the former 2D canvas)                                                                                                           |
| Without WebGL2                                                                                                                                                                                                                      | ✅ the 2D canvas draws the graph                                                                                                                                    |
| Communities and importance, 8,000 documents in 10 topics                                                                                                                                                                            | ✅ 10 groups, each coloured and pulled together; analysis about 5 s in the background                                                                               |
| Path from Nota 0 to Nota 4005                                                                                                                                                                                                       | ✅ 10 steps across topics, highlighted                                                                                                                              |
| Entorno at levels 1, 2 and 3                                                                                                                                                                                                        | ✅ 16, 40 and 140 documents                                                                                                                                         |
| Relacionadas of Nota 120                                                                                                                                                                                                            | ✅ 5 documents of its own topic, not linked to it yet                                                                                                               |
| Puentes; Huérfanas                                                                                                                                                                                                                  | ✅ 50 documents joining topics highlighted; the 7 documents without links highlighted                                                                               |
| Stored analyses after migration 0040                                                                                                                                                                                                | ✅ analysed again with bridges, colours kept meanwhile                                                                                                              |
| Assistant graph tools run directly on the test stack (no model): `graph_overview`, `graph_neighbors` (Nota 120, 2 levels), `graph_path` (Nota 0 → Nota 4005, and to a document without links), `graph_related`, an unknown document | ✅ 8,020 documents and their communities; 32 around Nota 120; 10 steps with each link's kind and direction, and "no path"; the panel's 5 suggestions; a clear error |
| 3D view, 8,013 documents and 23,392 links, Chrome on the GPU: turning it on, settling, settled, orbiting                                                                                                                            | ✅ 54, 58, 57 and 58 fps; settles in about 20 s; communities in separate regions                                                                                    |
| 3D: Camino Nota 0 → Nota 4005, Puentes, Entorno of Bienvenida at level 2, back to 2D                                                                                                                                                | ✅ path in the accent colour with the rest dimmed; bridges enlarged; 10 documents readable; the 3D canvas is removed                                                |
| 3D after a new version is deployed with the tab open                                                                                                                                                                                | ❌→✅ stayed blank; now says to reload the page                                                                                                                     |
| A file dropped straight onto an open Word document: normal window, large window, full screen                                                                                                                                        | ❌→✅ nothing was uploaded in any of the three; now uploaded to the document's portfolio                                                                            |
| Engine integration tests against Grafeno 0.2.1 (`GRAFENO_TEST_URL`), with communities, importance, bridges and related                                                                                                              | ✅ 2 tests                                                                                                                                                          |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`                                                                                                                                                                       | ✅ no errors; 229 tests                                                                                                                                             |

## Round 38: graph fixes

On the test stack (`grafito-e2e`), real Chrome on an RTX 4060 laptop, an
8,020-document workspace with 23,392 links.

| Check                                                                                 | Result                                                          |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 2D: opening the graph the first time                                                  | ✅ every link on the first opening; framed once, then one glide |
| 2D and 3D: Entorno, then Todo                                                         | ✅ no camera jumps                                              |
| 2D: dragging a document                                                               | ✅ it moves and stays where it is dropped                       |
| 3D: wheel zoom 2, 3, 5 and 8 s after opening                                          | ✅ no long tasks; frames of 17–18 ms                            |
| Administrator session pulse after 12 s                                                | ✅ no longer re-renders the whole vault                         |
| Grafo plugin turned off and on in Administración, back to the vault without reloading | ✅ the graph button hides and returns                           |
| Public link with the Grafo plugin off, and on again                                   | ✅ hidden; shown again; pages already open check again          |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`                         | ✅ 223 tests pass, no lint warnings                             |

## Round 39: PDF signature rectangles for every signed-in viewer

Reported: a shared PDF opened without its signature rectangles for some people.
Cause: `/compartidos/<shareId>` (the link in the share email and in «Compartidos
conmigo») showed the file without the share id, so the viewer mounted the PDF
without signatures. The vault sidebar and the pending-signatures list worked.

Dev server on the test stack's Postgres and MinIO (`grafito-e2e`), automated
browser engines through Playwright 1.60 (`tests/e2e/pdf-signatures.e2e.mjs`):
Chromium, Firefox, WebKit, and the installed Google Chrome, on Windows. No
other operating system or real device was used.

| Check                                                                                | Result                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Same person and PDF: vault sidebar vs `/compartidos/<shareId>`, before the fix       | ❌ 5 rectangles vs 0                                                      |
| Owner draws a rectangle and assigns it to the shared person                          | ✅ all four browsers                                                      |
| Shared person: pending list, sidebar, another document and back                      | ✅                                                                        |
| Direct link, reload, a second session at the same time, session only by bearer token | ✅                                                                        |
| Signature request failing on the network, then «Reintentar»                          | ✅ shows the error, then the rectangles                                   |
| Window at 1600, 820 and 390 px wide; pixel density 1.25 and 2                        | ✅ each rectangle within 0.4 % of its place on its page, on top           |
| Rectangles on pages 1, 2 and 3 (A4 and Letter), pending, signed and declined         | ✅ «Firmar» only on the viewer's own pending one; declined says Rechazada |
| Signing with an image, declining                                                     | ✅ state changes in place                                                 |
| Person without access: link, signatureState, sign and decline called directly        | ✅ nothing shown, every call refused                                      |
| Access withdrawn while the PDF is open                                               | ✅ rectangles removed, says there is no access                            |
| `/compartidos` link test with the fix reverted                                       | ❌ as expected (the test catches the bug)                                 |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, `npm run build`       | ✅ 237 tests pass                                                         |

## Round 40: no public sign-up

Found while testing round 39: `POST /api/auth/sign-up/email` created an account
and a session for anyone. Such an account had no role, but it could claim a
username (or `admin` before setup) so that the administrator, the initial setup
or the directory could no longer create it. Accounts are now created only by
Grafito on the server; the HTTP endpoint is refused.

| Check                                                                                         | Result                                  |
| --------------------------------------------------------------------------------------------- | --------------------------------------- |
| Sign-up over HTTP: plain, trailing `/`, `//`, upper case, `%2F`                               | ✅ 403 every time, no account created   |
| Administrator creates a user (`createVaultUser`)                                              | ✅ account with its role and a password |
| Sign-in with a password, round 39 browser test with accounts written by its seed (4 browsers) | ✅ 32 of 32                             |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, `npm run build`                | ✅ 240 tests pass                       |

## Round 41: user modal, log filters, blocked extensions

Requested: clicking a user in Administración → Usuarios showed its form under
the whole list, out of sight; LDAP accounts could have their name changed;
the system logs had no filters; there was no way to block extensions.

Test stack (`grafito-e2e`, image built from this tree, gateway on port 8080),
browser engines through Playwright 1.60 (`tests/e2e/admin-tools.e2e.mjs`):
Chromium, Firefox, WebKit, and the installed Google Chrome, on Windows.

| Check                                                                                       | Result                                           |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 32 users, click the last one: the form opens as a modal inside the window (1280 and 390 px) | ✅ all four browsers                             |
| LDAP user: origin LDAP, name and email read only; the server keeps the directory name       | ✅                                               |
| Local user: rename from the modal, the list shows the new name                              | ✅                                               |
| Logs: filter by user, by description or area, from/to date and time, nothing matching       | ✅ exactly the seeded lines each time            |
| Seguridad: tick `.rar`, `.iso`, type `.TORRENT`, mark `.mp4` as not indexed, save           | ✅ «Guardado.», one log line                     |
| `POST /api/files/uploads` with `copia.RAR`, `lista.torrent`, `video.mp4`                    | ✅ 415, 415, 200                                 |
| Upload `.rar` and `.txt` together from the browser                                          | ✅ `.txt` uploaded, the summary names the `.rar` |
| Stored `.mp4` file and a note after the index rule changes                                  | ✅ the `.mp4` leaves the index, the note stays   |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, image build                  | ✅ 247 tests pass                                |

WebDAV uploads go through the same rule (415); that path was not run in a
browser.

## Round 42: background uploads, empty folders, antivirus summary, counts

Requested: a bulk upload selected and opened every folder as it went; it
could not be paused or cancelled; empty folders were lost; an antivirus hit
reported only the last error (the person saw a 503); there was no way to
check that a large upload arrived complete.

Not reproduced: a detection answering 503. EICAR through the API gives 422
with the signature, alone, twelve at a time and inside 30–99 MB files. 503
comes only from a scanner that is unreachable, times out, or closes before
answering. The client socket now keeps a reply that arrives before a reset,
and the messages say which case it was (413 for clamd's size limit).

Test stack (`grafito-e2e`, image built from this tree, gateway on port 8080),
Playwright 1.60 (`tests/e2e/uploads.e2e.mjs`, `tests/e2e/admin-tools.e2e.mjs`),
each file and each browser run on its own: Chromium, Firefox, WebKit, and the
installed Google Chrome, on Windows. Drops are made with filesystem entries,
as a browser hands a dropped folder over.

| Check                                                                                            | Result                                                             |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Drop a folder (30 files of 1.5 MB, two empty folders, EICAR) on a portfolio while a note is open | ✅ the note stays open, no folder opens or gets selected           |
| Pause after a few files                                                                          | ✅ the counts stop for 2.5 s                                       |
| Go to Cuenta and resume there                                                                    | ✅ the job goes on and finishes                                    |
| Summary: 30 files, 5 folders, 1 rejected by the antivirus with its signature                     | ✅                                                                 |
| Server: every clean file and every folder, empty ones included                                   | ✅                                                                 |
| Portfolio page: «3 carpetas · 0 archivos · en total: 4 carpetas · 30 archivos»                   | ✅                                                                 |
| Cancel after two files                                                                           | ✅ uploaded + «Sin subir» = 20; the server holds the uploaded ones |
| Same drop on a portfolio shared with edit access                                                 | ✅ same queue, summary and folders in the owner's vault            |
| Round 41 browser test again (blocked `.rar` now listed in the summary)                           | ✅ 12 of 12                                                        |
| `POST /api/files/uploads/complete` with EICAR                                                    | ✅ 422 «El antivirus detectó una amenaza (Eicar-Test-Signature)…»  |
| Fake clamd: reply then close, size-limit reply, reset without reply                              | ✅ infected, error with its text, failure                          |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, image build                       | ✅ 260 tests pass                                                  |

Not covered: the folder picker (`Subir carpeta`) cannot see empty folders in
any browser; only a drop can. A reload loses a paused job (the tab asks
first). WebDAV uploads were not run in a browser.

## Round 43: fold portfolios on the central page, sample documentation stays deleted

Requested: portfolios could only be folded in the sidebar; the sample
documentation kept showing in the graph after being deleted and often came
back.

Cause: a saved vault with no documents was read as "nothing saved", so the
next load seeded the sample again and the next sync pushed it, undeleting it
on the server (reproduced: delete «Documentación», reload, the 13 notes are
live again). The graph draws the vault's documents, so they showed there too.
Now an empty vault is a vault; a browser holding only the seeded sample adopts
the server vault; the server refuses to bring back sample notes or portfolios
it holds as deleted and tells the browser to drop them. «Restaurar notas de
ejemplo» still brings them back.

Test stack (`grafito-e2e`, image built from this tree, gateway on port 8080),
Playwright 1.60 (`tests/e2e/vault-pages.e2e.mjs`), each browser on its own:
Chromium, Firefox, WebKit, and the installed Google Chrome, on Windows.

| Check                                                                               | Result                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Carpeta Personal page: unfold Documentación, then Inicio; open a note from the tree | ✅ all four browsers                        |
| Back on the page the tree is as it was; fold hides the contents                     | ✅                                          |
| Portfolio page: unfold and fold Atlas                                               | ✅                                          |
| New member: the sample reaches the server once (13 notes)                           | ✅                                          |
| Delete «Documentación», reload                                                      | ✅ 0 live, sidebar without it (was 13 back) |
| A new browser for the same person                                                   | ✅ 0 live                                   |
| A browser offline during the delete edits «Bienvenida», then comes back             | ✅ the note disappears there, 0 live        |
| «Restaurar notas de ejemplo»                                                        | ✅ 13 live again                            |
| Rounds 41 and 42 browser tests again                                                | ✅ 24 of 24                                 |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, image build          | ✅ 262 tests pass                           |

Found while testing: in WebKit, navigating away from a page that is still
hydrating left the next page without `$_TSR` and broken. The new test goes
straight to the vault once it has a token; the app itself was not changed for
it.

## Round 44: antivirus timeout for long PDFs

Found in the studies: the 503 seen in bulk uploads was ClamAV running out of
time on long, clean PDFs (60 s by default; 3000 pages took 52 s, 6000 pages
went over). The default is now 300 s and the screen accepts up to 900 s.

Test stack (`grafito-e2e`, image built from this tree), PDFs made with pdf-lib
and sent through `/api/files/uploads`, no saved antivirus settings:

| Check                                                         | Result            |
| ------------------------------------------------------------- | ----------------- |
| 6000-page PDF (6 MB), before the change                       | ❌ 503 after 60 s |
| 6000-page PDF, after                                          | ✅ 200 in 15 s    |
| 12 000-page PDF (12 MB), after                                | ✅ 200 in 70 s    |
| Seguridad accepts 900 s and refuses 901 s                     | ✅ (unit test)    |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check` | ✅ 262 tests pass |

Scan times vary between runs on the same file (6000 pages: over 60 s once,
15 s the next time). Settings saved before keep their own timeout.

## Round 45: security review fixes

A source review of the code (23 findings, not versioned) was checked against
the test stack. The flaws that could be reproduced were reproduced first; then
`tests/e2e/security.e2e.mjs` was run against the fixed build and against a
build of `main` without the fixes, where each test fails.

| Finding                                              | Before (build without the fixes)                            | After                                         |
| ---------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------- |
| GRAF-01 first administrator                          | Created without anything; two forms at once made two admins | ✅ needs the code; one admin                  |
| GRAF-02 anonymous page load                          | ❌ deleted an unchosen administrator                        | ✅ kept                                       |
| GRAF-03 search with a folder share                   | ❌ returned a private note's text                           | ✅ nothing of the owner                       |
| GRAF-10 file link after withdrawing                  | ❌ 200                                                      | ✅ 403                                        |
| GRAF-23 file an owner's key into a share             | ❌ the private file was filed and readable                  | ✅ «Esa subida no es tuya»                    |
| GRAF-13 sign-in with an outside callback             | ❌ 200, stored in the state                                 | ✅ 400                                        |
| GRAF-14 change password from «Cuenta»                | ❌ client asked to keep the other sessions                  | ✅ other session gone, this one kept          |
| GRAF-12 WebDAV lockout, rotating XFF                 | (through the gateway) no lockout                            | ✅ 429                                        |
| GRAF-08 unsigned webhook                             | read the body first                                         | ✅ 401 before reading; 2 MB signed body → 413 |
| GRAF-05, 15, 17, 19, 20, 22                          | by reading the code                                         | ✅ unit tests where they apply                |
| GRAF-09, 11 (antivirus on other writers, WOPI reads) | by reading the code                                         | changed; not run in a browser                 |

Dependencies (`npm audit`): better-auth 1.6.34 → 1.7.26, pdfjs-dist 5.7 → 6.5,
nodemailer 6.10 → 10.6, unpdf 0.12 → 2.2, plus node-forge, zod, seroval and tar
within their ranges. The lockfile is written by the image's npm (Node 22).

| Check after the upgrade                                                                     | Result                         |
| ------------------------------------------------------------------------------------------- | ------------------------------ |
| Round 39 PDF signature test on the dev server (`grafito-e2e-dev`), Chromium                 | ✅ 8 of 8                      |
| `tests/e2e/auth-providers.e2e.mjs`: LDAP `carla`, SSO `sofia` in Keycloak, old SSO callback | ✅ 3 of 3, three runs in a row |
| Rounds 41–43 browser tests, Chromium                                                        | ✅ 8 of 8                      |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`, image build                  | ✅ 270 tests pass              |

The first SSO sign-in after creating the provider failed once with «id_token
failed verification»; the next six passed. Not reproduced since.

Open: Postgres, MinIO, Elasticsearch, Redis and Collabora's console keep their
loopback ports and example credentials (GRAF-04, 06, 07, 16); see
docs/SECURITY.md. Advisories left in Excalidraw's bundled Mermaid/lodash and in
build tools.

## Round 46: Node 26 LTS

The image, CI and `.nvmrc` move from Node 22 to Node 26.13.1 (npm 11.20);
`@types/node` 26. Node 26's socket types allow string chunks, so the clamd
client and its test convert them.

| Check                                                                      | Result            |
| -------------------------------------------------------------------------- | ----------------- |
| Image builds from `node:26.13.1-bookworm-slim`; the app reports `v26.13.1` | ✅                |
| `npm ci` with the regenerated lockfile, in that image                      | ✅                |
| Rounds 41–43 browser tests, Chromium                                       | ✅ 8 of 8         |
| Security tests GRAF-02, 03, 08, 10, 13, 23                                 | ✅ 6 of 6         |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`              | ✅ 270 tests pass |

## Round 47: large folder uploads, LaTeX documents, OCR, upgrades

Reported: a folder of more than 1000 files in subfolders got stuck: nothing
was indexed and the files could not be reached. LaTeX documents and OCR did
not exist. Upgrades (`git pull`, `docker compose up -d --build`) had to keep
working with and without `.env`.

Cause of the stall: the indexer took one document every 800 ms and parsed
each PDF whole even though only the first 24,000 characters are kept. A big
upload took the better part of an hour to index, and large PDFs held up the
server. It now works through batches with a time budget, reads PDFs page by
page up to what it keeps, and yields between documents.

Test stack (`grafito-e2e`, images built from this tree), Chrome through
Playwright 1.60. Folders dropped as a browser hands them over (filesystem
entries), with notes, text files and PDFs of 20, 200 and 800 pages.

| Check                                                                                     | Result                                                                |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1000 files in 111 folders, before the fix                                                 | ❌ uploaded in 130 s; none of its files indexed after                 |
| Same, after                                                                               | ✅ all 1013 documents indexed when the upload ends (131 s)            |
| 2500 files in 111 folders                                                                 | ✅ all 2513 indexed when the upload ends (337 s)                      |
| The app answers during the upload (an API call every 5 s)                                 | ✅ 8–58 ms                                                            |
| Another browser: the 2513 documents, a note, a short and an 800-page PDF open from search | ✅                                                                    |
| New LaTeX document from the button: template compiles, preview shown                      | ✅                                                                    |
| An error names its line; a fix saves a new version and compiles again                     | ✅ «Línea N: Undefined control sequence»                              |
| `.tex` text searchable                                                                    | ✅                                                                    |
| `\write18` and `\input{/etc/passwd}` in a source                                          | ✅ refused                                                            |
| A scanned PDF (image only) and a PNG photo uploaded                                       | ✅ read by OCR in seconds, found from search                          |
| Upgrade without `.env` from `073bdd7` with an admin, a note, a PDF and a docx             | ✅ same password, everything there, opens, searchable; LaTeX compiles |
| Same with custom secrets in the environment file                                          | ✅                                                                    |
| New install without `.env`                                                                | ✅ asks for the installation code from the log, refuses a wrong one   |
| Rounds 41–45 and LDAP/SSO browser tests again                                             | ✅                                                                    |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`                             | ✅ 273 tests pass                                                     |

The upgrade checks ran the versioned `docker-compose.yml` under other project
names (`grafito-compat`, `grafito-fresh`), with their own volumes, removed
afterwards.

## Round 48: more LaTeX packages, bibliographies, XeLaTeX

The `grafito-latex:2` image (about 4 GB), straight against the compiler and from
the browser (`tests/e2e/latex-ocr.e2e.mjs`).

| Check                                                                  | Result                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| biblatex with biber, `.bib` in a `filecontents*` block                 | ✅ compiles, cites and prints the bibliography             |
| natbib with BibTeX                                                     | ✅                                                         |
| `% !TEX program = xelatex` with fontspec (Libertinus Serif, Fira Sans) | ✅ fonts found by name                                     |
| pgfplots, libertine, fontawesome5, chemfig, mhchem, siunitx            | ✅                                                         |
| A citation with no bibliography                                        | ✅ compiles                                                |
| A `.bib` with a syntax error                                           | ✅ refused, «Bibliografía (biber): ERROR …»                |
| `% !TEX program = lualatex`                                            | ✅ compiled with pdflatex                                  |
| `\write18`, `\input{\|…}` and `\input{/etc/passwd}` with both engines  | ✅ refused; nothing written outside the compilation folder |
| From the browser: bibliography and XeLaTeX documents compile           | ✅                                                         |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`          | ✅ 272 tests pass                                          |

## Round 49: extensions

Playwright 1.60, `tests/e2e/extensions.e2e.mjs`, stopping and starting the test
stack's `grafeno`, `latex` and `ocr` containers.

| Check                                                                  | Result                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Administración → Extensiones: Grafo, LaTeX and OCR connected           | ✅ «Conectada»; Mermaid, Vínculos and Git show no status         |
| `latex` stopped: LaTeX shows «En pausa: sin conexión»                  | ✅ «Nuevo documento LaTeX» disappears from the vault             |
| LaTeX turned off while `latex` is down                                 | ✅ «Sin conexión»; its switch cannot turn it on again            |
| `latex` back, **Comprobar conexión**                                   | ✅ «Conectada», turns on, the button is back                     |
| `grafeno` stopped: Grafo paused, a note written                        | ✅ the graph leaves the palette; the copy waits behind the vault |
| `grafeno` back                                                         | ✅ the copy catches up on its own and the graph shows again      |
| `ocr` stopped, a photo uploaded                                        | ✅ «En pausa: sin conexión»; the photo stays queued, not failed  |
| `ocr` back                                                             | ✅ read and found from search                                    |
| Rounds 47 (LaTeX/OCR), admin tools and vault pages browser tests again | ✅                                                               |
| `npm run typecheck`, `eslint`, `npm test`, `prettier --check`          | ✅ 277 tests pass                                                |

## Round 50: folder imports, the trash, OCR removed

Reported: in large folder uploads some PDFs stayed «Cargando…» and some Office
files showed errors, sometimes after the queue ended; whole folders failed
where their subfolders worked; deleted items reached the trash late, only after
restarting the containers, or not at all. OCR is removed by decision.

Causes found and reproduced on the test stack before changing anything:

- An uploaded file was only an object in MinIO until the next sync pushed its
  document (every 25 files). A viewer asked for its link five times in 7.5 s,
  then showed «Cargando…» for good; Office said the document could not be
  opened. With a 0.5 s scan per file, a PDF opened during the queue never
  showed; it reached the server after 17 s.
- When the vault outgrew `localStorage` (large notes), saving the browser copy
  failed silently while the sync state was saved. After a reload, sync took
  what the stale copy lacked as deleted: 95 documents became 25 on the server
  and 70 went to the trash.
- Restoring a portfolio also restored what had been deleted on its own before.
- A browser copy saved before a deletion and read after a reload (Firefox may
  not have written the newer one yet) was pushed again, and the server brought
  the deleted items back from the trash.

Test stack (`grafito-e2e`, images built from this tree), Playwright 1.60,
Chromium and Firefox. New browser tests: `tests/e2e/bulk-import.e2e.mjs`,
`trash.e2e.mjs`, `no-ocr.e2e.mjs` (order of arrival controlled by holding
responses, no sleeps).

| Check                                                                                     | Before                             | After                                  |
| ----------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------- |
| PDF opened while the queue runs, 0.5 s scan per file                                      | ❌ «Cargando…» after 60 s          | ✅ shown in 0.9 s                      |
| Same queue (53 files, 13 folders)                                                         | 62 s                               | 13 s                                   |
| 1055 PDFs in 151 folders, 6 levels                                                        | 200 s, 51 pushes (790 KB)          | ✅ 80 s, no push; PDF opened in 0.5 s  |
| 60 notes of 300 KB and 35 PDFs, then a reload                                             | ❌ 70 documents sent to the trash  | ✅ 95 kept, nothing in the trash       |
| T01 one file; T02/T04 a deep folder (12 levels), no document without its folder           |                                    | ✅ Chromium, Firefox                   |
| T03/T12 three subfolders at once and the same in pieces give the same tree                |                                    | ✅ Chromium, Firefox                   |
| T05–T07 a PDF, a Word file (Collabora session) and another PDF open during the queue      |                                    | ✅ Chromium, Firefox                   |
| T08 400 files in 41 folders, each registered once                                         |                                    | ✅ 26–31 s                             |
| T09/T10 cancel, then drop again: what arrived is «Ya estaban», no duplicates              |                                    | ✅ Chromium, Firefox                   |
| T11 reload in the middle, drop again: complete, no duplicates                             |                                    | ✅ Chromium, Firefox                   |
| Deletion reaching the server (`deleteAgeMs` in the log)                                   | about 1.5 s, more during an upload | ✅ 72 ms median, 95 ms max             |
| T13/T14/T16 delete one and several: in the open trash at once, still there after reload   |                                    | ✅ Chromium, Firefox                   |
| T16b a copy of the vault saved before a deletion, read after the reload (seen in Firefox) | ❌ the deleted items came back     | ✅ stay in the trash                   |
| T15/T18 nested portfolio: one entry; restored whole; an earlier deletion keeps its entry  |                                    | ✅ Chromium, Firefox                   |
| T17 restore a document: folder, title and file back                                       |                                    | ✅ Chromium, Firefox                   |
| T19 delete while the sync is held: «Eliminando…», then confirmed                          |                                    | ✅ Chromium, Firefox                   |
| T20 two sessions of one person converge; neither brings the item back                     |                                    | ✅ Chromium, Firefox                   |
| T21 restart the app container: same trash                                                 |                                    | ✅ Chromium, Firefox                   |
| T22 no `ocr` service, container, table or extension; migration 0045 applied               |                                    | ✅ Chromium, Firefox                   |
| T23/T27 digital PDF indexed and found by a word inside it                                 |                                    | ✅ Chromium, Firefox                   |
| T24 scanned PDF stored, shown, downloaded; found by name, no recognized text              |                                    | ✅ Chromium, Firefox                   |
| T25 photo shown and downloaded; found by name                                             |                                    | ✅ Chromium, Firefox                   |
| T26 indexing finishes with no OCR call in the log                                         |                                    | ✅ Chromium, Firefox                   |
| Earlier browser tests: uploads (pause, cancel, share), vault pages, extensions, LaTeX     |                                    | ✅ (one cancel run open; see round 51) |
| `npm run typecheck`, `lint`, `npm test`, `format:check`, `npm run build`                  |                                    | ✅ 283 + 5 tests pass                  |

## Round 51: what round 50 left open

| Check                                                                                      | Before                                       | After                             |
| ------------------------------------------------------------------------------------------ | -------------------------------------------- | --------------------------------- |
| A cancel that lands while an answer is being read (round 50, once in 10 runs)              | ❌ read as an empty success; the file failed | ✅ the cancellation is kept       |
| The uploads browser test (pause, cancel, share) run 10 times in a row                      |                                              | ✅ 10 of 10                       |
| T03b two tabs import the same folders at the same moment                                   | ❌ every folder twice                        | ✅ each folder once               |
| T09b the same document completed twice at the same moment                                  | ❌ two different stored files named          | ✅ one document, one file         |
| T17b links from a document and a portfolio to a deleted folder and its documents, restored | ❌ links gone for good                       | ✅ back on both sources           |
| T08b the antivirus answers 503 on one file                                                 | ❌ the file failed                           | ✅ one at a time, sent again      |
| Round 50 import, trash, uploads and no-OCR browser tests again                             |                                              | ✅ 23 tests, Chromium and Firefox |
| `npm run typecheck`, `lint`, `npm test`, `format:check`, `npm run build`                   |                                              | ✅ 292 tests pass                 |

The cancel failure: `response.json()` was read with a catch that returned
`{}`. A part whose answer was being read when the upload was cancelled came
back with no ETag, and finishing the upload was refused (400). Answers are
now read by `lib/http-answer.ts`, which keeps the cancellation. Starting an
upload and sending a part now log their failures with the import id.

## Round 52: the AI assistant removed, the MCP server

Test stack rebuilt from scratch (its Elasticsearch could not start: another
project holds port 9200; search runs on Postgres). Playwright 1.60,
`tests/e2e/mcp.e2e.mjs`, and the official MCP SDK client (1.20) over
Streamable HTTP.

| Check                                                                                        | Result                                                         |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Migration 0047 on a fresh database                                                           | ✅ no `ai_*` tables, no `ai.use`/`ai.manage`; «API y MCP»      |
| No token, an unknown token, a browser session token, `GET`                                   | ✅ 401 with `WWW-Authenticate: Bearer`, 401, 401, 405          |
| A role without `api.use`                                                                     | ✅ 403                                                         |
| `initialize` (2025-06-18), `notifications/initialized`, `tools/list`                         | ✅ version kept, 202, the 30 tools with annotations            |
| Create a portfolio and a note, read, rename, move, rename/move a portfolio (not into itself) | ✅                                                             |
| Comment, list comments, versions, read an old version, link two documents                    | ✅                                                             |
| `delete_note` with `confirm: "sí"`, then with the exact title; trash; restore                | ✅ refused, then trashed, listed, back                         |
| Table: create, add a row, query, delete the row without and with `confirm`                   | ✅ refused, then deleted                                       |
| A read-only role                                                                             | ✅ no write tools listed; calling one is a JSON-RPC error      |
| Another member's private note: read, delete                                                  | ✅ not found, nothing leaked                                   |
| A read-only share: read, comment, edit, move                                                 | ✅ read and comment; edit and move refused                     |
| Vault: no chat button, Ctrl+B opens nothing; Account → API shows the MCP address             | ✅                                                             |
| Official SDK client: connect, list, `whoami`, `list_notes`                                   | ✅                                                             |
| Security browser tests                                                                       | ✅ 8 of 9; GRAF-14 passes alone (sign-in limit after the rest) |
| `npm run typecheck`, `lint`, `npm test`, `format:check`, `npm run build`                     | ✅ 257 tests pass (the AI's own tests went with it)            |

## Round 53: email module

Test stack with `mail-sync` and a Dovecot IMAP server (`imap-test`, TLS with
a test CA), synthetic mailboxes only (`tests/e2e/mail-seed.mjs`). Playwright
1.60 (`tests/e2e/mail.e2e.mjs`, 14 tests covering T01–T41) and the MCP suite.
Elasticsearch was down the whole round: mail search runs on Postgres.

| Check                                                                                     | Result                                                                   |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Connect an IMAP account (wrong password refused, right one saved, secret never returned)  | ✅                                                                       |
| First sync: folders with roles, 30-day window, newest first, flags                        | ✅ the 90-day-old message is not fetched                                 |
| New message, deletion, flag change and a recreated folder (new UIDVALIDITY) on the server | ✅ all reflected; the recreated folder is fetched again                  |
| Dangerous HTML: scripts, events, forms, `javascript:`, iframes, remote images             | ✅ none runs or loads; the CID image shows                               |
| Attachments: PDF preview, text, EICAR                                                     | ✅ previewed, previewed, blocked by ClamAV                               |
| Archive as Markdown, as text, as EML, attachments alone, into a new portfolio             | ✅ provenance kept, attachments linked                                   |
| Search, filters (unread, flagged, attachments), next page                                 | ✅                                                                       |
| SSRF: loopback, metadata, private address without a profile, port 22                      | ✅ all refused                                                           |
| Isolation: another member's account, message, attachment link                             | ✅ not found                                                             |
| Admin: policy, profiles, pause, retry, monitoring; audit entries                          | ✅                                                                       |
| MCP: list, search, read, mark, archive, save an attachment; the prompt-injection mail     | ✅ text wrapped as untrusted content; accounts without MCP access hidden |
| Mobile width (375 px): list, message, back                                                | ✅                                                                       |
| T49: MinIO stopped while fetching an attachment                                           | ✅ retried with backoff, failed cleanly, fetched after MinIO came back   |
| T50: Postgres, app and `mail-sync` restarted                                              | ✅ state kept, a new message synced                                      |
| Regression: uploads, vault pages (Chromium and Firefox), trash                            | ✅ 3 + 3, 2 + 2, 8 of 8 (the earlier failures were the sign-in limit)    |
| `npm run typecheck`, `lint`, `npm test`, `format:check`, `npm run build`                  | ✅ 264 tests pass                                                        |

Not covered: Gmail and Microsoft 365 (T07–T09, and T16 for them) need OAuth
credentials this stack does not have; their connectors are written and
type-checked only. Office attachments show no preview (T22): they open once
saved to Grafito. Archiving into a workspace (T32) and Grafeno relations
beyond the manual link (T33) were not tested end to end.

## Round 54: email accounts in the Account

Same stack; `imap-test` trusted through `MAIL_TRUSTED_HOSTS` instead of a
profile. `tests/e2e/mail.e2e.mjs` (15 tests) and `tests/e2e/mcp.e2e.mjs`.

| Check                                                                                  | Result                                                                      |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Migration 0049: `mailbox.manage` gone, no «Cuentas de correo» in Administración        | ✅                                                                          |
| Sidebar: «Correo electrónico» between «Compartidos conmigo» and «Papelera», no account | ✅ opens an empty screen, no form, no list                                  |
| The extension turned off                                                               | ✅ the entry goes                                                           |
| Cuenta → Cuentas de correo: connect with address, server and password                  | ✅ wrong password, private and internal hosts refused; `imap-test` connects |
| Sync, reading, attachments, archiving, isolation, MCP, disconnect and new credentials  | ✅ the rest of the suite (T01–T41) unchanged                                |
| MCP suite                                                                              | ✅ 9 of 9                                                                   |
| `npm run typecheck`, `lint`, `npm test`, `format:check`                                | ✅ 264 tests pass                                                           |

## Round 55: writing mail with documents from the vault

Same stack plus `smtp-test` (Mailpit on 587 with STARTTLS from the test CA and
passwords), trusted through `MAIL_TRUSTED_HOSTS`. `tests/e2e/mail.e2e.mjs`
(19 tests) and `tests/e2e/mcp.e2e.mjs`.

| Check                                                                                | Result                                                                   |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Account card: SMTP server and port saved                                             | ✅                                                                       |
| Redactar with a note from the Carpeta Personal, a PDF found by search, a shared note | ✅ three attachments received, the PDF intact, «Name <address>» accepted |
| The copy in the server's Sent folder                                                 | ✅ synced back into Enviados                                             |
| Audit                                                                                | ✅ `mail.send` with recipients count and document ids, no text           |
| Responder: To, «Re:», quoted text, In-Reply-To; CCO                                  | ✅ delivered to Bcc, not named in the message or the Sent copy           |
| SMTP host on metadata, an internal service, a port with nothing listening            | ✅ refused with the reason; nothing sent                                 |
| Another member's private note in the picker                                          | ✅ not listed                                                            |
| Unit: SMTP ports 465/587 only, the same address rules                                | ✅                                                                       |
| MCP suite; `typecheck`, `lint`, `npm test`, `format:check`                           | ✅ 9 of 9; 264 tests pass                                                |

Not covered: sending through Gmail and Microsoft (no OAuth credentials here);
the role check on attachments (`files.download`, `notes.export`) is in code
only.

## Round 56: signature, recipients by name, files from the computer, Agenda

Test stack on its own ports (18080, 15432), with `caldav-test` (Radicale
3.8.3.0, HTTPS from the test CA) and `zimbra-test` (a stand-in for Zimbra's
SOAP directory: `AuthRequest`, `AutoCompleteGalRequest`). `tests/e2e/mail.e2e.mjs`
(24 tests) and `tests/e2e/mcp.e2e.mjs`.

| Check                                                                                | Result                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Signature saved in the Account; new message, received text, reply                    | ✅ below the text after `-- `; above the quoted text in a reply                                                                                 |
| «rodd» in Para                                                                       | ✅ «Roddy Andrade» from the directory; Enter writes «Name <address>»                                                                            |
| «ana.r» in Para                                                                      | ✅ found among contacts seen in mail                                                                                                            |
| The account marked as Zimbra after the first search; an unknown name                 | ✅; nothing suggested                                                                                                                           |
| «Desde el equipo»; files dragged over the message → «Guardar en Grafito y adjuntar»  | ✅ the first only attached, no dialog; two drop zones as in Outlook; the second kept in the portfolio set in «Guardar en»; both received intact |
| Agenda: calendar found through `/.well-known/caldav`; a daily event repeated 3 times | ✅ three occurrences                                                                                                                            |
| New event with place and a guest; edit; delete                                       | ✅ on the server: LOCATION, ATTENDEE, ORGANIZER, SEQUENCE 1; then gone                                                                          |
| A repeating event                                                                    | ✅ shown, not editable here                                                                                                                     |
| Unit: signature placement and swap                                                   | ✅                                                                                                                                              |
| MCP suite; `typecheck`, `lint`, `npm test`, `format:check`                           | ✅ 9 of 9; 265 tests pass                                                                                                                       |

Not covered: a real Zimbra (the directory stand-in follows Zimbra's JSON SOAP
format; the MSP server is to be tried with the person's own account); calendars
and directories of Gmail and Microsoft 365.

## Round 57: tabs and drafts, meetings and invitations, flags, the whole history

Test stack on its own ports. `tests/e2e/mail.e2e.mjs` (31 tests; `mail-seed.mjs`
has an `invite` mode that delivers an iCalendar REQUEST) and `tests/e2e/mcp.e2e.mjs`.

| Check                                                                                                                                              | Result                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Whole history by default: the 90-day-old message is copied; custom folders, Drafts and Sent too                                                    | ✅                                                                                |
| Flag on a row (no menu), «Fichados»                                                                                                                | ✅                                                                                |
| Right click: Abrir en una nueva pestaña, Abrir, Marcar como no leído, Responder                                                                    | ✅ tabs in the reading pane; the reply opens in a tab, no window                  |
| Closing an untouched message: no question                                                                                                          | ✅                                                                                |
| Closing one with changes → «Sí»: in the IMAP server's Drafts with `\Draft`, To, Cc, text, attachment                                               | ✅ and synced back into Borradores                                                |
| → «No»: nothing in Drafts; the uploaded file deleted from storage (S3 HEAD 404)                                                                    | ✅                                                                                |
| Programar reunión from a message: subject and people filled; invitation mail with METHOD:REQUEST                                                   | ✅ the event on the CalDAV server                                                 |
| An invitation received by mail: card with place and answers; Aceptar                                                                               | ✅ REPLY to the organizer with PARTSTAT=ACCEPTED; event in the calendar, accepted |
| The same event in the Agenda: accepted color; a guest cannot edit; Rechazar                                                                        | ✅ declined look and REPLY with PARTSTAT=DECLINED                                 |
| The gear: menu with Preferencias and Cuentas de correo; signature saved from Preferencias                                                          | ✅                                                                                |
| MCP `wait_for_mail` (cursor, waiting), `save_mail_draft` (in Drafts, not sent), `find_recipients`, `list_calendar_events`, `create_calendar_event` | ✅                                                                                |
| Carpeta Personal folds and unfolds, remembered after a reload                                                                                      | ✅                                                                                |
| MCP suite; `typecheck`, `lint`, `npm test`, `format:check`                                                                                         | ✅ 9 of 9; 265 tests pass                                                         |

Not covered: invitations and drafts through Gmail and Microsoft 365 (no OAuth
credentials here; Graph shows invitations as event messages, not text/calendar
parts); a real Zimbra's scheduling (the CalDAV test server has none, so the
invitations went by mail).

## Round 58: Grafito opened over plain http by IP or name

Writing, replies, forwards, «Abrir en una nueva pestaña» and the right-click
actions did nothing when Grafito was opened over http by an address other than
localhost: they called `crypto.randomUUID`, which browsers only offer in secure
contexts. They now use `@/lib/uuid`, and a lint rule forbids `crypto.randomUUID`
in browser code. The test stack trusts `http://grafito.test:18080` (mapped to
127.0.0.1 in the browser), an insecure origin.

| Check                                                                                                                                                                             | Result                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| The new test against the old image                                                                                                                                                | ❌ Redactar opens nothing (the reported failure) |
| The same test after the fix: `isSecureContext` false; Redactar, a file, Responder, Reenviar, Abrir en una nueva pestaña, Responder a todos from the right click; no script errors | ✅                                               |
| Email suite                                                                                                                                                                       | ✅ 32 of 32                                      |
| `typecheck`, `lint` (with the new rule), `npm test`, `format:check`                                                                                                               | ✅ 265 tests pass                                |

## Round 59: English routes, recipients by name, notices, steady Agenda

Routes are in English: `/mail` (the mailbox in `?box=`, `?folder=`,
`?account=`), `/mail/calendar` (`?view=`, `?date=`), `/account?section=…`,
`/access`, `/shared`, `/forms`; the old Spanish paths redirect, so links already
sent keep working. Where the person is lives in the address instead of the
browser's storage.

| Check                                                                                                      | Result                                                 |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `/correo` → `/mail`; `/cuenta?seccion=buzones` → `/account?section=mailboxes`                              | ✅                                                     |
| Enviados, then reload                                                                                      | ✅ still Enviados (`?box=sent`)                        |
| Agenda in week view, then reload                                                                           | ✅ still the Agenda, week (`/mail/calendar?view=week`) |
| A chosen recipient shows its full name; the address only after a double click; De shows the account's name | ✅                                                     |
| CC y CCO opens and folds again                                                                             | ✅                                                     |
| The options menu stays 8 px or more inside the window                                                      | ✅                                                     |
| Flag, clip and date end at the same place on every row                                                     | ✅                                                     |
| «Mensaje enviado.», «Guardado en Grafito…»: floating notices that fade                                     | ✅ gone within 8 s                                     |
| Email suite; MCP; uploads (Chromium)                                                                       | ✅ 34 of 34; 9 of 9; 3 of 3                            |
| `typecheck`, `lint`, `npm test`, `format:check`                                                            | ✅ 265 tests pass                                      |

The Agenda keeps only the latest answer (an older one arriving late no longer
replaces it), keeps a calendar's events when it fails to answer once, and no
longer reloads its calendars on every refresh of the accounts: the meetings that
seemed to vanish until a reload. That timing is not reproduced by a test.

## Round 60: reading and writing like Outlook

| Check                                                                                          | Result                        |
| ---------------------------------------------------------------------------------------------- | ----------------------------- |
| A message scrolls as one: the body frame takes its content's height (no inner scroll)          | ✅                            |
| Past the header, a compact bar (subject and icon actions) stays on top; its Responder works    | ✅                            |
| A tab not shown never counts as scrolled                                                       | ✅                            |
| Writing: Enviar and Descartar stay at the top edge while the message scrolls (560 px tall)     | ✅                            |
| A reply shows the original below the text: De, Enviado, Para, CC, Asunto and its formatting    | ✅ no «>» quoting in the text |
| Sent: the original after the text in the text part (Outlook rule and header) and the HTML part | ✅                            |
| The tab's close button has no hover                                                            | ✅                            |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                   | ✅ 35 of 35; 265 tests pass   |

The body frame is sandboxed with `allow-same-origin` so the page can measure it,
never with `allow-scripts`: nothing in it runs, and its CSP forbids scripts too.

A concurrency test with hundreds of members using mail at once (sync storm and the
mail screen's requests replayed with each member's session) was run on the test
stack; its figures are kept out of the repository. Two settings read on every
request (the session lifetime, whether the email extension is on) are now kept in
memory for a few seconds.

## Round 61: mail accounts, spam and trash, read both ways

| Check                                                                                        | Result                      |
| -------------------------------------------------------------------------------------------- | --------------------------- |
| Cuentas de correo scrolls (its content area, the window 420 px tall)                         | ✅                          |
| Account cards fold and unfold; no signature there (Preferencias keeps it)                    | ✅                          |
| **Proveedor** Gmail fills `imap.gmail.com` and `smtp.gmail.com`                              | ✅                          |
| «De» shows the person's name; a double click shows the address                               | ✅                          |
| Messages in Junk and Trash on the server show in Spam and Papelera                           | ✅                          |
| Read and starred in Grafito set `\Seen` and `\Flagged` on the server; unread removes `\Seen` | ✅                          |
| Read in another client shows as read in Grafito after a sync                                 | ✅                          |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                 | ✅ 38 of 38; 265 tests pass |

## Round 62: several messages at once, the selected row, closing a meeting

| Check                                                                                             | Result                      |
| ------------------------------------------------------------------------------------------------- | --------------------------- |
| The open message: an accent bar inside the row; keyboard focus an inset ring (no clipped outline) | ✅                          |
| Shift and a click ticks a run, Ctrl and a click ticks one on or off; no text gets selected        | ✅                          |
| **Eliminar** on three ticked messages: gone from the list, moved to Trash on the IMAP server      | ✅                          |
| In Papelera: ticked by their boxes, asks «¿Eliminar definitivamente 3?», gone from the server     | ✅                          |
| Programar reunión closes with a click outside and with Escape                                     | ✅                          |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                      | ✅ 40 of 40; 265 tests pass |

## Round 63: Markdown for documentation, development mode, MCP in the user's language

| Check                                                                                    | Result                |
| ---------------------------------------------------------------------------------------- | --------------------- |
| `_italic_`, `__bold__`, `***both***`, nested lists, headings 1 to 6 (CommonMark and GFM) | ✅ unit               |
| Inline code with backticks inside and inside bold; the editor colors it the same way     | ✅ unit               |
| Several fences in a row; Mermaid ones drawn one after another (serialized)               | ✅ unit               |
| Image captions above and below, from the title, after a table; vault images by name      | ✅ unit               |
| Raw HTML passes to DOMPurify; external images off in shared views                        | ✅ unit               |
| `[TOC]` and `[[_TOC_]]`, GitHub-like anchors, outline panels use the same ids            | ✅ unit               |
| Callouts (folding too), footnotes, abbreviations, front matter, task lines               | ✅ unit               |
| MCP `note_outline`, `update_note_section`, `markdown_guide`                              | ✅ unit (e2e written) |
| MCP descriptions, instructions and messages in the owner's language; content untouched   | ✅ unit               |
| `docker-compose.dev.yml`: `vite dev` on the mounted source, polling, no restarts         | ✅                    |
| `typecheck`, `lint`, `npm test`, `format:check`                                          | ✅ 283 tests pass     |

## Round 64: Grafeno 0.7.0, finishing touches to Markdown

| Check                                                                                                                                                 | Result                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Engine image built from the 0.7.0 release, checksums verified; `/v1/about` says 0.7.0                                                                 | ✅                                    |
| An existing graph (0.2.1) migrated with `storage apply --indexing automatic`: 8 indexes, every record as before, 1.0 → 0.3 MiB, a copy kept           | ✅                                    |
| MCP over the graph: neighbours, a two-step path and the overview, after the copy catches up                                                           | ✅                                    |
| MCP in English for an English-speaking owner: instructions, descriptions, refusals; content untouched                                                 | ✅                                    |
| The sample note in the browser: 2 diagrams drawn, contents with 5 links, captions above and below, callouts, abbreviations, a task ticked in the text | ✅                                    |
| HTML colors and `#section` links are not tags; a done task strikes only its own text                                                                  | ✅                                    |
| MCP suite; email suite; `typecheck`, `lint`, `npm test`, `format:check`                                                                               | ✅ 12 of 12; 40 of 40; 284 tests pass |

## Round 65: recent documents fold, deletions cascade, the Carpeta Personal row

| Check                                                                                          | Result                            |
| ---------------------------------------------------------------------------------------------- | --------------------------------- |
| Recientes on the Carpeta Personal page folds and stays folded after a reload                   | ✅                                |
| A portfolio deleted in another browser takes its documents out of this browser's recents       | ✅                                |
| Remote deletions cascade to sub-portfolios and their documents; lists show only live documents | ✅ unit                           |
| The whole Carpeta Personal row lights up with the pointer on its arrow                         | ✅                                |
| The note's title heading leaves only an empty anchor (as before)                               | ✅                                |
| Vault pages; trash; `typecheck`, `lint`, `npm test`, `format:check`                            | ✅ 3 of 3; 8 of 8; 286 tests pass |

## Round 66: the Carpeta Personal row as «Compartidos conmigo», no hot reload

| Check                                                                                                 | Result                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------- |
| Carpeta Personal and Compartidos conmigo: same position, size, padding, radius and hover color        | ✅                        |
| The development compose (vite dev on the mounted source) is gone; the stack runs the production build | ✅                        |
| Vault pages; `typecheck`, `lint`, `npm test`, `format:check`                                          | ✅ 3 of 3; 286 tests pass |

## Round 67: moving mail, conversations, forwarding the history, MCP folders

| Check                                                                                               | Result                      |
| --------------------------------------------------------------------------------------------------- | --------------------------- |
| Two ticked messages → «Mover a…» → Proyectos: gone from INBOX, in Proyectos on the server           | ✅                          |
| A message dragged onto Archivados lands in Archive on the server                                    | ✅                          |
| Into the trash (menu, Delete key) asks first; Cancelar moves nothing                                | ✅                          |
| A conversation of three is one row with 3; the earlier two show under the message and unfold        | ✅                          |
| Forwarding it asks; with the history, all three texts reach the recipient                           | ✅                          |
| MCP: `list_mail_folders`, `read_mail_thread` (3), `move_mail`; the trash without confirm is refused | ✅                          |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                        | ✅ 43 of 43; 287 tests pass |

## Round 68: the quoted original in the writer's language

| Check                                                                                                         | Result                                        |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| A member who reads Grafito in English replies: the quote says From, Sent, To, CC, Subject and an English date | ✅                                            |
| Email suite; `npm test`                                                                                       | ✅ 43 of 44 (the new check's pattern missed ` |
| `; fixed against the same message); 287 tests pass                                                            |

## Round 69: who writes and who receives, along a conversation

| Check                                                                                                    | Result                      |
| -------------------------------------------------------------------------------------------------------- | --------------------------- |
| Each earlier message of a conversation shows its sender, To and CC (full addresses when unfolded)        | ✅                          |
| A reply that copies someone new says who joined; one that leaves someone out says who is no longer on it | ✅                          |
| The latest message's changes show at the top of the conversation                                         | ✅                          |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                             | ✅ 44 of 44; 288 tests pass |

## Round 70: reading .eml in the vault, a conversation's .eml, file cleanup

| Check                                                                                                                                                                                        | Result                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| A conversation of three saved as one .eml (each original as `message/rfc822`, oldest first)                                                                                                  | ✅                                  |
| The vault opens it as a message: cover, the three originals unfolding, every header as written                                                                                               | ✅                                  |
| Seguridad → Limpieza de archivos: 30 minutes shows what would go and asks; an old file is emptied for good (no trash, no name, no bytes), a recent one stays; the audit log records the pass | ✅                                  |
| Back to «Nunca» deletes nothing more                                                                                                                                                         | ✅                                  |
| Retention periods in minutes, hours, days, calendar months and years                                                                                                                         | ✅ unit                             |
| Email suite; admin tools; `typecheck`, `lint`, `npm test`, `format:check`                                                                                                                    | ✅ 45 of 45; 4 of 4; 290 tests pass |

## Round 71: everything an .eml holds, archiving where there is no Archive

| Check                                                                                                                               | Result                       |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| An .eml in the vault lists every part (a PDF and a text file) and shows an image embedded in the body (`cid:`) from the .eml itself | ✅                           |
| Found on the person's Zimbra: «Archivados» moved 0 (no Archive folder) and hid the messages until a reload                          | ✅ diagnosed                 |
| Archiving in an account without Archive: IMAP creates it, Gmail takes the message out of the inbox, Outlook uses its own            | ✅ code; Dovecot has Archive |
| Nothing moved: the messages come back at once with a notice; Archivados shows once an account has it                                | ✅                           |
| Email suite; `typecheck`, `lint`, `npm test`, `format:check`                                                                        | ✅ 46 of 46; 290 tests pass  |

## Round 72: Grafeno 0.9.0 and SDK 0.6.0

| Check                                                                                                                 | Result                      |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Engine image built from the 0.9.0 release, checksums verified; `/health` says 0.9.0, layout 22 as in 0.7.0            | ✅                          |
| The test stack's graph made by 0.7.0 opens in 0.9.0 as is (the usual notice about namespaces of an earlier release)   | ✅                          |
| The app image carries SDK 0.6.0; Grafito uses no hybrid `search` or `where` filters, the answers 0.8 and 0.9 changed  | ✅                          |
| Graph queries against a real 0.9.0 engine (`tests/server/graph/engine.test.ts`)                                       | ✅ 2 of 2                   |
| Found: after a restart, the graph copy starts with the first browser session; MCP and REST calls alone never start it | ✅ round 73                 |
| MCP suite (once a session started the copy); `typecheck`, `lint`, `npm test`, `format:check`                          | ✅ 12 of 12; 290 tests pass |

## Round 73: background loops start with any request

| Check                                                                                                                                                          | Result                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Email notices, Git sync, the content index and the graph copy start on the first request of any kind (`server/background.ts`), not only with a browser session | ✅                          |
| Test app rebuilt and restarted, no browser: the MCP graph test passes on its own (before: no copy in 60 s)                                                     | ✅ 1.5 s                    |
| MCP suite on the fresh app; `typecheck`, `lint`, `npm test`, `format:check`                                                                                    | ✅ 12 of 12; 290 tests pass |

## Round 74: pull requests #1 and #2 merged, MinIO pinned to its index

| Check                                                                                                                                                                                          | Result                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| #1 (Podman) on Docker: every service healthy, the gateway's resolver `127.0.0.11` (the only line the template changes), Grafito and the Office editor through it, the app followed to a new IP | ✅                                  |
| #1 on Podman 6.2 (Windows, WSL machine): images with full names built, resolver `10.89.0.1` (aardvark), the same answers and the new-IP check                                                  | ✅ without Elasticsearch and ClamAV |
| #2 merged keeping Grafeno 0.9.0; its MinIO digest was the amd64 manifest of 3 December, so MinIO would not start on arm64                                                                      | ✅ found                            |
| MinIO pinned to the multi-platform index of 7 December (amd64 and arm64), started on the test stack's October volume: 113 objects read, minio-init and backup-files run                        | ✅                                  |
| Uploads suite (Chrome) against it, the antivirus included; `docker compose config`, `format:check`                                                                                             | ✅ 3 of 3                           |

## Round 75: pull requests #9 and #5 merged

| Check                                                                                                                                                                         | Result            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| #9: the production build ships `pglite.data`, `pglite.wasm` and `initdb.wasm`; without `DATABASE_URL` it answers 200 and a token lookup reaches the database (401), in memory | ✅                |
| "Known gaps", the stack table and the README say PGLite runs in memory in a production build (lost on restart)                                                                | ✅                |
| #5 merged with the background loops in `start.ts`; the warning no longer holds or fails the request                                                                           | ✅                |
| Production against the test database: `https://notas.ejemplo.com` names POSTGRES_PASSWORD, S3_SECRET_KEY and GRAFENO_TOKEN once; `127.0.0.1` says nothing; both answer 200    | ✅                |
| `typecheck`, `lint`, `npm test`, `format:check`                                                                                                                               | ✅ 294 tests pass |

## Round 76: pull request #3 merged, the app runs as `node`

| Check                                                                                                                                                                                                                           | Result                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| The app and mail-sync run as uid 1000 with no capabilities                                                                                                                                                                      | ✅                                  |
| An existing installation (secrets owned by root, 0600): mail-sync started first waits without crashing (0 restarts), the app hands the files to `node`, the same contents (hashes), and mail-sync adopts them and turns healthy | ✅                                  |
| `GRAFITO_SECRETS_DIR=/srv/secrets` with a root-owned secret: handed over and read; with the entrypoint as merged it stayed root's and could not be read                                                                         | ✅ found and fixed                  |
| A new installation on an empty volume creates its secrets as `node`, 0600                                                                                                                                                       | ✅                                  |
| `adoptInstallSecrets` waits on a secret it cannot read (new test, fails without the fix)                                                                                                                                        | ✅                                  |
| MCP and uploads suites on the test stack; `typecheck`, `lint`, `npm test`, `format:check`                                                                                                                                       | ✅ 12 of 12, 3 of 3; 295 tests pass |

## Round 77: pull requests #4 and #8 merged

| Check                                                                                                                                                                | Result                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| #4 on the test stack: busybox in place of Elasticsearch, the app with no search, Office or LaTeX URL, about 1.32 GiB in all (ClamAV 1 GiB)                           | ✅                                  |
| Light mode: MCP and uploads suites pass; 60 documents indexed in Postgres meanwhile                                                                                  | ✅ 12 of 12, 3 of 3                 |
| Found: over a running full stack, collabora and latex kept running after the light `up`                                                                              | ✅ README and file say to stop them |
| Found: back on the full stack, a document written in light mode was not in Elasticsearch; after Reindexar it was                                                     | ✅ README and file say to reindex   |
| #8: `latest` only for a tag without a pre-release part; `docker-compose.images.yml` renders `ghcr.io/seerendo/…:latest` or the `GRAFITO_VERSION` given, pulled first | ✅                                  |
| Not run: the images workflow publishes to GHCR, so it waits for the next release tag                                                                                 | —                                   |

## Round 78: Dependabot's pull requests merged

| Check                                                                                                                                                                                             | Result                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Every pinned action commit is the tag its comment names (checkout 7.0.1, setup-node 7.2.0, setup-buildx 4.4.1, build-push 7.4.0); the majors move to Node 24 and drop inputs Grafito does not use | ✅                                  |
| `ci.yml` conflicts between the four action bumps resolved keeping each; `compose.yml` and `images.yml` moved to the same pins                                                                     | ✅                                  |
| Node 26.14.0 in the image, `.nvmrc`, CI and the docs; the app runs on it as uid 1000                                                                                                              | ✅                                  |
| Grafeno on Alpine 3.25 healthy, the app reaches it                                                                                                                                                | ✅                                  |
| nginx 1.31.0: the resolver rendered, `nginx -t` passes, Grafito and the Office editor through the gateway                                                                                         | ✅ 200, 200                         |
| Collabora 26.04.6 healthy and converts a document to PDF (`/cool/convert-to/pdf`)                                                                                                                 | ✅                                  |
| #20, Elasticsearch 8.19.26 (8.x only since the Dependabot rule): an 8.15 index opens with its 784 documents, search answers                                                                       | ✅                                  |
| MCP and uploads suites; `typecheck`, `lint`, `npm test`, `format:check`                                                                                                                           | ✅ 12 of 12, 3 of 3; 295 tests pass |

## Round 79: npm dependency vulnerabilities

| Check                                                                                                                                                                                                                     | Result              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `npm audit`: 23 findings (1 critical, 10 high, 9 moderate, 3 low) down to 0                                                                                                                                               | ✅ 0                |
| Direct: dompurify 3.5.1, fast-xml-parser 5.12.1, node-forge 1.4.4; `npm audit fix` moves cross-spawn (7.1.2), typescript-eslint and minimatch                                                                             | ✅                  |
| Excalidraw 0.18.1 kept (npm's only fix was a downgrade to 0.17.6): `overrides` give its tree lodash-es 4.18, nanoid 3.3.20 and 5.1.16, katex 0.18.10 and @mermaid-js/parser 1.2.1 (not imported by mermaid-to-excalidraw) | ✅                  |
| Excalidraw's Mermaid to Excalidraw dialog in Chrome: a flowchart previews and inserts, no page errors                                                                                                                     | ✅                  |
| Mail suite (CalDAV and Zimbra parse XML with fast-xml-parser); vault pages                                                                                                                                                | ✅ 47 of 47; 4 of 4 |
| `typecheck`, `lint`, `npm test` (the .p12 signature tests use node-forge), `format:check`, `build`                                                                                                                        | ✅ 295 tests pass   |

## Round 80: search candidates from Grafeno (prototype)

| Check                                                                                                                                                                                                                                                                          | Result            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| Elasticsearch is written but never read: `searchElastic` has no caller since 9a82db3; search, the palette and MCP `search_notes` read `doc_index` in Postgres. Docs said otherwise and are fixed                                                                               | ✅                |
| Grafeno 0.9.0 full-text: exact phrases, accents and case ignored, fragments; `standard` drops English and Spanish stopwords, `simple` keeps every word; no stemming; `db.searchIndex` returns 10 rows unless given `{limit}`; `searchText` 11 ms against 130 ms through Cypher | ✅                |
| With `GRAFITO_SEARCH=grafeno` the indexing pass fills `search~grafito-<owner>`; 3,000 seeded notes (10 MB) indexed with no failures                                                                                                                                            | ✅                |
| A vault without the index (first time, lost volume) is reindexed by itself after its first search; Grafeno down or 400+ candidates read every document                                                                                                                         | ✅                |
| 150 searches against the full scan: phrases 47/50 same, 69 ms against 759 ms (median); typing 20/20, 151 against 760; no accents 15/15; every difference is a match inside a longer word                                                                                       | ✅                |
| `candidateQuery` unit test; `typecheck`, `lint`, `npm test`, `format:check`, `build`                                                                                                                                                                                           | ✅ 296 tests pass |

## Round 81: Elasticsearch removed from the stack

| Check                                                                                                                                                                              | Result                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| No `elasticsearch` service, volume, `ELASTICSEARCH_URL` or port 9200 in `docker-compose.yml`, the light and test files, `.env.example` or Dependabot; every compose file validates | ✅                      |
| `server/search.ts` removed; indexing, monitoring (Fuentes → Comprobar, Espacio) and the admin labels no longer mention it; the internal-host lists still block the name            | ✅                      |
| Test stack up with `--remove-orphans`: the old container goes, the app answers, search reads Postgres                                                                              | ✅                      |
| MCP, vault pages, uploads and admin tools suites                                                                                                                                   | ✅ 14/14, 4/4, 4/4, 5/5 |
| `typecheck`, `lint`, `npm test`, `format:check`, `build`                                                                                                                           | ✅ 296 tests pass       |

## Round 82: Grafeno is the only search engine

| Check                                                                                                                           | Result                  |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Migration 0055 drops the trigram indexes on `vault_doc` title and content; no text index is left on the table                   | ✅                      |
| A new note is indexed into its owner's `search~` namespace and `search_notes` finds it; Postgres reads the hits by id only      | ✅                      |
| Grafeno stopped: `search_notes` answers "La búsqueda no está disponible", a note created meanwhile stays out of `content_index` | ✅                      |
| Grafeno started again: indexing resumes by itself and the note created while it was down is found                               | ✅                      |
| MCP tools resolve a note by its title right after creating it, before Grafeno has indexed it                                    | ✅                      |
| MCP, vault pages, uploads and admin tools suites                                                                                | ✅ 12/12, 4/4, 4/4, 5/5 |
| `typecheck`, `lint`, `npm test`, `build`                                                                                        | ✅ 297 tests pass       |

## Round 83: only vault content in Grafeno, at scale

| Check                                                                                                                                            | Result                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Mail, logs and audit stay on Postgres; only vault documents enabled in Fuentes go to Grafeno, and the "Subir sin indexar" extensions are skipped | ✅                             |
| Files without readable text are skipped (shown as Omitidos), not counted as failures; file names alone are not indexed                           | ✅ 2500 skipped, 0 errors      |
| 50,000 documents: indexed at 63 docs/s; search during indexing p50 247 ms, max 961 ms                                                            | ✅                             |
| After indexing: common word p50 143 ms, rare word 33 ms, note by title 24 ms, rename with 100 links 295 ms (100/100 rewritten)                   | ✅                             |
| Idle index pass under 1 ms (per-vault marks); reconcile every 30 min about 650 ms                                                                | ✅                             |
| `typecheck`, `lint`, `npm test`, `format:check`, `build`                                                                                         | ✅ 297 tests pass              |
| MCP, uploads, vault pages, admin tools and mail suites (Chrome); the mail helper now treats a message expunged between search and fetch as gone  | ✅ 12/12, 3/3, 3/3, 4/4, 46/46 |

## Round 84: uploads with very long paths (PR #21)

| Check                                                                                                                               | Result |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Names and paths over the server limits are shortened with a digest that keeps them distinct                                         | ✅     |
| Unreadable files and folders whose listing fails are reported one by one, each with its own kind, and the rest of the batch uploads | ✅     |
| `upload-names` unit tests; CodeRabbit comments fixed or answered; CI                                                                | ✅     |

## Round 85: restoring an Excalidraw version (PR #22)

| Check                                                                                                               | Result |
| ------------------------------------------------------------------------------------------------------------------- | ------ |
| A restored version shows at once, and no autosave of the old scene lands after the restore                          | ✅     |
| Undoing back to the saved scene while a save is in flight, and that save failing, does not save the old scene again | ✅     |
| `save-queue` unit tests; checked in the browser; CI                                                                 | ✅     |

## Round 86: date cells in tables (PR #23)

| Check                                                                                                                                | Result |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| A date cell stays open until a date is picked; a partly typed date no longer erases the value; impossible days and times are refused | ✅     |
| After a row is sent from the form, a partly typed date is cleared                                                                    | ✅     |
| `table` unit tests; checked in the browser; CI                                                                                       | ✅     |

## Round 87: signature fields after a version restore (PR #24)

| Check                                                                                                                                                                                          | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| After restoring an earlier version, the file owner removes fields, places new ones for the same signer and rejects signatures                                                                  | ✅     |
| Rejecting a signature reopens its box; if the PDF is still that stamp's result, the file before it comes back as a new version; later stamps must be rejected first; each rejection is audited | ✅     |
| Migration 0057 adds the stamp file keys; `signature-rules` and `signature-view` unit tests; CI                                                                                                 | ✅     |

## Round 88: signature buttons of the file owner in the browser

`tests/e2e/pdf-signatures.e2e.mjs` against the built test app (port 18080) in Chrome.

| Check                                                                                                                                               | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| On a stamped rectangle the owner sees "Rechazar firma" and "Quitar"; rejecting asks first, names the signer, and the rectangle is pending again     | ✅     |
| The request is reopened, the PDF before the stamp comes back as a new version (recorded in `doc_signature_copy`), and `signature.reject` is audited | ✅     |
| The signer sees the rectangle pending again with "Firmar"                                                                                           | ✅     |
| Signed again, then an earlier version restored from Historial: the owner removes the signed rectangle and places a new one for the same signer      | ✅     |
| Rest of the suite (except the two tests that need the dev server: the direct server-function calls and the failed `signatureState` request)         | ✅ 8/8 |

## Round 89: date cells and drawing restore in the browser

`tests/e2e/table-drawing.e2e.mjs` against the built test app (port 18080) in Chrome.

| Check                                                                                                                                                | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A date cell opens on click and stays open after clicks inside the input and beside it in the cell                                                    | ✅     |
| A date picked in the picker (a change with no key held) is saved at once and shown                                                                   | ✅     |
| A partly typed date with Enter, Escape, and a click elsewhere on the page all keep the saved date                                                    | ✅     |
| A drawing with a rectangle, restored to its first, empty version from Historial, shows empty at once without reopening; the restored file is current | ✅     |
| 5 s later no autosave of the old scene has landed; a new ellipse is saved on the restored drawing alone                                              | ✅     |

## Round 90: health checks (PR #25)

| Check                                                                                                                                                                     | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `GET /api/health` answers `{"status":"ok"}` 200 through the gateway; app and gateway turn healthy, the gateway waits for the app                                          | ✅     |
| One database check is shared by every caller for 5 s and gives up after 3 s, so anonymous requests through the gateway do not load the pool (CodeRabbit's note on the PR) | ✅     |
| CI on Docker and Podman                                                                                                                                                   | ✅     |

## Round 91: mail folders: created, renamed, deleted, and synced from the server

`tests/e2e/mail.e2e.mjs` against the built test stack (port 18080) with the imap-test Dovecot and the
rebuilt mail-sync worker, in Chrome; plus the unit tests and checks.

| Check                                                                                                                                                                           | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| The folder button beside the account makes a folder on the IMAP server; a name with «/» is refused before anything is sent                                                      | ✅       |
| Renamed from its right-click menu: the new name on the server, the old one gone, the same `mail_folder` row (messages and cursor kept)                                          | ✅       |
| A folder with mail is not deleted (IMAP DELETE would take the mail); an empty one is, after a confirmation, on the server too                                                   | ✅       |
| MCP `create_mail_folder` makes a folder and a subfolder (parent by path); a duplicate (imapflow answers it with `created: false`, not an error) and a name with «/» are refused | ✅       |
| MCP `move_mail` moves two messages into the new folder by its path, on the server too                                                                                           | ✅       |
| A folder created directly on the IMAP server (as in Zimbra's web) shows on opening the mail screen and in `list_mail_folders`                                                   | ✅       |
| The worker's sync adds a folder made on the server and marks a deleted one removed; the screen follows                                                                          | ✅       |
| Rest of the mail suite (49 tests in all)                                                                                                                                        | ✅ 49/49 |
| `npm run typecheck`, `npm run lint`, `npm test` (358), `npm run format:check`, `npm run build`                                                                                  | ✅       |

## Round 92: WebDAV 204 without a body (PR #26)

| Check                                                                                                                                                                                                                 | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `new Response("", { status: 204 })` throws in Node; `plain()` now sends a null body and no `content-type` for 204 and 304, which covers its six 204 callers (PUT overwrite, DELETE, MOVE onto the same place, UNLOCK) | ✅     |
| CI (typecheck, lint, test, build; Docker image) and CodeRabbit                                                                                                                                                        | ✅     |

## Round 93: tests for the WebDAV 204

`davText` (the plain-text answer of `server/dav/handle.ts`) moved to `domain/dav.ts`, with a unit test,
and `tests/e2e/webdav.e2e.mjs` runs against the test stack through the gateway.

| Check                                                                                                                                                                                                                         | Result                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Unit: 204 and 304 have no body and no content-type, keep `DAV` and `cache-control`, and a message given by mistake does not throw; a 201 keeps its text and headers                                                           | ✅                     |
| E2E against the stack built before PR #26: overwriting a note answers 500, so the test catches the bug                                                                                                                        | ✅ (fails as expected) |
| E2E after PR #26: PUT over a note and over a file, MOVE onto itself, UNLOCK with the lock token, DELETE of a note and a file all answer 204, empty, without content-type; the content is updated and the deleted note is gone | ✅                     |
| `npm run typecheck`, `npm run lint`, `npm test`, `npm run format:check`                                                                                                                                                       | ✅                     |

## Round 94: PDF viewer zoom and internal links

The PDF viewer (`components/vault/PdfView.tsx`, used by the vault, shares, LaTeX previews and mail
attachments) zooms the PDF by itself and follows the PDF's own links. Pure logic in
`domain/vault/pdf-nav.ts`. `tests/e2e/pdf-viewer.e2e.mjs` runs against the rebuilt test stack
(port 18080) in Chrome, with a PDF generated in the test by pdf-lib.

| Check                                                                                                                                                                                        | Result |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: zoom limits, steps, Ctrl + wheel (pixels, lines, bounded), pinch, percent label, canvas pixel cap                                                                                      | ✅     |
| Unit: destinations: XYZ, Fit, FitB, FitH, FitBH, FitV, FitR; named and explicit (page reference or index); outside the document resolves to nothing; named actions; only http, https, mailto | ✅     |
| E2E: a table of contents with an explicit destination (XYZ), a named destination (Fit) and a GoTo action (FitH) puts each target page and place 8 px below the top of the viewer             | ✅     |
| E2E: the web link has its address, `target="_blank"` and `rel="noopener noreferrer"`; the outline panel lists the PDF's bookmark and jumps to its page                                       | ✅     |
| E2E: Ctrl + wheel over the viewer grows the pages and the percent; every wheel event reaches the window already cancelled; `devicePixelRatio` and `visualViewport.scale` do not change       | ✅     |
| E2E: the page in view is redrawn at the new size; Ctrl + «−» with the focus in the viewer zooms out; Ctrl + wheel outside the viewer is not cancelled; «Ajustar al ancho» brings back 100 %  | ✅     |
| `tests/e2e/pdf-signatures.e2e.mjs` on the same build: rectangles drawn, placed, signed, declined and shown to each viewer (except the two tests that need the dev server, as in round 88)    | ✅ 9/9 |
| `npm run typecheck`, `npm run lint`, `npm test` (378), `npm run format:check`, `vite build` (app and mail worker)                                                                            | ✅     |

## Round 95: read and unread as the server has them; messages as PDF

`tests/e2e/mail.e2e.mjs` against the rebuilt test stack (app and mail-sync) in Chrome, plus unit tests.

| Check                                                                                                                                                                                                                                     | Result    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Cause found: a sync slice spent on the initial window skipped the CONDSTORE pass but still stored the server's MODSEQ, so read/unread changes made elsewhere were lost for good (with CONDSTORE the reconciliation never looked at flags) | ✅ fixed  |
| Unit: `modseqStep` keeps the stored MODSEQ when the changes were not read; first visit, no CONDSTORE and no MODSEQ                                                                                                                        | ✅        |
| E2E: a new message is unread in `search_mail` and `read_mail` (which now says `unread` and `flagged`); `search_mail` gives `synced_at` and asks for a sync when older than a minute                                                       | ✅        |
| E2E: read on the server, the next sync shows it read through MCP                                                                                                                                                                          | ✅        |
| E2E: unread on the server with the stored MODSEQ already past the change (the old bug's state): the reconciliation brings it back unread, and the inbox counts it                                                                         | ✅        |
| A read/flagged change the server never accepted is dropped, so Grafito shows the server's state; folder counters leave hidden messages out, as the list does                                                                              | ✅ (code) |
| Unit: the PDF's text is drawable (accents kept, unknown characters "?"), lines wrap and long words are cut, a long message is a numbered multi-page PDF with its subject as title, an empty one still makes a page                        | ✅        |
| E2E: «Archivar en Grafito» → «Documento PDF (.pdf)» stores `<subject>.pdf` (`application/pdf`, starts with `%PDF-`), with an archive reference of format `pdf`; MCP `archive_mail` with `format: "pdf"` on an HTML-only message too       | ✅        |
| Rest of the mail suite (51 tests in all)                                                                                                                                                                                                  | ✅ 51/51  |
| `npm run typecheck`, `npm run lint`, `npm test`, `npm run format:check`, build                                                                                                                                                            | ✅        |

## Round 96: the 2D graph no longer races off with one node

A Playwright probe in Chrome against the rebuilt test stack: a new member with 1 and then 6 notes opens the graph in 2D, and the labels' position and the zoom are sampled every second.

| Check                                                                                                                                                                                | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Cause found: fitting a lone node (or nodes almost on top of each other) zoomed to 48108%, where the layout's slightest drift threw the node off the screen within 3 s                | ✅ fixed |
| Unit: `cappedFit` centres a lone node or a tight cluster at `MAX_FIT_ZOOM` (300%), leaves a spread layout to the usual fit, counts only the chosen indices and skips unplaced points | ✅       |
| 1 note: shown centred at 300%, moving about 20 px in 12 s                                                                                                                            | ✅       |
| 6 notes without links: shown together at 300% (they had fitted at 552–755%)                                                                                                          | ✅       |
| The capped fit waits for cosmos.gl to be ready, since it holds its own calls back until then and reads stale positions before                                                        | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (384 + 5), `npm run format:check`, build                                                                                             | ✅       |

## Round 97: the desktop view

`tests/e2e/desktop.e2e.mjs` in Chrome against the rebuilt test stack: a new member with seeded folders, notes and Office files, and a folder another member shares with them.

| Check                                                                                                                                                   | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: `folderEntries` (folders first, then documents, by name), `iconKind`, `trailTo` (safe on loops), grid arrows, Shift ranges and the marquee box    | ✅     |
| The top-bar button swaps the tree for icons; the browser remembers it after a reload; phones keep the tree                                              | ✅     |
| Start desktop: Carpeta Personal, Compartidos conmigo, Grafo and Papelera as icons                                                                       | ✅     |
| Folders open in place with a path and a back button; Esc only drops the selection and stays in the folder                                               | ✅     |
| One click picks a document and the right panel shows its outline without opening it; a double click opens it, and closing it returns to the same folder | ✅     |
| Each kind of file gets its own icon and colour (note, PDF, Word, Excel, PowerPoint, table, drawing, LaTeX, image, archive)                              | ✅     |
| Keyboard: arrows, Shift+arrows, Ctrl+A, Home, Enter opens, Delete asks, and Esc closes that dialog                                                      | ✅     |
| Right click brings the directory's own menu                                                                                                             | ✅     |
| A marquee picks several icons; dragging them onto a folder moves them (checked in the database)                                                         | ✅     |
| A shared folder is browsed as icons, its document opens with a way back to the folder, and back again to the shares                                     | ✅     |
| The trash opens from the desktop and returns to it; switching back to the tree view brings the directory                                                | ✅     |
| Regression: `vault-pages` (3) and `uploads` (3, with ClamAV up) still pass                                                                              | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test` (390 + 5), prettier                                                                                     | ✅     |

## Round 98: reopening an Office file right after closing it

Reported: a spreadsheet with checkboxes, ticked, closed and opened again, would not let the box be unticked. The file itself was fine: closing removed the editor's frame without ending its view, Collabora kept that view in the document about five seconds more, and an editor opened in that time joined the old live document (no save had happened yet) instead of loading the saved file. There the first click on a form-control checkbox was lost about one time in three. Closing now sends Collabora `Action_Close` before the frame goes (delivered at once for an editor behind the gateway), so the view ends, the file is saved and unloaded, and the next open loads it afresh.

`tests/e2e/office-reopen.e2e.mjs` in Chrome against the rebuilt test stack with Collabora: a new member uploads an `.xlsx` with two Excel form-control checkboxes linked to C1 and C2.

| Check                                                                                                                                                                   | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: `closeEditorSession` dispatches `Action_Close` from the host page to a same-origin editor, posts to another origin, never throws                                  | ✅     |
| Reproduced first: reopening 1–3.5 s after closing joined the live document (two views) and the first click on the box was often lost                                    | ✅     |
| Not the file: legacy, unlinked and linked checkboxes all toggled after a full reload, four rounds in a row; Excel 365 cell checkboxes are plain TRUE/FALSE in Collabora | ✅     |
| Three rounds of tick or untick, close, reopen one second later: one view only, the change already saved, the box as left                                                | ✅     |
| The first click after reopening toggles the box, and a word typed before closing is changed after reopening; both saved                                                 | ✅     |
| The same e2e against the build without the fix fails (two views on reopen)                                                                                              | ✅     |
| Regression: `office-new` (6) still passes                                                                                                                               | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test` (394 + 5), prettier                                                                                                     | ✅     |

## Round 99: desktop icons stay where they are put, and a background

`tests/e2e/desktop.e2e.mjs` (now 11 tests) in Chrome against the rebuilt test stack, migration 0058 applied, ClamAV up for the image upload.

| Check                                                                                                                                                                                                                                                                                              | Result   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Unit: `arrange` (row by row without a layout; saved cells kept, clashes and cells past the width moved to free ones), `placeAt` (a group keeps its shape, nothing is covered, it stays inside the grid), `cellAt`, `spatialStep` arrows, `parseLayout` and `parseWallpaper` reject malformed input | ✅       |
| An icon dragged to an empty cell stays there; the layout is saved per person and per desktop (`desktop_layout`, place `personal:root`)                                                                                                                                                             | ✅       |
| Another tab of the same person sees the new cell at once, and a reload keeps it                                                                                                                                                                                                                    | ✅       |
| «Ordenar automáticamente» forgets the layout, in both tabs and in the database, and then hides                                                                                                                                                                                                     | ✅       |
| A preset background reaches the other tab, survives a reload and is stored as `preset:bosque`                                                                                                                                                                                                      | ✅       |
| An image uploaded to the vault can be the background; «Sin fondo» removes it                                                                                                                                                                                                                       | ✅       |
| Found and fixed: with a background the picker opened under the icons (the header's blur made its own stacking context)                                                                                                                                                                             | ✅ fixed |
| The first 9 desktop tests still pass; regression `vault-pages` (3)                                                                                                                                                                                                                                 | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (399 + 5), prettier                                                                                                                                                                                                                                | ✅       |

## Round 100: floating windows, and the desktop as a file explorer

`tests/e2e/desktop-windows.e2e.mjs` (9), `tests/e2e/desktop-explorer.e2e.mjs` (7) and `tests/e2e/desktop.e2e.mjs` (10, now with windows off) in Chrome against the rebuilt test stack, with Grafeno and ClamAV up.

| Check                                                                                                                                                        | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Unit: windows (`nextFrame` cascade, `clampPosition`/`clampSize`, `toFront`, `taskbarAction`, `parseWindows` rejects malformed ids)                           | ✅       |
| Unit: `sortEntries` (folders first; name, modified, created, type, size; missing dates last), `parseSort`, `extensionOfName`, `formatBytes`, `descendantsOf` | ✅       |
| Folders, documents, shares and the trash open in windows; move, resize, maximize, minimize, taskbar, «Mostrar el escritorio»; a reload restores them         | ✅       |
| Only the focused document window edits; closing its window closes the document; «Sin ventanas» brings back the full-screen desktop                           | ✅       |
| The start desktop has no graph icon and no details panel; an empty folder shows none                                                                         | ✅       |
| A folder with content shows its details (counts, size) and the graph of its documents at any depth; a clicked folder or document shows its own               | ✅       |
| «Detalles» hides and brings back the panel and is remembered; with windows the panel follows the focused folder window                                       | ✅       |
| Sorting by modified, size and name, folders first, remembered; the list view sorts by its headings, moves with the arrows and opens with a double click      | ✅       |
| Right click → «Propiedades»: the full name with its extension, type, location, size in bytes; folders show their contents                                    | ✅       |
| The desktop background is gone (picker, setting and server function)                                                                                         | ✅       |
| Found and fixed: the folder graph in the panel took the keyboard focus from the desktop                                                                      | ✅ fixed |
| Regression `vault-pages` (3)                                                                                                                                 | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (408 + 5), prettier                                                                                          | ✅       |

## Round 101: a desktop with a taskbar, always in windows

`tests/e2e/desktop.e2e.mjs` (8, rewritten for windows), `tests/e2e/desktop-explorer.e2e.mjs` (7) and `tests/e2e/desktop-windows.e2e.mjs` (8) in Chrome against the rebuilt test stack.

| Check                                                                                                                                                             | Result   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| The desktop has no top bar: the Grafito mark (start menu), the search, the windows, «+» and the account sit in the taskbar; no graph button and no windows switch | ✅       |
| New windows open maximized; maximized, their corners follow the desktop's                                                                                         | ✅       |
| Taskbar buttons are taller, without a bottom border, with a mark under open windows and a longer one under the one in front                                       | ✅       |
| The details pane is inside each window: a folder's (with its graph) or the picked file's in a folder window, the note's links and outline in a document window    | ✅       |
| The sort button is an icon only, and no auto-arrange button appears in a folder; choosing an order puts the icons back in rows                                    | ✅       |
| Larger icons, folders filled as in a file explorer                                                                                                                | ✅       |
| The start menu opens places and goes back to the tree view                                                                                                        | ✅       |
| Administration is a desktop icon (administrators only) that opens the panel in a window; the account menu leaves it out on the desktop                            | ✅       |
| Found and fixed: a long right-click menu ran past the bottom of the screen and hid «Propiedades»                                                                  | ✅ fixed |
| Regression `vault-pages` (3)                                                                                                                                      | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (408 + 5), prettier                                                                                               | ✅       |

## Round 102: no tree view, desktop icons in columns, file drops

`tests/e2e/desktop.e2e.mjs` (8), `tests/e2e/desktop-explorer.e2e.mjs` (7) and `tests/e2e/desktop-windows.e2e.mjs` (9) in Chrome against the rebuilt test stack. The other suites were adapted to the desktop (start menu, folder windows, desktop icons instead of the tree); their full run is still pending.

| Check                                                                                                                               | Result   |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Wider than a phone the vault is always the desktop: no tree view, no switch, nothing in the start menu for it; phones keep the tree | ✅       |
| Desktop icons fill column by column and add rows only when the width runs out                                                       | ✅       |
| Files dropped on the desktop, a folder icon or a folder window land there                                                           | ✅       |
| Files dropped on an editable shared folder on the desktop upload to it                                                              | ✅       |
| Found and fixed: dropping files said the destination folder was not on the server yet                                               | ✅ fixed |
| Found and fixed: the document open when the vault loaded opened a window on arrival                                                 | ✅ fixed |
| `npm run typecheck`, `npm run lint`, `npm test` (409 + 5), prettier                                                                 | ✅       |

## Round 103: closer desktop icons, and a portfolio in a new window

`tests/e2e/desktop.e2e.mjs` (8), `tests/e2e/desktop-explorer.e2e.mjs` (7) and `tests/e2e/desktop-windows.e2e.mjs` (10) in Chrome against the rebuilt test stack.

| Check                                                                                                 | Result |
| ----------------------------------------------------------------------------------------------------- | ------ |
| Desktop cells are smaller (100 × 120 with a 4 px gap): icons sit closer and their highlight hugs them | ✅     |
| Moving an icon shows no dashed box; it still lands in the cell it is dropped on                       | ✅     |
| A portfolio's right-click menu offers «Abrir en una ventana nueva», which always opens another window | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test` (409 + 5), prettier                                   | ✅     |

## Round 104: the end-to-end suites on the desktop, and what they found

In Chrome against the rebuilt test stack: no-ocr (2), security (8), vault-pages (3), admin-tools (4), desktop (10), desktop-windows (10), desktop-explorer (7), pdf-signatures (11), uploads (3), mail (51) and auth-providers (3, with the `auth-test` profile).

| Check                                                                                                                         | Result   |
| ----------------------------------------------------------------------------------------------------------------------------- | -------- |
| Found and fixed: a note that was already the active one (open when the vault loaded, or minimized) did not open from its icon | ✅ fixed |
| Found and fixed: a folder's long right-click menu scrolled and covered the taskbar; it now fits above it                      | ✅ fixed |
| Found and fixed: the upload panel covered «Cuenta» on the taskbar, and the menu it opens                                      | ✅ fixed |
| A scan or photo with no text stays out of the index and is still found by its name                                            | ✅       |
| An outsider replaying the signer's calls with their own session reads no signature and changes none                           | ✅       |
| LDAP and Keycloak sign-ins, also on a stack that was never installed                                                          | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (409 + 5), prettier                                                           | ✅       |

## Round 105: the session token stays out of addresses

pdf-signatures (11), security (8), uploads (3), vault-pages (3), desktop (10) and trash (8) in Chrome against the rebuilt test stack.

| Check                                                                                                                                                   | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Found and fixed: server function calls carried the session token in their address, which the gateway logs; it now travels in the `Authorization` header | ✅ fixed |
| The gateway log of those runs holds no token in its server function calls                                                                               | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (409 + 5), prettier                                                                                     | ✅       |

## Round 106: Grafeno 0.10.1, a clean stop and version 0.1.0

In Chrome against the rebuilt test stack, whose graph was made by Grafeno 0.9.0: webdav (1), mcp (13), security (8), vault-pages (3), trash (8), uploads (3), bulk-import (10), desktop (10), desktop-windows (10), desktop-explorer (7), pdf-signatures (11), pdf-viewer (2), table-drawing (2), extensions (3), office-new (6), office-reopen (1), latex (2), no-ocr (2), admin-tools (4) and auth-providers (3). The mail suite was not run.

| Check                                                                                                                                                            | Result         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Found and fixed: the app did not end on SIGTERM and was killed (after 90 s under systemd, 10 s under Docker). Now 31 to 55 ms, after answering what is in course | ✅ fixed       |
| Grafeno 0.10.1 opens the 0.9.0 file as is; `tests/server/graph/engine.test.ts` against a real 0.10.1                                                             | ✅ 2 of 2      |
| `scripts/release-archive.mjs` on Linux: two runs on one build give the same archive; migrations and app run from it alone                                        | ✅             |
| bulk-import T08b failed once (three completions overlapped) and passed the next 3 times                                                                          | ⚠️ timing      |
| pdf-viewer «Índice» jump fails now and then: 3 of 6 runs, and 4 of 6 on the commit before this round                                                             | ⚠️ older, open |
| `npm run typecheck`, `npm run lint`, `npm test` (411 + 5; one more runs only on Linux), prettier                                                                 | ✅             |

## Round 107: everything in windows, live editing, and the phone

In Chrome against the rebuilt test stack: live-editing (5, new), workspaces (2, new), desktop (10), desktop-windows (19), desktop-explorer (7), vault-pages (2), uploads (3), table-drawing (2), latex (2), office-new (6), office-reopen (1), extensions (3), admin-tools (4), trash (8), bulk-import (10), mail (50), pdf-signatures (11), security (8), no-ocr (2), webdav (1), mcp (13) and pdf-viewer (2). auth-providers was not run. uploads, office, extensions, admin-tools, trash, desktop-explorer and workspaces ran on the build before the last fixes below.

| Check                                                                                                                              | Result           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Mail, the account and the administration open in windows, with the taskbar in view                                                 | ✅               |
| Window buttons change order by dragging; windows resize from any border; a maximized one dragged by its title comes down           | ✅               |
| Two people in one note see each other's caret and selection; typing at once loses nothing, also on the same line                   | ✅               |
| Found and fixed: a newer version that arrived during a save was not offered again                                                  | ✅ fixed         |
| Found and fixed: reloading before the first synchronization could add the sample documentation to a vault that already had content | ✅ fixed         |
| Found and fixed: the drop notice covered the attach zones of a message being written, and could stay on screen after a drop        | ✅ fixed         |
| Found and fixed: the rename dialog stayed open after saving                                                                        | ✅ fixed         |
| Found and fixed: the list of people of an organization moved as they were checked                                                  | ✅ fixed         |
| An organization's members see the «Espacios de trabajo» icon and open it                                                           | ✅               |
| On a phone (390 × 844, touch) everything fits and opens with one tap                                                               | ✅               |
| bulk-import T08b fails now and then (three completions overlap): 3 of 6 runs                                                       | ⚠️ timing, older |
| `npm run typecheck`, `npm run lint`, `npm test` (422 + 5), prettier                                                                | ✅               |

## Round 108: keys, backups and networks

In Chrome against the rebuilt test stack: auth-providers (4), security (9), webdav (2), mcp (13), office-new (6), office-reopen (1), pdf-signatures (11), latex (2), uploads (3), trash (8), live-editing (6), desktop (10), mail (50), workspaces (2), vault-pages (2), desktop-explorer (7), bulk-import (10), extensions (3), admin-tools (4). Also with a new installation made from docker-compose.yml.

| Check                                                                                                                                                              | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Changing `GRAFITO_ENCRYPTION_KEY` and then removing the previous one: mail, Git, SMTP and sign-in secrets still open                                               | ✅       |
| A pass cut half way completes on the next start, and a token refreshed meanwhile is not overwritten                                                                | ✅       |
| A key that is not the database's stores nothing new; with the right one back, everything opens                                                                     | ✅       |
| Five processes starting at once on an empty folder agree on one key, four rounds                                                                                   | ✅       |
| LDAP saved from the administration is sealed in the database, keeps its password when saved empty, and signs in                                                    | ✅       |
| The gateway's log has no query, public link token or referrer; `/wopi/` answers 404 from outside and Office still saves                                            | ✅       |
| Encrypted copy of the stack restored into an empty Postgres and MinIO: same people, documents and objects; the 10 mail accounts open with the copied key           | ✅       |
| New installation, copy, volumes deleted, restored with `grafito-backup`: same key and data                                                                         | ✅       |
| A wrong or short `BACKUP_PASSWORD` fails, without leaving plain copies                                                                                             | ✅       |
| From `latex`, only the app answers: not Postgres, Redis, MinIO, Grafeno, ClamAV or the internet                                                                    | ✅       |
| Redis asks for its password; every container except the proxy, the copies and the bundled images runs without capabilities                                         | ✅       |
| An archive with 10,500 files is reported by clamd as over its limits, and refused instead of passing as clean                                                      | ✅       |
| Found and fixed: the first copy of a new installation was made before the app had created the database                                                             | ✅ fixed |
| Found and fixed: without public metrics, Administration showed the local disk instead of MinIO's                                                                   | ✅ fixed |
| Found and fixed: two people saving the same note at the same instant could lose what one of them typed; a save now writes only over the version it was joined with | ✅ fixed |
| Both save at once 12 times in a row, 7 runs: nothing is lost (before, 2 of 3 runs lost something)                                                                  | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (433 + 5), prettier                                                                                                | ✅       |

## Round 109: tokens with limits, the audit, and deletions that finish

In Chrome against the rebuilt test stack: access (11, new), mcp (13), security (9), webdav (2), auth-providers (4), admin-tools (4), trash (8), uploads (3), office-new (6), office-reopen (1), latex (2), pdf-signatures (11), live-editing (6), workspaces (2), vault-pages (2), desktop (10), desktop-explorer (7), extensions (3), bulk-import (10) and mail (50).

| Check                                                                                                                                                                              | Result   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Tokens: expired, limited to one use and read-only, over REST, MCP, WebDAV (bearer and Basic); one without limits works as before                                                   | ✅       |
| A read-only token is offered no MCP tool that writes, and calling one is refused                                                                                                   | ✅       |
| Audit: refused requests, refused sign-ins, downloads (not viewing), tokens and MCP calls, with who and which document, without titles, text or passwords                           | ✅       |
| The server refuses a new password under 8 characters, also on the first setup                                                                                                      | ✅       |
| What others wrote (shared note, its outline, a comment on one's own note) comes back under `untrusted_content`; the person's own text does not                                     | ✅       |
| With MinIO stopped a deletion waits, and it is done once MinIO is back                                                                                                             | ✅       |
| Backups: a file recorded as deleted 20 days ago leaves the copy; one from 2 days ago and one that vanished without a record stay                                                   | ✅       |
| «Salir y olvidar este equipo» leaves no copy of the vault; offline it refuses, says why and loses nothing                                                                          | ✅       |
| Found and fixed: `grafito-backup now` and the `backup-files` service copied at the same time and the copy failed; they now take turns. The copied files were whole (3885 compared) | ✅ fixed |
| Found and fixed: expiring old dumps walked the whole copy, and `now` failed if files were being written                                                                            | ✅ fixed |
| `npm run typecheck`, `npm run lint`, `npm test` (439 + 5), prettier                                                                                                                | ✅       |

## Round 110: dependencies, images and storage alternatives

In Chrome against the rebuilt test stack, 164 tests: the same 20 suites as round 109. Security, office-new, office-reopen and mail had timing failures while another virtual machine took half the memory, and passed when repeated.

| Check                                                                                                                                                                                      | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Images: before, 47 high findings with a fix in the app's image and 160 in nginx 1.31.0; now none in the app's and 3 in nginx 1.31.11, waiting for its image                                | ✅     |
| The app's image has no npm, yarn or corepack                                                                                                                                               | ✅     |
| Redis 8 over the data of Redis 7, nginx 1.31.11, the newest MinIO and Node 26.15 in the whole stack                                                                                        | ✅     |
| `npm audit`: 0 findings (before, 1 critical in Vite's development server and 1 moderate)                                                                                                   | ✅     |
| `grafito-backup now` with rclone 1.76; `check` restores the copy                                                                                                                           | ✅     |
| The same 12 storage operations of Grafito, 300 uploads at once, a copy there and back and a `kill -9` against MinIO, VersityGW 1.12, Garage 2.6, SeaweedFS 4.58 and RustFS 1.0.7: all pass | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test` (439 + 5), prettier                                                                                                                        | ✅     |

## Round 111: the base to encrypt files, not in use

No browser suites: the app does not call this code.

| Check                                                                                                        | Result |
| ------------------------------------------------------------------------------------------------------------ | ------ |
| 16 files sealed by the official Tink 1.16.1 are reproduced byte by byte, and Tink opens 16 sealed by Grafito | ✅     |
| Any range equals cutting the file, reading only its segments and a header                                    | ✅     |
| A changed byte, and segments or parts moved, repeated, missing, added or from another file, do not open      | ✅     |
| A wrong, missing or damaged master key opens nothing and creates nothing; rotating keeps what was there      | ✅     |
| Six processes at once end with the same master key                                                           | ✅     |
| Against MinIO: three uneven parts at once, one sent twice, and 100 ranges                                    | ✅     |
| Nothing in the app imports it: files are stored as before                                                    | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test` (452 + 5), `npm run build`, prettier                         | ✅     |

## Round 112: files encrypted, off until turned on

In Chrome against the rebuilt test stack, with encryption on: encryption (7, new) and the same 20 suites as round 109, 164 tests.

| Check                                                                                                                                | Result   |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Off, everything is stored and read as before; 8 suites repeated that way                                                             | ✅       |
| It turns on only with the recovery code typed back; a wrong one, or another key's, is refused                                        | ✅       |
| Three parts at once, out of order and one sent twice: stored encrypted, with the SHA-256 of the original                             | ✅       |
| Downloads, ranges past the end included, WebDAV, Office, PDF signatures, mail attachments, MCP and the antivirus, on encrypted files | ✅       |
| An object changed, cut or swapped in MinIO does not open; damage near the end cuts the download                                      | ✅       |
| A failure while saving leaves the previous file whole                                                                                | ✅       |
| Backups hold the files and their master key; an object deleted from MinIO comes back with `restore-files`                            | ✅       |
| Without the master key nothing opens and nothing is stored plain; typing the code puts it back                                       | ✅       |
| Files from before are still read, and become encrypted when replaced                                                                 | ✅       |
| Found and fixed: a range starting right after the end answered the whole file instead of 416                                         | ✅ fixed |
| Upgrading from 0.0.3 and 0.1.0, going back, and moving to another installation: 4 files up to 20 MB, the same byte by byte           | ✅       |
| `npm run typecheck`, `npm run lint`, `npm test` (462 + 5), prettier                                                                  | ✅       |

## Round 113: the files from before, encrypted

In Chrome against the rebuilt test stack: encryption (7), encryption-existing (5, new) and the same 20 suites as round 109.

| Check                                                                                                                                                                                         | Result   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Nothing from before is touched until **Cifrar los anteriores** is pressed                                                                                                                     | ✅       |
| 4,280 old files encrypted in one go: each one compared with its SHA-256 from before                                                                                                           | ✅       |
| The app killed half way goes on where it was; meanwhile plain and encrypted files open alike                                                                                                  | ✅       |
| Versions and trash too, with the same storage keys, so signatures hold                                                                                                                        | ✅       |
| The plain original stays 7 days, and then goes only if the encrypted file opens                                                                                                               | ✅       |
| A restored copy does not leave plain originals behind                                                                                                                                         | ✅       |
| Found and fixed: a file read some time after asking the storage for it could come back empty, when Node collected the response. One in a thousand here; the check before the change caught it | ✅ fixed |
| Found and fixed: after restoring a copy, the deletions asked for again went 200 a minute; now 1,670 go in one pass, and it stops early when the storage is down                               | ✅ fixed |

## Round 114: classified folders and one's own data

In Chrome against the rebuilt test stack: classification (9, new) and the same 22 suites as round 113.

| Check                                                                                                                                             | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Until something is classified, everything works as before                                                                                         | ✅     |
| A folder takes the strictest level of itself and the ones above; a laxer one inside opens nothing                                                 | ✅     |
| **Restringido**: no download by the app, the API, a link or WebDAV, and nothing of it for agents (lists, search, reading, versions, trash, graph) | ✅     |
| A public link stops showing what is classified after it was given                                                                                 | ✅     |
| Who only edits a shared folder can't take things out to a laxer one; who administers it can                                                       | ✅     |
| An administrator changes what a level allows, at once; what is not to be searched leaves the index                                                | ✅     |
| **Descargar todos mis datos**: account, documents, trash and activity, without secrets nor anyone else's data; its link can't be altered          | ✅     |
| The Office editor can edit a document of a **Restringido** folder, but not export nor print it                                                    | ✅     |

## Round 115: where a visitor comes from, and what leaves the trash

In Chrome against the rebuilt test stack: access (13, two new), security, webdav, auth-providers, trash, office-reopen, live-editing and mail.

| Check                                                                                               | Result |
| --------------------------------------------------------------------------------------------------- | ------ |
| Without `GRAFITO_TRUSTED_PROXY`, an address written by the browser is not believed                  | ✅     |
| With it, the audit and the session keep the one the proxy saw, not the one the browser added before | ✅     |
| Emptying the trash is in the audit: who, from where, how many documents and folders                 | ✅     |

## Round 116: the second factor

In Chrome against the rebuilt test stack: two-factor (11, new), access, security, webdav, auth-providers, admin-tools, mcp, uploads, vault-pages, extensions and encryption.

| Check                                                                                                                         | Result |
| ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| It is turned on with a code read from the QR's secret; the other sessions close; secret and recovery codes are not kept plain | ✅     |
| The password alone gives no session nor token, and is not written down as a sign-in                                           | ✅     |
| The code completes it, also without cookies (plain http); a changed or used pending sign-in is refused                        | ✅     |
| Five wrong codes end that sign-in; a recovery code gets in once                                                               | ✅     |
| WebDAV refuses the password and takes a personal token                                                                        | ✅     |
| A temporary password works with it, once; changing the password keeps the session                                             | ✅     |
| An administrator removes it, and it is in the audit                                                                           | ✅     |

## Round 117: workspaces for administrators, sizes, PDF and the trash

In Chrome against the rebuilt test stack: workspaces (8, six new), trash (with T21c) and note-pdf (new); unit tests 481/481.

| Check                                                                                                      | Result |
| ---------------------------------------------------------------------------------------------------------- | ------ |
| A workspace limit typed in GB stays in GB after Enter, Save or changing the unit, and does not multiply    | ✅     |
| A note with a table, code, math and a diagram downloads as a PDF (the colour function no longer breaks it) | ✅     |
| The system administrator enters a workspace and creates in it without being a member                       | ✅     |
| No per-person limit applies to the administrator; the panel shows them with no limit                       | ✅     |
| A folder created after access was given to the subfolders is born with that access                         | ✅     |
| The whole organization gets one permission at once, and one person can be left out                         | ✅     |
| Search finds what the reader can read in a workspace, and not another person's private notes               | ✅     |
| A trash of 560 entries (3,500 documents) lists in 0.3 s and empties in 0.6 s                               | ✅     |

## Round 118: a big folder uploads while it is read, and the largest file

In Chrome against the rebuilt test stack: bulk-import (11, T08c new) and admin-tools (5, one new).

| Check                                                                                           | Result |
| ----------------------------------------------------------------------------------------------- | ------ |
| A folder whose last subfolder is still being read already has its first 100 files on the server | ✅     |
| When the reading ends, all 150 files are there once                                             | ✅     |
| The largest file set to 1 MB in Seguridad refuses 2 MB (413) and takes 512 KB                   | ✅     |
| Emptied, the server's default comes back                                                        | ✅     |

## Round 119: the graph in a window, PDFs in older browsers, mail tabs and the directory

In Chrome against the rebuilt test stack: extensions (4, one new), pdf-viewer (3, one new), mail (T60b new), auth-providers (one new); unit tests 487/487.

| Check                                                                                                             | Result |
| ----------------------------------------------------------------------------------------------------------------- | ------ |
| The graph opens as a window with its taskbar button; another window comes in front and the graph stays            | ✅     |
| The start menu brings the same graph window back; Esc closes only it                                              | ✅     |
| Without `Map.getOrInsertComputed`, `Math.sumPrecise` and `Promise.try`, the legacy PDF.js loads and the PDF shows | ✅     |
| A mail tab dragged before another takes its place; a middle click closes it                                       | ✅     |
| «Cerrar las demás» and «Cerrar todas» close the mail tabs, a new message with nothing written at once             | ✅     |
| Searched in the directory, carla is added with the role chosen and diego's domain is refused                      | ✅     |
| Carla's first LDAP sign-in uses the account made for her and keeps that role                                      | ✅     |

## Round 120: `search_notes` limited to a portfolio

Against the rebuilt test stack: mcp (14, one new) and classification (9); unit tests 490 passed, none failed.

| Check                                                                                                                          | Result |
| ------------------------------------------------------------------------------------------------------------------------------ | ------ |
| With 120 better matches elsewhere, `portfolio_id` still finds the notes of that portfolio and of those inside it, and no other | ✅     |
| By id, by name and by path; `root` is the whole own vault                                                                      | ✅     |
| An unknown portfolio is an error, not a search of everything                                                                   | ✅     |
| `list_notes` with text and a portfolio loses no match either                                                                   | ✅     |
| A guest filters within a shared portfolio; one not shared with them cannot be named                                            | ✅     |

## Round 121: notes saved at the same moment are indexed at once

A revision is reserved before its document is written, and the indexing mark could pass a note still being saved: search did not find it until the half-hour check. The mark now follows a minute behind (migration 0066). Against the rebuilt test stack: mcp (15, one new, run twice), no-ocr, vault-pages, workspaces and classification; unit tests 493 passed, none failed.

| Check                                                                             | Result |
| --------------------------------------------------------------------------------- | ------ |
| 120 notes created ten at a time are all indexed within seconds                    | ✅     |
| A note written after a later revision was already indexed is found within seconds | ✅     |
| The mark still reaches the vault's revision once nothing changes                  | ✅     |

## Round 122: permissions inside, signing copies, large files, pictures

Reported: permissions not reaching the portfolios inside when they existed before the update; the original PDF replaced by the signed one; files refused as too large for the antivirus; no **Propiedades** in workspaces; text out of its box in the permissions dialog. Also asked: going through the pictures of a folder. Real Chrome against the rebuilt test stack.

| Check                                                                                                                                                                                                         | Result                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Four levels of portfolios with permissions from before: applied to all inside; the deepest one's dialog shows the same, and a person and the organization really read, edit, search, use WebDAV and MCP there | ✅                                            |
| In bulk and then one person, one person and then in bulk, changed and removed, at every level                                                                                                                 | ✅                                            |
| Only a deep portfolio: those above stay closed                                                                                                                                                                | ✅                                            |
| A portfolio moved into one with replicated permissions gets them; existing ones are not widened by the migration (unit, PGlite)                                                                               | ✅                                            |
| Permission names stay inside their box, at 1280 and 390 px                                                                                                                                                    | ✅                                            |
| **Propiedades** on a folder, a file and the background of a workspace                                                                                                                                         | ✅                                            |
| Asking for a signature makes «Contrato (firmas)» for the same people; after signing, the original's bytes are the same                                                                                        | ✅                                            |
| More requests go to the same copy; a request pending from before is signed on a copy; from a shared folder; a new copy when it was deleted                                                                    | ✅                                            |
| 150 MB and 1940 MB files checked whole and stored (9 s and 121 s; the app stayed under 300 MB of memory)                                                                                                      | ✅                                            |
| EICAR behind 120 MB inside a ZIP                                                                                                                                                                              | ✅ 422 with its signature                     |
| A 3 GB file, and an upload limit over 2000 MB, with the antivirus on                                                                                                                                          | ✅ refused before uploading, with the reason  |
| Pictures with arrows, keys and a swipe, in the folder's order, in the same window, owned and shared; none on a PDF                                                                                            | ✅                                            |
| A note written late, with 60 other vaults changed at the same moment                                                                                                                                          | ✅ found in seconds; it waited up to a minute |

The regression (22 suites, 160 tests) had one failure: that note, measured while the index was being built again for every vault, which another suite had asked for. The test now waits for that first. It also showed that the indexing pass looked at the vaults that had waited longest, 20 at a time, so with many changing at once the newest waited up to a minute; they now take turns.

## Round 123: permissions of one document

Asked: permissions for a single file of a workspace, apart from its portfolio's. One rule decides everywhere (ARCHITECTURE). `document-permissions.e2e.mjs` gives a document in its dialog and then tries what each person can really do. Real Chrome against the rebuilt test stack.

| Check                                                                                                                                                                                                                        | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| The dialog tells what comes from the portfolio from what was given in the document, and goes back to the portfolio's; nothing sticks out at 1280 and 390 px                                                                  | ✅     |
| Somebody with one document finds it in the nearest portfolio they see and opens it; the tree, search, graph, list, **Propiedades**, WebDAV and MCP never name its portfolio or what is next to it                            | ✅     |
| No access, read and edit, for somebody without the portfolio and for somebody who edits it: tree, files, history, comments, graph, search, tables, WebDAV and MCP, on a note, a text file, a PDF, an Office file and a table | ✅     |
| Links to a file given before, and an Office file already open, stop working when access is withdrawn; a link changed to another person is refused                                                                            | ✅     |
| A note open in the browser stops being edited, and closes, when access is withdrawn; what was saved stays                                                                                                                    | ✅     |
| The portfolio's dialog says how many documents will lose their own permissions, and applying leaves none; a grant that reaches what is inside reaches documents too                                                          | ✅     |
| Moved, deleted and restored, a document does not open to anyone new                                                                                                                                                          | ✅     |
| The copy for signing follows the original; who cannot open it is not offered as a signer                                                                                                                                     | ✅     |
| Permissions from before, without any of a document: same access for 602,000 pairs of document and person                                                                                                                     | ✅     |
| 20,000 documents, 401 portfolios and 302 people: the limited tree in 56 ms, 69 ms with 7,858 permissions of documents; MCP search in 112 and 143 ms; moving a document 10 ms                                                 | ✅     |

The regression (25 suites, 213 tests) and the unit tests (525, none failed) passed. A note given back after being withdrawn stayed closed until the page was reloaded; found while rereading, fixed and added to the suite.

## Round 124: trying to break the permissions of a document

Attacks on round 123, on purpose. What failed, and is fixed (migration 0070):

| Found                                                                                                                                                                   | Now                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A file saved over WebDAV by putting a new one in its place (Office, others) lost its permissions and opened to the whole portfolio                                      | It keeps them: put over, the old one renamed first, or deleted and written again; files and notes |
| Saving over WebDAV one of two documents with the same name renamed it with the suffix that tells them apart (also a note whose title has characters a file name cannot) | Saving never renames                                                                              |
| A visible document carried the ids of its links to documents the person cannot see                                                                                      | They are not sent                                                                                 |
| What a document gives the whole organization would also have reached someone outside it with the workspace shared; there is no way to share it so today                 | Members only                                                                                      |

| Check                                                                                                                                                                                               | Result                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 12,000 permissions, moves, deletions and replacements at random, eight seeds: SQL, the tree and the list of readers always agree, and nobody gains access in a move (300 of them in every unit run) | ✅                                    |
| Every request the browser made with access, sent again without it: no answer carries anything, nothing is written; reading, the old writes change nothing                                           | ✅                                    |
| An administrator's requests to change permissions, sent by somebody else                                                                                                                            | ✅ refused, and nobody's name is told |
| Access withdrawn with six uploads at a time under way: from then on all are refused, with no failure                                                                                                | ✅                                    |
| Somebody who leaves the organization loses documents, links, WebDAV and MCP                                                                                                                         | ✅                                    |
| Two documents with the same odd name (`ñandú #1 100% «a+b» & 漢字.txt`) from two hidden portfolios: both reachable, never confused                                                                  | ✅                                    |
| A portfolio with a closed document: an editor who cannot see it cannot delete the portfolio; deleted and recovered in the real trash, the document is still closed                                  | ✅                                    |
| Change notices are only kept for who can open the document                                                                                                                                          | ✅                                    |

## Round 125: calendar, scheduled mail and a million people

New: **Calendario** (migration 0071), **Programar envío** and their MCP tools.
The people and organizations to share with are searched on the server
(migration 0072).

| Check                                                                                                                                                                          | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Rules of repetition, time zones and clock changes, `.ics` in and out, overlapping events; permissions of calendars and series in a real database (`npm test`)                  | ✅     |
| `calendar.e2e.mjs` (18): events by form and by dragging, series changed by day, next ones or all, organizations, sharing, a permission taken back, alerts, hostile text, phone | ✅     |
| Contrast of every event's text ≥ 4.5 in the ten themes and both designs                                                                                                        | ✅     |
| `calendar-mcp.e2e.mjs` (8): each tool with own, shared, read-only and others' calendars, read-only tokens, injected text                                                       | ✅     |
| `scheduled-mail.e2e.mjs` (11): on time, cancelled to Drafts, three workers with 60 messages and half cancelled, a worker cut, the server down                                  | ✅     |
| `share-people.e2e.mjs`: whom to share with, with more people than fit in the list                                                                                              | ✅     |
| The calendar's browser suite on the database of a million people                                                                                                               | ✅     |

What the load test found (`load.mjs`, a million people; the figures are in
[docs/OPERATIONS.md](docs/OPERATIONS.md#with-a-million-people)):

| Found                                                                                                                  | Before     | Now           |
| ---------------------------------------------------------------------------------------------------------------------- | ---------- | ------------- |
| Listing a person's calendars read every calendar, and was planned again on each request                                | 198 ms     | 1 ms          |
| Searching events could use no index                                                                                    | 778 ms     | 29 ms         |
| The mix of a working day, 64 requests at once, one instance                                                            | 32/s       | 235/s         |
| 1,000 at once                                                                                                          | 453 failed | none          |
| The share dialog brought everybody, and froze with 20,000 organizations                                                | 99 MB      | 100 people    |
| Alerts by email stopped at 5,000 a minute                                                                              | 5,000      | about 45,000  |
| Each API or MCP request wrote the date of its token to disk                                                            | each time  | once a minute |
| Postgres had 64 MB of shared memory: queries with several workers over millions of rows failed (`shm_size` in compose) | failed     | 256 MB        |

## Round 126: administration with many people

The administration screens brought every person of the installation. They now
search and turn pages on the server, 100 rows at a time (migration 0073).
Measured in a browser with 100,000 people, 20,000 organizations, 2,000
workspaces and 200,000 portfolios:

| Screen                 | Opens in | Carries |
| ---------------------- | -------- | ------- |
| Usuarios               | 0.1 s    | 42 KB   |
| Organizaciones         | 0.2 s    | 30 KB   |
| Espacio por usuario    | 0.1 s    | 24 KB   |
| Espacio por portafolio | 0.1 s    | 28 KB   |
| Espacios de trabajo    | 0.2 s    | 37 KB   |
| Espacio asignado       | 0.9 s    | 56 KB   |

| Check                                                                                                                                                                                    | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Pages neither repeat nor skip anybody; search by name and login; sums of space with workspaces, trash and default limits (`npm test`)                                                    | ✅     |
| `admin-people.e2e.mjs` (6): somebody outside the first page gets a role, a new access, an organization, a workspace to administer and space; is deleted; pages and search in each screen | ✅     |
| `workspaces.e2e.mjs`, `admin-tools.e2e.mjs`, `two-factor.e2e.mjs`                                                                                                                        | ✅     |

## Round 127: the calendar with the right button, and by year, month and day

| Check                                                                                                                                                  | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Hours and days have no shading, whatever the day (`calendar.e2e.mjs`, 20, with its screenshots)                                                        | ✅     |
| Right click on 10:30, on the strip of all-day events and on a day of the month: the form opens with that day and hour; on an event: open, edit, delete | ✅     |
| From the date: a leap day, a month, a whole year in a list, the arrows from year to year and a reload                                                  | ✅     |

## Round 128: personal space and that of workspaces are apart

| Check                                                                                                                                                                         | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Somebody with their personal space full uploads to a workspace and not to their own folder, and **Espacio personal** leaves out what is in the workspace (`space.e2e.mjs`, 5) | ✅     |
| Whoever administers the workspace limits its folders and its people, never its total; a member who only edits limits nothing, not even with the administrator's own request   | ✅     |
| `workspaces.e2e.mjs`, `workspace-permissions.e2e.mjs`, `document-permissions.e2e.mjs`, `admin-people.e2e.mjs`                                                                 | ✅     |

## Round 129: every suite, and what had none

The 41 suites that existed, then two new ones: `api.e2e.mjs` (the whole REST API) and
`everyday.e2e.mjs` (public links, forms, CSV, table views, search, graph, keyboard, account, Git
webhook).

| Found and corrected                                                                                                                                                                 | Now                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Twenty requests with the same **identifier** at once stored it 17 times, from the API, MCP or a form                                                                                | Rows of a table are checked and added one at a time: one stays, the rest get the error |
| A null character in a title, a note, a folder or a cell gave a 500, a note file with one was not stored, and a **message** with one stopped its whole mailbox from syncing for good | It is removed on the way in, as is half an emoji; what comes after is stored too       |
| A CSV with codes such as `08001` lost their zeros on import, and codes over 15 digits their last ones                                                                               | They stay text                                                                         |
| A cell filled in by a stranger that starts with `=` left in the CSV as a formula                                                                                                    | It leaves as text, and comes back as it was                                            |
| The search said **Sin resultados** without the accent (`murcielago`) although the server found it                                                                                   | Accents do not matter, in the query or in the text                                     |
| A row sent to the API or MCP with an unknown or calculated column made an empty row                                                                                                 | An error that names the column                                                         |
| `?limit=1.5` gave a 500                                                                                                                                                             | It is taken as 1                                                                       |

| Check                                                                                                                                                                                                                                        | Result |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| The 41 suites: 322 tests pass, 4 fail and 1 is skipped                                                                                                                                                                                       | ⚠️     |
| `bulk-import` T08b and the sign-in in `mail`, repeated alone: they had failed for running beside another suite                                                                                                                               | ✅     |
| `encryption.e2e.mjs`, the last 2: they need a stack with `BACKUP_PASSWORD` and a set of copies made with it (docs/OPERATIONS.md). The master key is in the copy; restoring the files and recovering a lost key were not confirmed this round | ⏸️     |
| `api.e2e.mjs` (11) and `everyday.e2e.mjs` (11), and `mail.e2e.mjs` with a message full of null characters                                                                                                                                    | ✅     |

## Round 130: columns that point at people, events and a chosen column of another table

New suite `table-references.e2e.mjs` (7), in Chrome, by REST and by MCP, with a catalog of 300 rows.

| Check                                                                                                                                                                                                   | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A relation shows the column chosen in its menu; changing it changes every cell; row 299 of 300 is found, without its accent                                                                             | ✅     |
| A user is found by name, not by login, and nobody is listed before writing; the cell stores the id and follows a change of name; no answer carries the login or the email                               | ✅     |
| An event is found, says its day and hour, and opens the calendar there; a changed day of a series is that changed day, and one taken out says nothing                                                   | ✅     |
| REST and the history: written by name, a name that does not exist is a 400                                                                                                                              | ✅     |
| A shared table gives neither the title of an event nor the rows of a table the reader cannot open, on the screen, in what the browser receives or by MCP; the event appears once its calendar is shared | ✅     |
| Filled in from the form of the table, and absent from its public link                                                                                                                                   | ✅     |
| Sharing a calendar, to see it and to schedule in it, already worked: `calendar.e2e.mjs`                                                                                                                 | ✅     |

Also `api` (11), `everyday` (11), `mcp` (15), `calendar-mcp` (8), `calendar` (20) and
`table-drawing` (2). The last one timed out once at 30 s with the machine busy building, and passed
alone. The other suites were not run this round.

## Round 131: cells with several values

New suite `table-columns.e2e.mjs` (2 so far), in Chrome, by REST and in the table.

| Check                                                                                                                                                                                                                                               | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: `isMultiple` (a selection holds one unless it says so; people, relations and events several unless they say so), `cleanFieldCell` (a list or a text with commas, no repeats, the first when single), `chosenOptions`, sorting and search text | ✅     |
| A selection column marked «Varios valores por celda» keeps several options; the list stays open while choosing and saves with «Listo»                                                                                                               | ✅     |
| The column filter finds a row by any of its options                                                                                                                                                                                                 | ✅     |
| REST writes two people by name in one cell; unticking «Varios valores por celda» keeps the first, in every row, and stores `multiple: false`                                                                                                        | ✅     |
| The board groups only by selections of one value; the form offers several options as boxes                                                                                                                                                          | ✅     |
| Regression `table-references` (7)                                                                                                                                                                                                                   | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                                                                                                                           | ✅     |

## Round 132: the width of a column, dragged from its heading

`table-columns.e2e.mjs` (now 3), in Chrome against the rebuilt test stack.

| Check                                                                                                                                    | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: `clampWidth` keeps whole pixels between 60 and 1200                                                                                | ✅     |
| Dragging the right edge of a heading 150 px widens the column by that much while dragging, and saves it when let go (`data_field.width`) | ✅     |
| Only the width changes: the column keeps «Varios valores por celda» and its cells (a save that does not name them keeps them)            | ✅     |
| A reload shows the saved width                                                                                                           | ✅     |
| The edge is a focusable separator: the left arrow narrows it 10 px, saved; a double click gives back the usual width (null)              | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                | ✅     |

## Round 133: the columns of a table over MCP

`table-columns.e2e.mjs` (now 4), in Chrome and by MCP against the rebuilt test stack.

| Check                                                                                                                                                                                 | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Unit: `parseFieldType` (ids, Spanish names, names that say one or several: «usuarios», «selección múltiple»), `yesNo`, the English of what the tools say                              | ✅     |
| `add_table_column` adds a multiple selection with its options, people, date, time, checkbox, identifier, number, link, attachment and a formula with its width                        | ✅     |
| It refuses a name another column has (any case), a type that does not exist (and lists the types) and a relation without its table                                                    | ✅     |
| `set_table_cell` writes several options and two people separated by commas                                                                                                            | ✅     |
| `update_table_column` renames, turns several values into one (the first stays), changes a number column to text (the value stays) and replaces the options; what is not written stays | ✅     |
| `list_table_columns` gives each column's type and whether it holds several values                                                                                                     | ✅     |
| `delete_table_column` deletes nothing until confirm repeats the column's name                                                                                                         | ✅     |
| The table in the browser shows the new columns                                                                                                                                        | ✅     |
| Regression `mcp` (15): 12 pass; the 3 that need Grafeno failed because it was not started                                                                                             | ⚠️     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                                                             | ✅     |

## Round 134: linking two tables over MCP

`table-columns.e2e.mjs` (now 5), by MCP and in Chrome against the rebuilt test stack.

| Check                                                                                                                                         | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `link_tables` creates a relation column to another table of the same vault, of one row per cell, showing the column chosen by name (any case) | ✅     |
| A cell is written by what that column says, and `query_table` reads it so                                                                     | ✅     |
| Linking again with another shown column changes what every cell says                                                                          | ✅     |
| It refuses to turn a column of another type into the relation, and a column the other table does not have (and lists those it has)            | ✅     |
| The table in the browser shows the chosen column                                                                                              | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                     | ✅     |

## Round 135: where a document found by the search lives

New suite `search-place.e2e.mjs` (1), in Chrome against the rebuilt test stack, with a note three folders deep.

| Check                                                                                                                                      | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| A search result says the whole way: «Carpeta Personal › Proyectos › Obra norte › Planos», not only the last folder                         | ✅     |
| The document opened from it keeps that way in its heading, one button per folder                                                           | ✅     |
| A folder of the way opens in its window, holding the next one                                                                              | ✅     |
| A shared document shows its way inside the share in its heading too, each folder opening the share there (not run in a browser this round) | —      |
| Regression `vault-pages` (2)                                                                                                               | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                  | ✅     |

## Round 136: sharing run by organizations' administrators

New suite `org-share.e2e.mjs` (2), in Chrome against the rebuilt test stack (migration 0074), with two organizations, each with a workspace and its administrator; unit tests `tests/domain/share-admin.test.ts` (4) and `tests/server/share-admin.test.ts` (9, PGlite with the migration).

| Check                                                                                                                                   | Result |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Whoever runs a workspace shares one of its folders (right click › «Compartir…») with another organization, read only                    | ✅     |
| Before anything is given out, everyone of that organization opens it                                                                    | ✅     |
| The other organization's administrator sees it under «Compartido con tus organizaciones» in /shared                                     | ✅     |
| Shared read only, their choices stop at «Solo lectura»: edit cannot be given                                                            | ✅     |
| «Toda la organización» set to «Sin acceso» and one person to «Solo lectura»: only she opens it, the other one is refused                | ✅     |
| Lowering what the organization was given lowers whoever had more (server test)                                                          | ✅     |
| Publishing a folder with «Replicar en subportafolios y archivos»: the folder, its subfolder and both notes, each with a link of its own | ✅     |
| What was already shared with people keeps that; what a classified folder forbids is not published (server test)                         | ✅     |
| A subfolder's sharing says it is seen through the folder's public link; «Quitar del enlace público» takes it and everything in it out   | ✅     |
| Its own public links and those of what it holds go too; the rest of the folder's link still shows                                       | ✅     |
| «Volver a incluir» puts it back; publishing the folder again with replicate shows what had been left out (server test)                  | ✅     |
| The workspace's root folder cannot be shared from there: its share is the workspace's own                                               | —      |
| Regression `share-people` (2), `workspaces` (8, with Grafeno)                                                                           | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                               | ✅     |

## Round 137: permissions and visibility over MCP

New suite `mcp-sharing.e2e.mjs` (3) against the rebuilt test stack, tools called as an agent does (`/api/mcp` with a personal token); unit tests in `tests/server/mcp/args.test.ts` for the words agents write and the English of what the tools say.

| Check                                                                                                                                         | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `set_permission` gives a person edit on a folder («edición»); `list_shares` tells who has what                                                | ✅     |
| Taking away the edit permission leaves read; `none` takes the permission away                                                                 | ✅     |
| Someone it is only shared with cannot make it public (`set_visibility` refused)                                                               | ✅     |
| Shared with an organization read only, its administrator cannot give edit (`set_org_member_permission`); «toda la organización» to none works | ✅     |
| Someone who administers no organization cannot give anything out                                                                              | ✅     |
| `set_visibility` public with `replicate: sí`: a link for the folder and one for each subfolder and note                                       | ✅     |
| A note inside made private: its link goes, and the folder's public link no longer shows it                                                    | ✅     |
| Items of a workspace the person runs can be shared the same way (same rule as the sharing window, tested there in round 136)                  | —      |
| Regression `mcp` (15, with Grafeno), `org-share` (2)                                                                                          | ✅     |
| `npm run typecheck`, `npm run lint`, `npm test`, prettier                                                                                     | ✅     |

## Round 138: shared tables, directory search, dashboards

New suites `share-table.e2e.mjs` (1) and `table-tools.e2e.mjs` (3) in Chrome against the rebuilt test stack; unit tests `tests/domain/popover.test.ts` (4), `tests/domain/pivot.test.ts` (7) and `tests/server/ldap-directory.test.ts` (3). The directory search was also run against the OpenLDAP of the test stack.

| Check                                                                                                                                    | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A table shared from its window with «Puede editar»: the other person opens /shared/<id> and changes a cell (it opened read-only before)  | ✅     |
| Neither side sees an error, in the page, the console or the network                                                                      | ✅     |
| Shared with email off: the window says it was shared and that no email went out, as a note and not as an error (by reading)              | —      |
| Directory: «directorio carla», «Carla Directorio», «externo» and a username with a piece of the email find the person                    | ✅     |
| What is typed still cannot change the LDAP filter                                                                                        | ✅     |
| In the last row and column, the lists of people and options and the column menu are whole on the screen, also when the search finds more | ✅     |
| Panel: a pivot table (sum by zone and tag), bars and an average; saved, and there when the table is opened again                         | ✅     |
| Totals are of the rows: one with two tags counts once, an average is not of averages                                                     | ✅     |
| The search of the table narrows the dashboard; changing the view does not touch it                                                       | ✅     |
| Form: a selection of several values takes several, a required column is asked for before sending                                         | ✅     |
| Chart colors validated for color vision on the light and dark surfaces                                                                   | ✅     |

## Round 139: copy and paste, giving to another person, speed

New suite `transfer-copy.e2e.mjs` (4) in Chrome against the rebuilt test stack; unit test `tests/domain/copy-name.test.ts` (1). Run again around it: desktop-explorer (7), desktop (10), trash (9), uploads (3), vault-pages (2), table-tools (3), table-columns (5), table-references (7), share-table (1), share-people (2), org-share (2), signature-copy (5), classification (9), everyday (11), workspaces (8) and mcp (15): all pass. table-columns and table-references looked for the column menus where they were before round 138, and table-tools clicked before the scroll was drawn: the tests were corrected, not the app.

| Check                                                                                             | Result |
| ------------------------------------------------------------------------------------------------- | ------ |
| Ctrl+C and Ctrl+V on a file: a copy with a file of its own                                        | ✅     |
| Right click, Copiar and Pegar on a portfolio: its subportfolio, note and table with its rows      | ✅     |
| A portfolio given to somebody: gone from one vault (not in its trash), in the other with its rows | ✅     |
| Who had it shared keeps it; the new owner needs no share on it; links of what stays are taken out | ✅     |
| The API answers 404 to the previous owner, and refuses to write to the file they gave             | ✅     |
| The new owner renames and downloads the file                                                      | ✅     |
| An id or a name that already exists there: nothing is overwritten                                 | ✅     |
| Limits of space and folders with a classification when copying or giving (by reading)             | —      |

Speed, medians in Chrome, the version before round 138 against this one, same data:

|                                               | Before  | Now     |
| --------------------------------------------- | ------- | ------- |
| Reload the app                                | 188 ms  | 184 ms  |
| Open a table of 20,000 rows                   | 1438 ms | 1416 ms |
| Scroll it, time per frame (p95)               | 18 ms   | 20 ms   |
| JavaScript downloaded to open it              | 2448 KB | 2457 KB |
| Open those 20,000 rows as a dashboard of four | —       | 1518 ms |
| Paste a portfolio of 1,000 notes              | —       | 2.7 s   |
| Give a portfolio of 1,000 notes               | —       | 2.0 s   |

## Round 140: editing a chart, the table's right-click menu

`table-tools.e2e.mjs` (3) in Chrome against the rebuilt test stack.

| Check                                                                                                                        | Result |
| ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| Moving the mouse over the bars of a summary that is being edited does not change the size of the dialog, nor adds scrollbars | ✅     |
| What is pointed at shows its value beside the pointer, over the dialog                                                       | ✅     |
| Right click on a table has its actions and not the views, which have their tabs                                              | ✅     |

## Round 141: chat between people, first part

New suite `chat.e2e.mjs` (10) in Chrome against the rebuilt test stack, with one and with two copies of the app; unit tests `tests/domain/chat.test.ts` (6) and `tests/server/chat.test.ts` (12). Run again around it: `desktop` (10), `live-editing` (6), `admin-people` (6), `access` (11), `two-factor` (11), and, with `clamav` and `grafeno` running, `security` (9), `everyday` (11) and `desktop-windows` (19). `calendar` (20) passed four of six times; the other two were a form that must be refused for being old and a database connection that took over 8 seconds, with the computer busy with something else.

| Check                                                                                                             | Result |
| ----------------------------------------------------------------------------------------------------------------- | ------ |
| A message arrives at once, gives a notice, and is counted with the window closed                                  | ✅     |
| Twelve in a row arrive in order and once                                                                          | ✅     |
| Editing and deleting show on the other side; what others wrote cannot be changed                                  | ✅     |
| A group: made, muted, somebody taken out while looking at it                                                      | ✅     |
| What is typed right after making a group goes to the group (it went to the conversation that was open: corrected) | ✅     |
| Older messages load upwards without moving what is being read                                                     | ✅     |
| Two tabs hold one connection and agree on what is unread; closing the one that listens, the other takes over      | ✅     |
| A message whose answer is lost is not repeated on trying again                                                    | ✅     |
| A workspace's channel is seen by the members of its organization only                                             | ✅     |
| Without the permission: no icon, no button, 403 on the stream (401 without a session)                             | ✅     |
| Redis stopped and started in the middle of a conversation: nothing is lost                                        | ✅     |
| The chat's code is not downloaded until its window opens                                                          | ✅     |

How messages travel, 1,000 open browsers against one copy of the app:

|                                 | Asking every 5 s | One open answer each |
| ------------------------------- | ---------------- | -------------------- |
| CPU of the app, per second      | 955 ms           | 44 ms                |
| A message is heard by the first | up to 5 s        | 32 ms                |
| A message is heard by all       | up to 5 s        | 149 ms               |

With the chat closed, the app downloads 15 KB more at the start (1,726 KB) and makes no more requests while idle than before.

## Round 142: files and documents in the chat

`chat.e2e.mjs` (12) in Chrome against the rebuilt test stack; unit test `tests/server/chat.test.ts` (15).

| Check                                                                                                       | Result |
| ----------------------------------------------------------------------------------------------------------- | ------ |
| Three files uploaded, one taken away before sending: the other two arrive, the picture is shown             | ✅     |
| Whoever is in the conversation reads the file; a pass that is not theirs answers 403                        | ✅     |
| Deleting the message deletes its files, and what was taken away before sending is deleted too               | ✅     |
| A document of one's own is shared, to read, with whoever is in the conversation, and opens from the message | ✅     |
| One that is not shared: the other person is not told its name                                               | ✅     |
| A file can only be sent once, by whoever uploaded it and where it was uploaded for                          | ✅     |

## Round 143: search, answers, reactions and who is there

`chat.e2e.mjs` (14) in Chrome against the rebuilt test stack; unit tests `tests/domain/chat.test.ts` (9) and `tests/server/chat.test.ts` (20). The browser suite passes with one and with two copies of the app. Run again around it: `security` (9), `everyday` (11), `desktop-windows` (19), `calendar` (20), `uploads` (3), `space` (5), `share-people` (2) and `gallery` (3). While `chat` and the rest ran, no connection to the database was left inside a transaction, and the longest one took 0.4 s.

With 300,000 messages, 150,000 of them in the person's conversations: a word that is nowhere is answered in 90 ms, and one that is in every message in 70 ms (2.5 s with the index alone, which is why the latest messages are looked at first).

| Check                                                                                                         | Result |
| ------------------------------------------------------------------------------------------------------------- | ------ |
| An answer quotes the message; when that one is deleted, the quote no longer says what it said                 | ✅     |
| Reactions arrive at once, say who put them, and are taken away with a second click                            | ✅     |
| The other person is seen to have Grafito open, and to be writing                                              | ✅     |
| A message from long ago is found without its accents, shown where it was, and going down reaches the last one | ✅     |
| Search only looks in the conversations the person is in; an administrator finds nothing of others             | ✅     |
| Whoever goes up to the edge while the conversation is being read again gets the older ones without moving     | ✅     |

Speed in Chrome with the computer idle, two runs of each: the version before the chat, this one with the chat closed, and this one with its window open and a message arriving every second.

| Measure                                    | Before        | Chat closed   | Chat active   |
| ------------------------------------------ | ------------- | ------------- | ------------- |
| Reload until the desktop is there          | 77, 82 ms     | 83, 77 ms     | 98, 103 ms    |
| JavaScript at the start                    | 1,711 KB      | 1,730 KB      | 1,773 KB      |
| Requests in 13 s without touching anything | 2, 2          | 2, 2          | 15, 15        |
| Open a table of 20,000 rows                | 384, 331 ms   | 394, 346 ms   | 346, 349 ms   |
| Scroll it, frame p95                       | 13.7, 13.2 ms | 18.1, 14.7 ms | 14.2, 13.7 ms |
| Write in a note, key p95                   | 16, 16 ms     | 16, 16 ms     | 16, 16 ms     |

`mail.e2e.mjs` (52) also passes: its picker is now the one the chat uses. `encryption.e2e.mjs` passes 6 of 7; the test of the copies could not finish, as `rclone` fails three times with a file left in the test storage by the antivirus suite. What changed in the script of the copies was checked apart: a deleted file that a message still names is not dropped, and one that nobody names is.

## Round 144: the chat like a team messenger, all the emojis and how many messages are kept

`chat.e2e.mjs` (16) in Chrome against the rebuilt test stack, with one and with two copies of the app; unit tests `tests/domain/chat.test.ts` (11) and `tests/server/chat.test.ts` (21). Run again around it: `mail` (52, it shares the picker) and `admin-people` (6). Looked at in screenshots of a desktop and of a phone.

| Check                                                                                                     | Result |
| --------------------------------------------------------------------------------------------------------- | ------ |
| The window has no rounded box inside: a rule of an old floating panel was left over                       | ✅     |
| An emoji found by its name is written where the cursor is, and the cursor stays after it                  | ✅     |
| All 445 emojis are accepted as a reaction; two together, letters and markup are not                       | ✅     |
| The organization button opens the organization's folder; what is sent from it is opened by another member | ✅     |
| A member without access to the documents of that folder does not see them in the picker                   | ✅     |
| With a limit of 10, a conversation of 27 messages keeps its last 10 and a short one is not touched        | ✅     |
| The limit is saved in Administración after telling what will be deleted, and is there after reloading     | ✅     |

## Round 145: using the chat and the tables as a person would

A table of ten columns and a conversation were gone through by hand in Chrome (dark and light themes, 1280, 760 and 390 px wide) and looked at in screenshots. What was wrong has now its test in `chat.e2e.mjs` (18) and `table-tools.e2e.mjs` (4).

| What was wrong                                                                                                    | Now |
| ----------------------------------------------------------------------------------------------------------------- | --- |
| Back to the grid from another view, only the first 12 rows were drawn and the rest was blank                      | ✅  |
| Tab got lost in a list and stopped before a box or a formula; now it goes on to the next row, and Shift+Tab back  | ✅  |
| With two cells of a row being saved, the second one went back to its old value until its own answer came          | ✅  |
| The gallery repeated the title of each card, and the history said `15.5` and `2026-12-04` instead of as the table | ✅  |
| The search of a table did not find «árbol» with `arbol`, and said nothing when there was nothing                  | ✅  |
| A ticked row hidden by the search was deleted with the others                                                     | ✅  |
| An amount such as `1.234,50` in a CSV made its column of text                                                     | ✅  |
| When a message was edited, the last ones went out of sight                                                        | ✅  |
| The emoji button did not close its picker, and Escape lost the focus                                              | ✅  |
| Without conversations there was no way to make a group, nor a button to begin                                     | ✅  |
| A message that arrived while the list of conversations was being read did not show in the list                    | ✅  |
| With an optional service stopped (LaTeX, Collabora…) everything could wait up to 8 s for the database             | ✅  |

The last one was found looking into an intermittent failure of the chat suite, which had a cause of its own: a second tab opened before the first one had saved that its chat was closed, so it opened the chat and read the message. The test now waits for that. Looking up the name of a container that is not running holds one of Node's four threads for about 4 s, and the connections to Postgres look up theirs in the same place. The check of a service is now shared by those who ask at once, and the image runs with 16 threads (`UV_THREADPOOL_SIZE`). Reloading and sending once a second with those services stopped, 4 of 68 messages were late before and none of 67 after.

Around it: chat with one and two replicas, table-tools, table-columns (5), table-references (7), table-drawing (2), share-table (1), extensions (4) and mail (52, before the last changes). Chat, table-tools and extensions again with Node 26.15.1.

## Round 146: the bell, and what is unread on coming in

A person who signed in for the first time had the messages of their workspace's channel counted as read, also those written after they joined. Joining now starts the count (migration 0079).

| Checked in `notices.e2e.mjs` (5)                                                                     |     |
| ---------------------------------------------------------------------------------------------------- | --- |
| Shared, edited and said before the first sign-in: 1 in the bell, 2 in the chat, nothing for the edit | ✅  |
| `+99` on the button and on the icon of the desktop                                                   | ✅  |
| Opening the bell reads it, and a click opens the document                                            | ✅  |
| A comment reaches its owner at once, and the answer whoever commented before; not who writes it      | ✅  |
| What is no longer shared does not open                                                               | ✅  |
| Without the chat's permission there is a bell, and nothing of the chat arrives                       | ✅  |

Around it: chat (18), share-people (2), calendar (20).

## Round 147: format, code and mentions in the chat

| Checked in `chat-format.e2e.mjs` (6)                                                                                 |     |
| -------------------------------------------------------------------------------------------------------------------- | --- |
| Bold, italic, underlined, struck, code and quotes; `snake_case` stays; the list and the notices say it without signs | ✅  |
| Buttons and shortcuts put and take the signs, and can be undone                                                      | ✅  |
| Code with its language and colours, copied whole, never as HTML; its colours are downloaded with the first block     | ✅  |
| Enter inside an open block does not send it                                                                          | ✅  |
| `@` tells who was chosen, also in a muted group, and reading the conversation reads the notice                       | ✅  |
| `@everyone` tells the group; a name typed by hand of somebody who is not there tells nobody                          | ✅  |
| 375 px wide                                                                                                          | ✅  |

Found and fixed: a letter typed right after a button went to the wrong place, as the cursor moved one frame late.

## Round 148: end-to-end encryption of the chat

| Checked in `chat-encryption.e2e.mjs` (7)                                                                  |     |
| --------------------------------------------------------------------------------------------------------- | --- |
| Until the code is marked as saved there is no key; Grafito opened again does not ask for it               | ✅  |
| Not encrypted, and said so, until the other person opens the chat; then the database has no readable text | ✅  |
| Editing, answering, the notice with the chat closed and the search without accents                        | ✅  |
| Another browser reads nothing until the code is typed; a wrong one is refused                             | ✅  |
| Whoever joins a group reads what came before; when they leave the key changes                             | ✅  |
| A new code makes the previous one useless                                                                 | ✅  |
| A new key does not read what came before, reads what is new, and the others are told                      | ✅  |

Unit tests: a key or a text moved to another message, conversation, key or author does not open; the server refuses open text in an encrypted conversation, and keys for whoever is not in it.

Found and fixed: the button to unlock did nothing, as it was inside the label of its field.

## Round 149: copies of the chat

| Checked in `chat-backup.e2e.mjs` (2)                                                         |     |
| -------------------------------------------------------------------------------------------- | --- |
| The administrator of a group saves its 701 messages in two notes, the encrypted one readable | ✅  |
| A member asks, the administrator gets the notice and authorizes, and the member saves it     | ✅  |

Unit tests: who may in direct conversations, groups and channels, asking twice sends one notice, an authorization that has ended, a refusal, and who is asked when nobody runs the workspace.

## Round 150: security of the administration in submenus, and the search of a table

Antivirus, Subida de archivos, Cifrado, Clasificación and Limpieza automática each have their own page. The suites that go through them (`admin-tools`, `antivirus-limit`, `chat`, `classification`, `encryption`, `encryption-existing`) pass, and `table-tools` with the new search box.

## Round 151: moving columns, and moving and resizing the charts of a table

| Checked in `table-move.e2e.mjs` (4)                                                                       |     |
| --------------------------------------------------------------------------------------------------------- | --- |
| A column is dragged or moved from its menu; the click that ends a drag opens nothing and Escape leaves it | ✅  |
| Over MCP: columns by neighbour or position, charts added, changed, moved, resized and removed             | ✅  |
| A chart is dragged and resized with the pointer and with the arrow keys                                   | ✅  |
| At 390 px the charts go one under another, nothing overflows, and the width for wide windows is kept      | ✅  |

`table-tools` (4) and `table-columns` (5) pass too. In `encryption` and `encryption-existing` the restore of a copy did not pass in this round: the backup service of the test stack was not set up to encrypt its copies. The rest of both passes.

## Round 152: more charts, and tables to PDF

| Checked in `table-charts.e2e.mjs` (3), on a table of 3,001 rows                                                        |     |
| ---------------------------------------------------------------------------------------------------------------------- | --- |
| Columns, area, donut, heat map and points: what each says when it is pointed at, and as a table                        | ✅  |
| The editor offers what each chart can use, and says what is missing                                                    | ✅  |
| A PDF with only the charts, and another with two chosen columns in landscape and all the rows, in about 3 seconds each | ✅  |

Looking at them brought out, and fixed: names cut to the same letters under the columns, a heat map of one tone, and the colors of the dark theme on paper.

## Round 153: applications on the data of tables

| Checked in `app.e2e.mjs` (7), on a table of 20,000 rows                                                                                         |     |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| Created from the menu and designed by hand: chart, list, text, filter, pages and buttons                                                        | ✅  |
| Over MCP: read, pages added, changed, moved and removed; what is wrong is said and changes nothing                                              | ✅  |
| Going through pages and filtering, two tables at once; the sums match the database, no rows are asked for again and unused columns are not sent | ✅  |
| At 390 px nothing overflows and the pages go above                                                                                              | ✅  |
| Shared for reading: a table out of the share is not shown, and neither its name nor its data reach the browser                                  | ✅  |
| A change made meanwhile by someone else is not written over                                                                                     | ✅  |
| A copied folder has an application that uses the copied tables                                                                                  | ✅  |

With the 20,000 rows and four columns, the first page took 0.8 s (opening its folder included) and 1.1 MB before compression; it was 9.2 MB until the rows travelled without the names of their columns. Another page took 0.07 s and a filter on two tables 0.2 s, with no task over 50 ms holding up the page. `table-charts`, `table-columns`, `table-references`, `share-table`, `transfer-copy`, `table-tools` and `mcp` pass too.

## Round 154: moving inside a workspace, and the search that goes to the passage

| Checked in `workspace-move.e2e.mjs` (6), as a member who edits some of the folders              |     |
| ----------------------------------------------------------------------------------------------- | --- |
| A document, and several at once, dragged onto a folder; and onto the path, to go up             | ✅  |
| A folder with everything in it, from the tiles and from the list                                | ✅  |
| Refused: a name already there, a full folder, a laxer classification, and what may only be read | ✅  |

| Checked in `search-place.e2e.mjs` (4)                                                                  |     |
| ------------------------------------------------------------------------------------------------------ | --- |
| A PDF of 12 tall pages opens at the passage picked, and Ctrl+F goes to the match and not only its page | ✅  |
| A note opens at the passage, read or written; so do a PDF and a note that others share                 | ✅  |

## Round 155: small screens, the pages beside a PDF, and printing

| Checked in `view-and-print.e2e.mjs` (5), with the print dialog replaced                                  |     |
| -------------------------------------------------------------------------------------------------------- | --- |
| At 390 px a PDF starts within 140 px of the top (it was 298), and no button leaves the screen            | ✅  |
| The pages of a PDF follow the reading and go to theirs; closed they stay closed; on a phone they overlay | ✅  |
| Sheets of a PDF of 12 pages, a note with a diagram, a picture and an email                               | ✅  |
| A table with the columns chosen; a Word file makes its PDF in the editor                                 | ✅  |
| A shared note prints, and does not once its folder is «Restringido»                                      | ✅  |

The print dialog itself, a real printer, and Safari and Firefox were not checked.

`document-permissions.e2e.mjs` found that a shared document restored after a reload came back to the
front when its tree arrived, over the window opened meanwhile; it no longer does. Suites that change
the policy of classification must not run next to others, and several suites at once meet the limit
of requests per address (429), which looks like a desktop that never loads.

## Round 156: pictures of the chat without leaving it, and menus of its rooms

| Checked in `chat-pictures.e2e.mjs` (6)                                                                 |     |
| ------------------------------------------------------------------------------------------------------ | --- |
| A picture opens over the chat, in no other tab; arrows, keys, its real size, and downloading it        | ✅  |
| Before what is on screen: 160 messages back, the next picture is found, and its message gone to        | ✅  |
| At 390 px, with a swipe                                                                                | ✅  |
| The menu of a room from the list, its heading and its background; who does not run it cannot rename it | ✅  |
| Marked as read from the list, also on the server                                                       | ✅  |

`chat`, `chat-format` and `chat-backup` pass as before. Safari's long press gives no menu: there, the
button of the conversation does.

## Round 157: from a card to its row, and several rows at once

| Checked in `table-rows.e2e.mjs` (7), on a table of 200 rows                                       |     |
| ------------------------------------------------------------------------------------------------- | --- |
| Double click on the board, gallery and calendar, or Enter: the row, in sight and lit for a moment | ✅  |
| Chosen with their boxes, Shift and Ctrl; Esc lets them go                                         | ✅  |
| One value for all of them, saved with a line of history for each row that changed                 | ✅  |
| Copied, exported and duplicated: only the chosen ones, and without repeating an identifier        | ✅  |
| The menu of a row; several cards dragged at once; who only reads changes nothing                  | ✅  |

`table-columns`, `table-move`, `table-tools`, `table-references`, `share-table` and `everyday` pass.

## Round 158: the charts of a panel are chosen by what they look like

| Checked in `table-charts.e2e.mjs` (3), `table-tools.e2e.mjs` (4) and `app.e2e.mjs` (7)            |     |
| ------------------------------------------------------------------------------------------------- | --- |
| Nine examples with nothing of the table in them; one picked, its columns and its real drawing     | ✅  |
| Changed for another kind without losing what still fits; the same in the charts of an application | ✅  |

## Round 159: applications designed freely, on a canvas

| Checked in `app.e2e.mjs` (9) and `app-canvas.test.ts` (6)                                               |     |
| ------------------------------------------------------------------------------------------------------- | --- |
| Several tables chosen at once; a chart changes from one to another without starting again               | ✅  |
| Text written with the bar: headings, bold, a color and a list, and asterisks typed that stay asterisks  | ✅  |
| Dragged, resized by a corner, moved with the arrows, undone, sent behind; Escape leaves it where it was | ✅  |
| A component dragged from the grid lands where it is let go; the background; without a canvas and back   | ✅  |
| Over MCP: canvas and places read and written, one component changed alone, tables chosen                | ✅  |
| At 390 px one under another; printed, everything in its place                                           | ✅  |
| Shared, stale and copied applications as before, with the chosen tables renamed in the copy             | ✅  |

While something was dragged up, the canvas shrank and the page moved under the pointer; it keeps its
height until it is let go. The editor of text was checked in Chrome only, not in Safari or Firefox.

## Round 160: right button and more components in applications

| Checked in `app-parts.e2e.mjs` (5), `app.e2e.mjs` (9) and `app-canvas.test.ts` (9)                                |     |
| ----------------------------------------------------------------------------------------------------------------- | --- |
| Indicator, gauge, funnel, waterfall, treemap and 100% columns say what the rows add up to                         | ✅  |
| Chosen by hand with a goal; over MCP, what is missing is said (goal, split_by, a date)                            | ✅  |
| A slicer filters every card of its page without asking the server; a picture and a shape are kept                 | ✅  |
| Right button on a component, the canvas and the pages, designing and only looking; text fields keep the browser's | ✅  |
| Ctrl+C, Ctrl+V, Delete and Ctrl+Z                                                                                 | ✅  |
| At 390 px nothing sticks out, and there are no errors in the console                                              | ✅  |

A long press on a touch screen was not checked on a real device, nor were Safari and Firefox.

## Round 161: applications published with a link

| Checked in `app-publish.e2e.mjs` (6), `share-admin.test.ts` (9) and `form-limit.test.ts` (4)                                                                        |     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| Before publishing it tells the tables and columns that will be in sight, and no others                                                                              | ✅  |
| Without an account: pages, slicer, right button without anything that changes it, no errors in the console; at 390 px nothing sticks out                            | ✅  |
| Nothing else travels: hidden columns, what goes into a formula, its expression, the columns of the related table, unused tables, table names, ids of rows and owner | ✅  |
| A later change of design does not come out until it is published again, with the same link                                                                          | ✅  |
| Classified afterwards: the names of a related table go, a table says it cannot be seen, the application is closed; publishing is refused                            | ✅  |
| In the trash, expired, withdrawn or made private, the link does not open; a new one is another address; it is all in its activity                                   | ✅  |
| Whoever only edits it gets neither the button nor `publish_app`                                                                                                     | ✅  |
| Excluding a folder from public links ends the links of the applications inside, and only those                                                                      | ✅  |

Not checked: a workspace administrator publishing from the window, and Safari and Firefox.

## Round 162: video calls

| Checked in `calls.e2e.mjs` (14), `calls.test.ts` (7 and 22) and the recorder's own (`go test`, 6)                         |     |
| ------------------------------------------------------------------------------------------------------------------------- | --- |
| Called from the chat it rings, is answered, and both see and hear each other; whoever speaks is marked                    | ✅  |
| Chat with what is unread, also for whoever comes later; it is deleted at the end                                          | ✅  |
| Shared screen, large for the others; microphone, camera and hand with the keyboard                                        | ✅  |
| With the link one asks at the door; let in, muted, removed, and asking again after that                                   | ✅  |
| Recorded in a chosen folder, and in a workspace after whoever recorded closed the browser                                 | ✅  |
| Without space it does not start; when it runs out it stops and what there is is kept; lost parts, recorder silent or busy | ✅  |
| LiveKit started again in the middle: the call comes back by itself and the recording is kept                              | ✅  |
| A second device takes the call over; minimizing does not hang up, closing does                                            | ✅  |
| Without permission for the camera and the microphone it says so and enters all the same                                   | ✅  |
| At 390 px every button is in sight; full calls and too many calls are told                                                | ✅  |

Load (`calls-load.mjs`): six calls at once, 48 people sending and watching, two recordings.

| Request       | p50 / p95 without calls | p50 / p95 with calls |
| ------------- | ----------------------- | -------------------- |
| Sign-in page  | 9.8 / 16.7 ms           | 14.5 / 26.0 ms       |
| List of notes | 14.2 / 22.3 ms          | 19.8 / 35.6 ms       |
| Health        | 6.4 / 8.9 ms            | 9.2 / 16.4 ms        |

No request failed. LiveKit took 1.7 cores and 216 MB, the recorder 0.2 and 61 MB. The people came from
LiveKit's load tool on the same computer, which is part of the difference.

Only Chrome was checked, with its invented camera and microphone: not Firefox, Safari, a real phone, a
network that blocks UDP nor a call of 100 people.

## Round 163: the look of the video calls

| Checked in `calls.e2e.mjs` (15) and by looking at captures at 1280 and 390 px                                                       |     |
| ----------------------------------------------------------------------------------------------------------------------------------- | --- |
| The start and the look before entering take the whole window, with the name of the call and who is in it                            | ✅  |
| Of two, the other person fills the call and one's own picture floats; tiles and whoever speaks are chosen in «Vista» and remembered | ✅  |
| The bar has names under its buttons; the microphone and the camera, an arrow with their devices                                     | ✅  |
| On a phone the bar is one row, and the rest is in «Más»                                                                             | ✅  |

## Round 164: a general review looking for bugs

How it was done, so nobody reads more into it than there is:

- The 66 browser suites were run on the test stack, each at least once along the round. They were
  not all run again on the last build: only those of what had changed.
- A script went through every place of the start menu and every page of the account and of the
  administration, in Spanish and English, at 1280 and 390 px, looking for errors in the console and
  the network, things cut off, buttons without a name and texts not translated. It also made one
  document of each kind at both sizes. That is a script and its captures, not a person using every
  function by hand.
- The rest came from reading the code of each area. Something counted as a bug only once a test or
  the browser had shown it.

What was wrong, each with its own commit:

| Area                     | What was fixed                                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tables                   | A formula on one that fails; commas inside quoted headings; `redondear`; `hoy()` in the local date; a cell with characters that cannot be kept; a row changed through the API halfway                                              |
| Forms                    | One address that insisted closed the form to everybody                                                                                                                                                                             |
| Notes, folders and trash | Links with spaces when renaming; a change still being written; folders moved or deleted at once; an old list that emptied what had been restored; copying a heading                                                                |
| Drawings and LaTeX       | Two people at once covered what the other had saved; leaving LaTeX unsaved                                                                                                                                                         |
| Files                    | WebDAV renaming only the capitals, or refusing a move; uploads with an overloaded antivirus; retention deleted what a table or an application was using                                                                            |
| Office on a phone        | The button for the details covered the one that starts editing                                                                                                                                                                     |
| Sharing, organizations   | Shared folders and links at once; an organization with documents could be deleted                                                                                                                                                  |
| Mail and calendar        | Searching a whole address or the name of a file; a mark changed while the one before was being written; a daily event that lasts years                                                                                             |
| Graph and MCP            | A late write missing in the graph; `delete_portfolio`; texts, charts and shared folders at once                                                                                                                                    |
| Copying                  | Without HTTPS nothing was copied: rows of a table, links, Git keys, recovery codes, code of the chat                                                                                                                               |
| Sign-in, administration  | A session that could not be read for a moment showed the sign-in; without a connection its forms, and those of mail accounts and administration, stayed busy; the activity log and some errors came out half translated in English |
| Backups                  | What an interrupted copy leaves was copied and restored as if it were a file                                                                                                                                                       |
| Video calls              | Firefox did not reach the server with a VPN or several networks                                                                                                                                                                    |

New in the same round:

| Checked                                                                                                                | Where                                                         |     |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --- |
| Downloading from a workspace: one document, a folder or a selection, if whoever runs the folder lets people            | `workspace-permissions.e2e.mjs`, `workspace-download.test.ts` | ✅  |
| Columns dragged by their header, with the mouse and with a finger; the mouse also in Firefox 162                       | `table-move.e2e.mjs`                                          | ✅  |
| Search box, selectors, periods, cards, links and clearing the filters in applications                                  | `app-parts.e2e.mjs`                                           | ✅  |
| A dashboard, or an application, made from the columns, also with `create_table_dashboard` and `create_app_from_tables` | `app-parts.e2e.mjs`, `mcp.e2e.mjs`, `propose.test.ts`         | ✅  |
| A call between Firefox 162 and Chrome                                                                                  | `calls.e2e.mjs`                                               | ✅  |

The copies were tried with a folder of their own, because the usual one of the test stack kept
files encrypted with other passwords. `encryption-existing.e2e.mjs` failed twice before passing: once
for the size of what the copies print, and once because thousands of deletions left by other tests
were in the queue before its own. For the last run those were put off until the next day.

Failing for the computer it ran on, not fixed: `table-charts.e2e.mjs` allows 30 s for its PDF and
Chrome took 60 s there to finish any download made in the page, also from a blank one.

Not checked: Safari, a real phone, a real network with a VPN (Firefox was tried with the networks of
one computer), mail with real providers, the load of rounds before (`load.mjs`, `scale.mjs`,
`calls-load.mjs`) and the server in use.

## Round 165: connecting an account from the mail window

The window without an account, empty on purpose since round 54, now says so and has a
**Conectar una cuenta** button. `mail.e2e.mjs` whole, and `npm test`.

| Checked                                                                                    | Result |
| ------------------------------------------------------------------------------------------ | ------ |
| The button opens Cuenta → Cuentas de correo, also with the Account open in another section | ✅     |
| Once the account is connected, the mail shows on coming back to its window                 | ✅     |
| In Spanish at 1280 px and in English at 390 px, no console errors                          | ✅     |

## Round 166: working together in a workspace

`work-together.e2e.mjs` is new: a workspace with whoever runs it and a member who edits one folder.

| Checked                                                                                                    | Result |
| ---------------------------------------------------------------------------------------------------------- | ------ |
| A folder of the Carpeta Personal moved to a workspace: contents, permissions inside, its public link ended | ✅     |
| A note dropped on the workspace's window asks first; where one only reads, it cannot be moved              | ✅     |
| An application of one's own from a table that one may only read; without access, it stops showing the data | ✅     |
| Who has a table open, viewing or editing, in the heading; gone on closing it                               | ✅     |
| A pinned column stays while the others scroll, and is saved for everybody                                  | ✅     |
| The same in a Word document open in Collabora, and it fits at 390 px                                       | ✅     |
| Who may write in the channel: everybody, one person, without attaching; told at once (also `chat.test.ts`) | ✅     |

Someone whose access was taken away with the document open stayed in the heading for 45 s, because the
server also refused that they left: fixed. Run again, all passing: the unit tests, and in Chrome
`live-editing`, `share-table`, `transfer-copy`, `chat`, `chat-encryption`, `calls`, `mcp`, `app`,
`app-parts`, `app-publish`, `table-columns`, `table-move`, `workspaces`, `workspace-move`,
`workspace-permissions`, `document-permissions`, `view-and-print`, `office-new` and `office-reopen`.

Not checked: Firefox and Safari.

## Round 167: federation, phase 1

Only the foundations: no installation connects to another yet. Unit tests in `tests/domain/federation`
and `tests/server/federation` (21), and the built image with a throwaway Postgres 16:

| Check                                                                                                                 | Result |
| --------------------------------------------------------------------------------------------------------------------- | ------ |
| Without `FEDERATION_MODE`: no identity, key or event, nothing in the log, its routes are 404                          | ✅     |
| `FEDERATION_MODE=nodo` stops the server on starting, and says which values are valid                                  | ✅     |
| Two replicas starting at once on an empty database have the same identity; also after a restart                       | ✅     |
| The same database without its key file: it says it cannot act as that instance, makes no other key, and Grafito works | ✅     |

Not checked: the browser suites, since no screen changed.

## Round 168: federation, phase 2

A Hub and nodes A, B and C, each with its own network, database and secrets, joined through their
screens in Chrome and by TLS with an authority made for the test: `tests/federation/federation.e2e.mjs`
(12). Hub and node in one process: `tests/server/federation/trust.test.ts` (22).

| Check                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------ | ------ |
| A, B and C join; both screens show the same fingerprint; what is delegated and the approval arrive                 | ✅     |
| A code used, expired, cancelled, invented, or used by two at once; a private network or certificate nobody allowed | ✅     |
| A false Hub: nothing is linked, and it never receives the secret                                                   | ✅     |
| Revoked on the Hub: the node knows it on its next call, keeps its data, and comes back only with a new code        | ✅     |
| With the Hub stopped the node works and suspends it at once; the Hub learns it later                               | ✅     |
| Database and keys of C copied and started elsewhere: both stop. A database restored without its key: not the node  | ✅     |
| Lost and late answers are not taken for copies; four replicas send one heartbeat                                   | ✅     |
| Keys changed on both sides, at once too; a node restarted that nobody visits calls by itself                       | ✅     |
| From A there is no way to B; the routes are 404 outside a Hub; no private key in the databases or logs             | ✅     |
| Without `FEDERATION_MODE`: no section in the administration, no row, no line in the log, no console errors         | ✅     |
| `docker-compose.hub.yml` starts with four containers; its backup, restored in new volumes, is the same instance    | ✅     |

The bench found that a Hub and a node that changed their keys at the same time stopped understanding
each other: fixed, every answer now says how the key of the Hub follows from the one the node knows.

A Hub restored from an old backup takes its nodes for copies, and they have to be linked again: known,
for phase 6. Not checked: Firefox and Safari, `podman-compose`, many nodes, and the mail suite, though
its HTTPS client (`src/server/mail/web.ts`) moved to `src/server/pinned-request.ts`; the bench uses it.

## Round 169: federation, phase 3

What nodes report, its summaries, alerts and retention. The same bench with a backup container for A
(`tests/federation/federation.e2e.mjs`, 14, in Chrome), `tests/server/federation/status.test.ts` (12),
`tests/domain/federation/report.test.ts` (5), and a simulated day, `tests/federation/day.ts`.

| Check                                                                                                                                       | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| People, database size and memory on the Hub are those of A's own database and server; A's screen shows what it sent                         | ✅     |
| Not known is "Sin datos" and not delegated "No delegado", on both screens; neither is a zero nor opens an alert                             | ✅     |
| Undelegated sections never leave the node, also when withdrawn while it measures; nothing before the approval or suspended                  | ✅     |
| Offline opens after its limit and not before, rings the bell once and ends by itself; a Hub just started does not take everybody for silent | ✅     |
| A service down shows at once and rings after three minutes; suspected copy, node to approve, disk, key, old or failed backup                | ✅     |
| 100 nodes for a day against Postgres 16: 144,000 reports, 100 rows of state, 2,400 hours, 100 days, 792 KB, 47 s                            | ✅     |
| The backup containers write down database, files and check, good and failed; the hour of the last good one stays                            | ✅     |
| `docker-compose.hub.yml`: backup and restore in new volumes is still the same instance                                                      | ✅     |
| Without `FEDERATION_MODE`: no section, no rows, no line in the log, no console errors                                                       | ✅     |

Two waits of the bench were too short and failed once each before this run: a node that found the Hub
away tries again after waits that double, and a Hub just started waits for the limit before it takes
anybody for silent.

The 100 nodes write to the Hub's tables directly, without the network or signatures. Not checked:
Firefox and Safari, `podman-compose`, a real disk of files filling up, and the mail suite.

## Round 170: federation, phase 4

What the Hub asks: queries, orders, local approval and operators. `tests/federation/operations.e2e.mjs`
(9, in Chrome) on the bench with two replicas of the Hub and Redis, `tests/federation/federation.e2e.mjs`
(14) again, and in `tests/server/federation/`, on PGLite, `remote.test.ts` (31), `work.test.ts` (16) and
`rights.test.ts` (8). The rules of people and roles had 8 tests of their own before they were moved
(`tests/server/admin-accounts.test.ts`).

| Check                                                                                                                               | Result |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Every operation of the registry is refused without its delegation, also when the Hub believes it has it                             | ✅     |
| Nothing above the ceiling: administrators, their roles and permissions, emails, passwords, people of organizations not delegated    | ✅     |
| A lost answer, a repeated order or two replicas at once: the effect happens once; one that was cut is "unknown" and is not repeated | ✅     |
| A query is answered whichever replica of the Hub has the node's request, and leaves nothing in the database                         | ✅     |
| Approval: the node sees who asks and exactly what changes; approved it is done, refused it is not, and the Hub says so              | ✅     |
| An operator sees and asks only what was assigned; nobody assigns themselves; only system administrators give these permissions      | ✅     |
| Revoked with an order waiting: it is not done                                                                                       | ✅     |
| Storage (design, 19.2): 5,000 documents and 5.49 GB in A; the Hub grew 0.22 MB, the same with A as with B, and has 0 marks          | ✅     |
| Without `FEDERATION_MODE`: no section, no permissions, no rows, no line in the log, no console errors                               | ✅     |

The marks were in names, text, files, versions, mail, chat and the name of a person whom the Hub did
show. They were looked for as they are, in hexadecimal, base64 and gzip, in the Hub's database and its
files, a dump, Redis, the logs and the temporary folders of its containers. The search was tried first
with samples it had to find. Documents were written straight to A's database, so their text was not
indexed by Grafeno, and A had no MinIO.

Not checked: Firefox and Safari, a proxy of others in front of the Hub, mail of access to a person
created from the Hub on a real server, and the mail suite.

## Round 171: federation, phase 5

Policies. `tests/federation/policies.e2e.mjs` (8, in Chrome) on the bench, where A decides rule by rule, B
lets them apply and C does not delegate them; `federation.e2e.mjs` (14) and `operations.e2e.mjs` (9)
again. In `npm test`, on PGLite: `tests/server/federation/policies.test.ts` (17) and `settings.test.ts`
(4), and `tests/domain/federation/policies.test.ts` (6).

| Check                                                                                                                                  | Result |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A weaker policy changes nothing; of several, and against the local setting, the strictest counts                                       | ✅     |
| Withdrawn or refused, what each node had counts again, also if its administrator changed it meanwhile; its settings were never written | ✅     |
| An older version, the same version with another text, another signer, another Hub: not taken                                           | ✅     |
| Password length and token life say that Grafito cannot apply them; encryption, backups and document retention are only checked         | ✅     |
| The antivirus is not turned on where it does not answer, and is not turned off if it stops answering                                   | ✅     |
| An exception: asked for on the node, given on the Hub, over on its day, taken back; a node cannot give itself one                      | ✅     |
| The administrator of a node cannot save less than an accepted policy; what the Hub closes does not overwrite their choice              | ✅     |
| Leaving, revoked or no longer delegating: what held stays as local settings                                                            | ✅     |
| Only `federation.policies` writes, assigns and answers exceptions; on the node, only `federation.delegate` decides                     | ✅     |
| Without `FEDERATION_MODE`: no section, no rows, no line in the log, no console errors                                                  | ✅     |

Not checked: Firefox and Safari, a real ClamAV behind a policy, and two replicas of a node with policies.

## Round 172: federation, phase 6

The light Hub, its load and its recovery. `tests/federation/light.e2e.mjs` (7, in Chrome) and
`load.e2e.mjs` (4), both on `docker-compose.hub.yml` as it is installed; `federation.e2e.mjs` (14),
`policies.e2e.mjs` (8) and `operations.e2e.mjs` (9) again. In `npm test`, on PGLite:
`tests/server/federation/recovery.test.ts` (9) and `tests/domain/federation/light.test.ts` (3).

| Check                                                                                                               | Result |
| ------------------------------------------------------------------------------------------------------------------- | ------ |
| Four containers. Administration and account open with no error in the console; what asks for documents is not shown | ✅     |
| Uploads, WebDAV, MCP, the API and server functions about documents are refused with the reason                      | ✅     |
| Restored on the same server, after both sides changed their key: it notices, and the node goes on                   | ✅     |
| Restored on another server without its key: the recovery code gives it another, and the node goes on                | ✅     |
| A wrong code does nothing; an old use of the right one brings no key back; a node takes one code, once              | ✅     |
| After restoring, the second copy of a node is still noticed; what was revoked or taken for a copy before it stays   | ✅     |
| `grafito-backup now` failed on a light Hub, which has no storage of files: corrected                                | ✅     |
| Opening its administration waited 3 s for services it does not have: corrected, 0.3 s with 100 nodes                | ✅     |
| 100 simulated nodes at their usual pace: 12% of one core, 247 MB, heartbeats in 15 ms                               | ✅     |
| Restored with 100 nodes: all of them back, in 8 s when they call at once                                            | ✅     |
| Without `FEDERATION_MODE`: no section, no rows, no line in the log, no console errors                               | ✅     |

The figures are in section 6.3 of [FEDERATION-DESIGN.md](docs/FEDERATION-DESIGN.md).

Not checked: Firefox and Safari, a real server of 2 processors, 100 nodes over a real network, and a restored
disk image (its button is, in `npm test`).

## Round 173: federation, phase 7

People of one instance in another. `tests/federation/people.e2e.mjs` (9, in Chrome), on the bench with a name for
each instance (`people.yml`); `federation.e2e.mjs` (14), `policies.e2e.mjs` (8), `operations.e2e.mjs` (9) and
`light.e2e.mjs` (7) again. In `npm test`, on PGLite: `tests/server/federation/people.test.ts` (18), with a Hub and its
nodes in one process, and `guests.test.ts` (10), which calls the functions of the screens.

| Check                                                                                                                         | Result |
| ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| Introduced by the Hub and accepted on both sides, with the same fingerprint on both screens; either half alone does nothing   | ✅     |
| From B to the sign-in of A and back: asked the first time, waits, is approved and is in. The token is in no address asked for | ✅     |
| False tokens: another key, that of the Hub, another type, instance, journey or browser, late, too long, or used before        | ✅     |
| Two people with the same name and email in A and C are two in B, and the account of B with that email is not touched          | ✅     |
| Of every permission there is, the role of the guests takes only those of the list, also written straight in the database      | ✅     |
| No token, no form, no workspace to run, no other name, no other way in; they find only who shares something with them         | ✅     |
| Deleted at A, without the permission or tired of it: out of B by itself. Closed on B: at once                                 | ✅     |
| After 8 hours they are out, however the session is used                                                                       | ✅     |
| A link to a file that a guest had open: refused when their visit ends, and when the document is taken back                    | ✅     |
| The Hub puts another key in a card, or ends a visit with its own: B takes neither                                             | ✅     |
| A changes its key and people go on; with one that does not follow, nobody until B compares it                                 | ✅     |
| Without the introduction, with A revoked, or a day without the Hub, nobody comes in                                           | ✅     |
| Without `FEDERATION_MODE`: no button, no permission, no rows, no console errors                                               | ✅     |

Not checked: Firefox and Safari, three real servers with their own domains, and an external provider at the home. The hours
were moved in the database, not waited for.

## Round 174: federation, phase 8

Sharing between instances. `tests/federation/sharing.e2e.mjs` (11, in Chrome), on the bench with A, B and C, where C runs
the image of Phase 7; and again `people.e2e.mjs` (9), `federation.e2e.mjs` (14), `policies.e2e.mjs` (8),
`operations.e2e.mjs` (9), `load.e2e.mjs` (4) and `light.e2e.mjs` (8, one of them new: a light Hub receives). In `npm test`, on PGLite:
`tests/server/federation/outside.test.ts` (8), that calls the functions of the screens, and `offers.test.ts` (14), with a Hub
and its nodes in one process.

| Check                                                                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Somebody of A who was never in B: notice, list, sign-in, approval, and ends in the document. The owner is told their name                                          | ✅     |
| A user that does not exist, one without the permission and one that is there: the same to B, down to the length of what A says                                     | ✅     |
| A folder with the four levels, given to the person, to their organization and in a workspace: 19 ways to a document, reading, plus writing, notices and signatures | ✅     |
| Restringido stays closed from the screen, a policy of the Hub and the setting written by hand; a setting of before keeps the rest                                  | ✅     |
| Without the permission: nobody of another instance is listed or added, by the dialog, the chat, MCP nor with their id                                              | ✅     |
| Another one of A, somebody of C with the number of the offer, or the same one twice: nothing is given                                                              | ✅     |
| False letters: another key, instance, offer or seal, old, or handed over again after a withdrawal                                                                  | ✅     |
| 500 shares with A stopped, so that the letters wait at the Hub: no mark of a title, user or text in its database, its logs nor inside the letters                  | ✅     |
| With the Hub stopped: what was shared opens; classified or revoked, the tree and a link to a file already open are refused                                         | ✅     |
| C, of Phase 7: it signs in as before, and **Compartir** says that it has to update                                                                                 | ✅     |
| The key of A changes with a letter on its way: it arrives, sealed again                                                                                            | ✅     |
| Without `FEDERATION_MODE`: no field, permission, column nor section                                                                                                | ✅     |

Not checked: Firefox and Safari, three real servers with their own domains, and an Office document open in its editor at
the moment of the withdrawal (that its next request is refused is, in `npm test`).

## Round 175: federation, phases 7 and 8 on two real machines

A server on the internet, behind Cloudflare, as Hub, and a new Grafito on a Windows PC as its node, at `http://localhost`.
By hand, in the browser.

| Check                                                                                                     | Result |
| --------------------------------------------------------------------------------------------------------- | ------ |
| Link, comparing fingerprints, and introduction of the two                                                 | ✅     |
| From the PC to the server: a folder arrives, is withdrawn in 4 s, is shared again and opens               | ✅     |
| From the server to the PC: it arrives within its minute, and opens with the account of the PC             | ✅     |
| That account reads the folder and has nothing to write with; of the rest of the server, it sees nothing   | ✅     |
| Withdrawn by the server: refused by its link in the same minute, and gone from the list of the PC in 43 s | ✅     |
| The PC stopped: the Hub warns 185 s after the last contact, and closes the warning when it is back        | ✅     |

Found there, and corrected:

- In **Compartidos conmigo** of the desktop, what comes from other instances was under an empty screen. The bench only
  looked at `/shared`; now it looks at both.
- People of other instances could be turned on without a name, and then the Hub never introduced the instance. Now it asks
  for the name.
- Who only visits was shown the sample of a new account.

Then **Compartidos conmigo** got a tab for each instance: `sharing.e2e.mjs` (11) and `light.e2e.mjs` (8) again, in Chrome.

## Round 176: a failure stays where it happens

After an update, a tab from before asked for a file that the server no longer had, and the error took the whole desktop.
`tests/e2e/failures.e2e.mjs` (3), in Chrome, and `npm test`.

| Check                                                                                                    | Result |
| -------------------------------------------------------------------------------------------------------- | ------ |
| The code of **Videollamadas** answers 404: its window says so, and the desktop and other windows stay    | ✅     |
| **Recargar la página** with the server away: it does not reload, and says why; with it back, it recovers | ✅     |
| **Exportar imagen**: Escape closes it at once, after cancelling the file dialog and after copying        | ✅     |
| "Tipo de flecha" in the drawing, and one file, folder, document or row in singular                       | ✅     |

The file dialog of the system is stood in for: the browser is told that the person cancelled it. Not checked: Firefox and
Safari. The welcome of Calc keeps a sentence in English: the Spanish of Collabora 26.04.6.2 does not have it.

## Round 177: federation, phase 9: search between instances

A Hub and instances A, B and C, each with its own search engine, in Chrome (`tests/federation/search.e2e.mjs`, 11). With C
of before this phase, 10. Also the benches of sharing (11), people (9) and the light Hub (8), and `npm test`.

| Check                                                                                                     | Result |
| --------------------------------------------------------------------------------------------------------- | ------ |
| Somebody of A finds at B what is shared with them, behind 60 better matches that are not                  | ✅     |
| Of a folder with the four levels, only Público and Interno are found                                      | ✅     |
| Typing sends nothing to B; the button and Enter do, with the words in the body                            | ✅     |
| A result opens in its document at B, with a session there and without one                                 | ✅     |
| **Todas**: B answers with the engine of C stopped, with C stopped, and without the Hub                    | ✅     |
| An answer in HTML, of more than 64 KB, of another shape, or that never comes, is told and does no harm    | ✅     |
| Classified or withdrawn at B, the next search does not find it, with the same pass                        | ✅     |
| The page still cannot call another address; another site gets no permission to read                       | ✅     |
| The words are not in the database of the Hub nor of A, in the logs of any of them, nor in the record of B | ✅     |
| An instance of before has no tab, and the rest goes on                                                    | ✅     |
| Eleven kinds of bad pass get the same refusal, and a pass does not sign in (PGLite)                       | ✅     |

Not checked: two machines with home on the internet and the other on a local network, Firefox and Safari.

## Round 178: what is signed is seen, and a paused file goes on

Signing with a PNG on a dark background stamped nothing: the background was taken for paper and the whole image became
transparent, while the request read "Firmada". `tests/e2e/signature-seen.e2e.mjs` (3) and `share-changes.e2e.mjs` (3) are
new; also `uploads` (4), `signature-copy` (5), `pdf-signatures`, `failures` (3), `everyday`, `live-editing`, in Chrome, and
`npm test`.

| Check                                                                                                                                      | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| The app's icon signs a one-page PDF of Writer: its pixels are in the rectangle, centred, and nothing beside                                | ✅     |
| The same after opening it again, and in the file downloaded, seen in Chrome's own viewer                                                   | ✅     |
| Strokes too faint to tell from their paper keep it; a blank image is refused, here and at the server                                       | ✅     |
| Who signed already is shown as **Ya firmó** and cannot be chosen, on the copy and on the original                                          | ✅     |
| The error of a rectangle goes when it is cancelled; "1 firmada" and "1 pendiente"                                                          | ✅     |
| A file of 40 MB paused at 40 % goes on from there: each of its five parts is sent once, and the bytes match                                | ✅     |
| Cancelling after a pause tells the server to forget the parts                                                                              | ✅     |
| A note open for reading can be edited as soon as its owner allows it; both write at once and nothing is lost                               | ✅     |
| Taken back while open, it closes, what is typed does not arrive, and it is no longer among what is shared                                  | ✅     |
| The same between two instances (`tests/federation/sharing.e2e.mjs`), once their role in B may edit; before that, **Editar** is not offered | ✅     |

Not checked: Firefox and Safari. A PDF signed before with an image like that one stays without its mark: its owner rejects
the signature and it is signed again.

## Round 179: reading at another instance with an assistant

Phase 10 of the federation. `tests/server/federation/agents.test.ts` (8), `tests/server/mcp/visitor.test.ts` (8) and
`tests/federation/agents.e2e.mjs` (9, Chrome and Claude Code 2.1.345) are new. Also the benches `people`, `sharing` and
`search`, and `npm test`.

| Check                                                                                                                     | Result |
| ------------------------------------------------------------------------------------------------------------------------- | ------ |
| Off at first: the visitor sees nothing of it and cannot make a key                                                        | ✅     |
| On, they make one in **Cuenta**, that is shown once; on a phone it fits                                                   | ✅     |
| With it they list, search and read a note; of the four levels, only those that both columns allow                         | ✅     |
| Five tools, by name: each of the others is refused, also when the role may write                                          | ✅     |
| The key does not open `/api/mcp`, REST, WebDAV or a session; a personal token does not open this door; nor does a page    | ✅     |
| Revoked, ended, eight days without a visit, closed, without the second factor, or a day without the Hub: the same refusal | ✅     |
| Everything comes marked as of another institution, titles too                                                             | ✅     |
| Neither the Hub nor A has the questions, the documents or the key; B does not have the questions                          | ✅     |
| With the Hub stopped it goes on; turning it off ends the keys; whoever shares is told                                     | ✅     |
| What is shared is found behind 150 better matches that are not, also with `/api/mcp`                                      | ✅     |
| A table does not show rows of another that is closed to agents, also with `/api/mcp`                                      | ✅     |

Also by hand, between two machines: Claude Code, in a conversation, listed, read and searched a shared PDF at an instance on
the internet, and had no way to write.

Not checked: an assistant that connects from the cloud of its provider.

## Round 180: a long file, whole

Of each document only the first 24,000 characters were searched, and read by assistants: some ten pages of a PDF. Now
1,000,000 are searched, and an assistant reads up to 5,000,000. `tests/server/whole-text.test.ts` (5),
`tests/server/search-slow.test.ts` (1) and `tests/e2e/long-text.e2e.mjs` (3) are new; also `search-place`, `mcp`, `no-ocr` and
the federation benches `search` and `agents`, in Chrome, and `npm test`.

| Check                                                                                                            | Result |
| ---------------------------------------------------------------------------------------------------------------- | ------ |
| A phrase on page 200 of a PDF is found, and opens on that page                                                   | ✅     |
| An assistant finds it and reads to the end; in a PDF of 500 pages it goes on past what is indexed, without a gap | ✅     |
| The update indexes again only what had been cut, and what was found before is found meanwhile                    | ✅     |
| A search that Grafeno does not answer in time says it is unavailable, and not that there is nothing              | ✅     |

Measured on a PC, each document of 1,000,000 characters: 0.13 s to index, and 2 to 3 ms a page to take the text out of a PDF.
A search that matches 40 documents of 900,000 characters takes 0.55 s, and others wait 76 ms at most. The first one after they
are written took 4 s, with 1.7 million different words among them, more than real texts have. Grafeno used some 3 MB of memory
for each MB of text.

## Round 181: folders

`tests/server/folder-color.test.ts` (3) and `tests/e2e/folders.e2e.mjs` (6) are new, with a test more in `share-pack` and in
`workspace-move`; also `npm test`. In Chrome, with files dragged as the browser itself hands them over.

| Check                                                                                                                                | Result |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Files dragged over the desktop, a folder's window, its bar, its list or an icon: a dashed area says where they go, and they go there | ✅     |
| A folder takes a colour from its menu, with the pointer or the keyboard, and another session sees it                                 | ✅     |
| An older browser that does not send the colour does not erase it; a copy keeps it                                                    | ✅     |
| In a workspace, only whoever may edit the folder gives it a colour, and all see it                                                   | ✅     |
| A name of 150 characters without spaces does not widen the share dialog, on a phone either                                           | ✅     |

## Round 182: hearing at home, and talking with another instance

`tests/server/federation/talk.test.ts` (8) and `tests/federation/talk.e2e.mjs` (12) are new, with a test more in
`federation/guests`; also `npm test`. In Chrome, with a Hub and instances A, B and C, each with its own database.
`search.e2e.mjs` (11) and `sharing.e2e.mjs` (12) were passed again.

| Check                                                                                                                          | Result |
| ------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Somebody who never came is invited, gets a notice at home, comes, and both write encrypted                                     | ✅     |
| A user that does not exist looks the same to whoever invites; without the permission nobody invites; taken back, opens nothing | ✅     |
| Nothing is asked of the other instance until the person chooses it; of two pages open, one asks                                | ✅     |
| With the page of B closed, a message is told at A in less than 3 seconds, with who and how many and never the text             | ✅     |
| Listening does not show the person as connected, and the pass of the search does not serve for it, nor the other way round     | ✅     |
| It goes on with the Hub stopped, and after B restarts                                                                          | ✅     |
| With 200 questions held, B answers its own people as before, and the next ones are told to come later                          | ✅     |
| Without the chat, or closed, nothing more is told                                                                              | ✅     |
| Whoever is of another instance makes no groups, and calls only from a conversation                                             | ✅     |
| The text is in no database nor log, and the names of people are not in the Hub                                                 | ✅     |
| An instance of before (`c82b136`) is told apart, and goes on as it was                                                         | ✅     |

## Round 183: calendars between instances

`tests/server/federation/calendar.test.ts` (5) and `tests/federation/calendars.e2e.mjs` (10) are new; also `npm test` (1052). In Chrome, with a
Hub and instances A, B and C, each with its own database, one person in Lima and the other in Madrid. `talk.e2e.mjs` (12) was run again.

| Check                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------ | ------ |
| A calendar is shared with somebody who never came: a notice at home, and it is theirs when they come               | ✅     |
| Without the permission it is not shared outside; one shared before stays, and is not made more                     | ✅     |
| Nothing is asked of the other instance until the person chooses it                                                 | ✅     |
| Its events show next to one's own by week, month and year: with hours in two time zones, of all day, and repeating | ✅     |
| The description does not come, and no title is in the databases of A and the Hub, nor in the logs                  | ✅     |
| It opens there on its day; a copy goes to one's own calendar                                                       | ✅     |
| What changes at B is seen at A; what is hidden stays hidden after opening it again                                 | ✅     |
| With the Hub stopped it goes on; with B stopped its group says so, and the rest is seen                            | ✅     |
| No longer shared, or without the calendar for that role, it goes from the screen                                   | ✅     |
| On a phone nothing is wider than the screen                                                                        | ✅     |
| An instance of before (`c82b136`) is told apart, and goes on as it was                                             | ✅     |

## Round 184: calls between instances

`tests/federation/calls.e2e.mjs` (9) is new, with two tests more in `tests/server/calls.test.ts` and two in
`tests/server/federation/talk.test.ts`; also `npm test` (1056). In Chrome with an invented camera, with a Hub, instances A, B and
C, and the real LiveKit at B. `sharing.e2e.mjs` (12), `search.e2e.mjs`
(11), `talk.e2e.mjs` (12) and `calendars.e2e.mjs` (10) were run again, and `calendar.e2e.mjs` and `calls.e2e.mjs` of `tests/e2e`.

| Check                                                                                                            | Result |
| ---------------------------------------------------------------------------------------------------------------- | ------ |
| A call of B rings at A, with only the page of A open: in 2 s or less                                             | ✅     |
| **Rechazar** tells who calls; when they hang up it stops ringing                                                 | ✅     |
| **Contestar en Sede B** ends in the call, with picture and sound at both sides, and it does not ring again there | ✅     |
| With the link, somebody of C signs in with their instance and waits at the door                                  | ✅     |
| A recording that starts while they wait: they are asked before they enter; whoever comes later sees it before    | ✅     |
| Closed by B in the middle, they are out of the call in 0.4 s                                                     | ✅     |
| With the media ports out of reach it is said before entering                                                     | ✅     |
| The people of one instance take half of the places at most                                                       | ✅     |
| Neither the call nor who calls is in the databases of the Hub, A and C, nor the call in the logs                 | ✅     |
| An instance of before (`bd264de`) goes on hearing of messages, and nothing rings                                 | ✅     |

The recording was written by hand in the database: the bench has no recorder.

## Round 185: updates between instances, and newer data

`tests/domain/federation/updates.test.ts` (5), `tests/server/federation/updates.test.ts` (6), `tests/scripts/image-digests.test.mjs` and
`tests/federation/updates.e2e.mjs` (8) are new; also `npm test` (1068). In Chrome, with a Hub and instances A and C, and the production image.
`federation.e2e.mjs` (14), `operations.e2e.mjs` (9) and `policies.e2e.mjs` (8) were run again.

| Check                                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------------------------ | ------ |
| Over a database with a migration it does not know, the production image answers 503 to everything, sign-in included      | ✅     |
| It says why in the log, the mail process ends with the same reason, and the database is the same as before, byte by byte | ✅     |
| The Hub asks only whoever delegated it, and A sees the version, the last day and that it is urgent                       | ✅     |
| It waits for approval also when the delegation says otherwise, and is not approved without a day                         | ✅     |
| Refused: the same version, an older one, a date too far, one field more, and what is no longer delegated                 | ✅     |
| The plan at A says what is missing, and the Hub sees the day; moved, dropped, late and done are seen too                 | ✅     |
| Somebody without administration reads when it will stop, and closes it; at 375 px nothing is wider than the screen       | ✅     |
| A stopped and started with a later version: done at both sides, by itself                                                | ✅     |
| An instance of before (`b7b51f7`) neither gets the request nor breaks                                                    | ✅     |

The later version is this build with another number. The job that adds the digests to a release runs only with the next one: its
script was tested with the real compose file.

## Round 186: the number of a conversation

`tests/e2e/chat-encryption.e2e.mjs` (10, three new) and `tests/domain/chat-crypto.test.ts` (5, two new); also `npm test` (1070). In
Chrome, with two people in browsers of their own. `chat.e2e.mjs` (18), `chat-backup.e2e.mjs` (2) and `talk.e2e.mjs` of the federation (12)
were run again.

| Check                                                                                                                                       | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Both see the same 60 figures, and it is remembered after reloading; at 375 px it fits                                                       | ✅     |
| Every copy of the key changed in the database for one that was not made by them: the conversation gets another key before giving the number | ✅     |
| The public key of one of them changed in the database: whoever compared cannot write, and nothing is given to the other key                 | ✅     |
| Put back as it was, it is right again without asking                                                                                        | ✅     |
| Somebody makes a new key: the other has to accept it, and both see another number, the same one                                             | ✅     |
| A copy that says who gave it cannot be made without one of the two private keys                                                             | ✅     |
| Conversations encrypted before are read as always                                                                                           | ✅     |

## Round 187: finding files, and newer versions

The contribution of finding files (`docs/DISCOVERY.md`) over the current `main`: `npm test` (1113) and, in Chrome,
`discovery.e2e.mjs` (3, new), `calendar` (21), `desktop-windows` (19), `desktop` (10), `calendar-mcp` (8), `desktop-explorer` (7),
`folders` (6), `search-place` (4) and `no-ocr` (2). With the new MinIO and recorder libraries: `uploads` (4), `office-new` (7), `calls` (16),
`webdav` (4) and, with encrypted backups, `encryption` (7).

| Check                                                                                                                                         | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Space shows a text and the first page of a PDF, and closes them; also from Ctrl+K                                                             | ✅     |
| Ctrl+K filters by extension; by topic it says which words are shared, and leaves out what shares none                                         | ✅     |
| The exact copy with another name is found; the suggested folder is the one with similar files, and the file moves there                       | ✅     |
| `quick-preview.wasm` built again from `rust/quick-preview.rs` with Rust 1.101.0: the same bytes                                               | ✅     |
| The optional OCR in its image reads a PNG and a PDF without text                                                                              | ✅     |
| The optional encoder, read-only and without a way out: a related text scores over another, and a text without its prefix is refused           | ✅     |
| The encoder with ONNX Runtime 1.32, tokenizers 1.0 and Python 3.14: its tests with the real model (15), and not one connection to the outside | ✅     |
| Collabora 26.04.7.1.1: the form checkboxes of a spreadsheet do not answer to clicks (`office-reopen.e2e.mjs`); 26.04.6.2.1 stays              | ❌     |

## Round 188: the Hub looks for new versions

`tests/server/federation/updates.test.ts` (7, one new), `tests/domain/federation/updates.test.ts` (6, one new) and, in Chrome,
`tests/federation/updates.e2e.mjs` (9, one new). Also `npm test` (1115).

| Check                                                                                                                               | Result |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Off, GitHub is not asked. On, it is asked at once, then once a day, with nothing of the installation                                | ✅     |
| No answer, an error, a page, 1.1 MB or a number that is not one: what was known stays, and the screen says it did not answer        | ✅     |
| Turned off while it asks: it stays off and nothing is kept                                                                          | ✅     |
| The bell rings once for each version above the Hub's own, for who manages the federation                                            | ✅     |
| The Hub offers the version, says which instances lack it, and fits at 375 px                                                        | ✅     |
| One real question to GitHub: it answered `0.1.1`, the last one published                                                            | ✅     |
| The tests of the federation close their databases: `people.test.ts` went from 5.3 GB to 1.7 GB, and CI no longer runs out of memory | ✅     |

## Round 189: projects, phase 1

Unit tests in `tests/domain/projects` and `tests/server/projects.test.ts` (17). Several people at once on a real PostgreSQL 16:
`tests/server/projects-together.test.ts` (6). In Chrome, on the built image: `tests/e2e/projects.e2e.mjs` (9).

| Check                                                                                                                      | Result |
| -------------------------------------------------------------------------------------------------------------------------- | ------ |
| Off: no icon in the desktop, and none of the server functions answers                                                      | ✅     |
| Whoever is not in a project gets the same answer as for one that does not exist, in the list, by its link and at each door | ✅     |
| By a team and by an organization, for as long as one is in them; a team put away gives and manages nothing                 | ✅     |
| The rule in SQL gives the same as a slower one written apart, over random organizations, teams and roles                   | ✅     |
| Twenty ask for the same code at once: one gets it                                                                          | ✅     |
| Somebody taken out while their change waited: it is refused                                                                | ✅     |
| The two who manage leave at once, or a role loses its level meanwhile: somebody is left                                    | ✅     |
| Two projects put inside each other at once: one is refused, and neither waits for ever                                     | ✅     |
| Two windows on the settings: the late one is told and keeps what it wrote                                                  | ✅     |
| A system administrator who opens a project of others, or only its people or history, is in the audit                       | ✅     |
| At 375 px nothing goes out of the screen                                                                                   | ✅     |

A second reviewer read the server part before it was published and found ten defects, all corrected and most of them with a test
above: the level was asked before waiting for the row, and some ways of leaving a project with nobody who managed it.

## Round 190: projects, phase 2 (work packages)

`tests/domain/projects/package.test.ts` (3), `tests/server/packages.test.ts` (13), and on a real PostgreSQL 16 seven more in
`tests/server/projects-together.test.ts`. In Chrome, on the built image: `tests/e2e/packages.e2e.mjs` (7), three people at once and
a phone.

| Check                                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------------------------ | ------ |
| Each of the 21 functions refuses whoever is not in the project as if there were nothing, and everybody while it is off   | ✅     |
| Forty made at once in a project are numbered from 1 to 40                                                                | ✅     |
| Four people change four fields at once: all stand. Eight change one: the first stands, and the rest are told who         | ✅     |
| Two packages put each inside the other at once: one is refused                                                           | ✅     |
| Moved while somebody edits it and another comes the other way: nothing is lost, and every old reference leads to it      | ✅     |
| An edit that waits for a move, with another move behind, does not leave two waiting for each other (it did: 1 of 6 runs) | ✅     |
| To the trash while what is inside moves, goes too or is tied to others: none is cut                                      | ✅     |
| Whoever does not reach the new project is taken out of what moves, and who moved it is told                              | ✅     |
| What a comment said goes from the history when it is taken out                                                           | ✅     |
| A relation with a package out of reach is neither shown nor counted, also in the history                                 | ✅     |
| A cited document gives no access, and its title is not told                                                              | ✅     |
| Notices only to who still reaches it; of a restricted one, only its reference                                            | ✅     |
| Every version of every package has its entry in the history, which cannot be changed                                     | ✅     |

With 110,000 packages in 500 projects, on a PC: a list of a project of 10,000, 31 ms; a search, 11 ms; choosing one among all that
the person reaches, 10 ms, and 112 ms when all of them match.

## Round 191: projects, phase 3 (tracker, forms and workflows)

`tests/server/tracker.test.ts` (12), `tests/domain/projects/{fields,flow,risk,secrets}.test.ts`, and on a real PostgreSQL 16 two
more in `tests/server/projects-together.test.ts`. In Chrome, on the built image: `tests/e2e/tracker.e2e.mjs`, three people and a
phone, from making a workflow without code to an issue closed with an approval. The server was also read whole looking for ways
around it, and what that found was corrected with a test each.

| Check                                                                                                           | Result |
| --------------------------------------------------------------------------------------------------------------- | ------ |
| Each new function refuses whoever is not in the project as if there were nothing, and everybody while it is off | ✅     |
| A project asks for more in a form than its type, never for less                                                 | ✅     |
| A flow with something wrong is not published; the one published does not change under who uses it               | ✅     |
| No way around a flow: another part, another type, another project, or giving the work away                      | ✅     |
| Whoever asks for an approval does not give it; running the project does not skip it either                      | ✅     |
| Two last votes at once: it closes once. Something changes while it waits: it has to be asked again              | ✅     |
| A document given as evidence that changed, or that who votes cannot open, stops the vote                        | ✅     |
| Another version of a flow while others work: no package is left in a state that does not exist                  | ✅     |
| A reserved package is not in lists, searches, relations, notices, exports or counts of who is not in it         | ✅     |
| A file finished twice is kept once; those of nobody are swept; the backup carries them                          | ✅     |
| The migration applied twice changes nothing                                                                     | ✅     |

With 110,000 packages in 500 projects, 5% of them reserved: a list of a project of 10,000, 40 ms; what is to be triaged, 31 ms; a
search, 21 ms; choosing one among all, 124 ms (it was 3.2 s: who may see each reserved one is now worked out once for each person).

## Round 192: projects, phase 4 (views, REST and assistants)

`tests/domain/projects/query.test.ts`, `tests/server/work-views.test.ts`, `tests/server/projects-api.test.ts`,
`tests/server/mcp-projects.test.ts` and, in Chrome, `tests/e2e/work-views.e2e.mjs`.

| Case                                                                                                              | Result |
| ----------------------------------------------------------------------------------------------------------------- | ------ |
| A list, its count, its groups, its board and its file agree, and none has anything of a project out of reach      | ✅     |
| A page follows another without missing nor repeating, in 17 orders and by custom fields                           | ✅     |
| «Today», «this week» and «late» are those of the day where the reader is                                          | ✅     |
| What is asked badly is refused, and nothing written in it reaches the SQL                                         | ✅     |
| A saved view gives each reader their own answer; one of a project is changed by whoever made it or manages it     | ✅     |
| Several at once: each with its own permission; what cannot be changed says why, and the rest is done              | ✅     |
| A card dragged, moved with the keyboard and from its button takes the step of its workflow; a full column refuses | ✅     |
| REST: a package sent twice with its id is made once, also at the same time; a change without version is a 428     | ✅     |
| An assistant does not see, count nor suspect what the policy of its level closes, not even as what blocks another | ✅     |
| Projects, work packages and tracker in Chrome as before                                                           | ✅     |

With 110,000 packages in 500 projects, on PostgreSQL 16: a page of a project of 10,000, 21 ms; of all the work, 72; my tasks, 24; the eight
counts of «Mis tareas», 22; the board of a project of 10,000, 51; that of all the work, 390 (it was 2.6 s: it is counted apart from ordering it).

## Round 193: projects, phase 5 (planning)

`tests/domain/projects/{calendar,schedule,schedule-fuzz}.test.ts`, `tests/server/planning.test.ts` (22), and on a real PostgreSQL
16 two more in `tests/server/projects-together.test.ts`. In Chrome, on the built image: `tests/e2e/planning.e2e.mjs`.

| Case                                                                                                                        | Result |
| --------------------------------------------------------------------------------------------------------------------------- | ------ |
| The 35 cases worked by hand give their dates and floats                                                                     | ✅     |
| 1,000 random projects give the same dates and floats as a second program that walks day by day                              | ✅     |
| Without a working calendar nothing is worked out, and dates by hand are still written                                       | ✅     |
| Each calendar is changed only by who may, on the version that was read; a holiday moves nothing, and the project says so    | ✅     |
| What moves others is shown first and written exactly as shown; if something changes between, nothing is written             | ✅     |
| Who works in the project moves what is theirs and its parents; what moves others waits for who runs it                      | ✅     |
| A circle is refused with its path, also when it is closed by moving one inside another                                      | ✅     |
| Two close a circle at once, in one project and across two: only one gets in                                                 | ✅     |
| A manual package never moves, and one in a state where its flow keeps the dates neither; turned automatic, it stays there   | ✅     |
| Another project holds with its dates and is never moved; a reserved package counts, and nobody else is told of it           | ✅     |
| A circle through another project or through packages without dates is refused, also from the trash and by moving one inside | ✅     |
| Naming the packages of others without changing them does not move them; what already waited goes on waiting                 | ✅     |
| Starting and finishing write the days; opening it again takes the end away. A simulation leaves every row as it was         | ✅     |
| Planned while others edit, make, move and close packages: nobody waits for ever                                             | ✅     |
| The plan in Chrome: calendar, dependencies, preview and who may accept it                                                   | ✅     |

## Round 194: projects, phase 6 (Gantt, simulation, baselines and timeline)

`tests/domain/projects/{gantt,gantt-svg,query}.test.ts`, `tests/server/{planning,baselines,work-views}.test.ts`. In Chrome, on the
built image: `tests/e2e/gantt.e2e.mjs`. Measured with up to 10,000 packages by `tests/e2e/gantt-load.mjs`; the figures are in
[docs/PROJECTS-SCHEDULING.md](docs/PROJECTS-SCHEDULING.md), 7.5.

| Case                                                                                                                          | Result |
| ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| A bar that is dragged keeps its working days; one that is pulled changes how long it is, and one by effort says why not       | ✅     |
| What moves others is seen before; one asked to go before what it waits for says why it stays                                  | ✅     |
| A simulation adds one change to another, goes back by steps, writes nothing, and is applied through the same preview          | ✅     |
| All that is done by dragging is done with the keyboard and a form                                                             | ✅     |
| A baseline cannot be altered; it is compared, and whoever cannot see a package is told that something is hidden, not how much | ✅     |
| The timeline has the same dates as the table, in groups, and is kept in a view                                                | ✅     |
| On paper, in an SVG and in a CSV goes only what its classification lets out, and it is written in the activity                | ✅     |
| On a phone it is a list by date, and the drawing can be opened                                                                | ✅     |

## Round 195: projects, phase 7 (hours, absences, load and progress)

`tests/domain/projects/load-progress.test.ts`, `tests/app/time.test.ts`, `tests/server/{time,load,progress}.test.ts`. In Chrome, on
the built image: `tests/e2e/people-load.e2e.mjs`.

| Case                                                                                                           | Result |
| -------------------------------------------------------------------------------------------------------------- | ------ |
| Hours: sent twice are written once; more than 24 h in a day are refused; the remaining effort is only proposed | ✅     |
| Who works in a project sees their hours and the total of a package, and never those of another person          | ✅     |
| The load adds up to what is left, and what has no day (late, without dates, room or estimate) is said apart    | ✅     |
| Work the reader does not reach comes without a name; who manages a project is told only what is free           | ✅     |
| Load and calendars of others: only with their key, and of the people of the organizations one runs             | ✅     |
| Trying another person writes nothing, and does not move what is not seen                                       | ✅     |
| A package with hours is not deleted for good, and the emptying of the trash goes on with the rest              | ✅     |
| Absences go a year after they end                                                                              | ✅     |
| Progress by the four methods as in the worked example; with nothing to count it is not available               | ✅     |

## Round 196: projects, phase 8 (sprints and versions)

`tests/domain/projects/{sprint,releases}.test.ts`, `tests/server/{sprints,versions}.test.ts`. In Chrome, on the built image:
`tests/e2e/sprints.e2e.mjs`.

| Case                                                                                              | Result |
| ------------------------------------------------------------------------------------------------- | ------ |
| One sprint under way in a project; who works in it neither starts nor ends it                     | ✅     |
| Entering a sprint moves no date, and it says which packages finish after it                       | ✅     |
| A day without a photo is a gap, in the drawing and in its table                                   | ✅     |
| On ending, what is open goes to the backlog or to the next one, and the figures stay as they were | ✅     |
| Reserved packages count in the figures and are not listed to who may not see them                 | ✅     |
| A package without dates spreads its load over the days of its sprint, and it is said              | ✅     |
| A version warns when its target date is gone or something finishes after it, and moves nothing    | ✅     |
| The draft of the notes leaves out what not every reader may see, and says how many                | ✅     |
| Saving a version over somebody else's change is refused                                           | ✅     |

## Round 197: projects, phase 9 (rules)

`tests/domain/projects/rules.test.ts`, `tests/server/rules.test.ts`, one more race in `tests/server/projects-together.test.ts`. In
Chrome, on the built image: `tests/e2e/rules.e2e.mjs`.

| Case                                                                                              | Result |
| ------------------------------------------------------------------------------------------------- | ------ |
| Only who manages the project sees, tries or changes its rules                                     | ✅     |
| An event is done once, all of it or nothing, also with three servers looking while many edit      | ✅     |
| A step of a workflow that does not let rules in is refused, and a vote is asked for and not given | ✅     |
| Rules that set each other off end, and a chain stops at five                                      | ✅     |
| Who answers for a rule stops managing the project: the rule stops and the others are told         | ✅     |
| Trying a rule leaves the database as it was                                                       | ✅     |
| A date is told once; those before the rule was on are not                                         | ✅     |
| What comes out of a reserved package is reserved                                                  | ✅     |

## Round 198: projects, phase 9 (notices)

`tests/domain/projects/told.test.ts`, `tests/server/work-notices.test.ts` (with a mail server of its own). In Chrome:
`tests/e2e/rules.e2e.mjs`.

| Case                                                                    | Result |
| ----------------------------------------------------------------------- | ------ |
| Each one chooses the bell and the mail of each class, and nobody else's | ✅     |
| The mail of a reserved or confidential package has no title             | ✅     |
| Who lost the access before the mail went is sent nothing                | ✅     |
| A mail server that refuses is asked again, for two days                 | ✅     |
| One summary a day, in the morning, with everything in it                | ✅     |
| Due tomorrow and late are told once, and several are one notice         | ✅     |
| Who cannot see what blocks their package is not told of it              | ✅     |

## Round 199: projects, phase 9 (webhooks)

`tests/domain/projects/hooks.test.ts`, `tests/server/work-hooks.test.ts`. In Chrome, with an `https` server and an authority of its
own: `tests/e2e/hooks.e2e.mjs`.

| Case                                                                                                  | Result |
| ----------------------------------------------------------------------------------------------------- | ------ |
| Only who configures the projects approves, tries, reads or deletes one                                | ✅     |
| Neither the secret nor what follows the server in the address is shown again                          | ✅     |
| This machine, its services and link-local addresses are refused, also when a name comes to lead there | ✅     |
| Signed as Standard Webhooks, with the same id each time it is tried                                   | ✅     |
| Nothing but the reference of a reserved or confidential package                                       | ✅     |
| Given up after the last try; paused after ten, or after a `410`                                       | ✅     |
| Trying a rule sends nothing                                                                           | ✅     |
| Three servers at once give each one once                                                              | ✅     |

## Round 200: projects, phase 9 (GitHub and GitLab)

`tests/domain/projects/code.test.ts`, `tests/server/code-hook.test.ts`, `tests/server/pinned-request.test.ts`. In Chrome, with
events signed as GitHub does: `tests/e2e/repos.e2e.mjs`. The events have the shape of the public documentation; no real repository was
linked.

| Case                                                                                | Result |
| ----------------------------------------------------------------------------------- | ------ |
| Without a signature, with another secret or with a changed body: 401                | ✅     |
| GitLab with a signing token: the plain one is not enough, nor an old signature      | ✅     |
| Repeated, late, or of another repository: nothing changes                           | ✅     |
| A reference to a package of another project links nothing                           | ✅     |
| Who may not see a reserved package does not see its code                            | ✅     |
| Two failures in a row of the same branch set a rule off once                        | ✅     |
| A state does not change when the flow does not let rules do it                      | ✅     |
| A release gives its version as released only if who asked still manages the project | ✅     |

## Round 201: projects, phase 9 (security findings)

`tests/domain/projects/findings.test.ts`, `tests/server/findings.test.ts`. In Chrome: `tests/e2e/findings.e2e.mjs`. The reports of
Grype in SARIF were also read as this repository's CI wrote them, two scans of the same image: 13 findings, the same keys. The other
formats have the shape of their documentation; no real Dependabot alert nor Alertmanager was used.

| Case                                                                               | Result |
| ---------------------------------------------------------------------------------- | ------ |
| The same finding with another version, tag, digest or line is the same one         | ✅     |
| Two reports at once make one finding and one package                               | ✅     |
| Its package is reserved: who works in the project without being of it sees neither | ✅     |
| No longer seen: it is said, and the package stays open                             | ✅     |
| The report of another target, or another repository, changes nothing               | ✅     |
| A token serves for its scanner only, and stops when it is changed or turned off    | ✅     |
| An alert that arrives late does not open again what was fixed                      | ✅     |
| Of a secret found by Trivy, its text is not kept                                   | ✅     |

## Round 202: projects, phase 9 (calendar and chat)

`tests/server/work-links.test.ts`. In Chrome: `tests/e2e/work-links.e2e.mjs`, and again those of the calendar and the chat.

| Case                                                                                          | Result |
| --------------------------------------------------------------------------------------------- | ------ |
| One's own work is shown; a project, only when it is turned on; a package in two of them, once | ✅     |
| A date changed in the package is the same one in the calendar, and never a second one         | ✅     |
| A reserved package, a project of others and an archived one are not in the calendar           | ✅     |
| Only a group or a channel where one is may be linked, by who manages the project              | ✅     |
| Being in the chat gives nothing of the project, and its name is not told to who is not in it  | ✅     |
| A rule writes its name and the reference, and stops when who answers for it leaves the chat   | ✅     |

## Round 203: projects, phase 10 (graph and assistants)

Server tests: `work-graph.test.ts` (against a real Grafeno) and `mcp-projects-write.test.ts`. In Chrome: `work-graph.e2e.mjs`.

| Test                                                                                          | Result |
| --------------------------------------------------------------------------------------------- | ------ |
| What changes in a project reaches Grafeno by itself, and it can be copied whole again         | ✅     |
| The check finds an edge that is missing or left over                                          | ✅     |
| What is around a person, project or package, without what who looks may not see               | ✅     |
| With the keyboard, as a list, and on a phone                                                  | ✅     |
| A level kept from assistants does not exist for them, to read or to write                     | ✅     |
| A simulation, and looking at a proposal, write nothing                                        | ✅     |
| A proposal is applied whole by a person, or not at all if something changed since they saw it | ✅     |

## Round 204: projects, phase 11 (between instances)

Server tests: `federation/projects.test.ts`, `federation/cited.test.ts` and `work-elsewhere.test.ts`. In Chrome, with a Hub and two
instances: `tests/federation/work.e2e.mjs`.

| Test                                                                                      | Result |
| ----------------------------------------------------------------------------------------- | ------ |
| Who comes from another instance sees a project only when they take part in it             | ✅     |
| They look and change nothing, whatever brings them: by name, by team or by organization   | ✅     |
| A package cited from another instance is read there each time; here only its ids are kept | ✅     |
| Taken out of the project, or with that instance away, nothing of it is told               | ✅     |
| What is reserved, or of a level that does not go out, is not told, nor named in a notice  | ✅     |
| The Hub reads figures only of the projects an instance shows, and keeps none              | ✅     |
| A late milestone goes by the day it is where the project works                            | ✅     |

## Round 205: projects, phase 12 (service desk)

Server tests: `desk.test.ts`, `desk-mail.test.ts` and `desk-sla.test.ts`; of what a mail is, `domain/desk/`. In Chrome, with a real
mailbox and a server that sends: `tests/e2e/desk.e2e.mjs`.

| Test                                                                                        | Result |
| ------------------------------------------------------------------------------------------- | ------ |
| A mail makes one ticket, however many times it is seen, even if the ticket is deleted later | ✅     |
| An answer goes to its ticket only from the address that asked; anybody else gets their own  | ✅     |
| A sender that was not checked, or that forges the header that says so, gets nothing back    | ✅     |
| What a program wrote makes nothing, and one person gets one acknowledgement in ten minutes  | ✅     |
| An internal comment goes nowhere: neither by mail nor in the page of who asked              | ✅     |
| A server that does not answer is tried again; an antivirus that is down loses no mail       | ✅     |
| A request of the portal counts once its address confirms it, once, and opening it does not  | ✅     |
| A link that is over, of a deleted ticket or that never was gives the same answer            | ✅     |
| The time of a deadline is that of the calendar, stops where it is told and goes on after    | ✅     |
| Little left and none left are told once each, and a rule hears them                         | ✅     |

## Round 206: projects, phase 13 (imports and exports)

Server tests: `imports.test.ts`, `imports-zip.test.ts` and `projects-export.test.ts`; of what is read, `domain/imports/` and `domain/projects/xlsx.test.ts`.
OpenProject is a server made for the test; a real one was tried in round 207. In Chrome: `tests/e2e/imports.e2e.mjs`.

| Test                                                                                              | Result |
| ------------------------------------------------------------------------------------------------- | ------ |
| A ZIP that lies about its size, that grows too much or that names files outside is refused        | ✅     |
| A workbook with entities is refused, and a formula gives its value                                | ✅     |
| A table comes with its states, what is inside what and what goes before, and no rule hears it     | ✅     |
| Looking writes nothing, and what has no place is told                                             | ✅     |
| Brought again it repeats nothing; what changed there waits for a person, who takes what they want | ✅     |
| Undone, what nobody touched goes to the trash and the rest stays; it can be brought again         | ✅     |
| A row that is wrong stops only itself; without access to the project, all of it stops             | ✅     |
| A private address, one without https or with a password in it is not asked                        | ✅     |
| The key goes only to its server, never to where a file is kept, and is gone at the end            | ✅     |
| Internal comments, dangerous files and those that arrive different do not come, and it is told    | ✅     |
| What goes out has only what who asks may download                                                 | ✅     |

## Round 207: projects, phase 14 (consolidation)

The figures of load are in [Projects: engine](docs/PROJECTS-ENGINE.md#83-load-phase-14).

| Test                                                                                                              | Result |
| ----------------------------------------------------------------------------------------------------------------- | ------ |
| `projects-load.mjs` with 100,000 and 1,000,000 packages: no request fails                                         | ✅     |
| `projects-restore.e2e.mjs`: a real backup, restored, has the same rows, access, triggers, constraints and indexes | ✅     |
| The history of a restored project still cannot be changed                                                         | ✅     |
| `projects-accessibility.e2e.mjs`: 17 screens with axe-core, on a desk in light and dark and on a phone            | ✅     |
| The sample project of a real OpenProject 18.0 is brought whole                                                    | ✅     |

## Round 208: projects, use of the screens

Faults told by whoever uses it, corrected and tried in Chrome with `tests/e2e/projects-ux.e2e.mjs`.

| Test                                                                                                                      | Result |
| ------------------------------------------------------------------------------------------------------------------------- | ------ |
| Escape closes only the dialog on top, asks for what was written, and the focus goes back to where it was                  | ✅     |
| My tasks with nothing assigned says so, without lists of zeros; also with 382 px                                          | ✅     |
| From a filtered board, a package and back: the same view, scroll and focus                                                | ✅     |
| A card that leaves the filter says where it went; a changed view is marked and can be reset                               | ✅     |
| A new package: the actions stay in sight at 1536 × 816, and dates the wrong way round are told in the language of the app | ✅     |
| The Gantt opens where the plan is, counts what is out of sight and fits the project                                       | ✅     |
| A workflow: actions in sight, matrix or diagram, and «Sin cambios para publicar»                                          | ✅     |
| 30 screens with 1536, 1090, 768 and 382 px: no page scrolls sideways, and at 1536 they use the width                      | ✅     |
| Whoever configures sees where a field is used, and the names of the projects they reach only                              | ✅     |

## Round 209: care of the service desk and of the imports

Review of phases 12 and 13, with the server tests of `tests/server/desk*.test.ts`, `tests/server/imports.test.ts` and the domain ones.

| Test                                                                                                             | Result |
| ---------------------------------------------------------------------------------------------------------------- | ------ |
| Badly closed HTML in a mail, and badly closed XML in a sheet, cost one pass                                      | ✅     |
| What goes out of a queue waits when nobody answers for it, and keeps the subject as it was asked                 | ✅     |
| The portal asks and says only the fields that were chosen; an address written in another way is the same mailbox | ✅     |
| Forgetting who asked reaches what they never confirmed                                                           | ✅     |
| The time in the trash does not count, and a ticket opened again with no answer waits for it                      | ✅     |
| Undoing an import leaves what others commented; an archived project pauses it                                    | ✅     |
| Another server that never ends, or answers nonsense, is given up and its key is not kept                         | ✅     |

## Round 210: what does not move in a project

`tests/e2e/projects-ux.e2e.mjs`, in Chrome.

| Test                                                                                                                                                          | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Every link of the index of the settings moves only the page: header, tabs and foot stay, archived and active, at 382, 768 and 1536 px, restored and maximized | ✅     |
| No tab is cut at 382, 768, 1090 and 1536 px: what has no room is in «Más»                                                                                     | ✅     |
| At 382 × 563, with a changed view and a filter, the columns of the board are in sight                                                                         | ✅     |
| The menus open with the keyboard, take the focus and give it back                                                                                             | ✅     |

## Round 211: the diagram in a short window

`tests/e2e/projects-ux.e2e.mjs`, in Chrome, in a restored window of 382 × 563, 382 × 420, 768 × 420 and 1000 × 420 px inside a screen of 1536 × 816. A project with a long name, no working calendar and one package, archived and active.

| Test                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------- | ------ |
| The diagram keeps room for its dates and four rows or more; in a short window it is the page that moves | ✅     |
| When narrow, «Ver el diagrama» brings tools, row and bar into sight at once; header and tabs stay       | ✅     |
| «Ajustar al proyecto» shows the bar, and the wheel over the drawing takes back to what is above         | ✅     |
| The notice of the calendar folds and unfolds; when narrow it starts folded                              | ✅     |

## Round 212: diagrams, a new package and a project with nothing

`tests/e2e/projects-ux.e2e.mjs` and `work-views.e2e.mjs` in Chrome; `flow-drawing.test.ts` and `xlsx.test.ts` in Node.

| Test                                                                                                                          | Result |
| ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| The drawing of a workflow has the transitions of its matrix, no more and no less, across and down; no state over another      | ✅     |
| «Ajustar todo» shows every state at 1536, 1024 and 382 px; bigger three times, a state is still whole; tools and actions stay | ✅     |
| A new package: assignment, priority and dates in sight without moving at 1536 px; one under the other at 382 px               | ✅     |
| A project with nothing: who runs it gets its first steps and the way to its settings; who reads, and one archived, no button  | ✅     |
| Relations at 1536 and 382 px: letters of 11 px or more, 44 px to press, ties with their name, the detail one press away       | ✅     |
| A workbook has a heading that stays, columns as wide as they need and its group; the report, its groups and its total         | ✅     |

## Round 213: the table of the work, its tree and the detail beside

`tests/e2e/projects-ux.e2e.mjs` and the other ten suites of the module in Chrome; `tree-move.test.ts`, `progress.test.ts` and `work-report.test.ts` in Node.

| Test                                                                                                        | Result |
| ----------------------------------------------------------------------------------------------------------- | ------ |
| A cell opens its options with one press, or with Enter; no column changes its width; one more press chooses | ✅     |
| A package made with only its title; dropped inside another, before its brother, and the same from the menu  | ✅     |
| The progress of a parent is the mean of what it has inside, and nobody writes it                            | ✅     |
| The detail opens beside the list; without room, its own page. What it is inside of goes over its title      | ✅     |
| Without any project no tab draws, not even for a moment, what there would be with one                       | ✅     |
| No round box inside a straight one, in the default look and in a straight one                               | ✅     |
| The custom fields at 382 px: one under another, with a menu for each                                        | ✅     |
| A workflow at 1024×640 and 1024×486, left by the new size: nothing cut, and its names can be read           | ✅     |
| The dates of the diagram: the notice goes away as soon as what is written is right                          | ✅     |
| The summary says «n of m tasks without subtasks» and, apart, how many packages are still open               | ✅     |

## Round 214: reports

`tests/e2e/work-reports.e2e.mjs` in Chrome; `report.test.ts` and `work-report.test.ts` in Node.

| Test                                                                                                                            | Result |
| ------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Rows of two levels crossed with columns: subtotals, the total, a field of one's own; a figure opens as many packages as it says | ✅     |
| What is reserved does not count for who may not see it; who is not in the project gets nothing                                  | ✅     |
| Hours by person and by week: all for who manages, one's own for the rest, and it says so                                        | ✅     |
| A template for the project is there for the others; one that makes no sense is refused                                          | ✅     |
| The workbook has hours as numbers; the PDF has its text, its accents and its pages                                              | ✅     |
| From a view, with its question, its properties and its groups; at 382 px nothing goes out of the screen                         | ✅     |

## Round 215: rights by type, settings in one place, and what is next

`tests/server/type-rights.test.ts` and `near-line.test.ts` in Node; `projects-ux.e2e.mjs`, `projects.e2e.mjs` and `hooks.e2e.mjs` in Chrome.

| Test                                                                                                                                          | Result |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A type a role only reads: not changed, made, commented nor turned into; the other types stay as they were                                     | ✅     |
| Only one's own: made by, given to, or taking part                                                                                             | ✅     |
| One that is not seen is in no list, page nor report; who takes part in it and who runs the project see it                                     | ✅     |
| With several roles, the most any of them gives; who runs a project cannot be given less                                                       | ✅     |
| The settings are in the administration and only there; the old links open them                                                                | ✅     |
| The actions of a row are at its end, in sight at 382 px too; the columns chosen are there after loading again; the tools of the bar are apart | ✅     |
| «Lo siguiente» leads to each step and goes away when told; a package shows on a line what goes before and after                               | ✅     |

## Round 216: activity of a package, and planned video calls

`tests/server/call-plans.test.ts` and `packages.test.ts` in Node; `planned-calls.e2e.mjs`, `packages.e2e.mjs`, `projects.e2e.mjs` and `work-views.e2e.mjs` in Chrome.

| Test                                                                                                                                | Result |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **Mis tareas**: lists and dates in a panel at the left, that can be hidden; in a narrow window, two lists to choose from            | ✅     |
| A project has its places in a menu at the left, that folds; **Trabajo** and **Tableros**, their lists and saved views; narrow, tabs | ✅     |
| A package in parts: summary, activity, files, relations and calls; its comments as cards on a line of time, with a bar of format    | ✅     |
| The organization of a new project is chosen in the tree they are, or by writing part of its name                                    | ✅     |
| A comment brings a picture and a document, and names a package; who may only read sends no file, and nobody brings that of another  | ✅     |
| A document cited in a comment: who may not open it does not learn its title, there nor in the history                               | ✅     |
| A call planned from a package: those invited are told, see it in their calendar and answer; moved or cancelled, they are told       | ✅     |
| They are reminded once before it begins, but not who said no                                                                        | ✅     |
| Near its hour those invited enter without ringing nor knocking, all in the same call; anybody else asks                             | ✅     |
| Each one sees only the packages they may see; without the projects, nothing is said of them                                         | ✅     |

## Round 217: Projects in a narrow window, and the packages behind a figure

`projects-ux.e2e.mjs` and `work-reports.e2e.mjs` in Chrome, at 382×563, 768×640 and 1536×816.

| Test                                                                                                         | Result |
| ------------------------------------------------------------------------------------------------------------ | ------ |
| A number out of its range says so in its cell, which stays open with the focus; Escape leaves it as it was   | ✅     |
| Narrow, each package is a compact row: title, reference, state, who has it and how far it is, changed there  | ✅     |
| Narrow, what searches and filters is folded, and says how many are on                                        | ✅     |
| A package in a narrow page: its plan is a part of its own, its parts are in one line, who has it comes first | ✅     |
| The fields of a report: marking one moves none, they are found by name, and the actions stay in sight        | ✅     |
| Reports: the heads of the table and its files stay in sight down to the filters                              | ✅     |
| The packages of a figure say what it crosses, and have their own button to close, back to the figure         | ✅     |
| The detail of one opens beside them; from its whole page, back to the same packages                          | ✅     |

## Round 218: Escape closes one thing at a time, and what is inside another in a narrow window

`work-reports.e2e.mjs` and `projects-ux.e2e.mjs` in Chrome, at 382×563, 768×640 and 1536×816.

| Test                                                                                                                                                       | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Filters: the first Escape closes only the list of a field, of a condition or of a value, opened with the mouse or the keyboard, and what was written stays | ✅     |
| The second closes the dialog, which asks first when a value was chosen                                                                                     | ✅     |
| Packages of a figure: Escape closes the list that is open, then the detail, then the packages, and the focus goes back each time                           | ✅     |
| Narrow, what is inside another starts further in than it, with a line that comes down from it, and room for its title                                      | ✅     |

## Round 219: bringing a schedule from elsewhere through MCP

`mcp-projects.test.ts` and `mcp-projects-write.test.ts`; `mcp.e2e.mjs` and `mcp-sharing.e2e.mjs`.

| Test                                                                                                                                   | Result |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `list_project_options`: only the organizations the person may use, and the types, priorities and people of a project of theirs         | ✅     |
| `create_project` takes the organization by id or name, or from the project above; one of others is answered as one that does not exist | ✅     |
| A tree of packages with dates, hours and labels, its dependencies and what is done: no date changes                                    | ✅     |
| Rehearsal, not kept, on the local stack: a program with 4 projects, 306 packages and 211 dependencies, with no error and no date moved | ✅     |

## Round 220: the work calendar and who is in a project, through MCP

`mcp-projects-write.test.ts`; `mcp.e2e.mjs`, `projects.e2e.mjs` and `planning.e2e.mjs`.

| Test                                                                                                                                                          | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `read_work_calendar` and `set_work_calendar`: of the installation and of an organization, only whoever configures the projects; of a project, whoever runs it | ✅     |
| What is not said stays, a holiday sent twice is one, and an old version is a conflict                                                                         | ✅     |
| Without a calendar a dependency is refused and says why; set from the assistant, it goes in                                                                   | ✅     |
| `set_project_member`: only whoever runs the project, and only an exact name, login or id; otherwise who it may be, and nothing written                        | ✅     |
| Adding a participant: found by any of their names, in any order and without accents; who may not use the projects is shown with why                           | ✅     |
| The options of a list are apart from each other, the one pointed at from the chosen one                                                                       | ✅     |
| One's own role, people of no projects and a project of others are refused; the history says `mcp`                                                             | ✅     |

### Round 221: the plan in a narrow window

Automated in `tests/e2e/projects-ux.e2e.mjs`, in a window of the desktop 360, 382 and 485 wide.

| Test                                                                                                                                      | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| The button to the drawing and to the list is whole, uncovered and in the same place, there and back twice; what is used less is in a menu | ✅     |
| The list by date says how many packages it leaves out and what each one is inside of; **Jerarquía** shows all, and folds                  | ✅     |
| Duration and progress by their names: 40 % fills 40 % of the bar, and 100 % without dates has no bar                                      | ✅     |
| In the drawing the title goes under the reference, and a press on a row shows it whole, without opening it                                | ✅     |
| A package opened from the calendar is shown in the window of the projects that was there: minimized, behind, or not drawn yet             | ✅     |
| Restored from the taskbar at 485, the tabs are whole, apart and inside the window                                                         | ✅     |
| In a narrow calendar the week is called **3 días** (`tests/e2e/calendar.e2e.mjs`)                                                         | ✅     |

### Round 222: details, chat and roles in a narrow window

| Test                                                                                                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| At 382, as a list and as tiles, the details of a file open over the folder with size, created and modified; Escape and its button close them and give the focus back (`desktop-explorer.e2e.mjs`) | ✅     |
| Enlarged they are beside the icons; small again, the button says they are not seen, and one press brings them                                                                                     | ✅     |
| Without the key of the person, a search of the chat says that the encrypted messages were not searched; with it, no longer (`chat-encryption.e2e.mjs`)                                            | ✅     |
| **Nuevo rol** is in the row of the title at 382 (`admin-tools.e2e.mjs`)                                                                                                                           | ✅     |

### Round 223: videos

| Test                                                                                                                            | Result |
| ------------------------------------------------------------------------------------------------------------------------------- | ------ |
| In the chat at 382, a WebM and an MP4 play inside the message, and nothing is downloaded before pressing play (`media.e2e.mjs`) | ✅     |
| In a tab of its own a video plays, with everything else still forbidden                                                         | ✅     |
| A link that expired is asked for again and the video plays                                                                      | ✅     |
| In a folder and in the quick preview they play, and one can jump to any point                                                   | ✅     |
| A format the browser cannot play says so and offers the download, in the chat and in a folder                                   | ✅     |

### Round 224: the type in its row, searches with no answer, and restarts

| Test                                                                                                                                                                     | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| The type of a package is changed in its own cell: only the types of the project are offered, its state stays (`projects-ux.e2e.mjs`)                                     | ✅     |
| In a row of 382 it is changed from **Más acciones → Cambiar Tipo**                                                                                                       | ✅     |
| A search of people with no connection says so, and **Reintentar** finds them (`projects.e2e.mjs`)                                                                        | ✅     |
| In the calendar and in the chat, a search with no answer is not said to be empty, and the next one is made (`failures.e2e.mjs`)                                          | ✅     |
| An administrator of the system sees and runs every project without being in any; the one they make has no members (`projects.test.ts`)                                   | ✅     |
| They take a step or vote an approval meant for a role, but not over their own work where the flow says so (`flow.test.ts`, `tracker.test.ts`)                            | ✅     |
| Stopped in the middle of copying the relations, eight times: the next start goes on at once, without waiting for the turn to expire (`jobs.test.ts`, `shutdown.test.ts`) | ✅     |

### Round 225: a PDF designed part by part, and what could not be read

| Test                                                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Parts are added, moved with the keyboard's focus on them, and taken away; the PDF has them in that order, with its text (`paper-reports.e2e.mjs`) | ✅     |
| The preview has the same sheets as the file, and is not written down as an export; the file is                                                    | ✅     |
| The Gantt goes on wide sheets among tall ones; by days it takes several; each part comes out alone with its own settings                          | ✅     |
| A design is kept for the whole project; who does not run it uses it and cannot take it away                                                       | ✅     |
| The Gantt from **Imprimir y exportar** and the list from **Lista en PDF**, without the restricted package                                         | ✅     |
| At 382 wide nothing overflows and every control measures 44; without connection the download says so                                              | ✅     |
| Drafts leave out the same and log nothing; a project's own level counts; a wrong design is refused (`work-views.test.ts`)                         | ✅     |
| The scale of a sheet, its days once each, and the header its room allows (`gantt-paper.test.ts`)                                                  | ✅     |
| Automatic cleaning that could not be read says so; without knowing what it would delete, it offers nothing to confirm (`failures.e2e.mjs`)        | ✅     |

### Round 226: the tasks in the chat

| Test                                                                                                                                             | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| `#` offers the tasks by number, reference or title; the keyboard chooses, Escape leaves the sign (`chat-tasks.e2e.mjs`)                          | ✅     |
| The card is seen by who reaches the task, and by nobody else in the conversation; the last message stays in view                                 | ✅     |
| State, taking it and commenting from the card; the others see it change                                                                          | ✅     |
| A task made from a message, answered with its reference; a message added to one there is                                                         | ✅     |
| From a task to a chat: written after the draft there was, and not sent                                                                           | ✅     |
| At 382 wide the card fits and its buttons measure 44                                                                                             | ✅     |
| A reserved task, one in the trash or one of another project is not told of; the offer starts with the project of the chat (`work-links.test.ts`) | ✅     |
| What is named inside code or an address shows no card; the title made from a long message (`chat-work.test.ts`)                                  | ✅     |
| Two windows of one person compile LaTeX: the second waits its turn (`latex-turns.test.ts`)                                                       | ✅     |

### Round 227: LaTeX documents from an assistant

| Test                                                                                                                                      | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A `.tex` file where it was asked for, compiled when saved; one that fails is kept with its error; a piece is mended (`mcp-latex.test.ts`) | ✅     |
| Its PDF beside it, and over the one there only when asked; nothing without the role, the document or the extension                        | ✅     |
| With the real compiler: a C4 diagram in TikZ, a long table and an appendix, mended and kept as a PDF (`mcp.e2e.mjs`)                      | ✅     |

### Round 228: the copies when their password changes

| Test                                                                                                                                                                 | Result |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| With another `BACKUP_PASSWORD` the set there was goes apart, whole and once, and everything is copied again; each password opens its own (`backup-password.e2e.mjs`) | ✅     |
| A secret kept with the earlier password is passed over, and the check gets to its end                                                                                | ✅     |
| The encrypted files, their copies and their restoration, with this change (`encryption.e2e.mjs`, 7 of 7)                                                             | ✅     |

### Round 229: every federation suite again

| Test                                                                                                                                                   | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Joining, people, sharing, calendars, search, assistants, conversations, calls, policies, operations and updates between instances                      | ✅     |
| Packages cited from another instance (`work.e2e.mjs`), with the tabs a project has now                                                                 | ✅     |
| The light Hub (`light.e2e.mjs`), waiting for the gateway to find the app again after a restore                                                         | ✅     |
| The gateway closes its idle connections to the app before the app does: 960 requests sent as they were closing gave 10 errors 502 before, and none now | ✅     |
| A hundred instances with one Hub (`load.e2e.mjs`)                                                                                                      | ✅     |

### Round 230: from 0.1.1 to 1.0.0

The published images of 0.1.1, in a project of their own, with an account, a note and two files; then this version over the same volumes.

| Test                                                                                              | Result |
| ------------------------------------------------------------------------------------------------- | ------ |
| Its 75 migrations run on the first start, and accounts, documents and folders are the same number | ✅     |
| Redis 8 starts on the volume of Redis 7                                                           | ✅     |
| The note and the files (one of 3 MB) come back byte by byte, and the same password signs in       | ✅     |
| A new file is written, and the copy of the database is restored by `grafito-backup check`         | ✅     |

### Round 231: passages, saved searches and discoveries (PR 43)

| Test                                                                                                                                                                                                              | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A database of 1.0.0 with 66,175 documents takes the five migrations, numbered before ones it already had, and starts                                                                                              | ✅     |
| The profiles and passages of what was already indexed are filled in by the background job, which gives its turn back when it stops                                                                                | ✅     |
| Saved searches, derived notes, passages compared and followed, a citation opened on its page (`discovery.e2e.mjs`, 8 of 8)                                                                                        | ✅     |
| The four kinds of match in the graph, following a document and the alert of a new one (`discovery-alerts.e2e.mjs`)                                                                                                | ✅     |
| 18 suites around it: search, PDF, transfers, trash, classification, folders, windows, MCP, workspaces. One MCP check of 7 s, a late note found by the search, took over 20 s once and passed the four times after | ✅     |

## Useful commands

```bash
docker compose build --no-cache app
docker compose up -d
docker compose ps
docker compose logs -f app
# Test stack: all services plus OpenLDAP, Keycloak and Mailpit, in its own
# project and volumes. docker-compose.test.yml is local and not versioned.
docker compose stop
docker compose -f docker-compose.test.yml --profile auth-test --profile mail-test up -d --build
docker compose -f docker-compose.test.yml --profile auth-test --profile mail-test down -v
npm run typecheck
npm test
```

### Round 232: modules, phase 0

`tests/server/modules.test.ts` reads what Grafito does (588 server functions, 87 routes, 105 tools, 31 jobs, 24 windows and icons,
40 notices, 39 permissions, 224 tables) and asks for one module for each. Against the tag `v1.0.0`: no function, route, tool or
migration was lost. Seven changes made on purpose were each caught: a renamed function, a tool without its extension, a notice with
no module, a renamed job, a route in two modules, a new table with a wider role, and a new file of functions. The browser suites were
not run: the application does not read the list yet.

### Round 233: modules, phase 1

The eight extensions through one door, each one off and on again.

| Test                                                                                                                                                                                                                                   | Result |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| With each one off, its functions, addresses and tools are refused and no other is; with all on, none (`module-door.test.ts`, the 588 functions and 87 routes, eight times)                                                             | ✅     |
| Every function that is refused already said no by itself in the same way, so no screen gets an answer it does not know                                                                                                                 | ✅     |
| Correo off: nothing is synchronized nor sent, what is scheduled waits, deletions go on; on again, it goes on                                                                                                                           | ✅     |
| Git against a made-up GitLab and GitHub: linking, both ways, conflicts, unlinking (`git-sync.test.ts`, 8)                                                                                                                              | ✅     |
| In the browser, with notes inside: linking by hand and a phrase of a PDF, mentions, the graph's window and copying it again, a diagram, a window left open when its module goes off (`modules.e2e.mjs`, 10)                            | ✅     |
| 10 suites around them: mail (53), scheduled mail (11), everyday, extensions, MCP, desk, projects, LaTeX, calls, organizations. Scheduled mail needs `TZ=UTC` where the machine is not in it: its browser is, and the test counts by it | ✅     |

### Round 234: modules, phase 2

The bell, the calls and the projects without the chat.

| Test                                                                                                                                                                                                                                                        | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| With everything of the chat refused, in the browser: a change of a task is seen at once, the bell rings and a call rings and is declined (`modules.e2e.mjs`, 11)                                                                                            | ✅     |
| By the live connection, whoever has no chat hears of the bell, the calls and the projects, and none of its eight kinds of events (`live.test.ts`)                                                                                                           | ✅     |
| The old notices go although the pass of the chat fails                                                                                                                                                                                                      | ✅     |
| Calls start, ring and end with the chat off, and write nothing in it (`calls.test.ts`)                                                                                                                                                                      | ✅     |
| What **Descargar todos mis datos** carries, and nothing of anybody else, also with every extension off; **Reindexar** (`personal-data.test.ts`, 4). The theme and full screen (`everyday.e2e.mjs`)                                                          | ✅     |
| 13 suites around it: chat (18), its format, encryption, pictures, tasks and backup, bell, calls (16), planned calls, projects, working together, tracker, sprints. The chat's failed once while the machine was running other tests, and passed whole alone | ✅     |

The suites of the federation in the browser were not run: they need several instances. Its server tests pass.

### Round 235: modules, phase 3

Calendario, Chat, API REST, Asistentes and WebDAV with a switch.

| Test                                                                                                                                                                                                                                  | Result                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| With each of the thirteen off, its functions, addresses and tools are refused and no other is (`module-door.test.ts`)                                                                                                                 | ✅                        |
| Off is off for the owner of the installation too, and the role is not touched; tokens; WebDAV by password field and by bearer; the bell; alerts that fall due meanwhile; what another instance is told (`modules-people.test.ts`, 10) | ✅                        |
| Migration 0136 on a database with 219 roles: all got `webdav.use`, and the 166 with `api.use` got `mcp.use`                                                                                                                           | ✅                        |
| In the browser: the five off from the administration, seen in a window open all along without loading it again, their addresses, disk and assistants refused, and everything as it was when they are back (`modules.e2e.mjs`, 12)     | ✅                        |
| 22 suites around them: extensions, API, MCP, WebDAV, second factor, calendar, chat, bell, calls, scheduled mail, rules, workspaces, references of tables, administration, access, security, projects, desk                            | ✅ (3 skipped, as before) |

The suites of the federation in the browser were not run: they need several instances. Its server tests pass.

### Round 236: modules, phase 4

Tablas, Aplicaciones, Office, Firmas, Dibujos, Descubrimiento and Mesa de ayuda with a switch.

| Test                                                                                                                                                                                        | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| With each of the twenty off, its functions, addresses and tools are refused and no other is (`module-door.test.ts`)                                                                         | ✅     |
| Off, each kind of document is read and not changed, by its owner either; what is out closes and comes back; a role without the new permissions only reads (`modules-documents.test.ts`, 11) | ✅     |
| Migration 0137 on a database with 224 roles: 1568 permissions given, 7 to each                                                                                                              | ✅     |
| In the browser: the seven off from the administration with a table open, three public links, each document opened, and everything back; the bridges of the graph (`modules.e2e.mjs`, 14)    | ✅     |
| 35 suites around them: tables (10), applications (4), Office, signatures, LaTeX, discovery, desk, rules, projects, workspaces, sharing, MCP, API, administration                            | ✅     |
| `admin-people.e2e.mjs`: opened again at once, a person showed the role they had before. The form now closes once the list is read again                                                     | ✅     |

The suites of the federation in the browser were not run: they need several instances. Its server tests pass.

### Round 237: modules, phase 5

Each module for all the organizations or only some.

| Test                                                                                                                                                                                                                                      | Result                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Two organizations with different modules, one below another, a person in both and one in none; documents of each opened by the others; roles, assistants, notices, scheduled mail, projects and desk (`modules-orgs.test.ts`, 13)         | ✅                        |
| For all, as after updating: no module asks anything more of the database                                                                                                                                                                  | ✅                        |
| The organizations chosen for the projects are kept when updating; with the only one deleted, they are for none                                                                                                                            | ✅                        |
| In the browser: chosen from the administration; what each one is offered, the table of the other one changed or only read, and back (`modules.e2e.mjs`)                                                                                   | ✅                        |
| 38 suites around them, with phases 4 to 7 together. The mail sent at its time, the blocked extensions and the graph after stopping Grafeno failed among the others, with thousands of test vaults waiting to be indexed, and passed alone | ✅ (2 skipped, as before) |

### Round 238: modules, phase 6

What a new installation starts with.

| Test                                                                                                                                           | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| The three starts, only for the first administrator, with nothing turned off when updating, and not on a light Hub (`first-modules.test.ts`, 5) | ✅     |
| An empty database, the first run in the browser: **Núcleo** is chosen at first and turns on none of the 21; **Completo**, all of them          | ✅     |
| In the browser with everything off: a folder, a note, sharing, search and the administration (`modules.e2e.mjs`)                               | ✅     |
| The stack of `docker-compose.core.yml` starts and answers (the "Compose stack" workflow)                                                       | ✅     |

### Round 239: modules, phase 7

Inventario, the first module made only with the registry.

| Test                                                                                                                                                                                 | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Places, items, the four movements, the minimum and its notice, what each role and organization reaches, off, personal data, and an organization with movements (`stock.test.ts`, 12) | ✅     |
| In the browser, on Postgres: turned on, set up, moved, two people taking the last of an item at once, the bell, off and on again (`stock.e2e.mjs`, 6)                                | ✅     |
| Going back to `/stock` opened the last item instead of the list. The address now decides what the window shows                                                                       | ✅     |
| The three permissions are out of reach of a Hub (`capabilities.test.ts`)                                                                                                             | ✅     |

### Round 240: a new version, and a mail with a null character

| Test                                                                                                                              | Result |
| --------------------------------------------------------------------------------------------------------------------------------- | ------ |
| A page open since before an update is told, once for each version, and **Recargar** brings the new one (`new-version.e2e.mjs`, 2) | ✅     |
| A mail with a null character never became a ticket. It is taken out, as in tables and fields (`desk-mail.test.ts`)                | ✅     |

### Round 241: Salud and Admisión

| Test                                                                                                                                                                                                   | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Registered once, looks alike, not identified, found by name, document, date and number, two changes at once, arrivals step by step, what each role and institution reaches, off (`clinic.test.ts`, 14) | ✅     |
| No table of the database has a name, document, date of birth, phone or reason of a patient as it is, and the change of the key of the installation (`clinic.test.ts`)                                  | ✅     |
| The log of reads, the versions and the events are refused by the database when something changes or deletes them (`clinic.test.ts`)                                                                    | ✅     |
| `js-yaml` 4.3.2, of a build tool, had an advisory ([GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j)): 4.3.3                                                                    | ✅     |
| In the browser: one icon, the menu on the left (found, folded, favorites, on a phone), registered, arrives and goes, the same document, who has seen it, off and on (`clinic.e2e.mjs`, 8)              | ✅     |

### Round 242: themes, the graph and big vaults (four pull requests)

| Test                                                                                                                                                                | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Sixteen themes in their light and dark tones: contrast, what is stored and the first paint (`theme.test.ts`), and the calendar with them (`calendar.e2e.mjs`, 21)   | ✅     |
| A vault that does not fit in localStorage: kept, read again, two tabs, closing with something unsent, signing out (`large-copy.e2e.mjs`, 6; `sync-race.e2e.mjs`, 5) | ✅     |
| The graph in 2D and 3D with its new motion (`discovery-alerts.e2e.mjs`)                                                                                             | ✅     |
| The effects of the 3D graph went on drawing with its window minimized or behind another. Now 34 draw calls a second in front, and none minimized                    | ✅     |
| `modules.e2e.mjs` (16) and `clinic.e2e.mjs` (8) with the four together                                                                                              | ✅     |

### Round 243: the window of the modules, and what one that is off costs

| Test                                                                                                                                                                                                                                                         | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Admissions listed whole or only those here, found by their patient, by pages; one read, changed while it goes on, two at once, what it said kept and sealed, who may (`clinic.test.ts`, 16)                                                                  | ✅     |
| Changing an admission asked for a second connection inside its transaction, and waited for itself. Now its key is read with it                                                                                                                               | ✅     |
| In the browser: tabs by one and two clicks, kept without names of patients, columns, the menu folded, a patient registered on the way of an admission, going back with something unsaved, on a phone , with Admisión inside Pacientes (`clinic.e2e.mjs`, 12) | ✅     |
| Closing a tab went to its neighbour, and not to the one before; the buttons of a wide table were out of sight                                                                                                                                                | ✅     |
| One question to the database for all the switches, and no background work of a module that is off (`module-cost.test.ts`, 4)                                                                                                                                 | ✅     |
| All off, at rest: 804 transactions a minute before, 626 now; 629 ms of processor a minute before, 502 now                                                                                                                                                    | ✅     |
| `scripts/module-services.sh` stops the services of the modules that are off (625 MB) and brings them back                                                                                                                                                    | ✅     |
| The thirteen suites it touches: `modules` (16), `stock` (6), `extensions` (4), `admin-tools` (6), `desktop-windows` (19), `calendar` (21), `projects` (9), `rules` (4), `repos` (4), `calls` (16), `desk` (5), `mail` (53)                                   | ✅     |
| Inventario: a movement opened before the item was read again offered the same warehouse as from and to                                                                                                                                                       | ✅     |

### Round 244: Citas, the catalogues, and the forms and tables of Salud

| Test                                                                                                                                                                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Free times by service, professional, room and patient, across a change of hour; two at once, past, out of hours; the same one sent twice; changed, with what it said sealed; came, did not come, cancelled, admitted (`clinic-appointments.test.ts`, 9) | ✅     |
| Catalogues: what they start with, code and name once, what is needed stays in use, what is of the institution and of each centre (`clinic-appointments.test.ts`)                                                                                        | ✅     |
| In the browser: an appointment in three steps with everything made on the way, one taken while it is confirmed, the bar, the keyboard, Escape by level, the focus back, a long name, 360, 768, 1440 and 1536×816 (`clinic-appointments.e2e.mjs`, 8)     | ✅     |
| Making something from a choice took the focus back although whoever writes was already in another field                                                                                                                                                 | ✅     |
| The rest of Salud with the new forms and tables (`clinic.e2e.mjs`, 12)                                                                                                                                                                                  | ✅     |

### Round 245: the tabs of a patient, the catalogues and what is required

| Test                                                                                                                                                                                                        | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Catalogues written when they are asked for, two cantons called the same, one that is deleted kept by whoever has it (`clinic.test.ts`)                                                                      | ✅     |
| What is required: only what makes sense for them, nothing of somebody unidentified, and the patients there were as they were (`clinic.test.ts`)                                                             | ✅     |
| Patients written before there were tabs, with their contact (`clinic.test.ts`)                                                                                                                              | ✅     |
| In the browser: the tabs with the arrows, what is wrong in another tab, deleted and restored, a canton of its province, what is required asked for (`clinic-appointments.e2e.mjs`, 9; `clinic.e2e.mjs`, 12) | ✅     |
| What is pointed at in the lists of Grafito had corners of its own, and not those of the theme                                                                                                               | ✅     |

### Round 246: nobody like that, somebody nobody knows, and names that say which

| Test                                                                                                                  | Result |
| --------------------------------------------------------------------------------------------------------------------- | ------ |
| A provisional patient who is named as somebody who is there: it is asked before it is saved (`clinic.test.ts`)        | ✅     |
| At 382 px: no patients, none like that and not read are told apart, with what each one may do (`clinic.e2e.mjs`)      | ✅     |
| What was looked for is not written as their name nor their document (`clinic.e2e.mjs`, `clinic-appointments.e2e.mjs`) | ✅     |
| Each contact and each button that takes a document out says which one (`clinic.e2e.mjs`)                              | ✅     |
| Escape on a draft, and going on with it: what was written stays (`clinic.e2e.mjs`)                                    | ✅     |

### Round 247: persons and their family, the calendar in Citas, and the official lists

| Test                                                                                                                                                       | Result   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Everybody is a person and a patient is one with a number; the form of a person takes nothing away from a patient (`clinic.test.ts`)                        | ✅       |
| The family: somebody of the same institution, nobody above themselves, and what changes is queued for the graph (`clinic.test.ts`, `graph/clinic.test.ts`) | ✅       |
| Against the test stack, Grafeno holds as many relations as the database, by ids                                                                            | ✅       |
| 223 cantons and 1,285 parishes of INEC, and only those of the cantons that are chosen (`clinic.test.ts`)                                                   | ✅       |
| The files of ICD-10 and LOINC read in the browser: zip, workbook, table, other letters, and files that are not (`clinic-codes.test.ts`)                    | ✅       |
| The official file of ICD-10 of INEC in the test stack: 18,444 codes in 1.4 s                                                                               | ✅       |
| The official file of LOINC, which needs an account: only an invented one with its shape was tried                                                          | —        |
| In the browser: a mother registered from the form, a person made a patient, forms from side to side at 1280 and 1920 px (`clinic.e2e.mjs`, 15)             | ✅       |
| In the browser: the agenda by day, week, month and list, an appointment dragged, changed, cancelled and seen (`clinic-appointments.e2e.mjs`, 10)           | ✅       |
| Choosing a person for a new patient lost the document that was written                                                                                     | ✅ Fixed |

### Round 248: the table of Citas, and the appointments in Calendario

| Test                                                                                                                                                                    | Result   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| The list by patient, document, number, days, professional, service and status, both ways and by pages (`clinic-appointments.test.ts`)                                   | ✅       |
| In the calendar: nothing until it is chosen, each one chooses, only their centres, and nothing with Citas off or without its permission (`clinic-appointments.test.ts`) | ✅       |
| In the browser: the table with its filters and columns, and an appointment made, changed, cancelled and seen from its bar (`clinic-appointments.e2e.mjs`, 11)           | ✅       |
| In the browser: the box in Calendario, the appointment by day and month, opened in Salud, and the box gone with Citas off (`clinic-appointments.e2e.mjs`)               | ✅       |
| Patients, persons and the calendar go on as they were (`clinic.e2e.mjs`, 15; `calendar.e2e.mjs`, 21)                                                                    | ✅       |
| The name of a patient who was seen was crossed out in the calendar                                                                                                      | ✅ Fixed |

### Round 249: Enfermería, and the diagnoses out of a database

| Test                                                                                                                                                        | Result   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| What is measured by age, mean pressure, corrected height, body mass, and what is refused (`clinic-nursing.test.ts`)                                         | ✅       |
| Off, nobody waits; on, whoever comes does, unless their service goes straight on; sent there and past it by hand (`clinic-nursing.test.ts`)                 | ✅       |
| An attention saved twice is one, moves its appointment on, is sealed, and what is corrected keeps what it said (`clinic-nursing.test.ts`)                   | ✅       |
| Without its permission, or of another institution: nothing (`clinic-nursing.test.ts`)                                                                       | ✅       |
| In the browser: from the appointment to nursing and back, corrected, in the record of the patient, and without an appointment (`clinic-nursing.e2e.mjs`, 7) | ✅       |
| A table of diagnoses with each code twice, lines not in use and letters written twice (`clinic-codes.test.ts`)                                              | ✅ Fixed |
| While a list was still coming, a field that finds offered to make what was already in it (seen as a test that failed now and then)                          | ✅ Fixed |

### Round 250: Atención médica, what nursing asks, and the right click

| Test                                                                                                                                                                   | Result   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Waits here whoever is through nursing or past it; a draft is not of the record and another physician takes it up (`clinic-care.test.ts`)                               | ✅       |
| It ends with its reason, an answer about allergies, a main diagnosis and where; diagnoses only of the list that is loaded (`clinic-care.test.ts`)                      | ✅       |
| Only who did it corrects it; every version and every look at a record is kept (`clinic-care.test.ts`)                                                                  | ✅       |
| Somebody comes only to be measured; pain, consciousness and what they breathed; allergies and blood type are of the patient and sealed (`clinic-nursing.test.ts`)      | ✅       |
| In the browser: a draft left and taken up, what is missing said in its tab, a diagnosis found in CIE-10, prescription printed and corrected (`clinic-care.e2e.mjs`, 6) | ✅       |
| In the browser: nursing with its new fields, and a right click on a line and on the list (`clinic-nursing.e2e.mjs`, 7)                                                 | ✅       |
| The page of a patient has no tab of Citas, Enfermería nor the clinical record (`clinic-appointments.e2e.mjs`, 11; `clinic.e2e.mjs`, 15)                                | ✅       |
| Keeping a draft took away a line of the background that was added and not written yet                                                                                  | ✅ Fixed |

### Round 251: the codes of HL7 in the catalogues, and a right click on the tabs of a module

| Test                                                                                                                                                        | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Each line says its standard, and the seven that have none do not pass for one (`clinic-standards.test.ts`)                                                  | ✅     |
| Over the catalogues of before: each gets its code, one that somebody changed is kept, ids stay, and twice is the same (`clinic-standards.test.ts`)          | ✅     |
| Two lines with the same code of a standard, not with one of its own; one made from a name does not take the code of a standard (`clinic-standards.test.ts`) | ✅     |
| A document registered with the code of before says that of now (`clinic-standards.test.ts`)                                                                 | ✅     |
| In the browser: the standard in the list, and a new line with a code of HL7 (`clinic-appointments.e2e.mjs`)                                                 | ✅     |
| In the browser: right click on a tab, close it, the others and those to the right; what is not saved is asked, and the last one stays (`clinic.e2e.mjs`)    | ✅     |
