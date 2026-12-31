# Grafito

Grafito is a self-hosted Markdown notes vault. Notes link to each other with
`[[wiki links]]` and `#tags`, live in nested portfolios next to uploaded files,
and can be explored as a graph. It has multi-user accounts with roles,
organizations, sharing (private, with people, or by public link), external
sign-in (LDAP, OAuth, OpenID Connect), email accounts that can be read and
archived into the vault, a REST API, and an MCP server so the assistant you
already use can work on your notes.

The interface is available in Spanish and English (**Cuenta → Preferencias de
usuario**, "Account → User preferences"). This guide quotes the Spanish labels,
with the English ones in quotes (for example **Compartir…**, "Share…").

- [Installation](#installation)
  - [Quick installation](#quick-installation)
  - [Installation on a server](#installation-on-a-server)
  - [Installation options](#installation-options)
  - [Where your data is](#where-your-data-is)
  - [Updating and migrating](#updating-and-migrating)
  - [Moving to another machine](#moving-to-another-machine)
- [First run](#first-run)
- [Using the vault](#using-the-vault)
- [Sharing](#sharing)
- [History and trash](#history-and-trash)
- [Signatures on a PDF](#signatures-on-a-pdf)
- [Office documents](#office-documents)
- [WebDAV](#webdav)
- [Account](#account)
- [Administration](#administration)
- [Email](#email)
- [Calendar](#calendar)
- [Chat](#chat)
- [Video calls](#video-calls)
- [Projects](#projects)
- [Federation](#federation)
- [Notifications](#notifications)
- [MCP server](#mcp-server)
- [REST API](#rest-api)
- [Configuration](#configuration)
- [Development](#development)
- [Further reading](#further-reading)

## Installation

| You want to…                                        | Go to                                                   |
| --------------------------------------------------- | ------------------------------------------------------- |
| Try Grafito on your own computer                    | [Quick installation](#quick-installation)               |
| Install it for other people                         | [Installation on a server](#installation-on-a-server)   |
| Keep the data of an older version                   | [Updating and migrating](#updating-and-migrating)       |
| Move an installation to another machine             | [Moving to another machine](#moving-to-another-machine) |
| Know what a variable does                           | [Configuration](#configuration)                         |
| Back up, restore, rotate passwords or fix a service | [docs/OPERATIONS.md](docs/OPERATIONS.md)                |

### Requirements

- **Software:** Docker with Docker Compose v2 (Docker Desktop on Windows and
  macOS, or Docker Engine on Linux), or Podman 5.3+ with a compose provider
  (see [With Podman](#with-podman-linux-macos-windows)). Git, to download the code.
- **Memory:** about 1.7 GB when idle; plan for 4 GB or more. Each document
  open in the Office editor adds some. The antivirus service starts with the
  rest and needs about 1 GB more. With less, see [With less memory](#with-less-memory).
- **Disk:** about 5 GB for the images, plus your data and backups. The files are
  copied to `./backups`, so count them twice.
- **Ports:** `8080` (Grafito and the Office editor) and, on the machine itself
  (127.0.0.1 only), `5432`, `6379`, `9000`, `9001` and `9980`. The
  [video calls](docs/CALLS.md) use `7882/udp` and `7881`. When another
  program uses one, [move it](#address-and-ports).
- **Internet:** needed for the installation. Afterwards Grafito works without it
  (see [Offline installation](#offline-installation)); the antivirus needs it to
  renew its signatures.

### Quick installation

For your own computer. It works without configuring anything.

1. Download it and start it:

   ```bash
   git clone https://github.com/Seerendo/grafito.git
   cd grafito
   docker compose up -d --build
   ```

   `main` has the latest changes. For a released version, run
   `git checkout v1.0.0` before the last command
   ([releases](https://github.com/Seerendo/grafito/releases)). To download
   the images instead of building them, see [Ready-made images](#ready-made-images).

2. Wait until `app` and `gateway` are `healthy`. The first start takes several
   minutes: the images download, the app is built and the antivirus loads its
   signatures.

   ```bash
   docker compose ps
   ```

3. Read the installation code:

   ```bash
   docker compose logs app
   ```

   Open <http://127.0.0.1:8080> first if the line «Código de instalación…» is not
   there yet: it is written on the first visit.

4. Create the administrator with that code (see [First run](#first-run)).

This starts:

| Service                  | What it does                                              | Reachable at            |
| ------------------------ | --------------------------------------------------------- | ----------------------- |
| `gateway`                | One port for Grafito and the Office editor (nginx)        | `http://127.0.0.1:8080` |
| `app`                    | Grafito (production build)                                | through `gateway`       |
| `mail-sync`              | Copies people's mail accounts in the background           | —                       |
| `postgres`               | Accounts, notes, sharing, versions                        | this machine only       |
| `minio`                  | Uploaded files (`minio-init` creates the bucket and ends) | this machine only       |
| `redis`                  | Session deadlines                                         | this machine only       |
| `grafeno`                | Search and the graph                                      | inside the stack        |
| `collabora`              | Office editor (Collabora Online)                          | through `gateway`       |
| `latex`                  | Compiles `.tex` documents                                 | inside the stack        |
| `clamav`                 | Antivirus. Scans uploaded files                           | inside the stack        |
| `backup`, `backup-files` | Daily copies of the database and the files in `./backups` | —                       |

### Installation on a server

The default passwords are public, because they are in this repository. Set your
own **before the first start**.

1. Download it. The folder's name matters: it becomes part of the name of the
   volumes that hold your data (see [Where your data is](#where-your-data-is)).

   ```bash
   git clone https://github.com/Seerendo/grafito.git
   cd grafito
   ```

2. Create a file named `.env` in that folder, next to `docker-compose.yml`. Git
   ignores it, so your passwords never reach a repository.

   ```dotenv
   # The address people will use. It goes in emails and external sign-in.
   BETTER_AUTH_URL=https://notes.example.com

   # A different password in each one, letters and digits only.
   POSTGRES_PASSWORD=
   S3_SECRET_KEY=
   REDIS_PASSWORD=
   GRAFENO_TOKEN=
   COLLABORA_ADMIN_PASSWORD=

   # Encrypts the backups. At least 16 characters.
   BACKUP_PASSWORD=

   # Dates in emails.
   TZ=America/Lima
   ```

   `openssl rand -hex 32` writes a good one for each.

3. Keep a copy of `.env` outside the server, such as in a password manager.
   **Without `BACKUP_PASSWORD` nobody can open the backups.**

4. Start it, and follow from step 2 of the [quick installation](#quick-installation):

   ```bash
   docker compose up -d --build
   ```

5. Make a first backup and check that it can be restored. It must end in
   `check OK`:

   ```bash
   docker compose exec backup grafito-backup now
   docker compose exec backup grafito-backup check
   ```

6. Copy `./backups` to another machine regularly. A copy on the same disk is lost
   with it.

`BETTER_AUTH_SECRET` and `GRAFITO_ENCRYPTION_KEY` are not in that list on purpose:
Grafito creates them by itself and keeps them in the `grafito_secrets` volume.

#### Reaching it from other machines

Everything is served on one port, `8080`: the `gateway` service passes the
Office editor's paths to Collabora and the rest to Grafito. So the same setup
works in both ways people usually run it:

- **Directly by IP:** open `http://192.168.1.20:8080` (the server's IP) from
  any machine. Open port `8080` in the server's firewall.
- **Behind a reverse proxy with HTTPS** (nginx, Caddy, Traefik, Apache…),
  recommended outside a trusted network: point it at port `8080`, for example
  `https://notes.example.com` → `http://127.0.0.1:8080`. The proxy must pass
  WebSocket upgrades, which the editor uses. Caddy and Traefik do it by default.

With Caddy, HTTPS certificates included:

```
notes.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

With nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 1h;
  client_max_body_size 0;
}
```

**Behind a proxy or a tunnel (Cloudflare…), tell Grafito its address.** Otherwise the audit
keeps the proxy's address instead of each visitor's, and the limits on failed sign-ins are
shared by everyone:

1. Open Grafito through the proxy, and look at the first column of
   `docker compose logs --tail 20 gateway` (not `127.0.0.1`). With the proxy on the
   same machine it is usually like `172.20.0.1`.
2. In `.env`: `GRAFITO_TRUSTED_PROXY=172.20.0.1`. A network works too (`172.16.0.0/12`).
3. `docker compose up -d`. The same column now shows the visitors' addresses.

Only name an address from which nobody but the proxy arrives: whoever does can
write any other. With Docker Desktop or Podman without root every visitor may
arrive from the same one; there, also close port `8080` to the network.

Both ways can be used at once. Grafito accepts sign-ins from the address each
request was sent to, and the editor follows the page's address, `ws://` on
http and `wss://` on https.

Plain http on a network works too. The session then travels as a token instead
of a cookie, since browsers only keep secure cookies on `https://` and
`localhost`.

### Installation options

#### Ready-made images

Each release is published as images for x86_64 and arm64 (Apple silicon
included) on GitHub Container Registry, so nothing has to be built. The folder
is still needed, at the same version as the images:

```bash
git checkout v1.0.0
docker compose -f docker-compose.yml -f docker-compose.images.yml up -d --no-build
```

Set `GRAFITO_VERSION=1.0.0` in `.env` (without the `v`). Empty means the latest
release, which would change on its own the next time you start it. Images exist
from 0.1.0 on.

A name can be given to another image later; a digest cannot. From 1.0.0 on,
each release has a file, `grafito-<version>.images.yml`, with
the digest of each image. Download it from
[the release](https://github.com/Seerendo/grafito/releases) into the folder and
add it at the end:

```bash
docker compose -f docker-compose.yml -f docker-compose.images.yml -f grafito-1.0.0.images.yml up -d --no-build
```

To avoid repeating the `-f`, add this to `.env` (on Windows the separator is
`;` instead of `:`):

```dotenv
COMPOSE_FILE=docker-compose.yml:docker-compose.images.yml
```

#### With less memory

`docker-compose.lite.yml` leaves out the Office editor and the LaTeX compiler.
The rest works as usual, in about 1.3 GB (1 GB of it is the antivirus). For a
laptop, or a Podman machine on macOS or Windows:

```bash
docker compose -f docker-compose.yml -f docker-compose.lite.yml up -d --build
```

If the full stack was already running, stop the services the light one leaves
out; Compose does not stop them by itself:

```bash
docker compose stop collabora latex
```

Run `docker compose up -d` without it to bring everything back. To drop the
antivirus as well, turn scanning off first in **Administración → Seguridad → Antivirus** and
then run `docker compose stop clamav`: while scanning is on, uploads are refused
if the antivirus does not answer.

#### Only the core

`docker-compose.core.yml` leaves out the services of the extensions: Office,
LaTeX, video calls and email. It is for a new installation that starts with
**Núcleo** ([First run](#first-run)); the extensions with no service of their
own can be turned on with it:

```bash
docker compose -f docker-compose.yml -f docker-compose.core.yml up -d --build
```

In an installation that is already running, `sh scripts/module-services.sh`
stops the services of the extensions that are off
([details](docs/OPERATIONS.md#services-of-the-modules)).

Without that file, everything starts again. `docker-compose.yml` has not
changed: whoever updates keeps every service.

#### Without the Office editor

Put `COLLABORA_URL=` (empty) in `.env`, then:

```bash
docker compose up -d --scale collabora=0
```

Office files can still be uploaded and downloaded. See
[docs/OFFICE.md](docs/OFFICE.md).

#### Without automatic backups

```bash
docker compose up -d --scale backup=0 --scale backup-files=0
```

Use this only if you back up the Docker volumes another way. See
[docs/OPERATIONS.md](docs/OPERATIONS.md).

#### With Podman (Linux, macOS, Windows)

The same `docker-compose.yml` runs on Podman, rootless included: use
`podman compose` wherever this guide says `docker compose`. Podman 5.3 or
later is needed, plus a compose provider (`podman compose` calls
`docker-compose` or `podman-compose`, whichever is installed).

On **macOS and Windows**, Podman runs containers in a virtual machine. Its
default memory (2 GB) is too little for Grafito, so create it with more:

```bash
podman machine init --cpus 4 --memory 6144
podman machine start
```

With [Podman Desktop](https://podman-desktop.io), set the same in
**Settings → Resources** and install Compose from its dashboard. An existing
machine is resized with `podman machine stop`, then
`podman machine set --cpus 4 --memory 6144` and `podman machine start`.

On **Linux**, install `podman` and `podman-compose` (or `docker-compose`) from
your distribution. Nothing else is needed.

Then, on any of them:

```bash
git clone https://github.com/Seerendo/grafito.git
cd grafito
podman compose up -d --build
```

What differs from Docker:

- **Starting with the computer.** `restart: unless-stopped` brings services back
  after a crash, not after a reboot. Rootless on Linux, enable it once with
  `systemctl --user enable --now podman-restart.service` and
  `loginctl enable-linger $USER`. On macOS and Windows, start the machine
  (`podman machine start`, or Podman Desktop's "start on login") and the
  containers come back with it.
- **The gateway's DNS.** `docker/gateway.conf.template` takes the container
  network's DNS server from the container itself, so it works on Docker
  (`127.0.0.11`) and on Podman (aardvark-dns) without changes.
- **Health checks** are declared in `docker-compose.yml`, because Podman builds
  OCI images, which drop a Dockerfile's `HEALTHCHECK`.
- **SELinux** (Fedora, RHEL): the bind mounts carry `:z`, so the gateway can
  read its configuration and the backups can be written.
- **Images** are named in full (`docker.io/library/postgres:16-alpine`), so
  Podman never has to ask which registry to use.

#### Offline installation

Grafito needs no internet connection while it runs. To install it on a machine
without internet:

1. On a machine with internet, run `docker compose pull --ignore-buildable` and
   `docker compose build` (or the same with `podman compose`).
2. Save the images with `docker save` and copy them along with this folder.
3. On the target machine, load them with `docker load` and run
   `docker compose up -d`.

The antivirus downloads its signatures on its first start. Without them it
does not answer and uploads are refused: turn scanning off in **Administración →
Seguridad**, or copy the `grafito_clamav` volume from a machine that has them.

#### Test services

`docker-compose.yml` only has what Grafito needs to run. The services used
to test connections and integrations (Keycloak and OpenLDAP for external
sign-in, Mailpit for email) live in a separate test compose that isn't part
of the repository.

#### Without Docker (development)

See [Development](#development).

### Where your data is

| What                                                        | Where                                                        | If it is lost                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------- |
| Accounts, notes, portfolios, sharing, versions, settings    | Volume `grafito_pg`                                          | Everything is                                             |
| Uploaded files, their versions and mail attachments         | Volume `grafito_s3`                                          | Notes stay, files don't                                   |
| Keys Grafito created                                        | Volume `grafito_secrets`                                     | Saved mail, Git, SMTP and sign-in passwords can't be read |
| Your settings                                               | `.env` (and `docker-compose.override.yml`, if you made one)  | Grafito may not be able to open the database              |
| Backups                                                     | `./backups`                                                  | —                                                         |
| Search index and graph, session deadlines, virus signatures | Volumes `grafito_grafeno`, `grafito_redis`, `grafito_clamav` | Nothing: they are made again                              |

The code, the images and the containers hold no data: they can be deleted and
made again.

**Compose puts the folder's name before each volume's:** in a folder called
`grafito`, `grafito_pg` is really `grafito_grafito_pg`. So a copy of Grafito
started from a folder with another name looks empty. The data is not lost, it is
in the volumes of the first name. See them with `docker volume ls`. To use another
folder with the same data, put the first folder's name in its `.env`:
`COMPOSE_PROJECT_NAME=grafito`.

**These erase data. Never use them to update or to fix something:**
`docker compose down -v`, `docker volume rm`, `docker volume prune`,
`docker system prune --volumes`, and "Clean / Purge data" in Docker Desktop.

### Updating and migrating

It is the same for any earlier version, and versions can be skipped: the first
start applies in order every change the database is missing. Uploaded files stay
where they are and are not rewritten. The steps have been rehearsed from 0.0.3
and from 0.1.0, comparing the files byte by byte before and after.

It takes a few minutes, with Grafito stopped. Run everything in Grafito's folder,
**the same one as always**. The commands are the same in a Linux or macOS
terminal and in PowerShell.

#### 1. Write down what there is

```bash
git describe --tags
docker compose exec postgres psql -U grafito -c "select (select count(*) from public.user) as people, (select count(*) from vault_doc) as documents, (select count(*) from vault_doc where kind = 'file') as files"
```

Check that `git status` shows no changes in `docker-compose.yml`. If you edited it,
move your changes to `docker-compose.override.yml`
([how](#variables-docker-compose-does-not-pass)): otherwise the update will
refuse to overwrite them.

#### 2. Copy everything

With Grafito stopped, copy the three volumes that hold data. If your folder is
not called `grafito`, change the first `grafito_` of each name.

```bash
docker compose stop
docker run --rm -v grafito_grafito_pg:/pg:ro -v grafito_grafito_s3:/s3:ro -v grafito_grafito_secrets:/secrets:ro -v "${PWD}/backups/before-update:/out:z" docker.io/library/alpine tar czf /out/volumes.tgz pg s3 secrets
```

In 0.0.1 and 0.0.2 there was no `grafito_secrets` yet: leave out its `-v` and the
word `secrets`.

Check the copy before going on. It must list files under `pg/` and, if anyone has
uploaded something, under `s3/grafito/`:

```bash
docker run --rm -v "${PWD}/backups/before-update:/out:z" docker.io/library/alpine tar tzf /out/volumes.tgz
```

Copy `.env` too, and take both out of the machine. This copy is not encrypted, and
it holds your keys.

#### 3. Review `.env`

Keep the passwords you have. `POSTGRES_PASSWORD` in particular is only applied
when the volume is created: with another value Grafito can't reach its database
([how to change it](docs/OPERATIONS.md#database-and-minio-passwords)). Don't copy
`.env.example` over your `.env`.

If they are missing, these can be added now: `REDIS_PASSWORD`, `GRAFENO_TOKEN`,
`COLLABORA_ADMIN_PASSWORD` and `BACKUP_PASSWORD`. Then look at the
[changes of each version](#what-changes-from-each-version).

#### 4. Get the new version

A released one:

```bash
git fetch --tags
git checkout v1.0.0
```

Or the latest changes of `main`, which may not be released yet:

```bash
git checkout main
git pull --ff-only
```

#### 5. Start it

Building the images here:

```bash
docker compose pull --ignore-buildable
docker compose build --pull
docker compose up -d --remove-orphans
```

Or with the [ready-made images](#ready-made-images), after changing
`GRAFITO_VERSION` in `.env`:

```bash
docker compose -f docker-compose.yml -f docker-compose.images.yml up -d --no-build --remove-orphans
```

`--remove-orphans` removes the containers of services that no longer exist. It
does not touch volumes.

#### 6. Check it

1. `docker compose ps`: `app` and `gateway` must be `healthy`.
2. Repeat the count of step 1. The numbers must be the same.
3. Sign in, open a note, and open or download some files, old ones included.
4. Make a backup and check that it can be restored. It must end in `check OK`,
   with `0 missing`:

   ```bash
   docker compose exec backup grafito-backup now
   docker compose exec backup grafito-backup check
   ```

Keep the copy of step 2 for some days before deleting it.

#### If something goes wrong

Don't delete anything. Read `docker compose logs app` first; most problems are in
[docs/OPERATIONS.md](docs/OPERATIONS.md#when-something-is-down).

To go back to the version you had, its data must go back with it: an older
version doesn't understand a database that a newer one has changed. Versions
from 1.0.0 on stop instead: every page says so, `docker compose logs app` says why,
and nothing is touched. **What was
written after the copy is lost.** With `v0.1.1` as the version of step 1:

```bash
docker compose down
docker run --rm -v grafito_grafito_pg:/pg -v grafito_grafito_s3:/s3 -v grafito_grafito_secrets:/secrets -v grafito_grafito_redis:/redis -v "${PWD}/backups/before-update:/out:ro,z" docker.io/library/alpine sh -c "tar tzf /out/volumes.tgz > /dev/null && find /pg /s3 /secrets /redis -mindepth 1 -delete && tar xzf /out/volumes.tgz -C /"
git checkout v0.1.1
docker compose up -d --build
```

The second command empties those volumes before filling them with the copy, and
does nothing if the copy can't be read. Put back the `.env` of then as well.

#### What changes from each version

Each row adds to the ones above it: coming from 0.0.3, read the first three.

| From           | What to know                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1.1          | There are video calls: two new services, `livekit` and `call-recorder`, and two ports, `7882/udp` and `7881/tcp`. Everything else works without doing anything; for the calls, see [below](#adding-the-video-calls-to-a-server). Redis goes from 7 to 8, and 0.1.1 cannot open the data of 1.0.0: make the copy of step 2 first                                        |
| 0.1.0          | Each service is on its own networks: one of yours that uses Postgres, Redis or MinIO must join `data`. A Collabora outside this stack that reads documents through Grafito's public address needs `GRAFITO_WOPI_PUBLIC=true`. Each LaTeX compilation is limited to 2 GB. With `BACKUP_PASSWORD`, new copies go to `backups/encrypted`; the old ones stay as they were. |
| 0.0.3          | The AI assistant is gone, and its conversations, profiles and provider keys are **deleted**. So is the text that OCR read from scanned documents; the documents stay. Search moves from Elasticsearch to Grafeno and fills in again by itself. The antivirus is new and needs about 1 GB                                                                               |
| 0.0.1 or 0.0.2 | Remove `COLLABORA_URL`, `GRAFITO_PUBLIC_ORIGIN` and `COLLABORA_SSL_TERMINATION` from `.env` (the editor is now on Grafito's own port) and, in your proxy, the rule of the editor's domain. If `.env` had no keys, Grafito creates its own: everyone signs in once more, and saved passwords keep working                                                               |

##### Adding the video calls to a server

Updating brings them, but until this is done they only connect on the server itself. In the steps
above, on a Linux server:

1. **In step 3**, add the file of the calls to `.env`. If there is a `COMPOSE_FILE` already, add
   `:docker-compose.calls-host.yml` at its end. If you have a `docker-compose.override.yml`, name it
   too: with `COMPOSE_FILE` it is no longer read by itself.

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.calls-host.yml
   ```

2. **Before step 5**, open `7882/udp` and `7881/tcp` in the server's firewall and give the network
   larger buffers: steps 2 and 3 of [Setting up video calls](#setting-up-video-calls). The router only
   matters for people who connect from outside without a VPN.
3. **In step 5**, build the images. The commands with `-f` do not read `COMPOSE_FILE`: with them, add
   `-f docker-compose.calls-host.yml` as well. The ready-made image of the recorder exists
   from 1.0.0 on.
4. **In step 6**, `livekit` and `call-recorder` must be `healthy` too. Then start a call between two
   accounts, from two devices.

There is nothing to migrate or to copy: the database changes by itself, and the keys of the calls are
made on the first start. The roles Administrador and Miembro can use them and record; to the roles you
made, give the permission in **Usuarios y permisos → Roles**. To update
without them, leave `CALLS_URL=` empty in `.env`.

Once everything has been checked, the volumes only older versions used can be
deleted. They hold a search index and AI models, none of your data:

```bash
docker volume rm grafito_grafito_es grafito_grafito_ollama
```

### Moving to another machine

With backups encrypted with `BACKUP_PASSWORD`, which carry everything needed. The
two machines can have different systems or processors.

1. On the old one, make the last copy and stop it, so nobody writes afterwards:

   ```bash
   docker compose exec backup grafito-backup now
   docker compose exec backup grafito-backup check
   docker compose stop app mail-sync
   ```

2. On the new one, download the **same version** (`git clone`, then
   `git checkout`), and copy into its folder the old `.env` and `backups` folder.
3. Start only the storage:

   ```bash
   docker compose up -d backup minio-init
   ```

4. Copy into `.env` what this prints, so the saved passwords can be read. If there
   is a `files-master-key`, leave it out of `.env` and keep it for step 6:

   ```bash
   docker compose exec backup grafito-backup secrets
   ```

5. Restore the database and the files, then start the rest:

   ```bash
   docker compose exec backup grafito-backup restore-db
   docker compose exec backup grafito-backup restore-files
   docker compose up -d --build
   ```

6. If the files were [encrypted](#encrypting-the-files), type that
   `files-master-key` in **Administración → Seguridad → Cifrado**: they open from then on.
   [Check it](#6-check-it), and point the domain at the new machine. Change
   `BETTER_AUTH_URL` if the address is another one.

Don't delete the old one until the new one has been checked.

Without `BACKUP_PASSWORD` the copies leave the keys out: copy also the
`grafito_secrets` volume. Between machines with the same processor type, the
copy of [step 2](#2-copy-everything) works too. Create the empty volumes with
`docker compose up --no-start`, and fill them with the second command of
[If something goes wrong](#if-something-goes-wrong).

### Daily operation

```bash
docker compose ps                  # what is running
docker compose logs -f app         # what Grafito says
docker compose restart app         # restart one service
docker compose up -d               # apply changes in .env
docker compose stop                # stop, keeping everything
docker compose down                # stop and remove the containers; the data stays
```

Backups, restores, password rotation and common problems are in
[docs/OPERATIONS.md](docs/OPERATIONS.md).

### Uninstalling

Take a backup out of the machine if you may want anything later. Then:

```bash
docker compose down -v
```

`-v` **deletes the volumes**: all accounts, notes and files. The `./backups`
folder and `.env` stay until you delete them.

## First run

1. The first visit shows **Primera vez** (first time). It asks for the
   installation code, which the app writes to its log on that visit
   (`docker compose logs app`, the line «Código de instalación…»). Then choose
   the administrator username and password (8 characters or more), and what to
   start with: **Núcleo** (folders, notes, sharing and organizations),
   **Colaboración** (also calendar, chat, video calls, tables, Office,
   signatures, links and Mermaid) or **Completo** (every extension). It only
   turns extensions on or off, and can be changed at any time in
   **Administración → Extensiones**. It is not asked when updating.
2. A new vault starts with sample notes under the **Documentación** portfolio.
   They show the main features, and you can delete them. Once deleted they
   stay deleted: an emptied vault, another browser or a browser that still
   held them does not bring them back. **Restaurar el ejemplo** does.

After that, the start screen is a normal sign-in.

## Using the vault

### Layout

The vault is a desktop, on a computer and on a phone.

- **Icons:** **Carpeta Personal** (your own private notes, portfolios and
  files), **Compartidos conmigo** (what others shared with you), **Espacios de
  trabajo** (your organizations' [workspaces](#portfolios-and-files)),
  **Correo electrónico**, **Papelera** (trash) and **Administración**, as your
  role allows. Icons can be moved; the order button or a right click puts them
  back in rows.
- **Windows:** everything opens in a window, also the account, the email and
  the administration. Windows move by their title, change size from any
  border, and minimize, maximize and refresh with their buttons. Dragging the
  title of a maximized window brings it down; dropping it at the top maximizes
  it. Opening something that is already open goes to its window; **Abrir en
  una ventana nueva** (right click) opens another.
- **Taskbar:** the Grafito mark opens the start menu; then come the search
  (Ctrl K), a button per open window, your account, and the button that shows
  the desktop. Drag the window buttons to change their order; a right click on
  one has its actions.
- **Right click** on the desktop, a folder or an icon: **Nuevo** (note,
  portfolio, drawing, LaTeX, table, Office), **Actualizar**, upload and the
  item's own actions.
- **After an update**, a page that was open says so over the taskbar. **Recargar** brings the new
  version, whenever it suits you.
- **Your windows come back** after a reload, or when you sign in again in the
  same browser. They are kept in that browser, not on the server.
- **Details panel:** beside a document, its outline, manual links, links
  written in the text, mentions (backlinks), related documents and comments.
  Collapse it with the » arrow.
- **Files dragged from the computer:** the window or the desktop under the
  pointer gets a dashed border that says which folder they go to. A folder
  under the pointer takes them itself.
- **Full screen:** the ⤢ button of a note or file hides the taskbar and the
  details, and asks the browser for full screen. Esc closes an open dialog
  first, then leaves full screen (in Chrome and Edge; elsewhere the browser
  leaves full screen on the first Esc). Files and folders dropped on it,
  also on a Word, Excel or PowerPoint document, go to that document's
  portfolio.
- **On phones,** each window takes the whole screen: a tap opens, holding the
  finger opens the right-click menu.

### Notes

- **New notes** start blank. A new note that you leave without writing
  anything (and without renaming it) is discarded: it's never saved.
- **Markdown:** notes are CommonMark and GitHub Flavored Markdown (as in VS
  Code), with a table of contents (`[TOC]`), image and table captions,
  callouts, footnotes, abbreviations, raw HTML, Mermaid diagrams (including
  C4) and task checkboxes (`- [ ]`). See [docs/MARKDOWN.md](docs/MARKDOWN.md).
  - In **Editar**, the text is colored as in a code editor: headings, `[[links]]`,
    code, `#tags`, lists and tasks, quotes and callouts, tables.
  - **Ctrl+Z** undoes (what you type in a row is one step; bold, links and
    other toolbar changes are a step each) and **Ctrl+Y** or Ctrl+Shift+Z
    redoes.
  - A flowchart whose labels have parentheses or other signs without quotes
    (`A[Paso (1)]`) is drawn anyway: Grafito adds the quotes Mermaid needs.
- **Links:** type `[[` to link to another note. If the target doesn't exist
  yet, clicking the link creates it.
- **Tags:** `#tags` become filters. Click a tag to search by it.
- **View modes:** each note has three: **Editar** (edit), **Dividir** (side by
  side) and **Leer** (read).
- **Menu:** the "more actions" menu pins a note, shows its history,
  downloads it as Markdown or PDF, shares it or deletes it.

### Portfolios and files

- Portfolios are folders and can be nested. Right-click to create, rename or
  delete them, or drag notes and portfolios onto them. The row of dots in the
  same menu gives the folder one of eight colours, seen in every browser and by
  whoever it is shared with. In a workspace, by whoever may edit the folder.
- Inside a portfolio, its subportfolios come first, then its notes and files
  together, by name.
- **Moving several at once:** Ctrl+click (⌘ on a Mac) adds or removes a note,
  file or portfolio from the selection, and Shift+click selects everything
  between two rows. Right-click a row and choose **Seleccionar** to start that
  selection without leaving the document you are reading. After that, Ctrl and
  Shift keep it open. Dragging any selected row moves the whole selection. Esc,
  or a plain click on anything else, clears it. **Supr** (Delete), or right-click on a
  selected row → **Eliminar N elementos**, sends all of them to the trash
  after one confirmation. If one of the deleted items was the document on
  screen, Grafito opens its portfolio (or Carpeta Personal, if it lived at the
  root). If you were reading something else, that stays open. A document isn't moved if the target already has one with the
  same name; Grafito says which ones.
  - A Shift range that starts on a note or file only takes notes and files:
    passing over a portfolio doesn't select it (and with it, everything
    inside). Add a whole portfolio with Ctrl+click.
  - What is inside a selected portfolio travels with it and isn't taken out.
- **Copy and paste:** right-click → **Copiar**, then **Pegar** in a folder or on
  the background; also Ctrl+C and Ctrl+V. Copies files, notes, tables (columns,
  rows and views) and whole portfolios of your Carpeta Personal. History,
  comments, signatures, forms and shares stay with the original. A paste takes
  up to 1,000 documents and 2 GB.
- **Give to somebody else:** right-click → **Transferir a otro usuario…** makes
  another person the owner. It leaves your Carpeta Personal and appears in
  theirs, with its history, comments and table rows. Whoever it was shared
  with keeps it; you stop seeing it, unless they share it with you. What you
  keep loses its links to it. It counts against the other person's space, and needs the
  permissions to share and to delete.
- **Portfolio links:** a portfolio's page has its own links, like a note's.
- **Links to anything:** **Vincular** offers your notes, files and
  portfolios, and what is shared with you (a note, file or portfolio of
  someone else, with their name). Links to portfolios show up in the graph as
  diamonds and links to shared items with a dashed border; opening them goes
  to the portfolio's page or to the shared viewer. If you lose access, or the
  item stops being shared, the link is removed by itself.
  - In a workspace, or in a shared portfolio you can edit, **Vincular** (the
    toolbar, the context pane, a document's right-click menu, or a phrase in
    a PDF) offers the notes, files and portfolios of that same share. The
    link is saved on the owner's document. A public link does not offer it.
- Drop files from your computer onto a portfolio, onto a workspace, or onto
  a portfolio under **Compartidos conmigo** that you can edit:
  - A `.md` file becomes a note.
  - Anything else is uploaded to the server in parts, with progress at the
    bottom of the directory. The limit is 100 MB per file by default
    (`GRAFITO_MAX_UPLOAD_MB`); an administrator changes it in **Administración
    → Seguridad → Subida de archivos**, up to 2000 MB while the
    antivirus is on (ClamAV cannot check a larger file). When ClamAV is on, a file the scanner rejects
    is not kept.
  - The file is stored and shows up in that folder. It does not open.
    **Nueva nota**, **Nuevo dibujo** and **Nueva tabla** still open, because
    those are there to edit.
  - Uploads run in the background, one file at a time, in a panel at the
    bottom right. What you are looking at does not change, and you can keep
    working elsewhere in Grafito. **Pausar** stops after abandoning the file
    in flight; **Reanudar** goes on from the first file not yet uploaded;
    **Cancelar** stops for good. Reloading or closing the tab asks first,
    because the files you picked are only held by that tab.
  - Folders keep their structure. Empty folders are created too when you
    drop a folder; the browser's folder picker does not report empty
    folders.
  - When it ends, the panel says how many files and folders arrived, and
    which ones did not: blocked extension, rejected by the antivirus (with
    the signature), or another error. The other files still upload.
  - A portfolio's page shows how many folders and files it holds directly,
    and in all, to check a large upload.
- On the Carpeta Personal page and on a portfolio's page, the arrow next to
  each portfolio folds or unfolds it in place, with its portfolios and
  documents, without leaving the page. The name opens the portfolio.
  - If you cannot add anything there (a read-only portfolio, or a single
    shared document), Grafito says so and does not put the file in the
    Carpeta Personal.
  - Images, PDFs, video and audio are previewed when you open them. With an
    image open, the arrows at its sides, the arrow keys or a swipe go to the
    previous and next images of the folder, in the same window and in the
    folder's order.
    Everything else can be downloaded.
  - Videos and audio also play inside a chat message, and are only downloaded
    when you press play. Grafito does not convert them: MP4 (H.264) and WebM play
    in today's browsers; AVI, WMV and some MOV and MKV files may not, and then
    Grafito says so and offers the download.
- **LaTeX documents:** **Nuevo documento LaTeX** (on a portfolio's page or in
  the right-click menu) creates a `.tex` file from a Spanish article template.
  Opening it shows the source next to the compiled PDF. **Compilar** compiles
  what is on screen; **Guardar** or Ctrl+S saves a new version and compiles.
  An error names its line, and the full LaTeX log is one click away.
  **Descargar PDF** saves the result. The `latex` service compiles (TeX Live,
  `pdflatex`, or XeLaTeX with `% !TEX program = xelatex` on the first line).
  Bibliographies work with BibTeX and biber; the `.bib` goes inside the
  document in a `filecontents*` block. Packages cannot be installed from the
  app: the image carries the common collections (see docs/OPERATIONS.md).
  `.tex` text is searchable like any other file.
  An assistant connected over MCP writes these documents too (`create_latex`),
  is told whether they compile and mends them.
- **Scans and photos:** a scanned PDF or a photo is stored, shown and
  downloaded like any other file. By default, search finds it by name.
  [Optional local OCR](docs/DISCOVERY.md#optional-ocr-for-images-and-scanned-pdfs)
  can also index words in PNGs, JPEGs and image-only PDFs.
- **Drawings:** **Nuevo dibujo** (on a portfolio's page or in the right-click
  menu) creates an Excalidraw drawing.
  - It is a `.excalidraw` file, so it can be linked, shared and restored from
    its history like any file.
  - It saves itself as you draw: shortly after each change, and at least
    every two seconds while you keep drawing. What's pending is also saved
    when you close it, switch tabs or reload the page.
  - In a shape's link (Ctrl+K), a note's title (or `[[Title]]`) opens that
    note in Grafito.
  - If somebody else draws on it at the same time, what both did is put together when
    it is saved.
  - Excalidraw and its fonts are served by Grafito, so drawings work offline.
- **Linking a phrase in a PDF:** select a word or phrase in a PDF (a document
  number, for example), right-click it and choose **Vincular**. Then pick the
  note or file it points to. The same menu works on a PDF in a workspace or
  a shared portfolio you can edit; the target has to be in that share. A long
  selection stays on the page under the pointer.
  - The phrase stays highlighted. Clicking it opens its target.
  - The target lists it under **Menciones** with its page («Contrato.pdf ·
    pág. 2 · «EXP-7781»»). Clicking that opens the PDF at the phrase.
  - A PDF can have several linked phrases, even to the same target, besides
    links from the whole file.
  - Scanned PDFs have no text to select.
- **Notes on a PDF:** select a phrase, right-click it and choose **Nota**. The
  PDF file is not changed. If the phrase sits against the edge of the viewer,
  the note box and its bubble move inside the frame so the border does not
  cover them. A marker the PDF already had stays on the page.
- **Pages of a PDF:** they are beside it, small, with the one being read marked;
  a click goes to one. The button at the left of its toolbar hides them, and
  this browser remembers it. In a narrow window or on a phone they open over
  the PDF when asked and go away with the page picked.
- **Small screens:** in a narrow window, on a phone or on its side, a document
  keeps one line of heading. Its place, the pin and what else does not fit are
  under **Más acciones**, and the signatures of a PDF are two buttons of its
  toolbar.
- **Print:** the printer button of a document, or **Ctrl+P** (⌘P) in the window
  in front, prints the document and nothing of the screen around it: notes
  (also from their right-click menu), PDFs, pictures, saved emails, drawings,
  the PDF of a LaTeX document and applications. A table asks first for the
  charts and columns to print; Word, Excel and PowerPoint files print through
  their editor. Attachments of the mail print from their preview.
  - Who may not download or export something does not print it, and neither
    does what a classification keeps in.
  - Audio, video and files with no preview have nothing to print.
- **Search in a PDF:** **Ctrl+F** (⌘F), or the magnifier of its toolbar, opens a find bar with the query, how
  many matches there are, and the previous and next match. Enter goes to the
  next one and Shift+Enter to the previous, and the pages go to the match
  itself. Case and accents do not matter. Esc closes the bar.
  - The phrase is highlighted in yellow. Clicking it shows its notes.
  - The notes are comments with a quote of the phrase: they appear under
    **Comentarios**, and clicking the quote opens the PDF at the phrase.
  - Anyone who can comment can add them, including on PDFs shared read-only.
  - Notes that the PDF already had (added in another PDF reader) are kept in
    the file and shown too: a yellow marker on the page and a list under
    **Comentarios** («Notas que trae el PDF»). They are read-only in Grafito.
- **Downloading a portfolio:** **Descargar (.zip)** in a portfolio's
  right-click menu, or the download button on its page, downloads the
  portfolio with its subportfolios as a `.zip`. Each portfolio is a folder,
  each note a `.md` file and each file goes as is. **Descargar todo (.zip)**
  in the root menu downloads the whole vault. Notes are included with the
  **Exportar** permission and files with **Descargar**.
- **Downloading from a workspace** or from something shared with you: **Descargar**
  in the right-click menu of a document, **Descargar (.zip)** in that of a folder
  or of everything selected. Only what you may download goes in it.
  - Whoever runs a workspace decides it per folder in **Espacio y permisos**:
    **Quien ve esta carpeta puede descargar** for everyone, and **Puede
    descargar** beside each person. It covers what is inside, and a folder below
    can say something else. It is on until somebody turns it off.
  - Without it people still read, and edit if they could: the download
    buttons go away, and WebDAV, Office exports and attaching to a mail refuse.
- **Space:** only files count (their current version, also in the trash until
  it is emptied; not their history). Each file counts for whoever uploaded it
  and for its portfolio and the ones that contain it. Personal space and that
  of a workspace are apart: what somebody uploads to a workspace takes up that
  workspace's space, never their own. The optional limits:
  - **personal space**, what they upload outside workspaces: set by the system
    administrator in **Administración → Usuarios y permisos → Espacio
    personal**, with a default for users without their own;
  - **per workspace**: the system administrator sets its total, and the
    workspace's administrators share it out, per person and per portfolio, in
    **Espacio y permisos**;
  - **per portfolio**, with its subportfolios: set by the system
    administrator in **Espacio por portafolio**, or in the portfolio's
    **Espacio y permisos**;
  - **per user in a portfolio**, out of the portfolio's space: set in
    **Espacio y permisos** (right-click a portfolio, the drive button on its
    page, or the same button in a portfolio shared with you) by its owner,
    whoever manages it (**Administrador**) or the system administrator. No one's
    share can exceed the portfolio's, and neither can their sum.

  Limits apply when a new file is uploaded: the upload is refused with the
  reason.

- **Workspaces:** an organization (and each of its sub-organizations) can
  have a **workspace**: portfolios of the team rather than of a person. They
  appear under **Espacios de trabajo** on the desktop of their members.
  - The system administrator creates them in **Administración → Usuarios y
    permisos → Espacios de trabajo**, gives each its space and picks its
    administrators.
  - A sub-organization's space comes out of the one above: with MSP at 1 TB
    and Tecnologías at 800 GB, Estadística can get at most 200 GB, and MSP's
    own content uses what is left.
  - Only a workspace's administrators can edit, create and delete in it by
    default, and only they see who has access. Other members of the
    organization see the workspace, not its contents, until an administrator
    grants **Solo lectura** or **Puede editar** on a portfolio in **Espacio y
    permisos**. **Replicar en subportafolios** applies that grant, or its
    removal, to the portfolios inside, at any depth, and to those created or
    moved there later. With permissions already given, **Aplicar estos
    permisos a los {n} portafolios de dentro** leaves every one of them with
    exactly the permissions of this one. The administrators (and the system
    administrator) also share out its space, per person and per portfolio;
    its total is only for the system administrator.
  - A grant to the whole organization with **Replicar en subportafolios**
    reaches everyone in every portfolio inside: a different permission that
    somebody had only in one of those gives way. Whoever has their own
    permission in the portfolio itself keeps it inside too, and whoever was
    left out (**Sin acceso**) stays out.
  - Files, notes, drawings and tables have the permissions of their portfolio,
    unless they are given their own: right-click one → **Espacio y
    permisos…** (only its administrators have it). There, the whole
    organization or one person gets **Sin acceso**, **Solo lectura** or
    **Puede editar** in that document, whatever the portfolio says. The window
    tells what comes from the portfolio from what was given in the document,
    and **Volver a los permisos de la carpeta** removes the latter.
  - Whoever can only open a document, not its portfolio, finds it in the
    nearest portfolio they do see, with no mention of the one it is in nor of
    what else there is there.
  - **Replicar en subportafolios** also reaches documents with their own
    permissions: a grant to a person replaces theirs, and one to the
    organization replaces what was given in single documents, except **Sin
    acceso**, which stays. **Aplicar estos permisos…** removes every one of
    them, and the window says first how many documents will lose theirs.
  - Moving a document to another portfolio does not open it to anyone who
    could not open it before: where the new portfolio would give more, the
    document keeps what it had as its own permissions, until an administrator
    chooses **Volver a los permisos de la carpeta**. Deleted and restored, it
    keeps its own; the copy for signing has those of the original. So does a
    file saved over WebDAV by a program that writes a new one and gives it the
    old one's name, as Office does.
  - What is uploaded to a workspace counts in the workspace, not in anyone's
    personal space.
  - Members of a sub-organization also see the workspaces above it (MSP's,
    for someone in Tecnologías), as with anything shared with an
    organization.
  - A level set for a person overrides the one they get through their
    organization, also to lower it.
  - Only someone from the organization or its sub-organizations can be a
    workspace's administrator.
  - Documents and portfolios are dragged to another portfolio of the same
    workspace or shared portfolio, one or several at once, and onto the path
    above to take them up. It takes edit access to what moves and to where it
    goes; what has the name of something there stays, and a member cannot take
    a document to a folder with a laxer classification.
  - What is in your Carpeta Personal is moved to a workspace with right-click →
    **Mover a un espacio de trabajo…**, one or several at once, or by dragging
    it onto the workspace's window. Choose a portfolio you can edit. It becomes
    the organization's, with its history and comments, and has the permissions
    of that portfolio; what you had shared, and its public links, end. What it
    takes counts in the workspace, and it cannot go to a laxer classification.
  - Dragging a file onto a workspace, or onto one of its portfolios, uploads
    it there when you can edit that portfolio. The same is true under
    **Compartidos conmigo**. The new file is not opened.
  - Right-click a workspace, one of its portfolios or a document (or an empty
    spot of its window): **Nuevo**, upload a file, upload a folder, or delete, where you can edit that portfolio. **Propiedades** shows the name, type, place, size and dates to anyone who can see it. **Espacio y
    permisos** is only for an administrator of the workspace. A portfolio
    inside it is deleted with everything it contains only if you can edit
    every portfolio inside it; the workspace itself can't be deleted.
    Opening is a click, so it is not in the menu.
  - Opening a note or a file in a workspace uses the same right-hand pane as
    the rest of Grafito (outline, links, mentions, comments). It is not drawn
    again beside the document.
  - What is deleted in a workspace goes to its own trash. **Papelera** has a
    tab per workspace you administer, where you restore or delete for good;
    other members don't see it.
  - The graph (**Grafo**, in the start menu) is the one of the window in front: the workspace (or
    anything shared with you) or, otherwise, your Carpeta Personal. Saving changes to an existing file (Office, drawings) is never cut
    off, so no work is lost.
- **Git (optional):** a portfolio, or the whole vault, can be kept in sync
  with a folder of a GitHub or GitLab repository, both ways. See
  [docs/GIT.md](docs/GIT.md).
- On a phone, or without drag and drop, use **Subir archivo** or **Subir
  carpeta** in the right-click (long-press) menu, in the Carpeta Personal or
  in a workspace portfolio you can edit. A folder keeps its subfolders. In
  the Carpeta Personal, `.md` files become notes.

### Data tables

A **table** is structured data inside the vault: typed columns and rows, like
a simple spreadsheet. Create one with right-click → **Nuevo** → **Tabla**,
in a portfolio or inside a workspace. It lives in a
portfolio, is shared, moved and deleted like any document, and opens in the
work area.

- **Column types:** text, **identifier**, number, date, **time**, select
  (with its options), checkbox and **vault link**. An identifier cannot
  repeat in that column (a person's email or ID, for example). Empty cells
  can. `Ana` and `ana` count as the same value. A time is a clock time
  (`14:30`), separate from a date. A link cell points to notes, files and
  portfolios of the same vault; they appear in the table's links, in the
  graph and in each target's Mentions. A new table starts with no columns:
  use **+** or right-click **Nueva columna**. A column that is already
  called Nombre stays that way.
- **Right-click** the table, in any view, for the same actions as the
  toolbar: the four views, clear filters, import and export CSV, the form,
  a new row, a new column, and delete the selected rows.
- **Editing:** click a cell to edit it; Enter moves down, Tab moves right and
  Shift+Tab left, from one row to the next and past boxes, attachments and
  formulas. In a list, Tab takes the marked option. Esc cancels. Each cell is saved on its own, so several people can edit the
  same table; what others change arrives every few seconds.
- **Columns:** click a header to rename it, change its type (values are
  converted), set the options of a select, sort, filter or delete it. **+**
  adds a column. To move a column, hold its header and drag it to its place (with a
  finger, rest on it a moment first; with the keyboard, Alt+← and Alt+→); the order is
  the same for everybody.
- **Columns that stay in sight:** **Fijar la columna**, in the menu of its header, keeps it at the
  left while the others scroll, with a pin beside its name. Several can be pinned. It is saved for
  everybody when whoever pins it can edit the table; otherwise, only in that browser.
- **Rows:** **Nueva fila** adds one. Tick a row to choose it, or click it with
  **Ctrl** (⌘); with **Shift**, all of them up to that one. The tools of the
  table make way for those of the chosen rows: give a column the same value in
  all of them, duplicate them (without their identifiers), copy them for a
  spreadsheet, export or print only them, and delete them. Right-click on a row
  has the same for it, or for all if it is one of them, and Esc lets them go.
  Who only reads can choose them to copy, export or print.
- **From the other views to the row:** a double click on a card of the board or
  the gallery, or on a day of the calendar, goes to its row in the table. On the
  board, cards are chosen with Ctrl too, and dragging one takes the others along.
- **Search** across all cells, and **Importar CSV** / **Exportar CSV**
  (commas or semicolons; columns are matched by name, and new ones are
  created with the type their values suggest; codes and phones that start
  with 0 stay text). A cell that a spreadsheet would run as a formula leaves
  with an apostrophe in front, and loses it when it comes back. Cell text is
  also indexed, so
  the vault search, the command palette and MCP clients can find a table by what
  is written in it.
- **Relation:** a column can point at rows of another table, as a catalog.
  **Columna que se muestra**, in the column's menu, chooses which column of
  that table is seen (a product's name, not its code) and searched when
  picking. Without it, it is the first text column.
- **Grafito user:** a column that points at people. They are found by a piece
  of their name. The cell stores the id, so the name is always the current
  one, and nothing but the name is shown: neither login nor email.
- **Event:** a column that points at events of your calendars, or at one day
  of a series. The cell shows the title and the date, and a click opens the
  calendar on that day.
- Sharing a table shares neither the related table nor the calendar. Whoever
  cannot open them sees **(sin nombre)** or **(no disponible)**.
- **Attachment:**
  a column uploads a file into the same portfolio; the file counts toward
  quota and opens like any other file. Both show up in the graph and in
  Mentions (a relation links the tables; an attachment links the file).
- **Form:** **Formulario** on the table. Choose the columns and which are
  required.
  - **Enlace público** creates a link (`/f/…`) when you save, for the
    duration you pick (or with no expiry). Anyone with the link adds one row
    and cannot see the table. They don't need an account. Copy it from the
    box at the top of the form. **Revocar enlace** turns it off.
  - **Enviar a usuarios u organizaciones** emails them the form. They sign
    in and see only the questions, like a form, not the table editor.
    Sharing the `.tabla` document is different: that shares the whole table.
  - Vault links, relations, users and events are filled in inside Grafito,
    not on those pages. Attachments (up to 6 MB), identifiers and times are included.
  - To keep a public link from being flooded, each address can send 5 rows
    (and 10 files) a minute, and each form 60 rows a minute in total.
  - If email isn't set up, or someone has no address, the form is still
    saved and Grafito says the notice was not sent.
- Through [MCP](#mcp-server): `query_table`, `add_table_row`,
  `set_table_cell` and `delete_table_row`. Formula columns are already
  calculated when a table is read.
- **Views:** **Tabla**, **Tablero**, **Galería** and **Calendario** on the
  table. The board groups a select column (drag a card to move it). The
  gallery is cards. The calendar uses a date column. The choice is
  remembered for the next time you open the table.
- **Panel:** a dashboard of the table, as Excel's pivot tables do. Each
  summary groups the rows by a column (and by a second one across; dates by
  day, month, quarter or year) and counts, adds up, averages or takes the
  least or the most of a number column. It is drawn as a pivot table, bars, columns,
  lines or areas over time, a donut, a heat map, points by two number columns, a single number, an indicator (the last period against the one
  before, with a goal if you like), a gauge (how much of a goal there is), 100% columns, a treemap,
  a funnel or a waterfall, and exports to CSV. **Exportar PDF** makes a document with the charts and the columns you choose,
  on a portrait or landscape page, in the browser. It counts the rows
  that the table's search and filters leave. Whoever the table is shared with
  sees it too. Drag a summary by its grip to move it, and by its corner to change its
  size (or use the arrow keys on either). In a narrow window they go two to a row, and one on a phone.
  Adding one starts with a grid of the kinds there are, each one drawn with
  made-up values and what it is good for; the one picked is then given the
  columns of the table, with the result in sight, and can be changed for
  another. A kind the table has no columns for says what it lacks.
- **Formula:** a column type. It reads other columns of the same row, for
  example `{Precio} * {Cantidad}`. Also `si`, `redondear`, `hoy`, `dias`,
  `vacio`, `largo` and `contiene`. The cell is not edited; change the
  expression on the column.
- **History:** the clock on a row shows who changed it and the previous
  value. Only the cells that changed are stored, and only the last 40
  changes of that row. Older ones are dropped, so the history stays small.
- **REST API:** list and create tables, read rows, add, patch and delete a
  row, read its history and add a column. See below.
- Up to 100 columns and 20,000 rows per table. The table itself still can't
  be opened from a document's public share link; use the form link instead.

### Applications on tables

An **application** (**Nuevo → Aplicación**, a `.aplicacion` document) shows the
data of your tables in pages to go through, in the way of Power BI or Shiny,
without touching the tables:

- **Pages** of charts (the same as those of the table's **Panel**), lists of
  rows, text, and buttons that go to another page. **Diseñar** opens the tools:
  **Elegir tablas** takes several at once (up to 12), and each chart, list or
  filter says which of them it reads. The components are in a grid, each one
  drawn; press one to add it, or drag it to where it goes. **Deshacer** takes
  back what was done since it was opened.
- **From tables:** **Crear páginas de tablas** makes a page for each table you choose: a search
  box, selectors, the charts its columns ask for and its rows. It is where to start: everything in
  it is changed like the rest. In the same way, **Proponer el panel** fills the empty **Panel** of a
  table.
- **Canvas (Lienzo):** the background of a page, with a color and a pattern. On
  it everything is dragged wherever you want and made any size by its sides and
  corners, one thing over another if you like (**Traer al frente**, **Enviar al
  fondo**); the arrow keys move, and with Shift they resize. It is as wide as
  the window, and in a narrow one or on a phone the components go one under
  another in the order they are read. New pages have one; those made before
  keep their cards in rows until you add it, and taking it away puts them back
  in rows.
- **Other components:** a **slicer** (a filter of the page among its components, with its values
  in sight as a list, buttons or a drop-down), a **picture** (made smaller and kept inside the
  application, up to 8) and **shapes** (boxes, circles and lines, with a color and a text) to
  group what goes together.
- **To find and choose:** a **search box** (**Buscador**) leaves the rows that say what is
  written, in any of the columns the page shows; a **selector** takes one value, as a drop-down
  or as tabs; a **period** goes to today, this week, month or year of a date; and **Limpiar
  filtros** is a button that takes it all away. **Tarjetas** shows each row as a card instead of
  a line of a list, and **Enlace** opens a web address in another tab.
- **Right button:** on a component, to edit, duplicate, copy, see as a table, export, send to the
  front or back, take to another page or remove it; on the canvas, to add a component right there,
  paste, or change the background; on a page, to rename, duplicate, move or delete it. What is
  copied can be pasted in another application. With the keyboard: Ctrl+C, Ctrl+V, Ctrl+D (duplicate),
  Ctrl+Z and Delete. When it is only being looked at, it offers the table, the CSV and printing.
- **Text** is written as it will look, with a bar like that of a word processor:
  three sizes of heading, bold, italic, underline, strikethrough, colors, lists,
  quotes and alignment. Texts from before are read with their format.
- **Filters** of a page: by the values of a column, or from one date or number
  to another. A filter also applies to the other tables of the page that have a
  column with the same name and type. Each person's choices are their own and
  are not saved.
- **It asks for little:** a table's rows are read when the first page that uses
  it is opened, only with the columns that page shows, and filtered in the
  browser. Nothing is asked for again until someone presses **Actualizar los
  datos**; the time of the data is written beside it.
- **Sharing:** whoever opens a shared application sees only the tables shared
  with them; a card of any other says it cannot be seen. Being in an application
  gives nobody access to a table.
- **On tables of others:** whoever can open a table, even only to read it, in a
  shared folder or a workspace, makes an application of their own from it with
  **Crear una aplicación**, over the table or in its right-click menu. It is
  created in their Carpeta Personal with a first page made, and **Tablas de la
  aplicación** also offers the tables shared with them. If they stop having
  access to the table, the application stops showing it. An application with
  tables of others cannot be published.
- **Publishing:** **Publicar** gives the application its own link (`/a/…`), which
  anyone opens without an account, on a phone too, to go through the pages,
  filter, sort, see as a table and download, but not to change anything.
  - Before publishing it tells which tables and columns will be in sight. Whoever
    has the link can see **every row** of those columns, even where the page shows
    only a total. No other column or table is sent: of a formula goes the result, of
    a relation, person or document only its name, and of calendar events nothing.
  - The data is what the tables hold (up to a minute old). The **design** is the one
    there was on publishing: later changes come out with **Publicar los cambios**,
    with the same link.
  - It may expire on a day, and **Dejar de publicar** ends the link for good; making
    the application private ends it too. Each opening is in **Actividad**.
  - Publishing needs the permission to share, and in a workspace, to administer it. A
    folder classified so that it allows no public links closes the applications and
    tables in it, also those already published. The public link of a folder does not
    show the applications inside: each has its own.
- If two people design it at once, the second is told and sees what the first
  one saved, instead of writing over it.
- Copying a folder with an application and its tables gives a copy that uses the
  copied tables.
- Through [MCP](#mcp-server): `create_app`, `create_app_from_tables`, `read_app`, `set_app_tables`,
  `save_app_page` (with its canvas), `remove_app_page`, and `save_app_card` and
  `remove_app_card` for one component, its place included; `publish_app` gives or
  takes away its public link.

### Quick preview

Select one document in the personal folder, in either list or grid view,
and press **Space**. Use **Space** again or **Escape** to dismiss it.
In **Ctrl+K**, use the eye next to a personal result. Spaces still work
in the search box. Previewing does not open an editor or change the active note.

The [Rust probe](rust/README.md) runs in a WebAssembly worker. It inspects
up to 64 KiB from the authorized file link. Text and Markdown are displayed
as plain text, limited to 400 lines. Images, audio, video and the first PDF
page use the original file and may load additional bytes. Playback is manual.
Unsupported binaries, including Office documents, stay closed.

### Search

The header search and **Ctrl+K** match titles, original filenames and folder
paths as you type. In your personal vault, words can be in any order. Exact
names and prefixes come first. **Ver más** shows the next 40 matches.

Pick an extension in the menu to see its file count and filter the list,
or type `.pdf`, `*.pdf` or `ext:pdf`. Use `ext:pdf,docx` for either format,
`ext:md` for Markdown, and `in:"Salud pública"` for a folder and its descendants.
Combine them, for example `dengue in:Loja ext:pdf,xlsx`. In the default mode these filters
search metadata in the personal vault. Clearing the extension keeps the other
words. The index lives in memory and is rebuilt when documents or folders change.
To compare title filtering on 50,000 generated names, run
`node --experimental-strip-types scripts/bench-file-search.ts`.

After a short pause, searches without those filters
also look for the exact phrase inside notes, tables and files (PDF,
Word, Excel, PowerPoint and OpenDocument). Each time it appears, the search
shows the surrounding words and marks the phrase in bold. A result opens at
the first place it was found, and a click on one of the lines opens it at that
one: a PDF with its search bar on that match, a note scrolled to the phrase,
yours or shared with you. Other files open at their beginning. Of each document, the first
1,000,000 characters are searched, some 400 pages. Grafito indexes the
text in the background into Grafeno, its search engine (docs/GRAPH.md); case
and accents do not matter, and words match from their start. Only what is
uploaded to the vault is indexed, as **Fuentes** and **Seguridad → Subir sin indexar** allow; a file with no readable text (such as an old binary
`.doc`) is skipped, without an error.
**Administración → Monitorización y logs → Indexación** shows how far the
pass has got, what was skipped, and whether Grafeno answers; **Reindexar**
walks every document again. While Grafeno is down nothing is indexed and
searching inside files is unavailable; notes open in the browser are still
found.

In **Ctrl+K**, try `dengue in:Loja ext:pdf`. The folder and extension filters apply
to personal filenames and matching passages. Choose **Espacios inteligentes**
to save the query under a name. Opening that space runs it against the current
vault. Removing a space leaves the files untouched.

**Por tema** looks for words used together in recent documents and in older
matches from the persistent index. The [optional local multilingual encoder](docs/DISCOVERY.md#optional-semantic-matches)
also finds similar meanings. Document vectors are now stored in the database
when the encoder is enabled. See [what is stored and how to clear it](docs/DISCOVERY.md#persistent-index).

Open **Red de relaciones → Dos niveles** to explore the links of a neighbour.
In **Detalles → Evolución del documento**, see versions and derived notes, or
create a note that remembers which document it came from.

In **Detalles**, **Buscar copias** compares the selected file byte for byte
with potential duplicates in your personal vault. **Sugerir carpeta** uses
examples you have already filed. Review the destination and confirm a move
yourself. See [how organization works and its limits](docs/DISCOVERY.md#organizing-one-document).

### Graph

**Grafo** in the start menu, or **Ctrl+G**, opens a window with notes and files
as nodes and links as edges, beside the other windows; **Esc** or **Ctrl+G**
again closes it while it is in front. Click a node to see it, double-click to
open it in its own window. The
graph is drawn on the GPU (WebGL2), so tens of thousands of documents stay
fluid; a browser without WebGL2 gets a simpler drawing.

The graph and **Menciones** come from Grafeno, the graph engine started with
the rest of the services. While Grafeno is not answering, or **Grafo** is
off in **Extensiones**, both hide and everything else works as usual. When
Grafeno answers again they come back on their own, and what changed meanwhile
is copied in the background. See
[docs/GRAPH.md](docs/GRAPH.md).

Colours show communities, groups of documents linked mostly among
themselves, and larger nodes are the most important ones by the links they
receive. Grafeno computes both in the background. **Comunidades** in the
graph's toolbar turns them off or on.

**Huérfanas** highlights the documents without any link, and **Puentes** the
ones that join groups most. **Relacionadas**, under **Menciones** in the
details panel, suggests up to five documents worth linking to the open one:
they share neighbours with it and are not linked yet.

Select a document in a personal folder with **Detalles** visible, or use the
network button next to a personal **Ctrl+K** result. **Red de relaciones**
shows six neighbours at a time. Click a node to centre the network on it.
The arrow opens the file. **Atrás** retraces your steps and **Volver a los
resultados** restores your search.

Solid lines are links. Dashed lines are suggestions from Grafeno (shared
neighbours) or matching words in titles and original filenames. For the
latter the list explains which words matched and shows up to twelve
suggestions. **Comparar contenido** adds [suggestions from indexed text](docs/DISCOVERY.md).
Turn off **Incluir sugerencias** for explicit links only.
Exploring changes no links and includes only documents in your personal vault.

In **Ctrl+G → Descubrimientos**, select a personal document or search for
its title. Filter the coloured lines to see matching text, possible versions,
partial overlap and similar content. **Seguir investigación** adds a private
alert in Grafito when a newly indexed arrival relates to this document.
See [how to review matches and manage alerts](docs/DISCOVERY.md#discoveries-in-the-graph).

**3D** shows the graph in three dimensions, each community in its own region
of space: drag to turn it, right-drag to move it, the wheel to zoom.

**Entorno** shows the selected document and what is 1, 2 or 3 links away.
**Camino** finds the shortest chain of links to another document, picked by
title or with Shift+click, and highlights it.

### Keyboard shortcuts

| Keys   | Action                                 |
| ------ | -------------------------------------- |
| Ctrl+K | Search notes, file contents and tags   |
| Ctrl+N | New note                               |
| Ctrl+E | Switch view mode (read → edit → split) |
| Ctrl+G | Toggle the graph                       |
| Esc    | Close whatever is open                 |

Your vault is stored on the server and cached in the browser, so it opens
instantly and syncs every few seconds. Edits made through MCP or the API
show up without reloading.

## Sharing

Everything is **private** by default. To change that, use **Compartir…**
("Share…") from a note's "more actions" menu or by right-clicking a note or
portfolio. Your role needs the share permission.

| Option         | Who can see it                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Privada**    | Only you                                                                                                                                                                                                                  |
| **Compartida** | The users and organizations you pick, with **Solo lectura** (read-only), **Puede editar** (can edit) or, for a portfolio, **Administrador** (administrator). Sharing with an organization includes its sub-organizations. |
| **Pública**    | Anyone with the link (`/p/<token>`), without signing in                                                                                                                                                                   |

Public links are always read-only.

- **Permissions in a shared portfolio:**
  - **Puede editar** also lets people add to it: **Nueva nota** and **Subir
    archivo** in the shared portfolio's header add to the portfolio of the open
    document (or the shared one).
  - **Administrador** also lets them share out the portfolio's space and change
    the others' permissions in **Espacio y permisos**.
  - The level is set for everyone in **Compartir…** and can then be changed per
    person in **Espacio y permisos**. Re-saving the share keeps those changes.

- **Moving around a share** (also with a public link): **Grafo** shows the
  graph of what is shared, and the **Esquema y vínculos** panel shows the open
  note's outline, its links and the documents that mention it. Clicking any of
  them opens it. Only links between shared documents are shown.

- **Portfolios:** sharing a portfolio includes everything inside it.
- **Markers:** shared (👥) and public (🌐) items are marked.
- **What recipients see:** shared items appear under **Compartidos conmigo** in
  the recipient's desktop, and open in windows like their own. Items they can edit carry a pencil.
- **Email:** when you share a note, file or portfolio with someone new (a
  user, or the members of an organization), Grafito emails them a link to
  open it, if email is set up and they have an address. Changing only the
  expiry of someone who already has access does not send another email. A
  public link has no recipients, so it sends none. If email isn't set up,
  the share is still saved and Grafito says the notice was not sent. Change
  digests are separate: those still respect **Cuenta → Correo**.
- **Editing a shared note:** **Editar**. It saves by itself after a pause, or at
  once with **Guardar** (Ctrl+S).
- **Who is there:** the heading of a document shared with others, of any kind (notes, tables,
  Office, PDF, drawings, applications…), shows the faces of who has it open and how many are
  viewing and how many editing. A click lists them. It shows nothing while you are alone, and
  whoever opens it by a public link is not in it.
- **Editing at the same time:** the owner, in their vault, and the people it's
  shared with can edit the same note at once.
  - While someone else edits it, the heading of the note says so
    and, in the text, their cursor and what they have selected, in their color
    and with their name.
  - What each one types reaches the others by itself within a second or two, and is
    joined with what they are typing.
  - If you both changed the same words at once (one deletes a paragraph the
    other is editing, for example), nothing is overwritten. Grafito warns you and you
    choose: keep their version (**Usar la suya**) or save yours on top
    (**Guardar la mía**). Both versions stay in the history.
  - Office documents are edited by everyone at once, live, in Collabora.
- **Comments:** anyone a note or file is shared with, even read-only, can
  comment on it without editing it. The owner sees the comments under
  **Comentarios** in the details panel. Others see them beside the shared
  document. Each person can delete their own comments; the owner can delete
  any of them. Comments are deleted with the document when the trash is
  emptied.
- **Revoking:** setting an item back to private, or deleting it, revokes access
  immediately.

### Classifying folders

Right-click a folder → **Espacio y permisos…** → **Clasificación**. The level
covers everything inside; between a folder and the ones above it, the strictest
one applies. What nobody classified is **Interno** and works as always.

| Level        | Public links | Agents (MCP) | Downloading | Search in the contents |
| ------------ | ------------ | ------------ | ----------- | ---------------------- |
| Público      | Yes          | Yes          | Yes         | Yes                    |
| Interno      | Yes          | Yes          | Yes         | Yes                    |
| Confidencial | No           | Yes          | Yes         | Yes                    |
| Restringido  | No           | No           | No          | Yes                    |

- An administrator changes this table in **Administración → Seguridad → Clasificación**.
- Only the owner of the folder, or who administers it, changes its level. Who
  can only edit a shared folder cannot move things from it to a laxer one.
- Without downloading, the Office editor does not export nor print either.
- It applies at once, also to links already given. Every change is in the
  activity log.
- These levels are Grafito's own, not those of any official standard. Who can
  open a document can always copy what they see: they close Grafito's doors,
  not the screen.

## History and trash

- **History:** every note keeps its versions: who changed it, when, and what
  changed (a line-by-line diff). Open it from the "more actions" menu, or with
  the clock icon on a shared note you can edit. **Restaurar esta versión**
  restores any version. A restore is itself a new version, so you can undo it.
  Consecutive edits by the same person within 10 minutes are grouped into one
  version.
- **Trash:** deleting a note, file or portfolio moves it to **Papelera**.
  - From there you can **Recuperar** it. You stay on the trash. Click a row to
    select it; Ctrl/Cmd adds or removes and Shift selects a range. Click that
    row again when it is the only one selected, or click an empty part of the
    trash, to clear the selection. **Recuperar {n}** (or the same action on
    right-click) brings the selection back and stops if one of them fails. A
    note returns to its portfolio, which is recovered too if it was deleted.
    A deleted portfolio shows up once, with how many documents it holds, and
    comes back with everything inside.
  - Or you can delete it for good. **Eliminar** on a selected row (or the same
    action on right-click) deletes the whole selection, not just that row,
    after one confirmation. **Recuperar {n}** then counts what is left.
    **Vaciar papelera** (also on right-click) deletes everything in that
    trash. Both ask in a dialog first.
  - Items are removed automatically after 30 days.

## Signatures on a PDF

**Firmas** is only for a PDF. Other notes and files do not have it.

The owner, or someone who can edit the PDF, draws one rectangle on a page
and chooses the person it belongs to. The list is only people who can
already open that PDF, not every account. In Carpeta Personal that is the
people the document was shared with (the file itself, or a folder that
contains it) and the owner. In a workspace it is the organization members
who were given access to that document's folder, plus the administrators.
The owner can assign a rectangle to themselves and sign it. Grafito does
not share the document in order to ask.

Signing happens on a copy, and the original stays as it was. The first
rectangle creates «Contrato (firmas)» in the same folder, shared with the
same people as the original, and opens it. The requests, the signatures and
the rejections are on that copy. From then on the original has a button that
opens it, and more rectangles drawn on the original go to that same copy. If
the original's PDF changes, or the copy is deleted, the next request makes a
new one. The copy is a document of its own: stopping sharing the original
does not stop sharing the copy. A request still pending on an original from
an earlier version goes to a copy when someone signs it. A PDF that already
had signatures keeps them and goes on being signed where it is; the PDF from
before them is in its history.

Each person signs **once**, from their rectangle. They can upload a PNG or
JPEG, which Grafito stamps into the PDF and does not keep. Or they can
choose a `.p12` or `.pfx` certificate. Grafito asks for that file's
password, uses it only to unlock the certificate, and signs the PDF with
it. The certificate and the password are not kept, and the next document
needs a new upload. A wrong password does not change the PDF.

The certificate signature is a detached PKCS#7 signature. The rectangle
shows a QR code and, next to it, "Firmado electrónicamente por", the name
on the certificate and the time. The QR repeats that name, the time and the
certificate fingerprint. **Descargar** saves that same PDF. Open it in a
reader that can check signatures: it checks that the file was signed by
that certificate and has not changed since. This is the signer's own
certificate. It is not a qualified electronic signature and not an eIDAS
or trust-service seal. A reader may still say the certificate is not
trusted when it does not know the issuer.

A later certificate signature is added at the end of the file, so the
earlier ones still check out. An image is refused once a certificate
signature is there, because replacing the whole file would make a reader
report that signature as altered. The earlier file version stays in the
file history.

Whoever can open the PDF sees each signature in its rectangle, and **Firmas**
lists who has signed, who is still pending and who declined. If the PDF is
replaced by something other than a later signature, the list says the
document changed afterwards. A pending request for you is also listed on the
Carpeta Personal page. A public link does not show any of this.

## Office documents

Word, Excel, PowerPoint and OpenDocument files open straight into an editor
inside Grafito as soon as you select them. If you close the editor, **Abrir en
el editor** ("Open in the editor") opens it again. The editor is
Collabora Online, which `docker compose up -d` starts by default. To turn it
off, set `COLLABORA_URL=` in `.env` and run
`docker compose up -d --scale collabora=0`.

- **Versions:** every save is a version in the file's history, and the
  original is always kept.
- **Track changes:** Collabora's own track changes (Review → Track Changes) are
  stored in the document.
- **Offline:** it runs entirely on your machine or network, with no internet
  needed.

Setup, offline use and licensing notes for commercial use are in
[docs/OFFICE.md](docs/OFFICE.md).

## WebDAV

The same vault is a WebDAV folder at `/dav` (for example
`http://192.168.1.20:8080/dav`).

- **`/dav/Personal`** is your own vault. Portfolios are folders. A note is
  `title.md`. A file keeps its name. Your role still applies: without
  `notes.read` the notes are hidden, and without `files.upload` a put is
  refused.
- **`/dav/Compartidos`** is what other people shared with you. A document
  share is one file. A portfolio or workspace share is a folder, and you only
  see the folders that share grants you. Writing needs both the share (edit
  or administrator) and your role. An administrator does not open someone
  else's private documents from here.
- Sign in with HTTP Basic: your Grafito username and password. An account
  that signs in with LDAP, OAuth or SSO has no Grafito password; put a
  personal API token (`gft_…`, from **Cuenta → API**) in the username or the
  password. A password that still has to be changed is refused until you
  change it in the browser.
- The role needs the **WebDAV** permission. Every role there was got it when
  updating; one made afterwards has to be given it.
- Twenty failed attempts from the same address in ten minutes are paused.
- `Depth: infinity` is refused. A missing `Depth` counts as `1`.
- Locks are exclusive and live in the memory of one app process, which is
  enough for the Windows WebClient on a single instance. They are not shared
  across several app instances, and they disappear when that process
  restarts. A lock lasts at most one hour.
- File bytes are scanned when ClamAV is on. The text of a note is not.

## Account

Open the avatar menu → **Cuenta**. Settings are split into sections:

- **Datos de la cuenta:** display name, and **Descargar todos mis datos**: a
  `.zip` with everything Grafito keeps about you
  ([docs/PRIVACY.md](docs/PRIVACY.md)).
- **Correo:** your email address, and whether to get an email when something
  you share, or that was shared with you, changes. Accounts that sign in with
  LDAP, OAuth or SSO get the provider's address on every sign-in and can't
  change it here.
- **Preferencias de usuario:** the interface language (Español / English). It
  is saved to the account, so it follows you to other browsers.
- **Apariencia:** your own **Tema** (ten color themes) and **Diseño**:
  **Cristal** (glass, the default: floating panels, glass and rounded
  controls) or **Clásico** (the original flat layout). They follow you to
  other browsers.
- **Contraseña:** change your password. Accounts that sign in with LDAP, OAuth
  or SSO change it at their provider.
  **Segundo factor** asks for a code after the password, from an authenticator
  app (Aegis, Google Authenticator…). Keep the ten recovery codes apart: each one
  gets in once without the app. Turning it on closes your other sessions, and
  WebDAV then takes a personal token (**API**) instead of the password. An
  administrator can remove it for whoever lost both
  ([how](docs/OPERATIONS.md#someone-lost-their-second-factor)).
- **API:** the [MCP server](#mcp-server)'s address, and personal tokens for
  it and the [REST API](#rest-api). A token can be limited to one use, to
  reading, and to 30, 90 or 365 days. Only appears if your role allows it.

## Administration

Open the avatar menu → **Administración**. It is only visible to roles with
admin permissions. The section sidebar collapses to an icon rail.

| Section                                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Usuarios y permisos**                      | Users (with their first sign-in, last activity and access state), roles with per-permission toggles, organizations and sub-organizations. A new user is created with an email instead of a password: they get a one-time temporary password by email, and **Reenviar acceso** sends a new one. With LDAP on, **Desde el directorio** searches the directory (names and surnames in any order, username or email) and adds the people picked, with a role, before their first sign-in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Autenticación**                            | LDAP / Active Directory, OAuth (Google, GitHub, Microsoft) and SSO through OpenID Connect (Keycloak, Authentik, Okta…). Each provider sets the default role for new accounts and the allowed email domains.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Correo electrónico**                       | The SMTP server for new users' access emails and change notifications, with a test button. See [docs/MAIL.md](docs/MAIL.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Seguridad**                                | Needs the `security.manage` permission. **Antivirus**: ClamAV, on by default at `clamav` port `3310`; its server, port and timeout, turning it off, and checking that it answers. **Subida de archivos**: the largest file, and the extensions that are refused or left out of the index. **Cifrado**: the encryption of files. **Clasificación**: what each level of folder allows. **Limpieza automática**: how long untouched files and the messages of the chat are kept. **Videollamadas**: how many calls, people and recordings at once, and how much upload they may take.                                                                                                                                                                                                                                                                                                                                                                                               |
| **Extensiones**                              | Turn tables and forms, applications, Office, signatures, drawings, discovery, the calendar, the chat, the REST API, assistants (MCP), WebDAV, the graph (Grafeno), LaTeX (the `latex` service), video calls (`livekit`), [projects](#projects), the service desk, Mermaid, links and Git sync on or off (Git and projects are off by default). What is off is off for administrators too, and its data stays as it was until it is on again. The documents of one that is off still open to be read, and its public links work again when it is back. Who creates and changes each kind of document is chosen by role, in **Herramientas**. Each one can be for all the organizations or only for some, with those below them; a document goes by the organization of its workspace, or those of its owner. An extension that needs a service shows whether it is connected and only turns on when it is; one that loses its service pauses and resumes when the service is back |
| **Organizaciones**                           | Organizations and their members. Someone added to a sub-organization also joins every organization above it (removing them from one leaves the others). Right-click an organization for a sub-organization, renaming or deleting it, or the empty part of the tree for a new organization.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Monitorización y logs → Espacio asignado** | The environment's total disk, how much is assigned (top-level workspaces and users with a limit) and how much of it is used, with a fold-out list per workspace and of personal space.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Federación**                               | Only with `FEDERATION_MODE`: the other installations this one governs or belongs to. See [Federation](#federation).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Sesión**                                   | Session length. Changing it signs everyone out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Monitorización y logs**                    | System monitor, the short log, **Auditoría** (who did what, with CSV and JSON export and a retention of 7 to 3650 days), indexing, **Grafo** (whether Grafeno answers, how many vaults it holds and has analysed, and **Reconstruir**), storage usage and backend health checks. **Fuentes → Comprobar** also says whether ClamAV is off, answering, or down.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Role changes take effect within a few seconds, without signing in again. The
initial administrator always keeps every permission.

Right-click anywhere in an administration page gives the actions of its buttons: on a row (a user, a role, a member), that row's; elsewhere, the page's own (new user, new organization…). What a click already does (opening a row, switching a tab, picking a card, a switch) is left out. The same goes for the trash, where an empty spot only offers **Vaciar papelera**. The side bar of the administration shows, under the open section, its sub-options (click the section again to fold them; it scrolls when they don't fit), and a path above the title (Administración › Usuarios y permisos › Usuarios) leads back to each step.

## Email

**Correo electrónico** ("Email", on the desktop) is where each person
reads and writes their own mail accounts: Zimbra or any IMAP server, Gmail and Microsoft 365 /
Outlook.com. The `mail-sync` service copies them in the background, so Grafito
keeps answering while mailboxes sync.

- Three panes: accounts and folders (unified inbox, per account, sent,
  drafts, archive, spam, mail trash, starred and the server's own folders),
  the list, and the message. Search and filters by account, folder, sender,
  date, unread and attachments.
- HTML mail is cleaned and shown without scripts; images from the internet
  wait until you load them. Attachments download when opened, pass the
  antivirus and open in Grafito's viewers.
- **Archivar en Grafito** turns a message into a Markdown note, a text file
  or the original `.eml`, and attachments into files, in any portfolio,
  share or workspace where you can add files. They stay when the message is
  deleted on the server or the account is disconnected.
- **Redactar**, **Responder** and **Reenviar** send from your accounts;
  **Adjuntar desde Grafito** picks documents from your Carpeta Personal or
  what is shared with you; files dragged from the computer land, as in
  Outlook, on «attach» or «save in Grafito and attach». Each account has its signature,
  and recipients are found by name (your contacts and the Zimbra directory).
- **Agenda:** your accounts' calendars (CalDAV: Zimbra and others) by day,
  week, month or list; create, change and delete events, invite people, and
  accept or decline invitations (also from the message that brings them).
- Messages open and are written in tabs of the reading pane, as in Outlook;
  closing one being written offers to keep it as a draft on the mail server.
  Like the taskbar's buttons, a tab is dragged to another place, a middle
  click closes it and its right click has **Cerrar pestaña**, **Cerrar las
  demás** and **Cerrar todas**.
  A red flag marks messages; the right click has their actions.
- Grafito never moves or deletes mail on the server. Read, starred and hidden
  are kept in Grafito.

Each person connects their own accounts in **Cuenta → Cuentas de correo**;
the **Correo electrónico** icon of the desktop opens them, and without any it
has a **Conectar una cuenta** button that goes there.
An administrator turns on the **Correo electrónico** extension; private IMAP
servers and the Google and Microsoft OAuth applications are set in `.env`. See
[docs/MAILBOX.md](docs/MAILBOX.md).

**Programar envío** in a message sends it at the day and hour you pick, with
Grafito closed. It waits in **Programados** and shows in the calendar; until it
goes out it can be sent now, moved to another hour or cancelled, which leaves
it as a draft.

## Calendar

The **Calendario** icon of the desktop opens your own calendar, your
organizations' and those shared with you, by day, week, month or list.

- **Agenda lateral** (taskbar): a seven-day list beside the desktop, starting
  today. Use the arrows to move a week, **Hoy** to come back, and **Solo
  recordatorios pendientes** to hide everything except unfinished reminders.
  Open a reminder to mark it done. The full calendar and the panel share changes.
- **External events:** connect a CalDAV account under mail, then turn on its
  calendars in **Calendarios** in the panel. **Evento CalDAV** writes directly
  to a visible, writable calendar of that account. Read-only calendars can be
  displayed. The panel checks for changes every two minutes while visible, on
  focus or with **Sincronizar ahora**. Grafito reminders and their alerts stay
  in Grafito. Importing an .ics file is a one-time copy.
- **Events and reminders:** only the subject is needed; days and hours, place,
  description, repetition (also «every two weeks, on Tuesday and Thursday, six
  times») and an alert, on screen or also by email, are optional. A reminder is
  ticked when done.
- Drag over the hours to make an event, drag it to move it, drag its edge to
  make it longer. In a series, a change is for that day, for it and the next
  ones, or for all.
- Right-click an hour or a day to put an event or a reminder there, or an event
  to edit or delete it.
- Press the date at the top to go to a year, a month or a day.
- **Calendars:** each person starts with one and can make more, each with its
  color, shown or hidden. **Compartir** gives one to people or organizations,
  to see it or also to schedule in it.
- **Organization calendar:** every workspace has one that all its members see.
  Its administrators schedule in it and choose who else may (**Quién
  agenda**). Each event says who put it there.
- **Email calendars:** those of your email accounts can be shown beside them.
  They are off until you turn them on.
- **.ics files** go in and out. The role needs the **Calendario** permission.

## Chat

The **Chat** icon of the desktop opens the conversations between the people of
this Grafito. Anyone whose role has the **Chat** permission can find and write
to anyone else who has it.

- **Direct conversations and groups:** the list has the channels and groups first
  and the direct messages after them; the **+** of each part, or the pencil,
  starts one. Whoever makes a group administers it: its name, who is in it and who else administers it.
  Whoever is added also reads what was written before.
- **Workspace channels:** every workspace has one, always with the members of
  its organization. **Quién puede escribir**, in the options of the channel, is for
  whoever administers the workspace and for the system administrator (who also has it in
  **Administración → Usuarios y permisos → Espacios de trabajo**, without being in the
  channel). For everybody, and for each person apart, it says **Solo leer**, **Escribir** or
  **Escribir y adjuntar**. Whoever can only read does not answer, react or start calls there,
  and can still delete what they wrote. Those who administer always can write.
- **Format:** `**bold**`, `*italic*` or `_italic_`, `__underlined__`, `~~struck~~`, `` `code` ``,
  `> quote`, and code between three backticks, with its language after the first ones
  (` ```sql `) to colour it. The **T** button shows them, and Ctrl+B, I, U and E work.
- **@** names somebody in a group or a workspace's channel, and `@everyone` a whole group. They
  are told in the bell, also with the conversation muted.
- Messages arrive at once. With the window closed, the chat button of the
  taskbar, its icon on the desktop and the title of the tab say how many are
  unread (**+99** past that), also those written while you were away, and a notice shows
  the message. A conversation can be muted. From its menu, the browser can also
  give notices while Grafito is behind other windows.
- What you wrote can be edited or deleted. A message that could not be sent
  stays there to try again, and is never written twice.
- The buttons that appear over a message (on a touch screen, its three dots) react
  to it, answer it and open its options. An answer quotes the message, and a click
  on the quote goes to it.
- A right click on a conversation, in the list, on its heading or between its messages, gives
  its options: mark it as read, mute it, its people, its name, a copy of it or leaving it. On
  the background of the list it starts a new one.
- **Emojis:** the face under the box opens all of them, by groups and with a
  search in Spanish and English, to write them or to react with any. A message
  of only a few emojis is shown big.
- **Search:** three letters or more in the box over the list also look for
  messages, without minding accents or capitals (of the encrypted ones, the last 5,000). A click goes to the message,
  however old it is.
- **Who is there:** a dot marks who has Grafito open, and the conversation says
  who is writing (not in the workspace channels).
- **Files:** the clip and the picture under the box, dropping them on the conversation or pasting a
  picture. Up to 10 in a message, with the same limits, space, blocked
  extensions and antivirus as any other upload. Pictures are shown, and a click opens them
  over the chat: the arrows, the keys or a swipe go through the ones of the whole
  conversation, a click shows one at its size, and from there it is downloaded or its
  message found. The rest is opened or downloaded. Deleting the message deletes its files.
- **Something from Grafito:** the folder button opens the Carpeta Personal, and the
  building the folders of your organizations, to put documents and folders in a
  message. What is yours can be shared, to read, with whoever is in the
  conversation at that moment. Each person sees it only if they may open it: to
  the others, not even its name is told.
- Messages are kept forever, unless **Administración → Seguridad → Mensajes del
  chat** sets how many are kept in each conversation (10 or more), for how many
  days, or both. What goes past a limit is deleted for good within a minute or
  so, the oldest first, and its files a day later.
- **End-to-end encryption:** the text of direct conversations and groups is encrypted in the
  browser, and the server only keeps it closed. The first time the chat is opened it gives a
  **recovery code**, shown once: it opens the messages in another browser. Whoever loses it can get
  another one from a browser that has the key (the shield over the list); without any, a new key
  can be made, but what was encrypted before is lost to that account, and nobody can recover it.
  - A direct conversation starts to be encrypted when both have opened the chat, and a group when
    everyone has, or before with **Cifrar ya**. The padlock next to the name says how it is.
  - Whoever joins a group is given its keys by somebody in it who is online. When somebody leaves,
    the key changes. When somebody makes a new key, the conversation says so.
  - **The number of the conversation**, in the padlock: 60 figures made of the keys of everybody in it
    and of the one it is encrypted with. Compare it in person or over the telephone: if all see the
    same, nobody was put in between. With **Es el mismo** this browser remembers it. If in a direct
    conversation a key is later another, the padlock turns red and nothing is sent until you look at
    it; in a group, where people come and go, it only turns red.
  - **Not encrypted end to end:** the channels of workspaces, files (the antivirus checks them),
    what was written before, and who writes to whom, when, their reactions and mentions.
  - It needs https (or localhost). It protects from whoever reads the database or a backup, and from
    administrators in Grafito. Whoever controls the server could give out keys of their own: comparing
    the number shows it. It does not protect from somebody who changes the code that the server sends,
    that could show any number.
- **Copies:** **Guardar una copia**, in the options of a conversation, writes it as notes in the
  folder _Copias del chat_ of the Carpeta Personal: every message, with what that browser can
  decrypt, and the names of the files. Those notes are not end-to-end encrypted. Of a direct
  conversation either person can. Of a group or a channel, its administrators can, and others ask
  them; the authorization lasts 7 days. If nobody runs the workspace, the administrators of Grafito
  are asked.
- Administrators have no way in Grafito to read the conversations of others. What is not encrypted
  end to end can be read by whoever reaches the database.

## Video calls

The **Videollamadas** icon of the desktop starts a call or enters one. There is one kind of call,
for two people or for a hundred. Everybody in it needs an account and the **Videollamadas**
permission.

- **Calling.** The camera button of a conversation in the chat calls the other person, or everybody
  in a group of up to 20. It rings on their desktop for 45 seconds, and they answer with the
  camera or with voice only. In a larger group or a channel it does not ring: the conversation
  shows **Unirse**. A call can also be started from its window, and people called from it or sent its
  link.
- **Coming in.** Whoever was called or is in the conversation enters directly. Anybody else with the
  link asks, and whoever runs the call lets them in or not.
- **For a day and an hour** (**Agendar videollamada**, from the calls, the calendar, a project or a package). It has a name, a
  description, how long it lasts, who is invited and, when it is of the projects, its project and work packages. Those invited are told in the
  bell, again if its hour changes or it is cancelled, and a while before it begins, as much as one chooses. Each one sees it in their calendar,
  says whether they will come, and enters directly from 15 minutes before. A project shows its own in **Más → Videollamadas**, but only those
  invited may enter, and each sees only the packages they may see. They do not repeat, and nobody is told by mail.
- **In the call:** the bar at the bottom has the microphone (`M`) and the camera (`V`), each with an
  arrow to choose the device, people (`P`), chat (`C`), sharing the screen, where the browser can (not
  on phones), raising the hand (`H`) and recording. On a narrow window what does not fit is in **Más**.
- **How it looks** is chosen in **Vista**: automatic (of two, the other one fills the window and your
  own picture floats in a corner; with more, all alike), tiles, or whoever speaks large. A shared screen
  is always large, and any person can be pinned. **Full screen** is `F`. With many people they are in
  pages, and whoever speaks comes to the first.
- **Who runs it** mutes one person or everybody, removes, lets others run it too and ends it for everybody. When they
  leave, whoever has been in it the longest takes over.
- **Its chat** is seen by everybody in the call, also those who come later, and is deleted when the
  call ends. It is not end-to-end encrypted.
- **Recording** is for whoever runs the call and has the permission. The recording has everybody's
  sound and the picture of whoever speaks or of the shared screen, and is saved as a video in the
  Carpeta Personal or in a workspace, if there is space. Everybody sees that it is being recorded. It
  goes on when whoever started it loses the connection. If the space runs out it stops, and what
  was recorded is kept.
- Minimizing the window does not leave the call; closing it does. When the connection is lost it
  comes back by itself.
- Without a camera, or without permission for it, one can still enter to watch, listen and write.

### Setting up video calls

Without configuration they only work on the computer Grafito runs on. The picture and the sound do
not go through port `8080`, a proxy or a tunnel such as Cloudflare's: each browser sends them straight
to two more ports of the server, `7882/udp` and `7881/tcp`. People must also open Grafito with
**HTTPS**, or the browser does not give the camera or the microphone.

**On a Linux server:**

1. Add this line to `.env`. If it has a `COMPOSE_FILE` already, add
   `:docker-compose.calls-host.yml` at the end of it.

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.calls-host.yml
   ```

2. Open the two ports in the server's firewall. With firewalld (AlmaLinux, Rocky, RHEL, Fedora), now
   and after a restart:

   ```bash
   sudo firewall-cmd --add-port=7882/udp --add-port=7881/tcp
   sudo firewall-cmd --permanent --add-port=7882/udp --add-port=7881/tcp
   ```

   With ufw (Ubuntu, Debian):

   ```bash
   sudo ufw allow 7882/udp
   sudo ufw allow 7881/tcp
   ```

3. For calls of many people, give the network larger buffers:

   ```bash
   printf 'net.core.rmem_max=5000000\nnet.core.wmem_max=5000000\n' | sudo tee /etc/sysctl.d/60-grafito-calls.conf
   sudo sysctl -p /etc/sysctl.d/60-grafito-calls.conf
   ```

4. Start it, and see that `livekit` and `call-recorder` become `healthy`:

   ```bash
   docker compose up -d --build
   docker compose ps
   ```

**With Docker Desktop** (Windows, macOS), instead of the file of step 1, put in `.env` the address of
the computer on your network, run `docker compose up -d` and let the two ports in through its
firewall:

```bash
CALLS_NODE_IP=192.168.1.20
```

**From where people connect:**

| From                                   | What else it needs                                                  |
| -------------------------------------- | ------------------------------------------------------------------- |
| The server's own network               | Nothing                                                             |
| Outside, through a VPN with the server | Nothing on a Linux server                                           |
| Outside, without a VPN                 | The router forwards both ports to the server, with the same numbers |

If the calls are only internal, leave the router alone.

Then, in Administración:

- **Seguridad → Videollamadas**: how many calls, people and recordings at once, and how much they may
  send. If people connect from outside, set it below the upload of your connection.
- **Usuarios y permisos → Roles**: who has the permissions to use video calls and to record them.
- **Extensiones → Videollamadas** turns them off for everybody.

Recordings need MinIO or S3. The limits of processor and memory, how much each size of call takes and
what to look at when one does not connect are in [docs/CALLS.md](docs/CALLS.md).

## Projects

Projects of an organization, with the people, teams and organizations that take part in them. It is
off until it is turned on. It has the projects, who is in them, their
work packages with their own fields and workflows, the tracker, tables, boards, a REST API, the plan
of dates, hours, the load of people, sprints, versions, rules, notices, webhooks, repositories, security findings, a service desk and imports. How it is made is in [the design](docs/PROJECTS-DESIGN.md).

1. **Administración → Extensiones → Proyectos** turns it on. It needs no service.
2. **Usuarios y permisos → Roles** says who enters (**Usar**, given to members at first), who makes
   projects (**Crear**) and who sets up what is common (**Administración → Proyectos**).
3. The **Proyectos** icon of the desktop opens the window.

- **A project** belongs to one organization and has a code, as `RED`, which is never used again for
  another one: links with an old code go on working. It has a description, goals and scope in
  Markdown, a state, a priority, dates and labels, and may have others inside.
- **Who takes part.** People, teams and organizations, each with a role that manages, works or only
  reads. Whoever is not in it cannot tell it from one that does not exist, unless it is shown to its
  whole organization. Being in a project gives nothing in those inside it. Somebody always manages it.
  They are in **Participantes**, in the menu of the project (in a narrow window, under **Más**), with the role of each one; who manages
  the project adds them with **Añadir participante**. People are found by any of their names or their login, in any order and without
  accents. They need an account in Grafito, not only a contact, and a role with **Usar** of Proyectos: whoever lacks it comes out with that reason.
- **Teams** gather people of one organization, to add them at once. A team gives nothing by itself.
- **Templates** keep the texts and settings of a project and the roles of its teams, not its people.
- **Work packages** (**Trabajo**). Tasks, phases, milestones, deliverables, requirements, bugs, incidents,
  requests and risks, one inside another. Each has a number, as `RED-0042`, people, dates, priority,
  comments, relations and documents. Moved to another project it takes a new number, and every one it
  had goes on leading to it. Two people may change different things of one at once; of the same one, the
  second is told who changed it.
- **Columns of the table.** With the button at the end of its heading one chooses which properties are seen, own fields too, and their order. They stay
  for the next day in that browser; to take them elsewhere or give them to the project, the view is saved.
- **Permissions by type** (**Administración → Proyectos → Papeles → Permisos por tipo**). For each role and type of package: whether
  they see all of them or only their own, change all, their own or none, and whether they make, comment and delete them. A person gets a role in
  the project; with several roles, the most any of them gives. Who runs the project may do everything. One that is not seen is not in lists,
  reports, searches nor files, except for who takes part in it.
- **Types, fields and workflows** (**Administración → Proyectos**). Each type of package has its form and its workflow,
  made without code: which states there are, who may take it from one to another and what that asks for
  (fields, a comment, evidence, its subtasks closed), and the votes of those who approve it. A workflow
  is written as a draft and published as a version; each project goes to it when whoever manages it
  says so, choosing where the packages of a state that is gone go. Managing a project does not skip a
  workflow. A project may ask for more fields than the type, never for fewer.
- **Approvals.** The package waits in its state. Whoever asked for it does not vote, and if anything
  changes meanwhile it has to be asked again. Evidence proves nothing by itself: somebody approves.
- **Tracker.** Bugs, incidents, requests and risks, what nobody has looked at yet, duplicates closed in
  one step, and the versions something was found in and is meant for. The level of a risk is an estimate.
- **My tasks** (**Mis tareas**). What one has over all their projects: assigned, to review, to approve,
  followed and more, each with its count, and what is late, due or blocked. The same for another person
  or a team, only of the projects one is in too.
- **Table and board** (**Trabajo**). The packages of a project, or of all of them, with the columns, filters, order
  and groups one wants. A cell changes in its place, and several packages at once: each is asked for on
  its own, and the ones that cannot change say why. A card dragged to another state takes the step of its
  workflow, which may ask for something; with the keyboard or a finger, from its button. A column may
  have a limit that warns or that takes no more.
  In the table of a project the packages go one inside another, as deep as needed: they are dragged, or moved from their
  menu, and one with others inside shows the mean of their progress. The (i) of each one opens its detail beside the list.
- **Saved views** keep the question and not its answer: a view shared with a project shows each person
  only what they may see. The table goes to a CSV file, without what its classification keeps in.
- **Reports** (**Informes**), of a project, of all of them, or from any view (**Hacer un informe con esto**). Up to three levels of
  rows crossed with two of columns, by state, person, type, sprint, a field of one's own or a day by week, month or year; or the packages themselves under their groups with
  the properties chosen. It adds up packages, estimated, remaining and logged hours, points and own numbers, with subtotals and the total, and
  a count opens its packages. Hours by person or by day are shown as in the rest: all of them to who manages the project, one's own to the
  others, and the report says so. It is kept as a template, for oneself or the project, and goes to XLSX, CSV and PDF without what its
  classification keeps in.
- **A PDF, designed** (**Informes → Diseñar un PDF**), of a project. It is made of parts, in the order one gives them: cover, text, data of the project,
  progress with its percentage and its states, the Gantt, the work packages, and any table of figures. Each part has its title, its settings and its
  sheets, and beside them is the PDF itself, sheet by sheet, as it will come out. The Gantt goes all across one sheet, or at a scale on as many as it
  takes. A part can be downloaded alone, and the design is kept as a template, for oneself or the project. The Gantt also goes to a PDF from
  **Imprimir y exportar**, and a list of packages from **Más opciones → Lista en PDF**. What the classification keeps in is neither in the
  preview nor in the file.
- **Planning** (**Planificación**). First say which days and hours are worked: **Administración →
  Proyectos →
  Calendario laboral** for the whole installation or an organization, and the settings of a project for its own. Until one is
  saved nothing is calculated, and dates by hand keep working. A package is manual (a person writes its dates) or automatic (the
  plan does), with a duration in working days or from its effort; it may wait for others, also of another project, which it never
  moves. A parent has the dates of what is inside it. Whatever moves packages nobody touched is shown first, and written only as
  it was shown, by who manages the project. Starting and finishing a package write the days it happened. The method and its limits
  are in [docs/PROJECTS-SCHEDULING.md](docs/PROJECTS-SCHEDULING.md).
- **Gantt**. The same plan drawn in time: drag a bar to move a package, pull its end to change how long it is, join two bars to make one
  wait for the other; or press F2 on a row and write it. **¿Y si…?** tries changes without saving them. **Líneas base** keeps a copy of
  the plan, draws it under the current one and compares them. **Imprimir y exportar** gives landscape sheets, an SVG or a CSV. On a phone
  it is a list by date. **Ajustar al proyecto** shows all of it, and what is out of sight is
  counted at each side. In **Trabajo**, **Cronología** draws the packages of any view by person, team, project or another field.
- **Hours.** Each one logs theirs on a package (**Horas**) and sees them in **Mi tiempo**, with their working hours, absences and
  load. Logging never changes the remaining effort: it is proposed. In **Ajustes**, a project may ask for hours to be approved.
- **Load** (**Carga**). Who manages a project sees the work of its people against the time they have, by days, weeks or months, and
  tries giving a package to somebody else before saving it. To see that of all the people of the organizations somebody runs, give
  their role **Ver la carga** or **Llevar calendarios**: nobody has them at first, administrators included.
- **Progress** (**Resumen**), always with how it is measured: by packages, weights, effort, deliverables or written by hand.
- **Sprints.** The packages without a sprint are the backlog, and a board takes them to one. One sprint is under way at a time, with
  its goal, its board, what is left day by day against an even pace, what came in or went out since it started and its retrospective. On
  ending it, what is open goes to the backlog or to the next one. Story points belong to the team: they are not hours and are never
  added up by person. A sprint moves no date; it says which packages finish after it.
- **Versions** (**Versiones**). What comes out together and by when, along time, with its progress, the packages in it by kind, the
  documents cited in them, and its notes, which may start from what is finished. A target date warns and moves nothing.
- **Rules** (**Reglas**), for who manages the project: when something happens to a package, or its date comes near, and it is as
  one says, it is moved, assigned, labelled, commented on, somebody is told or another package is made. A rule can be tried before,
  without changing anything; it acts with the access of who answers for it, takes only the steps of a workflow that let rules in,
  and says what it did and what it could not do.
- **Notices** (**Avisos**). Each one chooses, by kind, whether the bell rings and whether it also goes by mail, at once or in the
  summary of the morning: what is assigned to them, mentions, comments, states, approvals, dates that change, what is due tomorrow or
  late, and what has to wait. The mail of a reserved or confidential package has its reference and not its title.
- **Webhooks.** An administrator approves an address outside (**Administración → Proyectos → Webhooks**), and the rules of a project may tell it what
  happened: signed, tried again when it fails, and with a list of what was sent and how it went.
- **GitHub and GitLab.** Link a repository in **Ajustes** and every commit, branch, pull request, issue, pipeline, release or deployment
  that names a package (`ABC-0042`) appears in it. Events are signed, and a rule may act on them: a merge that moves the package, a
  failed pipeline that makes an incident. A release may give its version as released.
- **Security findings.** In **Hallazgos**, a scanner gets a token to send its reports: Grype and Trivy (JSON), anything that writes SARIF,
  and Alertmanager. The Dependabot and code scanning alerts of a linked repository come by its webhook. Each finding is listed once, what
  is serious can create a reserved package, and nothing is closed because it stopped appearing.
- **Calendar and chat.** The calendar shows your work and, if you turn them on, that of a project, a team or an organization. A project may
  have one of the chats that exist: it is opened from the project, a rule may write there, and `ABC-0042` in a message opens the package.
- **Tasks in the chat.** Writing `#` in a message, or its button, offers the tasks one reaches, those of the project of that chat first: by number,
  reference or title. Each one named shows its card under the message, with its state, who has it and its date, and from it the state is changed,
  it is taken for oneself, commented or opened. In the menu of a message, **Crear una tarea** makes one from its text, and may answer with it;
  **Añadir a una tarea…** leaves it there as a comment. From a task, **Más acciones → Llevar a un chat** writes its reference in a conversation,
  ready to be sent. Each person sees the cards of what their projects let them see; for the others it is only text.
- **Relations and proposals.** With Grafeno on, **Relaciones** draws what is around a person, a project or a package, as far as you may
  see. An assistant can propose a whole plan: you see what it would do, and apply it or discard it.
- **REST and assistants.** [docs/API-PROJECTS.md](docs/API-PROJECTS.md) has the routes. Over MCP an
  assistant reads projects and packages and works in them as you, but never deletes nor approves, and gives access to a project only if you run it; what the policy of a classification
  closes to assistants does not exist for them, not even in a count.
- **Moving around.** With room, the places of a project are in a menu at its left, that folds into its icons; in a narrow window they are
  tabs. In **Trabajo** and **Tableros** the menu gives way to the lists: the usual ones (open, late, recent, mine) and the saved views.
- **Activity** (**Actividad**, in each package). What is said and every change, together or apart: who, when, and each field from what to
  what; of a long text, the lines that changed. A comment brings pictures and files, dropped or pasted, that are kept with those of the package,
  and `@` names people of the project, packages and documents. Whoever may not open a document only sees that there is one.
- **Files** (screenshots, logs) go with the package: whoever sees it opens them. There is a warning when
  one looks like it carries a password; it does not catch them all.
- **Reserved packages** are seen only by their own people and by who manages the project.
- **Assigning gives no access**: only who is in the project can be chosen. A document cited in a package
  opens only for who could already open it, and nobody else is told what it is called.
- **Service desk** (**Soporte**). People without an account ask by mail, through a portal or by telling somebody of the project, and each request
  is a package. The team answers them in it, publicly or among themselves, with deadlines by priority that follow the calendar. The mailbox
  is one of [Email](#email) that only serves for this; the portal needs one, or the mail of the installation.
- **From other tools** (**Importar**). A CSV or XLSX table, or a project of OpenProject with its comments, files and hours. You see how
  it would look before anything is written, bringing it again does not repeat it, and it can be undone. Lists and hours are downloaded as CSV or
  XLSX, and a whole project as JSON. To move over, this order saves work: the accounts and their roles, the
  [work calendar](docs/PROJECTS-SCHEDULING.md) with its holidays, the projects, who takes part in them, the packages, and what waits for what at the end.
- **Trash.** What is taken out comes back with its number for 30 days.
- **History.** Each change says who, when, and what there was before. Nobody can edit it.
- **Archiving** leaves a project to be read. Only one that is archived can be deleted, by writing its code.
- **System administrators** see and run every project without being added to any. Those they make start
  with nobody in them. Entering a project they are not in is recorded in **Auditoría**.

- **Other instances.** With the [federation](#federation) on, a package can cite packages of the projects of another instance, and each
  person reads there how they go, with what they may see. Somebody of another instance can take part in a project only to look. A node
  can show the figures of the projects it chooses to its Hub, which keeps none. Every project stays at its instance
  ([docs/FEDERATION.md](docs/FEDERATION.md)).

An organization cannot be deleted while it, or a team of it, has projects or takes part in one.

## Inventory

What each organization keeps, where, and what moved it. It starts off.

1. **Administración → Extensiones → Inventario** turns it on. It needs no service.
2. **Usuarios y permisos → Roles → Inventario** says who sees it (**Ver**), who records movements
   (**Registrar movimientos**) and who makes items and warehouses (**Configurar**). At first, only
   administrators.
3. The **Inventario** icon of the desktop opens the window.

- **Items** (**Existencias**) have a code, a name, a unit and, if wanted, a minimum. Below it they are marked, and whoever sets the
  inventory up is told in the bell.
- **Warehouses** (**Almacenes**) are the places where there is something. One with stock inside cannot be archived.
- **Movements**: **Entrada**, **Salida**, **Traslado** from one warehouse to another, and **Recuento**, which leaves what was
  counted. Nothing goes out that is not there. They are not changed nor deleted: a mistake is put right with another movement.
- Each person sees the inventory of their organizations. An organization with movements cannot be deleted.

## Health

The patients of an organization and their appointments: the first part of a hospital information system
([docs/HIS-DESIGN.md](docs/HIS-DESIGN.md)). It starts off.

> **Not for real patients yet.** What must be done before the first one is in
> [the design](docs/HIS-DESIGN.md#12-before-the-first-real-patient). Try it with invented people.

1. **Administración → Extensiones** turns on **Salud** and, under it, **Registro de pacientes**, **Citas**, **Enfermería** and **Atención médica**. They need no service, but `GRAFITO_ENCRYPTION_KEY` has
   to be there. **Keep a copy of it apart from the server: without it, the patients cannot be read again.**
2. **Usuarios y permisos → Roles → Salud** says who sees patients (**Ver pacientes**), who registers them (**Registrar pacientes**), who gives
   appointments (**Citas**), who attends in nursing (**Enfermería**), who sees patients and their clinical record (**Atención médica**), who sets up the catalogues (**Configurar**) and who may see who opened each patient (**Ver los accesos**), which no screen shows yet. At first, only administrators.
3. The **Salud** icon of the desktop opens the window, with its menu on the left: what is written on top of it finds a line, and the
   star keeps one first. In **Configuración → Catálogos**, make at least one service and, for the appointments, one professional
   with their hours.

- **Pacientes** and **Personas**: every patient is a person, and not every person is a patient. Somebody may be registered as a person
  first, and a new patient may be somebody who is there already, with their data filled in. The father, the mother and the spouse are
  persons too: they are found or registered from the form.
- **Citas**: every appointment in a table, found by patient, day, professional, service and status. One is given in three steps: who, what and when among the free times, and the
  summary. Two are never given at once to a professional, a room or a patient. What may be done with the one selected is over the table: they came,
  were seen, did not come, another time or cancel it. By days and hours they are seen in **Calendario**: whoever has the **Citas**
  permission has a box there for it, off until they turn it on.
- **Enfermería**: whoever came to an appointment waits there, unless their service goes straight on, which is said in the service
  (**Al llegar pasa a**), or somebody sends them on. It writes the vital signs, with the fields of each age, up to three recommendations, contraceptives handed out,
  procedures with what was used, and where it was. Then the appointment is ready to be seen. Somebody without an appointment may come to be
  measured, for a procedure or for contraceptives. Allergies, blood type and background are kept with the patient, for whoever sees them next. What is corrected keeps what it said. It does not say whether a value is healthy.
- **Atención médica**: whoever is through nursing, or went past it, waits there. It has the reason, the background, vital signs, the examination, results, diagnoses found in
  CIE-10, the prescription, orders and referrals, instructions and the progress. It may be left as a draft and taken up again (**Sin terminar**). Once it ends it is in the
  **Historia clínica** of the patient, and only who did it corrects it. The prescription and the orders are printed.
- **The right click** on a line offers what may be done with it; on a list, what is on top of it.
- **Catálogos** lists every catalogue, and a double click opens it. They begin with the lists of Ecuador. **Datos obligatorios del
  paciente**, the first one, says what is required besides the identification. What is deleted is no longer offered, and whatever has it
  keeps it.
- **CIE-10 and LOINC** are not in Grafito, as their texts belong to others. An administrator loads the official file in **Catálogos**, as it is
  downloaded (`.zip`, `.xlsx` or `.csv`): for Ecuador, the
  [dictionary of hospital discharges of INEC](https://www.ecuadorencifras.gob.ec/documentos/web-inec/Estadisticas_Sociales/Camas_Egresos_Hospitalarios/2025/Diccionario_de_variables_ECEH_2025.zip)
  has CIE-10. A table with a column of codes and one of names will do too: a code that is twice is taken once, and what its **ESTADO** column says is
  not in use (`0`) is left out. LOINC needs a free account in [loinc.org](https://loinc.org/downloads/), where its licence is accepted.
- **A patient is registered once.** A document that somebody has already opens that patient, and one who looks alike is asked about.
  Somebody nobody can identify is registered too.
- **Search**: the start of a name or document, a date of birth or the number of record.
- Patients are of the top organization and shared with those below it. Each person sees those of their organizations.
- What is written of a patient is encrypted, and is not in the search of Grafito, nor for assistants, the API or the federation. Every
  time somebody opens a patient, it is written down for good.
- Nothing is deleted, and neither is an organization with patients.

## Federation

Several Grafitos can work together, each with its own server, documents, keys and people. One of them, the **Hub**, sees how the
others are, the **nodes**, and can ask them for what their administrators delegate. With the permission of both sides, people of one
can also sign in to another, share documents, search, chat, call and see calendars.

It is **off by default**, and nothing of it shows until it is turned on. It is in the releases from 1.0.0 on. This section goes from nothing to two linked instances; every detail is in
[docs/FEDERATION.md](docs/FEDERATION.md).

### What you need

- **One Grafito for the Hub and one for each node**, installed as in [Installation on a server](#installation-on-a-server).
- **An address with HTTPS for the Hub**, that the servers of the nodes reach. A certificate of your own authority works too.
  Its proxy must let a request wait 30 seconds; the examples [above](#reaching-it-from-other-machines) do.
- A node opens no port to the Hub: it calls it. Only for its people to go to other instances, or others to come, does it need its own
  HTTPS address, that their browsers reach.
- The clocks of all the servers right, within a minute.

### 1. Prepare the Hub

Choose one of the two:

**A Hub that is also a full Grafito.** In its `.env`:

```dotenv
FEDERATION_MODE=hub
BETTER_AUTH_URL=https://hub.example.com
BACKUP_PASSWORD=
```

```bash
docker compose up -d --build
```

**A Hub that only governs**, without documents: four containers, and a server of 2 processors and 4 GB is enough. It is another
installation, with volumes of its own, and its file already sets the mode. In its `.env`:

```dotenv
BETTER_AUTH_URL=https://hub.example.com
POSTGRES_PASSWORD=
BACKUP_PASSWORD=
```

```bash
docker compose -f docker-compose.hub.yml up -d --build
docker compose -f docker-compose.hub.yml logs app
```

The second command shows the installation code, to create its administrator. Repeat `-f docker-compose.hub.yml` in every
command of this Hub.

`BACKUP_PASSWORD` has 16 characters or more. With it the copies include the key of the Hub; without it, a Hub that is lost has to link
every node again.

Then, as administrator, open **Administración → Federación**, and in **Recuperación del Hub** create the recovery code. Keep it on
paper, outside the server.

### 2. Prepare each node

In the `.env` of the node, and start it again:

```dotenv
FEDERATION_MODE=node
BETTER_AUTH_URL=https://notes.example.com
```

```bash
docker compose up -d --build
```

### 3. Link them

1. **On the Hub**, in **Administración → Federación → Invitar una instancia**: a name, the HTTPS address of the Hub and how long the
   code is good for. **Crear código** shows it once. Send it to the other administrator by a means you trust.
2. **On the node**, in **Administración → Federación → Vincular con un Hub**: paste the code and press **Continuar**.
3. Compare the fingerprint of the Hub with its administrator, by telephone for example.
4. Choose in **Lo que delego** what the Hub may see or ask for. It can start with nothing, and be changed at any time. If the Hub is in
   your private network or has a certificate of your own, say so in **Red y certificado**. Press **Vincular**.
5. **On the Hub**, in **Instancias**: compare the fingerprint of the node with its administrator, and press **Aprobar**.

In a minute the node shows as connected on the Hub.

### 4. Govern from the Hub

The Hub only does what each node delegated, and the node checks it. In **Administración → Federación** of the Hub:

| To                                     | Where                                                                             | The node delegates                                         |
| -------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| See its server, space, copies, alerts  | **Resumen**, and **Detalles** of the instance                                     | Each of the **Ver…**                                       |
| See or change people, roles and more   | **Administrar**, in the instance                                                  | **Administrar usuarios**, **roles**, **organizaciones**…   |
| See how its projects go                | **Proyectos federados**: only those that who runs them shows, and nothing is kept | **Ver las cifras de los proyectos que se muestran**        |
| Give it rules, such as a second factor | **Políticas**                                                                     | **Ver políticas**, and **Aplicar políticas** to apply them |
| Ask it to move to a version            | **Actualizaciones** ([steps](docs/FEDERATION.md#asking-for-an-update))            | **Pedir que se actualice**                                 |

What needs the approval of the node waits in **Órdenes del Hub**, there. Nobody updates a node from the Hub: a person does it, at its
server. The Hub can look on GitHub for new versions once a day: it is off until you mark it in **Actualizaciones**.

### 5. Let people go from one to another

Optional, and apart from governing. With two nodes, A and B, whose people of A will go to B:

1. In A and in B: **Federación → Personas de otras instancias**, turn it on.
2. On the Hub: **Presentaciones**, introduce A and B.
3. In A and in B, after a minute: compare the fingerprints and accept. A marks **Los nuestros pueden entrar allí**, and B **Los suyos
   pueden entrar aquí**. The other way round is decided apart.
4. In A, in **Usuarios y permisos → Roles**: give **Entrar en otras instancias** to the roles that may go.
5. The sign-in page of B now has a button with the name of A. Whoever is new waits for the approval of B.

To share between them, give **Compartir con otras instancias** to the roles that may, in the instance that has the documents. Then, in
**Compartir → Compartida → Alguien de otra instancia**. Only what the [level of the folder](#classifying-folders) lets out is shared, and
the document never leaves its instance.

Next: [searching](docs/FEDERATION.md#searching-at-another-instance), [chat](docs/FEDERATION.md#talking-with-another-instance),
[calendars](docs/FEDERATION.md#seeing-the-calendars-of-another-instance), [calls](docs/FEDERATION.md#calls-with-another-instance) and
[reading with an assistant](docs/FEDERATION.md#reading-with-an-assistant).

### Ending it, and when something fails

**Suspender** stops it from either side, and only whoever suspended it resumes it. **Desvincular** (node) and **Revocar** (Hub) are
final: coming back takes a new code. No document or account is lost. Leave the Hub before taking `FEDERATION_MODE` away.

| What happens                             | Look at                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Federación** does not show             | `FEDERATION_MODE` in `.env`, and `docker compose up -d` after it. Administrators see it, and roles with its permissions |
| Grafito does not start                   | `docker compose logs app`: `FEDERATION_MODE` takes `hub`, `node`, `standalone` or nothing                               |
| The node does not reach the Hub          | The address opens from the server of the node, and **Red y certificado** if it is private or your own authority         |
| The Hub says that a node is disconnected | It is running, goes out to the Hub, and both clocks are right                                                           |
| A server was restored from a copy        | [Restoring the Hub](docs/FEDERATION.md#restoring-the-hub), or [a node](docs/FEDERATION.md#backups-and-copies)           |

## Notifications

The bell of the taskbar says how many you have not seen, and keeps the last 50:

- something was shared with you or transferred to you: a document, a folder, a
  form, a calendar or a folder of a workspace;
- somebody commented on a document of yours, or on one you had commented on;
- you were added to a group of the chat;
- a recording of a video call was saved, or could not be;
- you were invited to a video call for a day and an hour, it changed or was cancelled, or it is about to begin.

They arrive at once in an open Grafito and wait there for whoever is away. A click opens what it
is about, if you may still open it. Editing a document never notifies in the bell. They
are deleted after 90 days, or with **Borrar todas**. They need no email: with it configured, what is shared
is also emailed.

## MCP server

Grafito has no AI assistant of its own. Instead, it is an MCP server: an
assistant you already use (Claude, an IDE, any MCP client) can read and work
on the vault with your permissions.

1. Create a token in **Cuenta → API**. The same page shows the server's
   address, `https://your-grafito/api/mcp`.
2. Add it to your MCP client as a remote (Streamable HTTP) server, with the
   header `Authorization: Bearer gft_...`. For example, in Claude Code:

   ```bash
   claude mcp add --transport http grafito https://your-grafito/api/mcp \
     --header "Authorization: Bearer gft_..."
   ```

Claude Code (CLI and desktop), Claude connectors, Gemini CLI, Antigravity,
Codex, Cursor, VS Code, Windsurf and stdio-only clients each take it a little
differently: [docs/MCP.md](docs/MCP.md) has the exact settings for each.

Only a personal token signs in, and the role needs the **Asistentes (MCP)**
permission. The tools offered follow the role: someone who can only read gets
no tools that write. Each call also checks access to the document itself:

- your own vault, items shared with you and workspace folders granted to you;
- something you can view but not edit (a read-only share, a workspace folder
  granted as read) can be read and commented, not changed;
- another person's private vault is never reachable.

Documents and portfolios are named by id or by title; with several of the same
title, the tool answers with their ids.

The server speaks the token owner's language (**Cuenta → Preferencias**):
tool and parameter descriptions, its instructions, refusals and messages come in
Spanish or English. Titles, notes and mail are never translated.

| Area         | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account      | `whoami`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Finding      | `list_portfolios`, `list_notes`, `search_notes`, `read_note`, `note_outline` (a note's sections), `markdown_guide`                                                                                                                                                                                                                                                                                                                                                                                         |
| Writing      | `create_note`, `update_note` (also renames), `update_note_section` (one section only), `create_portfolio`, `create_office_file` (a blank .docx, .xlsx or .pptx), `create_latex`, `update_latex`, `save_latex_pdf` (a .tex document, compiled when it is saved)                                                                                                                                                                                                                                             |
| Organizing   | `move_document`, `update_portfolio` (rename or move), `link_documents`, `link_pdf_phrase`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Projects     | `list_projects`, `read_project`, `list_project_options`, `list_work_packages`, `read_work_package`, `read_project_schedule`, `read_workload`, `simulate_schedule_change`, `read_work_calendar`; to write, `set_work_calendar`, `set_project_member`, `create_project`, `create_work_package`, `update_work_package`, `transition_work_package`, `comment_work_package`, `link_work_packages`, `link_project_document`, `log_work_time` and `propose_work_plan`, which only proposes. With the extension on |
| Trash        | `delete_note`, `delete_file`, `delete_portfolio`, `list_trash`, `restore_from_trash`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| History      | `list_versions`, `read_version`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Comments     | `list_comments`, `add_comment`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Tables       | `create_table`, `query_table`, `add_table_row`, `set_table_cell`, `delete_table_row`, `move_table_column`, `create_table_dashboard`, `list_table_charts`, `save_table_chart`, `move_table_chart`, `remove_table_chart`                                                                                                                                                                                                                                                                                     |
| Applications | `create_app`, `create_app_from_tables`, `read_app`, `set_app_tables`, `save_app_page`, `remove_app_page`, `save_app_card`, `remove_app_card`, `publish_app`                                                                                                                                                                                                                                                                                                                                                |
| Graph        | `graph_overview`, `graph_neighbors`, `graph_path`, `graph_related` (with the graph on)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Email        | `list_mail_accounts`, `list_mail_folders`, `search_mail`, `read_mail`, `read_mail_thread`, `mark_mail`, `create_mail_folder`, `move_mail` (to a folder by id or path; the trash with confirmation), `archive_mail` (Markdown, text or PDF), `save_mail_attachment`, `wait_for_mail` (new mail), `find_recipients`, `save_mail_draft` (never sends), `list_calendar_events`, `create_calendar_event` (accounts whose owner allows MCP; mail text comes back as untrusted content)                           |

The calendar has `list_calendars`, `list_events`, `search_events`,
`create_event`, `update_event`, `complete_reminder` and `delete_event`.
`list_scheduled_mail` and `cancel_scheduled_mail` see and stop mail waiting to
go out, in accounts open to MCP; no tool schedules mail.

`search_notes` searches everything the person can open, or only one portfolio
and those inside it with `portfolio_id` (an id, a name or a path).

Deleting is marked as destructive, so clients ask before calling it, and the
tool itself refuses unless `confirm` repeats the exact name (for a table row,
its id). Notes, files and portfolios go to the trash, and `restore_from_trash`
brings them back. `read_note` returns at most a few thousand characters at a
time; for a file, the text comes from the index, or is extracted from plain
text, Word, Excel, PowerPoint, OpenDocument and PDFs with text. Changes made
through MCP show up in open browsers without reloading, and are signed
«Name (MCP)» in the history.

## REST API

Create a token in **Cuenta → API**. It is shown only once. Then send it as a
bearer token:

```bash
curl -H "Authorization: Bearer gft_..." http://127.0.0.1:8080/api/v1/notes
```

| Method and path                                                                                        | What it does                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/me`                                                                                       | Current user, role and permissions, and Grafito's version                                                                      |
| `GET /api/v1/portfolios`                                                                               | List portfolios                                                                                                                |
| `POST /api/v1/portfolios` `{ name, parentId? }`                                                        | Create a portfolio                                                                                                             |
| `GET /api/v1/notes?portfolio=<id\|root>&q=<text>&limit=<n>`                                            | List notes and files                                                                                                           |
| `POST /api/v1/notes` `{ title, content?, portfolioId? }`                                               | Create a note                                                                                                                  |
| `GET /api/v1/notes/:id`                                                                                | Read a note                                                                                                                    |
| `PATCH /api/v1/notes/:id` `{ title?, content?, portfolioId? }`                                         | Update a note. Renaming also updates `[[links]]`.                                                                              |
| `DELETE /api/v1/notes/:id`                                                                             | Delete a note or file                                                                                                          |
| `GET /api/v1/notes/:id/file`                                                                           | Download a file                                                                                                                |
| `GET /api/v1/tables`                                                                                   | List tables                                                                                                                    |
| `POST /api/v1/tables` `{ title, portfolioId? }`                                                        | Create an empty table                                                                                                          |
| `GET /api/v1/tables/:id?q=<text>&limit=<n>`                                                            | Columns, rows (cells by column name) and calculated formulas                                                                   |
| `POST /api/v1/tables/:id/rows` `{ cells }`                                                             | Add a row (an unknown or calculated column is an error). A relation or a user is written by its exact name, an event by its id |
| `PATCH /api/v1/tables/:id/rows/:rowId` `{ cells }`                                                     | Change cells                                                                                                                   |
| `DELETE /api/v1/tables/:id/rows/:rowId`                                                                | Delete a row                                                                                                                   |
| `GET /api/v1/tables/:id/rows/:rowId/history`                                                           | Recent changes to that row                                                                                                     |
| `POST /api/v1/tables/:id/fields` `{ name, type?, choices?, formula?, relatedTableId?, shownFieldId? }` | Add a column                                                                                                                   |
| `GET /api/portfolios/:id/download`                                                                     | Download a portfolio (`all`: the whole vault) as `.zip`                                                                        |

Projects and work packages have their own page: [docs/API-PROJECTS.md](docs/API-PROJECTS.md).

To upload a file through the API, use the same three steps as the app:

1. `POST /api/files/uploads` with `{ name, mime, size }` returns
   `{ key, uploadId, partSize }`.
2. Send each part with `PUT /api/files/uploads/part?key=…&uploadId=…&part=1…`
   (raw bytes, up to `partSize`). Each call returns an `etag`.
3. `POST /api/files/uploads/complete` with `{ key, uploadId, parts }`.
   When ClamAV is on, this step scans the file: 422 if it is infected, 503
   if the scanner does not answer. The object is deleted either way.

The returned `key` can then be referenced by a file document.

Tokens carry your role's permissions, less whatever limits each one has. Errors are JSON `{ "error": "..." }` with
status 400, 401, 403, 404 or 409.

## Configuration

Settings live in two places:

- **In `.env`**, next to `docker-compose.yml`: passwords, addresses, ports, backups.
  Apply a change with `docker compose up -d`, which restarts only what changed.
- **In Administración**, from the browser: users, sign-in providers, SMTP, antivirus,
  extensions, file types, quotas, retention, session length
  ([Administration](#administration)). They are kept in the database.

Every variable is optional: without `.env` Grafito starts with the values below.
They are fine on your own computer, but the passwords are public.
[`.env.example`](.env.example) lists them too; copy from it only what you need.

`docker compose config` shows the result, **passwords included**.

### Passwords and keys

Use letters and digits: some go inside an address.

| Variable                          | What it protects                                                                                        | Default                                          | Can it be changed later?                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`               | The database                                                                                            | Public example                                   | Not just here: it is applied when the volume is created. See [docs/OPERATIONS.md](docs/OPERATIONS.md#database-and-minio-passwords)               |
| `S3_SECRET_KEY`                   | MinIO, where the files are                                                                              | Public example                                   | Yes                                                                                                                                              |
| `REDIS_PASSWORD`                  | Redis                                                                                                   | Public example                                   | Yes                                                                                                                                              |
| `GRAFENO_TOKEN`                   | Grafeno (search and graph)                                                                              | Public example                                   | Yes                                                                                                                                              |
| `COLLABORA_ADMIN_PASSWORD`        | Collabora's own console (user `admin`), reachable only on the server at port 9980                       | Public example                                   | Yes                                                                                                                                              |
| `BACKUP_PASSWORD`                 | The backups. 16 characters or more. **Without it they can't be opened:** keep it outside the server too | Empty: not encrypted, and without the keys below | It starts a set of copies the old one can't open. See [docs/OPERATIONS.md](docs/OPERATIONS.md#encrypted-copies)                                  |
| `BETTER_AUTH_SECRET`              | Sessions, file links and Office editor tokens                                                           | Grafito creates it in `grafito_secrets`          | Yes: everyone signs in again                                                                                                                     |
| `GRAFITO_ENCRYPTION_KEY`          | Saved passwords: mail, Git, SMTP and sign-in providers. 32 characters or more                           | Grafito creates it in `grafito_secrets`          | Only with the previous one in the next variable; otherwise what was saved is lost. See [docs/OPERATIONS.md](docs/OPERATIONS.md#rotating-secrets) |
| `GRAFITO_ENCRYPTION_KEY_PREVIOUS` | The previous key, only while changing it                                                                | Empty                                            | Remove it when the log says so                                                                                                                   |

**Giving Redis its own password on a server already running.** Without `REDIS_PASSWORD` it has the public
example, though its port only answers on the server itself. Keep a copy of `.env`, make a password with
`openssl rand -hex 32`, add it as `REDIS_PASSWORD=` and apply it to the two services that use it:

```sh
docker compose up -d --no-deps redis app
docker compose exec redis redis-cli ping
```

`PONG` says that Redis takes it. Grafito is away for some seconds while it restarts; the notes, files and
accounts are not in Redis.

### Address and ports

| Variable                                     | What it is                                                                                                                                   | Default                 |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `BETTER_AUTH_URL`                            | The main address people use. It goes in emails and external sign-in                                                                          | `http://127.0.0.1:8080` |
| `GRAFITO_PORT`                               | The port people open. `127.0.0.1:8080` listens only on the machine itself, for a proxy on it. If you change it, change `BETTER_AUTH_URL` too | `8080`                  |
| `BETTER_AUTH_TRUSTED_ORIGINS`                | Other sites allowed to send sign-ins, comma-separated. Only for a proxy that changes `Host` without `X-Forwarded-Host`                       | Empty                   |
| `POSTGRES_HOST_PORT`                         | Postgres on this machine                                                                                                                     | `5432`                  |
| `REDIS_HOST_PORT`                            | Redis on this machine                                                                                                                        | `6379`                  |
| `MINIO_HOST_PORT`, `MINIO_CONSOLE_HOST_PORT` | MinIO and its console on this machine                                                                                                        | `9000`, `9001`          |
| `COLLABORA_HOST_PORT`                        | Collabora on this machine                                                                                                                    | `9980`                  |
| `TZ`                                         | Time zone for dates in emails, such as `America/Lima`                                                                                        | `UTC`                   |

### Files, backups and capacity

| Variable                  | What it is                                                                                                                                                                            | Default         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `GRAFITO_MAX_UPLOAD_MB`   | Largest file, in MB, until an administrator sets it in Seguridad                                                                                                                      | `100`           |
| `BACKUP_INTERVAL_SECONDS` | Time between backups                                                                                                                                                                  | `86400` (a day) |
| `BACKUP_KEEP_DAYS`        | Days each database copy is kept                                                                                                                                                       | `14`            |
| `GRAFITO_DB_POOL`         | Database connections per app instance, plus 5 for sign-ins. With several instances they must add up to less than 100. See [docs/OPERATIONS.md](docs/OPERATIONS.md#many-users-at-once) | `15`            |

### Office editor

Nothing to set for the usual installation. See [docs/OFFICE.md](docs/OFFICE.md).

| Variable                    | What it is                                                                                                           | Default                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `COLLABORA_URL`             | Collabora's address as the browser sees it. Empty turns the editor off                                               | `same-origin`           |
| `COLLABORA_INTERNAL_URL`    | Collabora's address as Grafito sees it                                                                               | `http://collabora:9980` |
| `GRAFITO_WOPI_URL`          | Grafito's address as Collabora sees it                                                                               | `http://app:8080`       |
| `GRAFITO_WOPI_PUBLIC`       | `true` only for a Collabora outside this stack that reads documents through Grafito's public address                 | `false`                 |
| `GRAFITO_TRUSTED_PROXY`     | Address or network of the reverse proxy in front, to know each [visitor's address](#reaching-it-from-other-machines) | None                    |
| `GRAFITO_PUBLIC_ORIGIN`     | Only with Collabora on an address of its own: the address that may embed it                                          | `localhost:*`           |
| `COLLABORA_SSL_TERMINATION` | Only with Collabora on an address of its own: `true` when a proxy serves it over HTTPS                               | `false`                 |

### Email accounts

For people's own mailboxes ([docs/MAILBOX.md](docs/MAILBOX.md)). The SMTP server
Grafito sends its own emails with is set in **Administración → Correo electrónico**
([docs/MAIL.md](docs/MAIL.md)).

| Variable                                                                            | What it is                                                                                     | Default                             |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- |
| `MAIL_SYNC_ENABLED`                                                                 | `false` stops the synchronization                                                              | `true`                              |
| `MAIL_SYNC_CONCURRENCY`                                                             | Jobs at once                                                                                   | `4`                                 |
| `MAIL_SYNC_MEMORY`, `MAIL_SYNC_DB_POOL`                                             | Memory limit and database connections of `mail-sync`                                           | `512m`, `6`                         |
| `MAIL_TRUSTED_HOSTS`                                                                | Mail servers on a private network people may connect to (names or `*.suffix`, comma-separated) | Empty: only public ones             |
| `MAIL_GMAIL_CLIENT_ID`, `MAIL_GMAIL_CLIENT_SECRET`                                  | Google OAuth application. Its redirect address is `<BETTER_AUTH_URL>/api/mail/oauth/callback`  | Empty: Gmail is not offered         |
| `MAIL_MICROSOFT_CLIENT_ID`, `MAIL_MICROSOFT_CLIENT_SECRET`, `MAIL_MICROSOFT_TENANT` | Microsoft 365 application, with the same redirect address                                      | Empty: not offered; tenant `common` |

### Video calls

The steps are in [Setting up video calls](#setting-up-video-calls), and the rest, with the limits of
processor and memory, in [docs/CALLS.md](docs/CALLS.md).

| Variable                           | What it is                                                                                      | Default               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- |
| `CALLS_NODE_IP`                    | The address browsers reach the two ports at. On Linux, `docker-compose.calls-host.yml` finds it | `127.0.0.1`           |
| `CALLS_UDP_PORT`, `CALLS_TCP_PORT` | The ports for pictures and sound                                                                | `7882`, `7881`        |
| `CALLS_URL`                        | Empty turns the video calls off                                                                 | `http://livekit:7880` |

### Federation variables

The steps are in [Federation](#federation).

| Variable                                | What it is                                                                                                      | Default    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| `FEDERATION_MODE`                       | `hub` governs others; `node` joins a Hub. Anything but these, `standalone` or empty stops Grafito from starting | Empty: off |
| `FEDERATION_HUB_PROFILE`                | `light` leaves the documents out of a Hub. `docker-compose.hub.yml` already sets it                             | Empty      |
| `FEDERATION_HEARTBEAT_INTERVAL_SECONDS` | On the Hub: how often its nodes call                                                                            | `60`       |
| `FEDERATION_OFFLINE_TIMEOUT_SECONDS`    | On the Hub: how long without a call until a node counts as disconnected                                         | `180`      |
| `HUB_APP_MEMORY`                        | Memory limit of the application in `docker-compose.hub.yml`                                                     | `1g`       |

### Graph, search and Git

| Variable                   | What it is                                                                                                 | Default                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `GRAFENO_URL`              | Address of Grafeno. Empty turns off **the graph and the search**. See [docs/GRAPH.md](docs/GRAPH.md)       | `http://grafeno:7810`          |
| `GRAFITO_GIT_HOSTS`        | Git servers allowed besides github.com and gitlab.com, comma-separated. See [docs/GIT.md](docs/GIT.md)     | Empty                          |
| `GRAFITO_GIT_SYNC_MINUTES` | Minutes between Git syncs                                                                                  | `2`                            |
| `NODE_EXTRA_CA_CERTS`      | File, inside the container, with the certificate authority of your Git or mail server, when it is your own | Empty: public authorities only |

### Compose

| Variable               | What it is                                                                                                                | Default                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `COMPOSE_PROJECT_NAME` | First part of the names of containers and volumes. **Changing it makes Grafito start empty** ([why](#where-your-data-is)) | The folder's name                                      |
| `COMPOSE_FILE`         | The compose files to use, instead of repeating `-f`                                                                       | `docker-compose.yml` and `docker-compose.override.yml` |
| `GRAFITO_VERSION`      | Release of the [ready-made images](#ready-made-images), without the `v`                                                   | `latest`                                               |
| `GRAFITO_IMAGES`       | Another registry or owner for those images                                                                                | `ghcr.io/seerendo`                                     |

### Variables Docker Compose does not pass

These are read by Grafito, but `docker-compose.yml` does not hand them over, so
writing them in `.env` does nothing. Put them in a file named
`docker-compose.override.yml`, next to the other one. Compose reads it by itself,
and updating Grafito doesn't touch it. The same file is the place for any other
change to the services:

```yaml
services:
  app:
    environment:
      GRAFITO_SETUP_CODE: "a-code-you-choose"
    volumes:
      - ./certs:/app/certs:ro
```

With `-f` or `COMPOSE_FILE`, add it to the list as well.

| Variable                     | What it is                                                                       | Default             |
| ---------------------------- | -------------------------------------------------------------------------------- | ------------------- |
| `GRAFITO_SETUP_CODE`         | The installation code, instead of the one in the log                             | A random one        |
| `GRAFITO_LOCAL_PROVIDERS`    | `true` allows a sign-in server (LDAP, OAuth, SSO) that runs on this same machine | Off                 |
| `GRAFITO_DB_PREPARE`         | `0` turns off prepared statements, only for an old pgbouncer in transaction mode | On                  |
| `LATEX_URL`                  | Address of the LaTeX compiler. Empty turns it off                                | `http://latex:8080` |
| `CLAMAV_HOST`, `CLAMAV_PORT` | The antivirus, until it is set in **Administración → Seguridad**                 | `clamav`, `3310`    |
| `GRAFENO_NAMESPACE_PREFIX`   | Start of the names in Grafeno, to share one between several Grafitos             | `grafito-`          |
| `SERVER_SHUTDOWN_TIMEOUT`    | Seconds to finish open requests when stopping                                    | `5`                 |

### Without Docker Compose

To run the server in another way, give it also the addresses Compose fills in:

| Variable                                                                  | What it is                                                                      | If missing                                                                             |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                            | Postgres 16                                                                     | Embedded PGLite: on disk in development, **in memory (lost on restart)** in production |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | MinIO or any S3 storage for the files                                           | Files are kept in Postgres, up to 20 MB each by default. Region: `us-east-1`           |
| `REDIS_URL`                                                               | Session deadlines, who is editing and shared trees, common to all the instances | Kept in Postgres; editing indicator and trees per instance                             |
| `GRAFITO_SECRETS_DIR`                                                     | Where Grafito keeps the keys it creates. **It must survive restarts**           | `.data/secrets`                                                                        |

Files already uploaded are not moved when `S3_*` is added, removed or pointed at
another storage: copy them first.

### Encrypting the files

Optional, and off by default. It is not a variable: an administrator turns it on
in **Administración → Seguridad → Cifrado de archivos**. From then on, whoever
reads MinIO, its disk or a copy of it can't open the files stored since. Notes
stay readable in the database.

**It can't be undone**, nor can you go back afterwards to a version without it.
Before turning it on:

1. Set `BACKUP_PASSWORD` and check that `grafito-backup check` ends in `check OK`.
2. Keep the recovery code Grafito shows outside the server. If the server and the
   code are lost, so are the files.
3. Type it back. Files stored before stay as they were and open as always, until you press
   **Cifrar los anteriores**. That needs free space for a second copy of them during 7 days.

More in [docs/OPERATIONS.md](docs/OPERATIONS.md#encrypted-files) and
[how it is done](docs/adr/0001-file-encryption.md).

### Testing external sign-in locally

Point **Administración → Autenticación** at any LDAP directory or OpenID
Connect provider you can reach. `dev/auth-test/` has a sample Keycloak realm
and LDAP users to load into your own test servers.

## Development

The app is built with TanStack Start (React 19, SSR, server functions),
Tailwind CSS v4, Better Auth and zustand. It targets Node 26 (LTS, 26.15.1 in the image and CI).

```bash
npm install
npm run typecheck
npm run lint
npm test
```

`npm run dev` is blocked by a guard, because the app expects its Docker
services. To run it without them, on embedded PGLite, set
`GRAFITO_INTERNAL_DEV=1`. For the full stack, use Docker Compose.

If you add a dependency with an npm version other than the image's (npm 10),
regenerate the lockfile with the container's npm so that `npm ci` keeps working:

```bash
docker run --rm -v "$PWD:/app" -w /app node:26.15.1-bookworm-slim npm install --package-lock-only
```

## Further reading

- [docs/MAINTENANCE.md](docs/MAINTENANCE.md): folder conventions, service boundaries and architecture review.
- [tests/README.md](tests/README.md): test layout and focused execution.

- [docs/SECURITY.md](docs/SECURITY.md): the security model and the last
  security test (XSS, SQL injection, access control, CSRF, uploads, secrets).
- [docs/PRIVACY.md](docs/PRIVACY.md): what personal data Grafito keeps, for how
  long, and how a person takes it.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): backups, restore, secret rotation
  and what to do when something is down.
- [docs/OFFICE.md](docs/OFFICE.md): the Office editor (Collabora), offline use
  and licensing.
- [docs/MARKDOWN.md](docs/MARKDOWN.md): the Markdown notes use: table of
  contents, captions, callouts, footnotes, abbreviations, HTML, diagrams.
- [docs/MAILBOX.md](docs/MAILBOX.md): email accounts (IMAP, Gmail,
  Microsoft 365): the mail-sync worker, setup, security, troubleshooting.
- [docs/CALLS.md](docs/CALLS.md): video calls: ports, limits, recordings and
  troubleshooting.
- [docs/MAIL.md](docs/MAIL.md): email (SMTP), new users' one-time access and
  change notifications.
- [docs/GRAPH.md](docs/GRAPH.md): the graph engine (Grafeno), how vaults are
  copied into it and how to rebuild it.
- [docs/FEDERATION.md](docs/FEDERATION.md): one Grafito that governs
  others, which keep their own data; off by default.
- [docs/HIS-DESIGN.md](docs/HIS-DESIGN.md): a design, not built yet, for a
  hospital information system on Grafito.
- [docs/MODULES-DESIGN.md](docs/MODULES-DESIGN.md): the plan to
  turn each part of Grafito on or off, with [what there is](docs/MODULES-INVENTORY.md)
- [docs/PROJECTS-DESIGN.md](docs/PROJECTS-DESIGN.md): the projects: what is
  built, what comes and why it is so.
- [docs/GIT.md](docs/GIT.md): syncing portfolios with GitHub or GitLab,
  including a self-hosted (institutional) GitLab.
- [ARCHITECTURE.md](ARCHITECTURE.md): folder layout, layers, data model,
  sharing, sync, authentication and MCP internals.
- [TEST.md](TEST.md): the end-to-end test log for each round of changes.
- [ROADMAP.md](ROADMAP.md): what is planned next.

## License

Grafito is licensed under the [GNU Affero General Public License v3.0](LICENSE).
If you run a modified version as a network service, you must offer its source
code to the users of that service.
