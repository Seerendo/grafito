# Operating Grafito

This is the runbook for running Grafito with Docker Compose: configuration,
backups, restore, secret rotation, and what to do when something is down.

## Configuration

Put secrets in a `.env` file next to `docker-compose.yml`. It isn't versioned.
The defaults in the compose file are for local testing only.

```dotenv
BETTER_AUTH_SECRET=<openssl rand -base64 32>
BETTER_AUTH_URL=https://notes.example.com
GRAFITO_ENCRYPTION_KEY=<openssl rand -base64 48>
POSTGRES_PASSWORD=<a long random password>
S3_SECRET_KEY=<a long random password>
REDIS_PASSWORD=<a long random password, letters and digits>
BACKUP_PASSWORD=<openssl rand -base64 32, and keep a copy elsewhere>
```

Store `GRAFITO_ENCRYPTION_KEY` somewhere safe, outside the server, such as a
password manager. Without it, saved mail, Git, SMTP and sign-in provider
passwords can't be read.

The internal services (Postgres, Redis, MinIO) only listen on
`127.0.0.1`. Publish only the app, preferably behind a reverse proxy with TLS.

## What holds data

| Service                       | Holds                                                                                                                                                  | Needs a backup?                                                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres (`grafito_pg`)       | Accounts, roles, every vault (notes, file metadata), sharing, versions, trash, API tokens, encrypted Git tokens; file bytes too when there is no MinIO | **Yes**: it is the source of truth                                                                                                                                                                                                                  |
| MinIO (`grafito_s3`)          | The bytes of uploaded files                                                                                                                            | **Yes**                                                                                                                                                                                                                                             |
| Grafeno (`grafito_grafeno`)   | The graph and the search index of the vaults                                                                                                           | No: the graph is copied again from Postgres and search is indexed again by itself (Grafo → **Reconstruir**, Indexación → **Reindexar**)                                                                                                             |
| Redis (`grafito_redis`)       | Session deadlines                                                                                                                                      | No: users only have to sign in again                                                                                                                                                                                                                |
| Secrets (`grafito_secrets`)   | `BETTER_AUTH_SECRET` and `GRAFITO_ENCRYPTION_KEY` when Grafito created them (not set in `.env`)                                                        | **Yes, apart from the database:** without the key, saved Git tokens and the SMTP password can't be read. Copy `/app/.data/secrets` somewhere safe, or set both secrets in `.env`. With encrypted files, also their master key (see Encrypted files) |
| Video calls (`grafito_calls`) | The key between Grafito, LiveKit and the recorder                                                                                                      | No: it is made again                                                                                                                                                                                                                                |

## Scheduled backups

Two services (one image, `docker/backup`) run on the same interval:

- **`backup`** writes a `pg_dump` of the database and deletes the copies older
  than `BACKUP_KEEP_DAYS`.
- **`backup-files`** copies the MinIO bucket after each database copy, so the
  files a dump names are in it. A file deleted in Grafito stays in the copy for
  `BACKUP_KEEP_DAYS` and one day more, so any retained dump can still find its
  own; then `backup` removes it. Only files Grafito recorded as deleted go: an
  emptied bucket never empties the copy. A dump you keep by hand for longer
  needs its own copy of the files.

| Variable                  | Default                                 |
| ------------------------- | --------------------------------------- |
| `BACKUP_PASSWORD`         | Empty: the copies are **not encrypted** |
| `BACKUP_INTERVAL_SECONDS` | `86400` (daily)                         |
| `BACKUP_KEEP_DAYS`        | `14`                                    |

### Encrypted copies

Set `BACKUP_PASSWORD` in `.env` (16 characters or more, for example
`openssl rand -base64 32`; shorter ones stop the copies instead of leaving them
plain) and run `docker compose up -d`.

**Keep that password somewhere outside the server first**, such as a password
manager. Without it nobody can open the copies.

- Copies go to `./backups/encrypted` (`db`, `files`, `secrets`). They are
  encrypted before they reach the disk, with rclone's `crypt` format.
- They also include `GRAFITO_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET`, so the
  mail, Git, SMTP and sign-in provider passwords survive the loss of the
  server. After a key rotation the previous one is kept as
  `GRAFITO_ENCRYPTION_KEY.until-…`, for the copies made before it. Plain copies
  leave them out: there, copy the `grafito_secrets` volume
  apart.
- With encrypted files, their master key is copied too, as `files-master-key`.
  In plain copies the files stay encrypted and the key is left out.
- Copies made before are not touched: the old dumps expire on their own, and
  `./backups/files` stays until you delete it.
- Changing the password starts a new set, copied whole: the copies made with
  the old one are put apart in `./backups/encrypted-until-<date>`, which only
  the old password opens. Nothing deletes that folder: do it when you no longer
  need it, and mind the disk until then.

### Checking them

```bash
docker compose logs --tail 20 backup backup-files
docker compose exec backup grafito-backup list
docker compose exec backup grafito-backup check
```

`check` restores the newest copy into a throwaway database inside its own
container, and checks that the files it names were copied and that the copied
encryption key is the one that sealed its passwords. With encrypted files it
also checks that their master key is in the copy; in plain copies it says which
one is needed. It touches nothing that is
running, and ends with an error when something is missing. Run it from time to
time: a copy that was never restored is not known to work.

Copy `backups/` off the machine regularly, for example with rsync, restic or a
cloud bucket. A backup that lives only on the same disk doesn't protect you
from losing that disk.

To take a backup now:

```bash
docker compose exec backup grafito-backup now
```

## Restore to a point in time

Restoring replaces the whole database with the chosen copy. Every change made
after it is lost.

```bash
# 1. Stop what writes, so nothing changes during the restore.
docker compose stop app mail-sync

# 2. Restore a copy from `grafito-backup list` (without a name, the newest).
docker compose exec backup grafito-backup restore-db grafito-20261025-030000.dump

# 3. Put the files back (only needed if MinIO's volume was lost).
docker compose exec backup grafito-backup restore-files

# 4. Start again.
docker compose start app mail-sync
```

On a new server, with `./backups` and the same `BACKUP_PASSWORD` in `.env`,
start only the storage first (`docker compose up -d backup minio-init`), write
what `docker compose exec backup grafito-backup secrets` prints into `.env`,
except `files-master-key` and, on a Hub,
[`federation-key`](FEDERATION.md#restoring-the-hub), then follow steps 2 and 3 and run
`docker compose up -d`. If the files were encrypted, they open once an
administrator types that `files-master-key`, or the recovery code kept apart, in
Administración → Seguridad.

A plain copy is found only without `BACKUP_PASSWORD`:
`docker compose exec -e BACKUP_PASSWORD= backup grafito-backup list`.

Browsers keep a local copy of each vault. After a restore, users who had
edited since the backup may push those newer local changes again when they
open Grafito. That is usually what you want. To discard them, they can clear
the site data in their browser before signing in.

Restoring one note doesn't require a full restore:

- **Trash:** deleted notes stay in the trash for 30 days.
- **History:** every note keeps its version history.

## Services of the modules

Office, LaTeX, video calls and email have services of their own, which go on
taking memory with their extension off: the app cannot stop a container. After
turning extensions on or off in **Administración → Extensiones**:

```bash
sh scripts/module-services.sh
```

It stops the services of those that are off and starts those of the ones that
are on. Nothing is deleted. An extension cannot be turned on while its service
does not answer, so start that one first, and then turn it on:

```bash
sh scripts/module-services.sh office   # or latex, videollamadas, correo
```

`docker compose up -d` starts them all again: run the script after it.

## First administrator

Until an administrator exists, «Primera vez» asks for an installation code.
The app writes it to its log on the first visit
(`docker compose logs app | grep "Código de instalación"`) and keeps it in
`GRAFITO_SECRETS_DIR/SETUP_CODE`. Set `GRAFITO_SETUP_CODE` to choose it
yourself. Only one administrator is created even if two forms are sent at
once.

It also asks what to start with (Núcleo, Colaboración or Completo), only when
there has never been an account: an installation that updates, or that is
restored from a backup, is not asked and keeps its extensions as they were.

## Encrypted files

Administración → Seguridad → **Cifrado de archivos** encrypts every file stored
from then on: uploads, saved versions and mail attachments, in MinIO or in
Postgres. How, and what it does and doesn't protect from:
[adr/0001-file-encryption.md](adr/0001-file-encryption.md). Notes, extracted
text and the graph stay readable in the database.

**There is no way back.** It can't be turned off, and an earlier version of
Grafito can't open what is already encrypted. Before turning it on:

1. Set `BACKUP_PASSWORD` and check the copies (`grafito-backup check`).
2. Keep the recovery code Grafito shows somewhere outside the server, such as a
   password manager or paper. Whoever has it and the storage can read the files.
3. Type it back. Only then are files encrypted.

Files stored before stay as they were and open as always until you press
**Cifrar los anteriores** in the same screen, which says how many are encrypted.
Versions, the trash and mail attachments are included.

- Each file is encrypted apart, read back and compared before it takes the place
  of the original. People keep working; stopping Grafito at any point is safe,
  and it goes on by itself.
- **It needs room for a second copy of the files**, in MinIO and in `./backups`:
  the original is deleted 7 days later, and only if the encrypted one opens; its
  backup goes when no kept dump needs it (`BACKUP_KEEP_DAYS` more). Check the free
  space first.
- A file that can't be encrypted stays as it was and is tried again. The usual
  reason is that it was already missing from the storage; the log of `app` names it.
- Backups made before hold the readable files until they expire
  (`BACKUP_KEEP_DAYS`), or until you delete them.

The key is in the `grafito_secrets` volume, in `files-master-key`. If it is
lost, files neither open nor can be stored, and Grafito never creates another in
its place: type the recovery code in the same screen. To read the code again:

```bash
docker compose exec app cat /app/.data/secrets/files-master-key
```

Rotating the master key isn't available yet.

## Rotating secrets

When `.env` doesn't set `BETTER_AUTH_SECRET` or `GRAFITO_ENCRYPTION_KEY`, or
sets the example values older versions of `docker-compose.yml` shipped,
Grafito creates its own on first start and keeps them in the `grafito_secrets`
volume (`server/install-secrets.ts`).

- On the first start after upgrading, everyone signs in again.
- Unless `GRAFITO_ENCRYPTION_KEY_PREVIOUS` is set, the old example encryption
  key acts as the previous key only until the app has started: then what
  was saved with it is sealed again with the installation key (`server/secret-rotation.ts`) and the example stops being
  accepted.

To use your own instead, set them in `.env` as below.

### `GRAFITO_ENCRYPTION_KEY` (encrypts stored passwords and tokens)

It seals the Git tokens, the SMTP password, people's mail accounts (passwords
and OAuth tokens), the LDAP, OAuth and SSO secrets, and the keys of the patients
of Salud.

1. Generate a new key: `openssl rand -base64 48`.
2. In `.env`, put the current value in `GRAFITO_ENCRYPTION_KEY_PREVIOUS` and the
   new one in `GRAFITO_ENCRYPTION_KEY`. When `.env` has no current value,
   Grafito created it: `docker compose exec app cat
/app/.data/secrets/GRAFITO_ENCRYPTION_KEY`.
3. Run `docker compose up -d` (the app and `mail-sync` need the same key).
4. On start, everything sealed with the previous key is sealed again with the
   new one. Wait for «Ya se puede quitar GRAFITO_ENCRYPTION_KEY_PREVIOUS» in
   `docker compose logs app`, then remove it. An interrupted pass continues on
   the next start.
5. Run `docker compose exec backup grafito-backup now`, so the encrypted
   copies have the new key.

The database records which key it uses (an identifier, not the key). If the app
starts with another one, because the `grafito_secrets` volume was lost or
replaced, the log says «GRAFITO_ENCRYPTION_KEY no es la clave…» and Grafito
stores no new passwords until the right key is back: get it with
`grafito-backup secrets`, from your own copy of the volume or from `.env`.

If the key is **lost**, nothing can recover those secrets, **nor the patients of
Salud**: keep a copy apart from the server before the first one. Accept the new one:

```bash
docker compose exec postgres psql -U grafito -c "delete from app_setting where key = 'encryption_key_id'"
docker compose restart app mail-sync
```

Then reconnect the Git links and mail accounts, and type the SMTP password and
the sign-in providers' secrets again. Notes and accounts are unaffected.

### `BETTER_AUTH_SECRET` (signs sessions)

Changing it invalidates every session, so everyone has to sign in again. It also
encrypts the second factors: whoever has one can't sign in until it is removed
([below](#someone-lost-their-second-factor)). Nothing else is lost.

1. Generate a new secret: `openssl rand -base64 32`.
2. Put it in `.env` and run `docker compose up -d app`.

### Someone lost their second factor

With a recovery code they sign in as usual. Without one, an administrator opens
the person in **Administración → Usuarios** and presses **Quitar segundo factor**.
For the initial administrator, on the server (with their user name):

```bash
docker compose exec -T postgres psql -U grafito -v login=admin <<'SQL'
delete from "twoFactor" where "userId" = (select user_id from app_user_role where login_name = :'login');
update "user" set "twoFactorEnabled" = false where id = (select user_id from app_user_role where login_name = :'login');
SQL
```

### Database and MinIO passwords

`POSTGRES_PASSWORD` is applied only when the volume is created. To change it on
an existing installation:

```bash
docker compose exec postgres psql -U grafito -c "alter user grafito password 'NEW_PASSWORD'"
```

Then update `.env` and run `docker compose up -d`.

`REDIS_PASSWORD` is read on every start: change it in `.env` and run
`docker compose up -d`. It goes inside an address, so use letters and digits.

## Networks

Each service is only on the networks it needs (the end of
`docker-compose.yml`). `latex` and `collabora`, which open files other people
wrote, cannot reach Postgres, Redis or MinIO, and `latex` and `grafeno` have no
way out to the internet. A service of your own that needs the database joins
the `data` network.

The gateway's access log leaves out the query of each address, the token of a
public link and the referrer, because they can carry access tokens.

The [video calls](CALLS.md) are the exception to the single port: browsers reach `livekit` directly
at `7882/udp` and `7881/tcp`.

## Many users at once

One app instance is enough for about a thousand people working at the same
time with normal pauses (measured: 1,000 simultaneous users reading,
saving and browsing a workspace of 8,900 notes, median 27 ms, 95% under
70 ms). For more, or for headroom, run several instances behind the gateway:

```bash
docker compose up -d --scale app=4
```

- The gateway spreads requests over all of them (it follows the containers'
  addresses as they change).
- Who is editing a note is kept in Redis, so every instance sees it.
- The chat needs Redis with several instances: it carries messages from one to
  the others. Without it they are saved all the same, and are seen on opening
  the conversation again.
- Each open browser keeps one connection for the chat (about 85 KB in the app).
  A proxy in front must allow long answers without buffering them: with nginx,
  the `proxy_read_timeout 1h` of the README is enough.
- Scheduled jobs (Git sync, mail notices) run once per round, not once per
  instance; migrations are applied by the first instance that starts while
  the others wait.
- Each instance opens up to `GRAFITO_DB_POOL` (15) database connections plus
  5 for sign-ins. With 4 instances that is 80, under Postgres's default
  `max_connections` of 100. For more instances, lower `GRAFITO_DB_POOL` or
  raise `max_connections`.
- The tree of each shared item or workspace is built by one instance and
  kept in Redis for the rest. A workspace is filtered per reader after that
  cache (which folders they can see); the cached tree stays the full one. Each
  instance also keeps short caches of its own (permissions, sessions for a
  few seconds); none serves anything older than its short limit, so no sticky
  sessions are needed.

### With a million people

Measured in December 2026 with `tests/e2e/load.mjs`: 1,000,000 people, 20,000
organizations (one of 50,000 members), 11 million events, 2 million notes and
200,000 scheduled messages (7 GB), on one computer of 16 threads that also ran
Postgres and the program that asks. The mix is 45% reading the calendar, 32%
listing notes, 18% writing and 5% searching events. None failed.

| Instances | At once | Per second | Median | 95% under |
| --------- | ------- | ---------- | ------ | --------- |
| 1         | 16      | 308        | 48 ms  | 86 ms     |
| 1         | 256     | 289        | 0.8 s  | 1.3 s     |
| 1         | 1,000   | 274        | 3.1 s  | 6 s       |
| 4         | 64      | 449        | 85 ms  | 0.4 s     |
| 4         | 1,000   | 566        | 1.6 s  | 2.7 s     |
| 4         | 3,000   | 511        | 4.7 s  | 8.7 s     |

«At once» are requests without a pause between them, not people. With one
action every twenty seconds, 289 per second are about 5,800 people working and
566 about 11,000: how many accounts exist hardly matters, how many work at the
same time does. More than that needs more instances on other machines, and then
a Postgres of its own.

- Each instance uses one processor core. Signing in costs CPU on purpose: about
  40 passwords per second and instance.
- 100,000 calendar alerts due in the same minute take Grafito about two minutes,
  plus what the mail server needs to accept them. Scheduled mail is taken at 3,000
  per second or more, with no message taken twice.
- The administration screens (users, organizations, workspaces, space by person
  and by portfolio, assigned space) search and turn pages on the server, 100 rows
  at a time. With 100,000 people, 20,000 organizations and 200,000 portfolios
  each opens in under a second and carries about 40 KB. They were not measured
  with a million.
- **Known limit:** in **Espacio por portafolio**, a word that is in everybody's
  portfolios takes longer to search (0.7 s with 100,000 people), and in
  **Espacio asignado** the totals add up every file.
- Not measured at this size: Grafeno's index (search inside documents) and the
  mail synchronization.

### With many projects

With a million work packages in a thousand projects, opening a project, a package or one's own tasks takes about a tenth of a second;
looking at all the projects at once, about one second. The figures and what was not measured are in
[Projects: engine](PROJECTS-ENGINE.md#83-load-phase-14).

## A table, a drawing or an Office file only opens to be read

- Its extension is off in **Administración → Extensiones** (Tablas, Aplicaciones, Office, Firmas, Dibujos). Turning it on brings
  back everything, its public links too.
- The role does not have its permission, in **Usuarios y permisos → Roles → Herramientas**. The roles there were got them when
  updating; one made afterwards has to be given them.
- The organization the document is of does not have it: what counts is that of its workspace, or those of the owner of the Carpeta
  Personal, and not those of whoever opens it.

## WebDAV

Open `https://notes.example.com/dav` (or `http://<the server>:8080/dav`) in a
WebDAV client.

- The username and password are the Grafito ones.
- A 403 with **Tu rol no puede usar WebDAV** is a role without the **WebDAV** permission. One with
  `"code": "module_off"` is WebDAV turned off in **Administración → Extensiones**.
- An LDAP, OAuth or SSO account has no Grafito password. Create a personal
  API token in **Cuenta → API** and put that `gft_…` value in the username
  or the password.
- A token limited to other uses, or to reading, gets 403.
- `Depth: infinity` is answered 403. Leave `Depth` empty, or set it to `0`
  or `1`.
- Locks are kept in the memory of each app process. With several instances
  (`docker compose up -d --scale app=4`), a lock taken on one instance is
  not seen by the others. Restarting an instance drops the locks it held.
  A lock lasts at most one hour.

## Audit

**Administración → Monitorización y logs → Auditoría** lists sign-ins (also
the refused ones), password changes, administration changes, uploads,
downloads, WebDAV changes, personal tokens, MCP calls, refused requests,
files the antivirus rejected, and what is deleted from the trash for good. Filter it, then export CSV or JSON (up to 5000 rows).

Behind a reverse proxy or a tunnel, set `GRAFITO_TRUSTED_PROXY`, or every row
keeps the proxy's address
([README](../README.md#reaching-it-from-other-machines)).

Retention is 365 days unless you set another value there (7 to 3650). Rows
older than that are deleted about every ten minutes, the next time something
is recorded. The short list under **Logs de sistema** is separate and is not
pruned by this setting. It shows the latest 200 lines that match its filters:
user, text in the description or area, and a from/to date and time in the
viewer's time zone.

## Antivirus

`docker compose up -d --build` starts `clamav/clamav:1.5` with the other
services. There is no profile to turn on. Port 3310 stays on the compose
network and is not published. The first start loads the signature database:
plan for about 1 GB of RAM and several minutes. The app does not wait for
that load to finish.

Scanning is on by default. The address is the service name `clamav` and port
`3310`. Where ClamAV runs elsewhere (an installation without containers, for
example), set `CLAMAV_HOST` and `CLAMAV_PORT` in the app's environment.

**Administración → Seguridad** is the place to change the server, the
port and the timeout (5 to 900 seconds, 300 by default), or to turn scanning
off. That needs the `security.manage` permission. Until someone saves that
screen, the address above applies. After a save, the screen wins,
including turning scanning off. **Fuentes → Comprobar** also says whether
ClamAV answers.

If scanning is on, a file that is not clean is refused and the object is
deleted: 422 when a signature matches (the message names it), 413 when the
file is larger than the scanner accepts, 503 when the scanner times out or cannot be reached. In a
multi-file upload only that file is left out; the summary lists it.

Nothing is kept that was not checked whole, so the scanner's limits are also
limits for uploads. clamd's own are 100 MB per file, less than an upload limit
raised in **Seguridad**, and its files were refused with «más grande de lo que
el antivirus puede analizar». Compose raises them as far as clamd goes, just
under 2 GB: `StreamMaxLength` and `MaxFileSize` 2000 MB, `MaxScanSize` (with
what an archive holds) 4000 MB, `MaxScanTime` 15 minutes. In a clamd of your
own, set the same in `clamd.conf`. While scanning is on, **Seguridad** does not
accept an upload limit over 2000 MB, and a larger file is refused before it is
uploaded. The app reads the file from storage as it sends it, so a large one
does not fill its memory; clamd keeps it in its temporary folder while it
checks it.

Scan time grows with the number of pages, not the size: on the test machine a
1000-page PDF took about 14 s and a 12 000-page one about 70 s. A screen saved
before this change keeps its own timeout (often 60 s); raise it there if long
PDFs fail with «no terminó de analizar el archivo a tiempo». clamd also stops
a single scan after its own `MaxScanTime` (120 s by default). Compose sets
`AlertExceedsMax`, so a file clamd stopped reading at that or another of its
limits (more than 10,000 files in an archive, for example) is refused with 413
instead of passing as clean; set the same in a clamd of your own. Note text is not scanned. The first start can take several
minutes before **Seguridad → Comprobar** says ClamAV answers.

The test stack starts the same service with
`docker compose -f docker-compose.test.yml up -d`.

## File extensions

**Administración → Seguridad**, below the antivirus, holds two lists (permission
`security.manage`):

- **Bloquear la subida**: the extension cannot be uploaded from the browser or
  WebDAV (415). The browser skips those files before sending them and names
  them when the upload ends. Files already stored stay.
- **Subir sin indexar**: the file uploads, opens and syncs as usual, but its
  name and text stay out of the search index. A note counts as `.md`. Changing
  this list reindexes everything in the background, so stored files drop out
  or come back.

Pick from the common extensions or type others, separated by commas. Only the
last extension counts (`backup.tar.gz` is `gz`). The lists are
`upload_blocked_ext` and `index_blocked_ext` in `app_setting`.

## Folder classification

**Administración → Seguridad → Clasificación de carpetas** (permission
`security.manage`) says what each level allows in the whole system; how folders
get a level is in the [README](../README.md#classifying-folders). It is
`classification_policy` in `app_setting`, and the levels are in `folder_class`.
Turning off **Buscar en el contenido** takes the documents out of the index and
the search service in the next minutes; turning it on indexes them again.
With the [federation](FEDERATION.md) on there is one more, **Otras instancias**: whether people
of other instances may see it, whichever way it reached them. It is closed at first for
**Confidencial**, and always for **Restringido**.

## File cleanup

**Administración → Seguridad → Limpieza automática** (permission
`security.manage`) deletes for good the documents that have gone longer than a
period without changes: never (the default), minutes, hours, days, months or
years, for uploaded files only or for notes too. It skips the trash and cannot be
undone:

- the file's bytes and every version leave the object storage (MinIO, or
  Postgres without it);
- its text, versions, comments, signatures, table rows and links leave the
  database, its name is emptied, and only an empty marker with its id stays, so
  a browser that still held it cannot send it back;
- the search index and the graph drop it, and every browser holding the vault
  forgets it at its next sync;
- the audit log records each pass (`retention.purge`, how many and how many
  bytes).

Saving a period first shows how many documents and how much space it would
delete right now, and asks. The app checks every minute for periods in minutes
or hours and every ten minutes otherwise, a few hundred documents per pass.
Backups are not touched: a database dump keeps what it held until it expires
(`BACKUP_KEEP_DAYS`), and the files leave the copy a day after that. Delete them
by hand when they must be gone sooner. The policy is
`file_retention` in `app_setting`.

## Extensions

Administración → Extensiones lists Grafo, LaTeX, Correo electrónico,
Videollamadas (LiveKit), Mermaid, Vínculos and Git (Correo electrónico → the `mail-sync` worker's heartbeat).
The ones with a service of their own are checked against it (Grafo →
Grafeno, LaTeX → `latex`, at most every 10 s, or at once with **Comprobar
conexión**):

- An extension only turns on when its check passes.
- One that is on and loses its service is paused, not turned off: the app
  hides it (the graph, **Nuevo documento LaTeX**, compiling) and the
  administrator's choice stays. Open pages notice within a minute.
- Under its name it says which organizations have it. Press it to choose only some; those below have it too. With none left, because
  the one chosen was deleted, it says **Ninguna organización**: nobody has it but whoever is in none, if that is marked.
- When the service answers again it resumes on its own. Grafo copies what
  changed meanwhile and checks at once which vaults Grafeno still holds, in
  case it restarted empty.

Mermaid, Vínculos and Git have no service to check. The table is still
`app_plugin` and the permission `plugins.manage`, so existing roles and
choices carry over; migration 0044 adds LaTeX, on.

## Email accounts

The `mail-sync` service (the app image with `node .output-mail/main.mjs`)
copies people's mail accounts in the background; the web app only reads what
it stored. It starts with the rest and stays idle until an administrator turns
on the **Correo electrónico** extension. Scale it with
`docker compose up -d --scale mail-sync=2`; each worker takes
`MAIL_SYNC_DB_POOL` (6) database connections. It needs outbound access to the
mail servers (IMAP 993/143, SMTP 587/465, Gmail and Microsoft endpoints). Its state is in
Postgres (backed up with the rest) and downloaded attachments in MinIO. Each
person connects their accounts in their Account; private IMAP servers
(`MAIL_TRUSTED_HOSTS`) and the Gmail and Microsoft OAuth applications
(`MAIL_GMAIL_*`, `MAIL_MICROSOFT_*`) go in `.env`. Setup, variables and
troubleshooting: [MAILBOX.md](MAILBOX.md).

## LaTeX

The `latex` service starts with the rest (`docker compose up -d --build`
builds it the first time; plan several minutes and a few GB of image):

- `latex` (docker/latex): TeX Live compiling with `pdflatex`, or XeLaTeX when
  the document starts with `% !TEX program = xelatex`; BibTeX or biber run
  when the document has a bibliography. Packages: the LaTeX base, recommended
  and extra collections, extra fonts, pictures (TikZ, pgfplots), science,
  publishers, humanities, Spanish, English and European languages. Without
  shell escape, reading only its own folder, as a non-root user, 120 s per
  compilation with every pass (`LATEX_TIMEOUT_SECONDS`). It only receives the
  source being compiled. To add packages, add Debian `texlive-*` packages to
  docker/latex/Dockerfile and rebuild. `LATEX_URL` in the app points at it
  (`http://latex:8080`); `LATEX_URL=` turns compilation off, and `.tex` files
  still open and save.

Its port is not published.

### OCR removed

Grafito no longer reads text from scanned PDFs or images; no other engine
replaces it. Scans and photos are stored, shown and downloaded as before,
and search finds them by name. Upgrading from a version with OCR:

- Back up the database first (see Scheduled backups): migration 0045 drops
  `ocr_text`, the text the OCR had read. That text came from the stored
  files, which are kept; no document or file is deleted.
- The same migration has the documents that were indexed with OCR text
  indexed again without it, and removes OCR from Administración →
  Extensiones.
- `docker compose up -d --remove-orphans` removes the old `ocr` container;
  `docker image rm grafito-ocr:1` frees its image. `OCR_URL`, `OCR_JOBS`,
  `OCR_MAX_PAGES` and `OCR_TIMEOUT_SECONDS` are no longer read.

## Indexing large uploads

The indexer works through up to 50 documents per pass, about three seconds
at a time, and yields to requests between documents. A PDF is read page by
page, up to the 1,000,000 characters that are indexed of each document (some
400 pages). What comes after is not found by a search; an assistant can read
up to 5,000,000. The text takes about its own size in Grafeno and again in
Postgres, before compression, and each of the two reads it back on a search. A folder of a
thousand files is indexed while it uploads. After deleting many documents,
their index entries are removed in batches of 500.

## When something is down

`docker compose ps` shows whether each service is healthy. The app, the
gateway and ClamAV have health checks of their own: `GET /api/health` answers
200 while the app runs and reaches Postgres and 503 otherwise, through the
gateway too (`curl http://127.0.0.1:8080/api/health`). ClamAV turns healthy
once its signatures are loaded, which takes minutes on the first start.

| Symptom                                                | Check                                                                            | Fix                                                                                                                                                                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The page doesn't load                                  | `docker compose ps`, `docker compose logs --tail 100 app`                        | `docker compose up -d`. If `app` restarts in a loop with `ENOTFOUND postgres`, Postgres isn't healthy yet: `docker compose logs postgres`.                                                               |
| Sign-in fails for everyone                             | `docker compose logs app \| grep -i auth`                                        | Make sure `BETTER_AUTH_URL` is the address people actually use, and that `BETTER_AUTH_SECRET` didn't change by accident.                                                                                 |
| Every page says that Grafito is stopped for its safety | `docker compose logs --tail 20 app` says that the database is of a newer version | Put the newer version again, or go back with the data too: [Updating and migrating](../README.md#updating-and-migrating). Nothing was changed.                                                           |
| Search returns nothing                                 | Administración → Monitorización y logs → Indexación                              | Grafeno is the search engine: if the board says it does not answer, start it (`docker compose up -d grafeno`). Indexing waits meanwhile and resumes by itself; **Reindexar** walks every document again. |
| A word inside a file is missing from search            | Administración → Monitorización y logs → Indexación                              | The background pass reads notes and files one at a time. **Reindexar** walks them again. Old `.doc` files are not read.                                                                                  |
| The graph button and Menciones are gone                | Administración → Monitorización y logs → Grafo                                   | Start Grafeno (`docker compose up -d grafeno`) and check **Extensiones → Grafo**. They come back within a minute; everything else keeps working.                                                         |
| Every upload fails as soon as it finishes              | Scanning is on by default (Administración → Seguridad)                           | Wait until **Seguridad → Comprobar** says ClamAV answers. The first start can take several minutes. Or turn the antivirus off on that screen.                                                            |
| Everyone is signed out                                 | Redis was restarted or flushed                                                   | Nothing to fix: session deadlines are recreated on the next sign-in.                                                                                                                                     |
| Disk full                                              | `docker system df`, `du -sh backups`                                             | Lower `BACKUP_KEEP_DAYS`, move old dumps elsewhere, run `docker system prune`.                                                                                                                           |
| Data loss or corruption                                | —                                                                                | Restore the latest good dump (see above).                                                                                                                                                                |

## Upgrading

The steps, the copy to make first and how to go back are in the README:
[Updating and migrating](../README.md#updating-and-migrating). With encrypted
files, never go back to a version without them.

Since Better Auth 1.7 the SSO provider returns to `/api/auth/callback/sso`
(Administración → Autenticación → SSO shows it). Providers registered with the
older `/api/auth/oauth2/callback/sso` keep working; update them when
convenient.
