# Grafito Federation: audit and technical design

> **Status: Phases 1 to 6, the administrative MVP, Phase 7 ([federated people](FEDERATION-PEOPLE-DESIGN.md)) and Phase 8
> ([sharing](FEDERATION-SHARING-DESIGN.md)) are in the code; everything after them is a proposal.** The first six were
> approved on 2026-12-24, with decisions D1, D2 and D4, and the other two on 2026-12-25. What exists of the MVP: `FEDERATION_MODE`, identity,
> signed messages, invitations, registration, delegation, heartbeat, change of keys, suspension,
> revocation, the detection of copies, `docker-compose.hub.yml`, what the nodes report with its
> summaries, alerts and retention, what the Hub asks (queries, commands, local approval and
> operators), its policies, the light profile and the recovery of the Hub (`src/domain/federation/`, `src/server/federation/`,
> `src/components/admin/federation/`, `src/server/measure.ts`, `src/server/remote.ts`,
> `src/server/policy.ts`). The marks and findings below describe the audited commit,
> before Phase 1.

**Centralize governance, not storage.** One installation (the _Hub_) governs others (the _nodes_)
that keep their own servers, data, keys, users and backups. An installation that never turns it on
stays exactly as it is.

This document says what a design is meant to achieve. It is not a certification nor a statement of
legal compliance with any standard or law it mentions.

## Contents

1. [Audit of the repository](#1-audit-of-the-repository)
2. [Commit analyzed and method](#2-commit-analyzed-and-method)
3. [Reusable components](#3-reusable-components)
4. [Proposed architecture](#4-proposed-architecture)
5. [Full Hub](#5-full-hub)
6. [Light Hub](#6-light-hub)
7. [Federated node](#7-federated-node)
8. [Identity and trust](#8-identity-and-trust)
9. [Delegated permissions](#9-delegated-permissions)
10. [Connectivity](#10-connectivity)
11. [Protocol (GFP)](#11-protocol-gfp)
12. [Data model](#12-data-model)
13. [Minimum central storage](#13-minimum-central-storage)
14. [Threat model](#14-threat-model-stride)
15. [Proposed migrations](#15-proposed-migrations)
16. [APIs](#16-apis)
17. [Interface](#17-interface)
18. [Docker strategy](#18-docker-strategy)
19. [Test strategy](#19-test-strategy)
20. [Roadmap](#20-roadmap-adapted-to-the-code)
21. [Acceptance criteria](#21-acceptance-criteria-per-phase)
22. [Complexity](#22-complexity)
23. [Dependencies between phases](#23-dependencies-between-phases)
24. [Risks and open decisions](#24-risks-and-open-decisions)
25. [Decision records](#25-decision-records)

Every component carries one of these marks:

| Mark           | Meaning                                                         |
| -------------- | --------------------------------------------------------------- |
| **Exists**     | In the code at the analyzed commit                              |
| **Reusable**   | Exists, and federation can call it or copy its pattern as it is |
| **Modify**     | Exists, but needs a change first                                |
| **New**        | Does not exist                                                  |
| **Unverified** | Not proved in this phase; the text says what is missing         |

## 1. Audit of the repository

### 1.1 Shape

A modular monolith: one Node process (TanStack Start on Nitro, `node-server`) serves pages, server
functions, REST, MCP, WebDAV and WOPI. A second process, `mail-sync`, runs from the same image.
Layers are `routes → components → app → domain`, and `server → lib`; ESLint stops `domain/` from
importing the others (`eslint.config.mjs`).

| Area                  | What there is                                                                                                                                           | Where                                                                                         | For federation             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------- |
| Start                 | A request middleware prepares secrets and starts background loops **on the first request**, not on boot. In Compose the health check is that request    | `src/start.ts`, `src/server/background.ts`                                                    | Modify                     |
| Database              | Postgres or PGLite behind one `Sql`; 87 migrations applied on start under an advisory lock; 15 + 5 connections per process                              | `src/lib/db.ts`, `scripts/migration-plan.mjs`                                                 | Reusable                   |
| Sign-in               | Better Auth: local, LDAP, OAuth, one OIDC provider. TOTP is optional and per person. Sessions have a lease in Postgres and Redis                        | `src/lib/auth/server.ts`, `src/server/lease.ts`                                               | Reusable                   |
| Authorization         | One role per person, flat permission keys, `allows(profile, key)`; the first administrator passes everything                                            | `src/server/profile.ts`, `src/domain/permissions.ts`                                          | Modify                     |
| Administration        | Server functions. **Users and roles have their rules written inside the handler**, tied to a browser session; organizations are already plain functions | `src/server/admin.functions.ts`, `src/server/orgs.ts`                                         | Modify                     |
| Organizations, spaces | A tree of organizations; a workspace per organization, owned by an internal account; access per folder and document                                     | `src/server/orgs.ts`, `src/server/workspace.ts`, `src/server/workspace-access.ts`             | Reusable                   |
| Classification        | Four levels; each allows or not public links, MCP, download and search. Asked on every read                                                             | `src/domain/classification.ts`, `src/server/classification.ts`                                | Reusable                   |
| Extensions            | Rows of `app_plugin` with a check of the service each needs. **A missing row counts as on**                                                             | `src/server/extensions.ts`                                                                    | Not used (F1)              |
| Audit                 | `audit_event`, 7 to 3650 days, CSV/JSON export. No correlation id, no tamper evidence; `target` and `detail` may carry document names                   | `src/server/audit.ts`                                                                         | Reusable, plus a new table |
| Real time             | Server-sent events, and Redis Pub/Sub between replicas; what was missed is read again from the database. **No WebSocket in the app**                    | `src/server/chat-hub.ts`, `src/routes/api/chat/stream.ts`                                     | Pattern                    |
| Redis                 | Optional in code: every call accepts that it is absent                                                                                                  | `src/server/redis.ts`                                                                         | Reusable                   |
| Durable queue         | `mail_job`: dedupe key, `FOR UPDATE SKIP LOCKED`, leases, attempts, `pg_notify`, weekly sweep                                                           | `src/server/mail/queue.ts`, `src/mail-worker/main.ts`                                         | Pattern                    |
| Periodic work         | `claimJob`: one replica runs each pass                                                                                                                  | `src/server/jobs.ts`                                                                          | Reusable                   |
| Files                 | MinIO/S3, or `file_blob` in Postgres without it; short signed links, never a link to MinIO                                                              | `src/server/blobs.ts`, `src/server/file-links.ts`                                             | Reusable                   |
| File encryption       | A key per file, sealed with a master key kept outside the database; turned on by typing back a recovery code, never off                                 | `src/server/file-encryption.ts`, `docs/adr/0001-file-encryption.md`                           | Untouched                  |
| Stored secrets        | AES-256-GCM with `GRAFITO_ENCRYPTION_KEY`; a new sealed column must be added to `STORES` or a rotation loses it                                         | `src/server/crypto.ts`, `src/server/secret-rotation.ts`                                       | Reusable                   |
| Installation secrets  | Files in the `grafito_secrets` volume, safe when several processes start at once                                                                        | `src/server/install-secrets.ts`                                                               | Reusable                   |
| Chat                  | Optional end-to-end encryption, with keys made in the browser; the server only holds closed keys                                                        | `src/server/chat-keys.ts`, `src/domain/chat-crypto.ts`                                        | Untouched                  |
| Search and graph      | Grafeno holds the text index and the graph; results are filtered by what the person may open                                                            | `src/server/index/query.ts`, `src/server/graph/read.ts`                                       | Reusable                   |
| REST API              | `/api/v1`: identity, notes, folders, tables. **No administration**; `gft_` tokens, limited by surface, reading and expiry                               | `src/server/api.ts`, `src/domain/token-scope.ts`                                              | Pattern                    |
| MCP                   | Tools by permission, only with a personal token; others' text is marked as untrusted                                                                    | `src/routes/api/mcp.ts`, `src/server/mcp/tools.ts`                                            | Reusable                   |
| WebDAV                | Basic or token; lockout and locks in the memory of one process                                                                                          | `src/server/dav/auth.ts`, `src/server/dav/locks.ts`                                           | Untouched                  |
| Mail, calendar        | A worker with IMAP, Gmail and Microsoft; CalDAV; `.ics` invitations                                                                                     | `src/server/mail/worker.ts`, `src/server/calendar-events.ts`                                  | Untouched until 11         |
| Calls                 | LiveKit, passes of two minutes signed by the app; the recorder hands the file to the app                                                                | `src/server/livekit.ts`, `docs/CALLS.md`                                                      | Untouched until 11         |
| Applications, tables  | `data_*` tables; pages and forms can be published with a link                                                                                           | `src/server/table.ts`, `src/server/app-link.ts`                                               | Untouched                  |
| Backups               | A container of its own. **The app does not know when, or whether, a backup was made**                                                                   | `docker/backup/grafito-backup`                                                                | Modify                     |
| Outgoing calls        | The mail module resolves a name once, checks the address and connects to that address. The SSO check looks only at the name                             | `src/server/mail/web.ts`, `src/domain/mail/hosts.ts`, `src/server/internal-host.ts`           | Pattern                    |
| Monitoring            | CPU, memory, disk and extension checks inside server functions. No Prometheus, OpenTelemetry or OpenAPI                                                 | `src/server/admin.functions.ts`, `src/server/session.functions.ts`, `src/server/telemetry.ts` | Modify                     |
| Gateway               | nginx on 8080, plain HTTP: **TLS ends in a proxy outside the stack**. It hides queries from its log                                                     | `docker/gateway.conf.template`                                                                | Modify later               |
| Tests                 | Node's runner for unit tests; Playwright scripts against a local, unversioned stack; CI does not run the browser ones                                   | `tests/README.md`, `.github/workflows/ci.yml`                                                 | Reusable                   |
| Supply chain          | Actions and MinIO by digest, SBOM and provenance on images, `npm audit`, Grype (critical stops a change), Dependabot                                    | `.github/workflows/security.yml`, `.github/workflows/images.yml`, `.github/dependabot.yml`    | Reusable                   |
| Kubernetes            | No manifests or chart                                                                                                                                   | —                                                                                             | New                        |

### 1.2 Findings that shape the design

1. **The core already starts with only Postgres and the gateway.** Measured, not inferred:
   see [6.1](#61-what-the-code-really-needs-to-start).
2. **The rules for administering people and roles were written for people who trust each other.**
   They belong to one installation, and check a permission rather than what the operation leads to.
   Delegated to another installation, that is not enough: they need a common ceiling, applied in
   one place to local and remote callers alike, **before Phase 4** (decision D3).
3. **Creating a user may return a secret.** Without SMTP, `createVaultUser` answers with a one-time
   access link. That answer must never travel to the Hub.
4. **Deleting a user deletes their files**, and there is no way to suspend an account instead.
5. **Several policies in the brief have no setting behind them**: minimum password length is a
   constant (`STRONG_PASSWORD`), nobody can be required to use a second factor, and a token without
   expiry cannot be forbidden. See [9.4](#94-policies-against-what-grafito-can-enforce).
6. **Backup status is unknown to the app**, so the Hub could only show "unknown" today.
7. **Redis writes to disk.** The image's default saves a snapshot (`3600 1 300 100 60 10000`), so a
   remote answer kept there, even for seconds, could reach the `grafito_redis` volume.
8. **Container logs have no limit**: no service in `docker-compose.yml` sets `logging:`.
9. **`X-Forwarded-*` is handled with care, but a client-certificate header would pass through**
   the gateway untouched, so mutual TLS ending in a proxy cannot be believed without a change.
10. **CPU and memory figures come from the host** (`node:os`), not from the container's limits.
11. **Documentation drift**: `docs/SECURITY.md` still says under "Known limits" that there is no
    second factor, and describes it as present above. Not corrected here.

### 1.3 Impact on what exists

| On                          | Impact                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Existing installations      | New empty tables. No new container, volume, port, credential or outgoing connection                          |
| Encrypted documents         | None. Federation never calls `src/server/file-crypto/` nor reads the master key                              |
| Permissions, classification | None locally. Remote access can only be narrower than local access                                           |
| REST API and MCP            | None: federation has its own routes and its own credentials                                                  |
| Going back a version        | An older image ignores migrations it does not know (`pendingMigrations`), so additive tables do not block it |

## 2. Commit analyzed and method

- **Commit:** `4d67693ed9d799170cdede27237b24eeed7b1c2a`, branch `main`, version 0.1.1,
  last migration `0087_chat_posting.sql`. Date of the audit: 2026-12-23.
- **Read:** the documents, Compose files, workflows, migrations and source named in this page.
  Mail, calendar, calls, tables and WebDAV were read for their boundaries, not line by line.
- **Run**, on throwaway containers with no volume, separate from any installation:
  - the app image built from this commit with only Postgres and the gateway;
  - the tables of [section 12](#12-data-model), created over the real schema and filled with
    synthetic rows to measure them;
  - Ed25519 with `node:crypto` on Node 26.13 on a development PC: about 31,000 signatures and 10,900
    verifications per second on one thread.
- **Not run:** the test suites (no code changed), any load test, and anything over a real network
  between two installations.

## 3. Reusable components

| Need                           | Reuse                                                      | How                                                       |
| ------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------- |
| Instance key on disk           | `readOrCreate` in `src/server/install-secrets.ts`          | As it is, for the first key                               |
| Several keys, recovery code    | `src/server/file-crypto/master-key-file.ts`                | Pattern, for rotation and Hub recovery                    |
| Signatures                     | `jose`, in `package.json` though `src/` does not import it | As it is; no new dependency                               |
| Tokens kept as a hash          | `src/server/api-tokens.ts`                                 | Pattern, for invitations                                  |
| Durable operations             | `src/server/mail/queue.ts`                                 | Pattern: its SQL names `mail_job`                         |
| One replica at a time          | `src/server/jobs.ts`; the owner lease of `mail_account`    | `claimJob` for sweeps; the owner lease for the connection |
| Letting go when stopping       | `onStop` in `src/server/shutdown.ts`                       | As it is                                                  |
| Safe outgoing HTTPS            | `src/server/mail/web.ts`                                   | Extract the common part                                   |
| Pages of people, organizations | `src/server/people.ts`, `src/server/orgs.ts`               | As they are                                               |
| Local audit line               | `recordAudit` in `src/server/audit.ts`                     | As it is, area "Federación"                               |
| Telling an administrator       | `src/server/notices.ts`                                    | As it is                                                  |
| Validation                     | `zod`, already used by every server function               | As it is                                                  |
| Screens                        | `src/components/admin/AdminScreen.tsx` and its boards      | A new section                                             |
| Test of several people         | `tests/e2e/vault-harness.mjs`                              | Pattern                                                   |

What does **not** exist and has to be written: the instance identity, the trust exchange, the
connection loop, the registry of operations, delegation and approval, policies, the screens and a
test bench with several installations.

## 4. Proposed architecture

```mermaid
flowchart TB
  subgraph hub["Hub: control plane"]
    HUI["Administración → Federación"]
    HAPI["/api/federation/v1"]
    HPG[("Postgres: identity, trust,<br/>delegations, state, policies,<br/>operations, metrics, audit")]
    HUI --> HAPI
    HAPI --> HPG
  end
  subgraph a["Node A: its own data plane"]
    AL["Connection loop"] --> AR["Registry of operations"]
    AR --> AP{"Delegation, local policy,<br/>classification, approval"}
    AP --> AC["Existing Grafito functions"]
    AC --> AD[("Its Postgres, MinIO,<br/>Grafeno, keys, backups")]
  end
  subgraph b["Node B: its own data plane"]
    BL["Connection loop"] --> BC["The same, over its own data"]
  end
  AL -- "HTTPS opened by the node" --> HAPI
  BL -- "HTTPS opened by the node" --> HAPI
```

Rules that hold everywhere:

- **The node calls; the Hub never does.** The Hub has no address, password or route to a node's
  database, volumes or services.
- **The node decides.** The Hub's answer to "may I?" is only the first of several.
- **Two kinds of request.** A _query_ lives in memory and is lost if anything fails. A _command_
  changes something, and is durable.
- **Nothing is mirrored.** There is no table of remote users, documents, mail or graphs.
- **No hidden trust.** Belonging to the same Hub gives two nodes nothing over each other.

Proposed place in the code, following `docs/MAINTENANCE.md`: pure rules in `src/domain/federation/`
(states, capabilities, schemas, compliance), use cases in `src/server/federation/`, routes in
`src/routes/api/federation/`, screens in `src/components/admin/federation/`.

## 5. Full Hub

A normal Grafito with `FEDERATION_MODE=hub`. Its Postgres also holds the federation tables. MinIO,
Grafeno, Collabora, ClamAV, LaTeX, mail and LiveKit serve **the Hub's own** documents.

- The Hub's own organizations, users and documents behave as before.
- A Hub is not a node of itself. Its local data appears as "local" and never through the protocol.
- With several app replicas, Redis is required to join a waiting browser with the replica that holds
  the node's connection. One replica needs no Redis.
- An installation is standalone, Hub or node, one at a time. Being both is Phase 13.

## 6. Light Hub

### 6.1 What the code really needs to start

Measured with the image of this commit, an empty database, and none of the other services:

| Service           | In `docker-compose.yml`                 | In the code                                                        | Light Hub            |
| ----------------- | --------------------------------------- | ------------------------------------------------------------------ | -------------------- |
| Postgres          | Required                                | Without it, PGLite in memory: everything is lost on stopping       | **Yes**              |
| Gateway           | Front door                              | Starts without Collabora or LiveKit; logs that it cannot find them | **Yes**              |
| Redis             | `depends_on`                            | Optional                                                           | No, with one replica |
| MinIO             | `depends_on` (twice, with `minio-init`) | Optional: files go to `file_blob` in Postgres                      | No                   |
| Grafeno           | Not waited for                          | Off with an empty `GRAFENO_URL`                                    | No                   |
| Collabora         | Not waited for                          | Off with an empty `COLLABORA_URL`                                  | No                   |
| ClamAV            | Not waited for                          | On by default: **uploads are refused** when it is absent           | No                   |
| LaTeX             | Not waited for                          | Off with an empty `LATEX_URL`                                      | No                   |
| LiveKit, recorder | Wait for the app                        | Off with an empty `CALLS_URL`                                      | No                   |
| `mail-sync`       | Separate                                | Its extension is off by default                                    | No                   |
| Backup            | Separate                                | Database part only                                                 | **Yes**              |

The result: 87 migrations applied, `/api/health` and `/` answered 200 through the gateway, no errors
in the app's log. A minute later the app used 77 MiB, Postgres 106 MiB and nginx 17 MiB; the
database was 12 MB. **This is a start at rest, not a capacity figure.**

### 6.2 What is missing

It starts, but it would show a vault whose uploads fail. `FEDERATION_HUB_PROFILE=light` (Phase 6,
`src/domain/federation/light.ts`) hides the vault, refuses uploads with a clear reason, and does not
start the index, graph, Git, call and notice loops. Organizations, sign-in, roles, audit and
federation remain.

It is a list of what a light Hub answers, checked in one place (`src/start.ts`) before any address or
server function runs: what is not on it is refused, also what is written tomorrow.

### 6.3 Size

The target is 2 to 4 vCPU, 4 to 8 GB of RAM, 30 to 50 GB of disk and 20 to 100 nodes. A hundred
nodes mean about 100 open requests and 6 short ones per second, far below the verification rate
measured. Disk is worked out in [section 13](#13-minimum-central-storage).

Measured in Phase 6 with `tests/federation/load.e2e.mjs`: `docker-compose.hub.yml` as it is installed, and
100 simulated nodes from the same desktop computer, each with its own key, a request always held, a
heartbeat a minute with a full report, and three policies. Containers, not the machine:

|                                               | At rest        | 100 nodes, 137 s | As many heartbeats as fit |
| --------------------------------------------- | -------------- | ---------------- | ------------------------- |
| Requests                                      | 0              | 5.4 per second   | 273 per second            |
| Processor, app and Postgres                   | 6% of one core | 12% of one core  | 1.7 cores                 |
| Memory, the four containers                   | 222 MB         | 247 MB           | 266 MB                    |
| Delay of a heartbeat, median / 95% / most     |                | 15 / 29 / 137 ms | 348 / 442 / 1,017 ms      |
| From **Suspender** to the node, median / most |                | 108 / 273 ms     |                           |
| Opening the screen, median / most             |                | 281 / 349 ms     |                           |

- 100 nodes make 1.7 heartbeats a second, so the ceiling of one app is some 160 times that. Even so the
  design stops at 100: a slower server, larger networks and longer histories were not measured.
- On disk, new: Postgres 72 MB, of them 32 MB of WAL; each copy, under 1 MB. How it grows is in section 13.
- A copy takes 1.2 s, and restoring it 11 s until the Hub answers. The 100 nodes, all
  calling at once, were back in 8 s, most of it the gateway looking for the app again; at their pace it takes the
  minute between heartbeats.

2 processors and 4 GB are more than enough for it; the container of the app stops at 1 GB
(`HUB_APP_MEMORY`).

The test found that opening the administration of a light Hub took 3.5 s every few seconds: it asked services
that it does not have. Now it asks none.

## 7. Federated node

A normal Grafito with `FEDERATION_MODE=node`. Its services, volumes and credentials do not change.

- **The loop** runs in the app process, held by one replica with an owner lease in Postgres. No new
  container. Besides the first request, it must start with the process itself: a node restarted
  outside Compose may wait hours for a visitor.
- **Without the Hub** nothing local stops: sign-in, documents, encryption, search, mail, chat,
  calendar, WebDAV, MCP and backups never ask it anything. No local code path may wait for the Hub.
- **The local administrator** sees what is delegated and what was done, reduces it, approves,
  suspends, revokes and leaves. All of it works with the Hub down, because it is decided and
  written locally first.
- **After leaving**, accepted policies stay as ordinary local settings, and the audit is kept for its
  retention. Nothing local is deleted.

## 8. Identity and trust

### 8.1 Instance identity (New)

| Part          | What it is                                                                          | Where                                   |
| ------------- | ----------------------------------------------------------------------------------- | --------------------------------------- |
| `instance_id` | A UUID made when the mode is first turned on. Not the hostname nor the address      | `federation_self`                       |
| Private key   | Ed25519                                                                             | A file in `grafito_secrets`, mode 0600  |
| Public key    | Its SHA-256 is the **fingerprint** people compare                                   | `federation_self`, and at the other end |
| Continuity    | A random value the Hub renews on every heartbeat; the node must return the last one | `federation_link` / hash on the Hub     |

An instance identity is never a user identity: it signs what the installation says, and the person
who asked is a field inside.

### 8.2 Clones and restored backups

| Case                                         | What happens                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A backup restored on another server          | The database names the instance, but the key is not in it: the node stays unlinked and says so |
| The whole machine copied, key included       | Both present the same continuity value; the second to speak shows an old one                   |
| An old snapshot put back on the same machine | The same: an old value                                                                         |

On an old value the Hub **suspends the identity, for both copies**. It cannot know which one is
genuine, so nobody can resume it: its administrator revokes it, and the local one links the right copy
again with a new code. Linking makes a new key and keeps the `instance_id`, so the other copy is left
with a key that is worth nothing. The Hub accepts the last two values, so a node that stopped between
receiving and saving one is not taken for a clone. Heartbeats are ordered by the hour they were
signed: one that arrives late is refused as `stale`, not taken for a copy.

**The Hub** restored from an old backup does not know the last values it gave, and every node would look
like a copy. It notices that it was restored (Phase 6, `src/server/federation/recovery.ts`): the database
keeps where it lives, the identifier of its Postgres and that of a table, and a restored dump makes the
table anew. A copy of the disk leaves no such trace, so for that case its administrator says it. Then:

- The next heartbeat of each node is taken whatever its value, once. Of two copies, the second to speak
  is noticed as always. Those that were already taken for copies stay so, unless it is said by hand.
- Pending operations and invitations are closed: they may have been cancelled or used since.
- A node that changed its key after the copy is not known. It shows the chain of what each of its keys
  signed about the next; it is taken only if it starts at the key the Hub has as active, whose holder
  could change it anyway.
- The Hub's own key may be later than its database. What each one signed is kept beside it, in
  `federation-key.chain`, and it is followed only from the key the database names.
- A new version of a policy goes above the one its nodes say they hold.

Limit: a clone is noticed when both have spoken, and the first one speaks again. Until then, the Hub may be talking to the copy.

`docker/backup/grafito-backup` copies secrets by name. The node's key is deliberately **not** added
([F4](#f4-the-nodes-key-stays-out-of-its-backups)). The Hub is different: losing its key would mean
linking every node again, so with `BACKUP_PASSWORD` its copies include it.

Its **recovery code** (`grafito-hr1-…`) is another Ed25519 key, on paper, like the one for files. The Hub
keeps only the public half, and says it in every signed answer; a node writes down the first one it hears
and never another, so whoever steals the key of the Hub cannot replace the code. It does one thing: sign a
new key for the Hub, with the time. A node takes it if it is later than the last one it followed, so an
old signature does not bring back a key that was left. The code is not single-use, and it cannot be
changed without linking again.

### 8.3 Registration

```mermaid
sequenceDiagram
  autonumber
  actor HA as Hub administrator
  participant H as Hub
  participant N as Node
  actor LA as Local administrator
  HA->>H: Create invitation (label, expiry)
  H-->>HA: Joining code, shown once
  HA->>LA: Code, over a channel they trust
  LA->>N: Paste the code
  N->>N: Check the address (https, no internal service)
  LA->>N: Compare the Hub's fingerprint, choose what to delegate
  N->>H: POST enroll: proof of the secret, new public key, delegation (signed)
  H->>H: Use up the invitation in one statement
  H-->>N: Enrolling (signed)
  N->>N: Was it signed with the key of the code?
  Note over N,H: If not, nothing is linked, and the secret was never sent
  HA->>H: Compare the node's fingerprint and approve
  N->>H: Heartbeat
  H-->>N: Active
```

The joining code carries the Hub's address, its id and public key, and a random secret of 256 bits. The
secret never leaves the node: what it sends is an HMAC of both identities and of its new key, so whoever
hears it cannot enrol with another one. The Hub stores only the SHA-256 of the secret (enough to make
that proof, so whoever reads the Hub's database during those hours could enrol; the approval, with
the fingerprint, is what stops them). The invitation is used up in one `update … where used_at is
null`, and it expires (24 hours by default, 7 days at most). Guessing it is not feasible; attempts
are still limited per address and in total, so they cannot be used to load the Hub.

### 8.4 States

The brief lists eight states. Two of them, `OFFLINE` and `DEGRADED`, describe the connection and
change by themselves; the rest are decisions. Mixing them loses information (a suspended node that is
also offline), so trust is stored and connectivity is worked out from the last contact
([F5](#f5-trust-is-stored-connectivity-is-derived)). The screen shows one combined state.

```mermaid
stateDiagram-v2
  [*] --> PENDING: invitation created
  PENDING --> ENROLLING: valid code used
  PENDING --> REVOKED: cancelled or expired
  ENROLLING --> ACTIVE: Hub approves
  ENROLLING --> REVOKED: rejected
  ACTIVE --> SUSPENDED: either side, or a clone is suspected
  SUSPENDED --> ACTIVE: whoever suspended it, resumes (never a suspected clone)
  ACTIVE --> DISCONNECTED: the node leaves
  SUSPENDED --> DISCONNECTED: the node leaves
  ACTIVE --> REVOKED: the Hub or a compromise
  SUSPENDED --> REVOKED
  DISCONNECTED --> [*]
  REVOKED --> [*]
```

`REVOKED` and `DISCONNECTED` are final: coming back needs a new invitation. While `ACTIVE`, a node
is `DEGRADED` when it reports a failing service or loses heartbeats, and `OFFLINE` after
`FEDERATION_OFFLINE_TIMEOUT_SECONDS`.

### 8.5 Keys: life and compromise

| Event                    | Procedure                                                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rotation of a node's key | The new key is signed by the old one. Both work for 24 hours, then the old one is revoked                                                                   |
| Rotation of the Hub's    | The same, told in every answer. A node that was offline longer accepts it through the chain of signatures                                                   |
| A node is compromised    | The Hub revokes it at once: its next request is answered `revoked`, signed, and its queue is cancelled. Other nodes are not affected, as they share nothing |
| The Hub is compromised   | Each node suspends locally. With the recovery code, a new Hub key is announced; without it, nodes are linked again                                          |
| Lost node key            | Revoked and linked again, by both administrators                                                                                                            |
| Leaving                  | The node ends its link and tells the Hub if it can. Joining again always makes a new key                                                                    |

### 8.6 TLS and certificates

TLS is always required and always verified. Grafito's gateway speaks plain HTTP and an outside proxy
holds the certificate, so Grafito does not issue X.509 certificates in this design: **what it issues,
rotates and revokes are instance keys.** The Hub's certificate can come from a public authority or
from a private one, whose CA is pasted explicitly while linking. There is no switch to skip the
check, and a self-signed certificate is only accepted by giving it as that CA.

Mutual TLS is an optional extra for topologies that allow it
([F3](#f3-signed-messages-over-tls-with-mutual-tls-as-an-extra)).

## 9. Delegated permissions

### 9.1 Who is asked

```mermaid
flowchart LR
  A["Hub role has<br/>federation.operate"] --> B["Operator assigned<br/>to this node and capability"]
  B --> C["Node delegated it"]
  C --> D["Within the delegated<br/>organizations"]
  D --> E["Not above the ceiling"]
  E --> F["Local policy and<br/>classification allow it"]
  F --> G["Local approval,<br/>if it needs one"]
  G --> H["Run"]
```

The Hub checks the first two and shows only what may work. **The node checks all of it again, from
its own tables**, except the first two, which only the Hub can know: the node has the Hub's word for
who the person is. That is why the ceiling and local approval exist, and why a compromised Hub can do
everything that was delegated without approval, and nothing else.

### 9.2 New permissions in Grafito's roles

| Key                   | Allows                                             | Mode |
| --------------------- | -------------------------------------------------- | ---- |
| `federation.view`     | See nodes and their state                          | Hub  |
| `federation.manage`   | Invite, approve, suspend, revoke, assign operators | Hub  |
| `federation.operate`  | Ask for operations, on the nodes assigned to them  | Hub  |
| `federation.policies` | Write and assign policies                          | Hub  |
| `federation.delegate` | Choose what is delegated, approve, suspend, leave  | Node |

They follow `app_permission`, but only system administrators may grant them, so holding
`roles.manage` is not a way in. They are not created by the migration: `adminState` lists every row,
and a standalone installation would show five permissions it cannot use. They are inserted when a
mode is turned on (`src/server/federation/access.ts`), and hidden outside it. A role with one of them
needs `admin.access` too, to open the administration.

### 9.3 Capabilities a node can delegate

All are off until the local administrator chooses them. "Approval" is the default for each; the local
administrator can require it always, and can remove it only where the table says "optional".

| Capability                        | Backed by                                                                                           | State | Approval                                | Phase        |
| --------------------------------- | --------------------------------------------------------------------------------------------------- | ----- | --------------------------------------- | ------------ |
| `federation.monitoring.read`      | `measureReport` in `src/server/measure.ts`                                                          | Done  | No                                      | 3            |
| `federation.storage.read`         | The same                                                                                            | Done  | No                                      | 3            |
| `federation.services.read`        | The same, from `readExtensions`                                                                     | Done  | No                                      | 3            |
| `federation.backups.read`         | The same, from what `docker/backup/grafito-backup` writes                                           | Done  | No                                      | 3            |
| `federation.security.read`        | The same: counts, never who                                                                         | Done  | No                                      | 3            |
| `federation.audit.read`           | `federation_event`: the federation's own, without names                                             | Done  | No                                      | 4            |
| `federation.users.read`           | `src/server/people.ts`                                                                              | Done  | No                                      | 4            |
| `federation.users.manage`         | `src/server/accounts.ts`, shared with the local administration                                      | Done  | Optional; creating and deleting, always | 4            |
| `federation.roles.read`           | `app_role`, `app_role_permission`                                                                   | Done  | No                                      | 4            |
| `federation.roles.manage`         | `src/server/accounts.ts`, shared with the local administration                                      | Done  | Always                                  | 4            |
| `federation.organizations.read`   | `src/server/orgs.ts`                                                                                | Done  | No                                      | 4            |
| `federation.organizations.manage` | `src/server/orgs.ts`                                                                                | Done  | Optional; deleting, always              | 4            |
| `federation.workspaces.read`      | `workspaces` in `src/server/workspace.ts`: names, people and space, not documents                   | Done  | No                                      | 4            |
| `federation.workspaces.manage`    | `createWorkspace`, limits of space                                                                  | Done  | Optional                                | 4            |
| `federation.policies.read`        | Settings of 9.4                                                                                     | Done  | No                                      | 5            |
| `federation.policies.manage`      | Settings of 9.4                                                                                     | Done  | Optional: it can only be stricter       | 5            |
| `federation.updates.request`      | None: it leaves [a plan](FEDERATION-UPDATES-DESIGN.md) and applies nothing                          | Done  | Always                                  | 12           |
| `federation.projects.read`        | Figures of the projects their people chose to show ([PROJECTS-ENGINE.md](PROJECTS-ENGINE.md), 6.11) | Done  | No                                      | Projects, 11 |
| `federation.documents.*`          | None: Phase 8 gives the Hub no capability                                                           | New   | —                                       | 8            |
| `federation.graph.query`          | None: [Phase 9](FEDERATION-SEARCH-DESIGN.md) gives the Hub no capability                            | —     | —                                       | 9            |
| `federation.mcp.invoke`           | None: [Phase 10](FEDERATION-MCP-DESIGN.md) gives the Hub no capability                              | —     | —                                       | 10           |
| `federation.updates.request`      | —                                                                                                   | New   | Always                                  | 12           |

Reading documents is never part of administration. It arrived in Phase 8 through a share that someone
with rights over the document makes on purpose, between two instances and out of reach of the Hub
([its design](FEDERATION-SHARING-DESIGN.md)).

**The ceiling.** No remote operation, delegated or not, may:

- touch the first administrator, or anyone whose role is `admin` or holds a permission of
  administration (`admin.access`, `users.*`, `roles.manage`, `orgs.manage`, `auth.manage`,
  `security.manage`, `session.manage`, `plugins.manage`, `sources.manage`, `monitor.view`,
  `mail.manage`, `space.manage`, `federation.*`);
- give such a role or such a permission to anybody;
- reset a password, remove a second factor, create a session or a token, or act as a local person;
- receive an access link, a token or a key in an answer: a new user's link goes by local mail, or
  waits in the local screen;
- lower a classification, open public links, or weaken a local setting;
- change the delegation itself.

The ceiling is a list of what is allowed, checked against `app_permission` by a test, so a
permission added tomorrow is above it until someone decides otherwise.

Built in Phase 4 (`src/domain/federation/operations.ts`, `src/server/remote.ts`), with these decisions:

- **Creating a person always needs approval.** The address where the access is sent is the Hub's word:
  without it, whoever holds the Hub could give themselves an account. For the same reason there is no
  changing an email.
- `federation.audit.read` gives only the node's events of the federation, without names. The rest of
  `audit_event` says what people do, and is not offered.
- **The organizations and the date limit the whole delegation**, not each capability: one screen that can
  be understood. Roles reach everybody, so `federation.roles.manage` cannot go together with
  organizations.
- Limited to some organizations, these cannot be moved nor deleted from the Hub, only what is inside
  them, and a person who is also in another one is left alone.

**In the audit** the actor is `name @ Hub`, with no local user id. Nobody is impersonated.

### 9.4 Policies against what Grafito can enforce

| Policy                                                                | Today                                   | Hub can         | Needs                  |
| --------------------------------------------------------------------- | --------------------------------------- | --------------- | ---------------------- |
| Session length                                                        | `session_ttl_seconds`                   | Check and apply | —                      |
| Audit retention                                                       | `audit_retention_days`, 7 to 3650       | Check and apply | —                      |
| What each classification allows (public links, MCP, download, search) | `classification_policy`                 | Check and apply | —                      |
| Antivirus on                                                          | `clamav_*` settings                     | Check and apply | Its service            |
| Document retention                                                    | File retention settings: they delete    | Check only      | Never applied remotely |
| Mandatory file encryption                                             | Needs a recovery code typed by a person | **Check only**  | Never applied remotely |
| Backup frequency                                                      | Unknown to the app                      | Check           | Phase 3 change         |
| Minimum version                                                       | `APP_VERSION`                           | Check           | —                      |
| Minimum password length                                               | A constant, 8                           | `NOT_SUPPORTED` | A setting              |
| Second factor required                                                | Optional, per person                    | Count only      | Enforcement            |
| Longest token life                                                    | Chosen by each person, "never" included | `NOT_SUPPORTED` | A setting              |

A policy is a signed document with an identifier, version, issuer, scope, start date and rules. The
node keeps it, compares it and answers `COMPLIANT`, `NON_COMPLIANT`, `PARTIALLY_COMPLIANT`,
`NOT_SUPPORTED`, `PENDING` or `UNKNOWN`, rule by rule. Its local decision is one of: recommendation,
accepted requirement, local restriction (already stricter) or approved exception. When both sides
set a value, **the stricter one wins**; the value it replaced is kept to go back to it.

Built in Phase 5 (`src/domain/federation/policies.ts`, `src/server/federation/policies.ts` on the Hub,
`src/server/federation/received.ts` and `src/server/policy.ts` on the node), with these decisions:

- **A policy is a floor over the local setting, which is never written.** Whoever reads the setting
  takes the stricter of both (`src/server/policy-floor.ts`). Going back is taking the floor away, and
  what counts then is what the local administrator has now, not an old copy of it.
- **For the audit, stricter is longer**, and for a session, shorter. No policy deletes anything.
- The local administrator cannot save less than an accepted policy; they refuse the rule instead.
- A new version that asks for no more than what was accepted needs no other yes. One that asks for more
  waits, and the one before goes on meanwhile.
- The antivirus is not turned on where it does not answer: every file would be refused.
- An exception is asked for by the node, with a reason, and given by the Hub for a time, a year at most.
- When the link ends, or policies are no longer delegated, what held is written as local settings.
- They travel with the heartbeat, not with `/poll`: a node that delegates nothing else to ask for
  has no request waiting.
- What a node says of its compliance is its word. The Hub cannot prove it.

## 10. Connectivity

| Option             | For                                            | Against                                                              |                    |
| ------------------ | ---------------------------------------------- | -------------------------------------------------------------------- | ------------------ |
| **Long polling**   | Any proxy; ordinary requests, limits and tests | A request is always open                                             | **Chosen**         |
| Server-sent events | Already used by the chat                       | One way: answers need POST anyway                                    | Later, if measured |
| WebSocket          | Two ways                                       | The app has none; proxies and firewalls cut them more                | No                 |
| gRPC streaming     | Typed                                          | New dependency and HTTP/2 end to end through every proxy             | No                 |
| Hub calls the node | Immediate                                      | Every node public on the Internet; SSRF on the Hub                   | No                 |
| VPN between all    | Hides everything                               | Wide network trust; not Grafito's to run. Compatible, never required | No                 |

- **Held for 25 s**, the same beat the chat uses, because proxies often cut silence at 60 s.
- **Reconnection:** from 1 s doubling to 5 minutes, with full jitter, so a Hub that restarts does not
  receive a hundred nodes at once. A 429 or 503 with `Retry-After` is obeyed.
- **Limits:** one poll per node (a second replaces the first), 10 s to connect, 35 s per poll, 15 s
  for the rest. The Hub answers 503 past its own total.
- **Leaving:** `onStop` ends the poll so that a restart is not delayed.
- **Proxies:** an outbound proxy is an explicit setting, if asked for (**Unverified**: `node:https`
  does not use one by itself).
- **Address checks on the node:** only `https:`, no user in the address, no redirects, resolved once
  and connected to that address. Loopback, link-local and Grafito's own services are always refused.
  A private address is allowed only when the local administrator confirms that the Hub is in their
  network. The Hub never opens a connection to an address a node gives, so it has nothing to forge.

This is the administrative channel. **It does not solve moving files or video between
installations**: that needs an address the other side can reach, or a relay, and is designed apart in
Phases 8 and 11.

## 11. Protocol (GFP)

Grafito Federation Protocol, a provisional name. HTTPS, JSON, version in the path, and every message
in both directions is a compact JWS (RFC 7515) signed with Ed25519. No cryptography of our own.

### 11.1 Message

```json
{
  "protocolVersion": "1.0",
  "messageId": "uuid",
  "correlationId": "uuid",
  "sourceInstanceId": "uuid",
  "targetInstanceId": "uuid",
  "path": "/api/federation/v1/poll",
  "operation": "orgs.rename",
  "operationVersion": 1,
  "issuedAt": "2026-12-23T12:00:00Z",
  "expiresAt": "2026-12-23T12:01:00Z",
  "idempotencyKey": "uuid",
  "actor": { "id": "hub-user-id", "name": "…", "secondFactor": true },
  "payload": {}
}
```

Checks, in this order, before reading `payload`:

1. Size, then the JWS: only the one fixed algorithm, and a `kid` that is known and not revoked.
2. **The instance is the owner of that key.** `sourceInstanceId` is only compared with it, never
   believed. `targetInstanceId` must be oneself and `path` the route that received it.
3. `issuedAt` within 60 s, `expiresAt` not passed. A larger clock difference has its own error, and
   the answer says the Hub's time.
4. `messageId` not seen before.
5. Trust state, capability, schema.

Requests last one minute; an operation waiting in the queue has its own, longer, expiry, and is
signed again on each delivery. The signature, not the TLS connection, identifies the instance:
TLS ends in a proxy, and Grafito cannot see that session.

### 11.2 Remote operation

```mermaid
sequenceDiagram
  autonumber
  actor O as Hub operator
  participant H as Hub
  participant N as Node
  actor LA as Local administrator
  N->>H: poll (held)
  O->>H: Rename an organization
  H->>H: Check role and assignment, save PENDING, audit
  H-->>N: Signed operation (DISPATCHED)
  N->>N: Verify, save in the inbox by idempotency key
  N->>H: ACKNOWLEDGED
  N->>N: Delegation, scope, ceiling, policy
  alt needs approval
    N->>H: AWAITING_APPROVAL
    N-->>LA: Notice
    LA->>N: Approve
  end
  N->>N: Run and save the result in one transaction, audit
  N--xH: Result (lost)
  N->>H: Result again
  H->>H: SUCCEEDED, minimum result, audit
```

A **query** follows the same path with four differences: it is not saved, has no retries, expires in
30 s, and its answer goes from the Hub's memory straight to the browser that is waiting. The audit
says who asked what of which node and how many rows came back, never the rows.

### 11.3 Operation states

`PENDING → DISPATCHED → ACKNOWLEDGED → (AWAITING_APPROVAL) → RUNNING → SUCCEEDED | FAILED`, and also
`REJECTED` (node or person says no), `EXPIRED`, `CANCELLED` (only before running) and `UNKNOWN`.

- **At least once, never exactly once.** A delivery without acknowledgment is sent again. The node
  recognizes the idempotency key and answers with the saved result; the same key with another content
  is an error.
- What only touches Postgres saves its effect and its result in one transaction, so it cannot be done
  twice. What reaches further (mail, files) writes down its start first; if it was cut, the state
  is `UNKNOWN`, it is **not** repeated, and a person looks.
- The Hub shows `UNKNOWN` when an acknowledged operation expires without a result. It asks the node
  instead of assuming a failure.
- A destructive one also carries what it expects to find (name, number of people). If that changed,
  it is rejected.

### 11.4 Registry of operations

A constant in the code maps each name and version to its capability, kind, input and output schemas,
size limit, whether it can be retried, and approval. What is not in the map does not exist. There is
no operation that takes a function name, SQL, a path, an address or a command. It is
`src/domain/federation/operations.ts`: five queries and fourteen commands.

### 11.5 Versions, limits and errors

- Same major version: they talk; unknown fields are ignored and unknown operations answer
  `unsupported_operation`. Different major: they stay linked, only heartbeats work, and the screen
  says which side to update. The Hub supports the current and the previous major.
- Limits: 64 KB per request, 256 KB per answer, 16 KB of input and 8 KB of saved result per command,
  100 rows per page (the `PAGE` of `src/server/people.ts`), 10 operations per poll, 200 waiting per
  node.

```json
{
  "error": {
    "code": "capability_not_delegated",
    "message": "…",
    "correlationId": "uuid",
    "retryable": false
  }
}
```

| Status             | Codes                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| 400                | `invalid_message`, `invalid_payload`, `unsupported_operation`                        |
| 401                | `bad_signature`, `unknown_key`, `clock_skew`, `expired`                              |
| 403                | `suspended`, `revoked`, `capability_not_delegated`, `above_ceiling`, `policy_denied` |
| 409                | `replayed`, `idempotency_conflict`, `precondition_failed`, `duplicate_instance`      |
| 413, 426, 429, 503 | `too_large`, `incompatible_protocol`, `rate_limited`, `busy`                         |

## 12. Data model

**New** tables, prefix `federation_`. They were created on the schema of this commit to check that
they are valid. Identifiers are `uuid` where the rest of Grafito uses `text`: they are global, and it
saves space in the only table that grows.

| Table                                          | Side | Holds                                                                                                                                 | Until                                |
| ---------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `federation_self`                              | Both | One row: `instance_id`, name, public key, `federation_id`                                                                             | The mode is removed                  |
| `federation_key`                               | Both | Public keys of each instance: active, retiring, revoked                                                                               | Kept: they verify the past           |
| `federation_event`                             | Both | Audit: who, what, where, capability, result, approval, correlation, hash of the one before                                            | Retention, 90 days by default        |
| `federation_nonce`                             | Both | `messageId` seen                                                                                                                      | 5 minutes                            |
| `federation_node`                              | Hub  | Name, responsible, address (informative), trust, versions, capabilities, continuity hash                                              | Deleted by hand after revocation     |
| `federation_invite`                            | Hub  | Hash of the secret, label, expiry, use                                                                                                | 90 days after it ends                |
| `federation_operator`                          | Hub  | Which person may use which capability on which node                                                                                   | Withdrawn, or the account is deleted |
| `federation_status`                            | Hub  | **One row per node**: the last report                                                                                                 | Overwritten                          |
| `federation_metric`                            | Hub  | Hourly and daily summaries                                                                                                            | 90 days, 2 years                     |
| `federation_alert`                             | Hub  | What needs a person, since when, and when it ended                                                                                    | 90 days after it ends                |
| `federation_operation`                         | Hub  | Commands: small input, state, attempts, minimum result                                                                                | 90 days after they end               |
| `federation_policy`, `_version`, `_assignment` | Hub  | Policies, their signed versions, compliance per node                                                                                  | Kept while the policy lives          |
| `federation_link`                              | Node | One row: the Hub, its address, its CA, state, continuity, lease                                                                       | The node leaves                      |
| `federation_delegation`                        | Node | **The authority on what is delegated**: capability, organizations, approval, expiry                                                   | Withdrawn                            |
| `federation_inbox`                             | Node | Commands received: idempotency, decision, result                                                                                      | 90 days after they end               |
| `federation_policy_received`                   | Node | Signed policy, local decision and exceptions, rule by rule                                                                            | Replaced or withdrawn                |
| `federation_remote_reference`                  | Both | Phase 8: a resource of another instance, by instance and id. Those of Phase 7 are in [its design](FEDERATION-PEOPLE-DESIGN.md#8-data) | —                                    |

Against the brief's list: `trust` is a column of the node, `credentials` and `revocations` are states
of `federation_key`, attempts are a counter with the last error, and `settings` go to `app_setting`
as every other setting does.

Rules of the schema: `federation_node` has no foreign key to anything local; references to a person
are deleted with the account, but the audit keeps the name, as `audit_event` does; private keys are
never in a table; `check` constraints cap the size of `input` and `result`.

**Tamper evidence.** Each event carries the hash of the one before, and each side sends its latest
hash in the heartbeat, so the other one keeps a witness. It shows a change made afterwards on one
side. It does not stop an administrator of the database, nor both sides agreeing. When retention
deletes the oldest, verification starts at the first one left.

## 13. Minimum central storage

What the Hub stores depends on nodes, operations, metrics and retention, never on their documents.
17 nodes with 2 TB each are 34 TB, of which the Hub keeps 0 bytes.

Measured on Postgres 16 with synthetic rows:

| Table                  | Rows                                               | With indexes | Bytes per row                                                      |
| ---------------------- | -------------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| `federation_event`     | 1,530,000                                          | 645 MB       | 442                                                                |
| `federation_metric`    | 289,000 (100 nodes: 90 days hourly, 2 years daily) | 54 MB        | 196                                                                |
| `federation_operation` | 90,000                                             | 38 MB        | 444                                                                |
| `federation_status`    | 100, after 30,000 updates in a single transaction  | 17 MB        | One row per node; 17 MB is a worst case, with no vacuum in between |

The brief's example (17 nodes × 1,000 events a day × 90 days = 1,530,000 events) estimates 1.57 GB
at 1 KiB per event. With this schema it takes **0.65 GB, indexes included**.

Estimate for 100 nodes at that same, very busy, rate:

| Part                                            | Size        | From                                              |
| ----------------------------------------------- | ----------- | ------------------------------------------------- |
| 9,000,000 events                                | 4.0 GB      | 442 B each                                        |
| Metrics, operations, state, the rest of Grafito | 0.2 GB      | Measured                                          |
| WAL                                             | 1 GB        | Postgres default `max_wal_size`; not a hard limit |
| 14 daily dumps                                  | 18 GB       | About 141 B per event, compressed                 |
| Images (app, Postgres, nginx, backup)           | 2 GB        | Local images                                      |
| Logs, with the limit of section 18              | 0.2 GB      | 4 services × 50 MB                                |
| **Total**                                       | **≈ 25 GB** | Within 30 to 50 GB                                |

**Backups, not data, are the largest part.** Lowering `BACKUP_KEEP_DAYS` or the audit's retention is
the first lever. At a more ordinary 100 events a day per node, the total is under 6 GB.

### Where documents could leak in, and what stops it

| Place              | Measure                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Postgres           | Queries are never saved; `check` limits on commands; output schemas drop any field they do not know                                              |
| Redis              | Answers cross replicas by Pub/Sub, which is not stored, and **never as a key**: Redis saves snapshots. Losing one only makes the query fail      |
| Logs               | Codes, ids, sizes and durations only, as `src/server/telemetry.ts` does                                                                          |
| nginx              | Buffering is already off in both directions, so bodies do not reach its temporary files. The outside proxy needs the same; the guide will say so |
| Temporary files    | None used. Phase 8 relays no document                                                                                                            |
| Audit              | Counts and ids, not rows nor searched words                                                                                                      |
| Browser            | `no-store`; not in `localStorage`                                                                                                                |
| Backups of the Hub | Contain only the above                                                                                                                           |

Measured in Phase 3 with `tests/federation/day.ts`: a whole day of 100 nodes, 144,000 reports, leaves 100
rows of state (184 KB) and 2,500 of summaries (608 KB). Written by 8 connections, as fast as they could,
they took 47 s on a desktop computer; the Hub gets fewer than 2 a second.

There is no cache of remote answers in the first version. If one is needed it will be optional, in
memory, by person, node and delegation, with a lifetime and a size limit.

The screen shows what the federation tables take, now with the commands. The queue is the list of
**Operaciones**; 200 may wait for each node.

Measured in Phase 4, the test of 19.2: with 5,000 marked documents and 5.49 GB in A,
the Hub grew 0.22 MB in all, 0.09 MB while asking A and 0.09 MB while asking B, and there were 0 marks in
its database, its files, a dump, Redis, the logs and the temporary folders
(`tests/federation/operations.e2e.mjs`).

## 14. Threat model (STRIDE)

Assets: the node's documents and keys, its administration, people's data, instance keys, the audit.
Trust borders: browser–Hub, Hub–node, node–its services, outside proxy–gateway, person–agent.

| Threat                                | Type  | Mitigation                                                                             | What remains                                                           | Test                                                  |
| ------------------------------------- | ----- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- |
| **Hub compromised**                   | S E I | Outbound only; ceiling; approval; no keys at the Hub; local suspension                 | It can use what is delegated without approval, and lie about who asked | Forged actor; every operation above the ceiling       |
| **Node compromised**                  | S T   | Each key is worth one node; strict schemas; text shown escaped; limits                 | It lies about itself                                                   | Node A sends as B; HTML in names                      |
| Malicious Hub operator                | E R   | Assignment per node and capability; approval; audit on both sides                      | Harm within what was granted                                           | Operator without assignment                           |
| Malicious local administrator         | R T   | They own their data; events at the Hub and crossed hashes                              | They can lie about metrics and compliance                              | Broken chain is detected                              |
| Impersonating an instance             | S     | Fingerprint before the secret; key bound to the instance                               | People who do not compare the fingerprint they are shown               | Hub with another key; wrong `kid`                     |
| Stolen instance key                   | S     | File 0600 outside the database; continuity; rotation and revocation                    | Use until noticed                                                      | Revoked key; old continuity                           |
| Clone of an instance                  | S     | Key outside the backup; continuity                                                     | The time until both speak                                              | Copied volume                                         |
| Replay                                | S T   | One minute of life, `messageId` once, route and addressee signed, idempotency          | —                                                                      | Same message twice, elsewhere, late                   |
| SSRF                                  | I E   | The Hub calls nobody; the node checks and pins the address                             | A private Hub confirmed by the local administrator                     | Loopback, metadata, redirects, DNS that changes       |
| IDOR / BOLA                           | I E   | The node is taken from the key, never from the body; each id checked against scope     | —                                                                      | Id of another node or organization                    |
| Escalation (roles, passwords, tokens) | E     | The ceiling, by list of what is allowed                                                | Depends on finding 2                                                   | Every operation above the ceiling                     |
| Taking documents out                  | I     | No capability of administration reads documents; classification is checked at the node | What someone shares in Phase 8                                         | The storage test                                      |
| Poisoned policy                       | T     | Signed and versioned; never weaker; destructive ones never applied; local decision     | A stricter one that annoys (very short sessions)                       | Weaker policy; older version again                    |
| False metrics                         | T     | Marked as reported by the node, with their age                                         | Cannot be proved                                                       | Impossible values                                     |
| Flooding the queue or the Hub         | D     | Limits per node and in total, one poll each, size before signature                     | Volume attacks belong to the outside proxy                             | Full queue; huge body                                 |
| Mass or guessed registration          | S D   | 256-bit secret, one use, expiry, approval, limits                                      | —                                                                      | Reuse, expiry, two at once                            |
| Denying an action                     | R     | Audit on both sides with the same correlation id                                       | See tamper evidence                                                    | Both records match                                    |
| Prompt injection (Phase 10)           | E I   | Remote text marked untrusted; agents read only; no federation administration in MCP    | A client that ignores the mark                                         | Instruction inside a remote document                  |
| Supply chain                          | T     | Current CI measures; no new dependency; remote updates by digest (12)                  | As today                                                               | Grype, `npm audit`                                    |
| Secrets exposed                       | I     | None in environment, logs, answers or tables; output schemas                           | —                                                                      | Search for known secrets in everything the Hub stores |

References used to look for gaps, not to claim conformity: NIST SP 800-207, OWASP ASVS and API
Security Top 10, ISO/IEC 27001, 27002, 27040, 27701, 11770 and 19772, and Ecuador's LOPDP. The
institutions that federate have to settle who is responsible for personal data before
`federation.users.read` is delegated: it shows names and email addresses to another organization.

## 15. Proposed migrations

Numbers are provisional: whichever change is merged first takes the next one. The last existing one is 0087.

| File                            | Phase | Creates                                                                                                  |
| ------------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| `0088_federation_identity.sql`  | 1     | `federation_self`, `federation_key`, `federation_nonce`, `federation_event`                              |
| `0089_federation_trust.sql`     | 2     | `federation_node`, `_invite`, `_link`, `_delegation`                                                     |
| `0090_federation_status.sql`    | 3     | `federation_status`, `_metric`, `_alert`                                                                 |
| `0091_federation_operation.sql` | 4     | `federation_operation`, `federation_inbox`, `federation_operator`                                        |
| `0092_federation_policy.sql`    | 5     | The four tables of policies                                                                              |
| `0093_federation_recovery.sql`  | 6     | Where the database lives, the last recovery, and the code each node knows                                |
| `0094_federation_people.sql`    | 7     | The tables of [federated people](FEDERATION-PEOPLE-DESIGN.md#8-data), and their limit                    |
| `0095_federation_reference.sql` | 8     | `federation_offer` and `federation_remote_reference` ([its design](FEDERATION-SHARING-DESIGN.md#8-data)) |

- Only `create table` and `create index`, with `if not exists`, a column of `federation_key` in 0089 and two
  of `federation_link` in 0091. 0090 and 0091 also withdraw what had been delegated while it was only kept.
  No table from before the federation changes and no row is written: a standalone installation gets empty tables.
  0094 is the exception: it adds to four of them the limit of whoever is of another instance, which no row of
  before breaks. 0095 adds columns to two tables of the federation.
- Each phase brings only its own tables, so nothing is created before its code exists.
- They must also run on PGLite, which the unit tests and `npm run dev` use. 0088 does.
- `federation_nonce` was going to be `unlogged`. It is an ordinary table: emptied by a crash of
  Postgres, it would let the messages of the last minute in again, and it only holds minutes.
- Undoing: the previous image works with the tables there. Dropping them is a manual step in the
  guide, never automatic.
- `pg_dump` already copies them.

The core of the first two, as tried (shortened):

```sql
create table if not exists federation_self (
  one boolean primary key default true check (one),
  instance_id uuid not null unique,
  name text not null,
  federation_id uuid,
  key_id text not null,
  public_key text not null,
  recovery_public_key text,
  created_at timestamptz not null default now()
);

create table if not exists federation_delegation (
  capability text primary key,
  approval boolean not null default false,
  -- Null: every organization.
  org_ids jsonb,
  expires_at timestamptz,
  granted_by text not null,
  granted_at timestamptz not null default now()
);
```

## 16. APIs

### 16.1 Between instances

All on **the Hub**; the node exposes none. In any other mode they answer 404, like an address that
does not exist. All are POST with a signed message.

| Route (`/api/federation/v1`) | Phase            | For                                                                         | Brief's route it covers         |
| ---------------------------- | ---------------- | --------------------------------------------------------------------------- | ------------------------------- |
| `POST /enroll`               | 2                | Use an invitation, with the delegation chosen                               | The same                        |
| `POST /heartbeat`            | 3 (minimal in 2) | Report, delegation, compliance; receives trust state, key changes, policies | The same, `policies`            |
| `POST /poll`                 | 4                | Receive operations and queries                                              | `GET operations`                |
| `POST /answers`              | 4                | Acknowledgments and results                                                 | `operations/{id}/ack`, `events` |
| `POST /keys`                 | 2                | Rotate                                                                      | —                               |
| `POST /disconnect`           | 2                | The node leaves                                                             | The same                        |

The joining code already carries the public key of the Hub, so nothing has to be asked before enrolling.

Revoking has no route: the Hub decides it on its screen, and the node hears `revoked` on its next
request. A node decides it locally.

Limits: `/enroll` 10 per minute per address and 60 in total; the others 3,000 per minute per address (a hundred
nodes make some 350, and behind a proxy that Grafito was not told about they share one), and 64 KB per message, 256 KB in `/heartbeat` and `/answers`;
`/answers` 120 per minute per node. The address comes from `requestIp`, already protected by
`GRAFITO_TRUSTED_PROXY`.

There is no OpenAPI in the repository. The proposal is to write `docs/federation-openapi.json` from
the `zod` schemas, with a test that fails when they differ.

### 16.2 For the screens

Server functions, as in the rest of the administration, with `authMiddleware` and `requireLease`.
Hub: list and detail of nodes, invitations, approval, operators, run a query, ask for a command,
cancel it, policies, audit. Node: state, link, delegation, approvals, suspend, leave, audit.

### 16.3 Existing code to change

| Change                                                                                                   | Why                                    | Phase    |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------- |
| Move users and roles from `src/server/admin.functions.ts` to plain functions that receive the actor      | A node has no browser session to offer | 4        |
| Enforce the ceiling of finding 2 there, for local callers too                                            | One rule, one place                    | Before 4 |
| Split what `systemSnapshot` and `storageReport` measure from who may see it; read the container's limits | Heartbeat                              | 3        |
| `docker/backup/grafito-backup` writes the result of each copy and check to `app_setting`                 | Backup status                          | 3        |
| Extract the checked HTTPS client from `src/server/mail/web.ts`                                           | The node's connection                  | 2        |
| Start the loop with the process, not only on the first request                                           | Node                                   | 2        |

## 17. Interface

A section **Federación** in `src/components/admin/AdminScreen.tsx`, shown only in Hub or node mode.
Thirteen entries would be more than any other section has, so related ones are joined:

| Hub         | Covers in the brief                                                |
| ----------- | ------------------------------------------------------------------ |
| Resumen     | Summary                                                            |
| Instancias  | Instances, invitations, monitoring, remote organizations and users |
| Operaciones | Operations                                                         |
| Políticas   | Policies                                                           |
| Operadores  | Delegated permissions                                              |
| Seguridad   | Security, keys and certificates, configuration                     |
| Auditoría   | Audit                                                              |

| Node          |                                                             |
| ------------- | ----------------------------------------------------------- |
| Conexión      | State, Hub, fingerprint; suspend and leave, always in reach |
| Lo que delego | Capabilities, organizations, approval, expiry               |
| Por aprobar   | Who asks, from where, exactly what will change, until when  |
| Políticas     | Accept, reject, exception                                   |
| Auditoría     | What the Hub asked and what was answered                    |

- Phase 3 adds to the screen of the Hub a summary with the alerts, and to each instance what it reported
  and its history; to the node's, the last thing it sent.
- **Resumen** reads only what the Hub stores: opening it asks no node anything.
- **An instance** is asked on opening each tab, page by page. A remote list says where it comes from
  and at what time; nothing is shown as current when it is not.
- Five states look different, by icon and text and not only color: local, remote, unavailable,
  outdated, not allowed. What a node does not report is "unknown" or "not supported", never 0.
- Totals say how many nodes they include: "4,210 people, 14 of 17 instances".
- At most 5 nodes are asked at once from a screen, and one that is slow does not hold the others.
- No iframes of remote panels. Texts are in Spanish in the code with English in
  `src/domain/i18n/en-federation.ts`.
- Phase 4 adds to each instance **Administrar**, and to the Hub **Operaciones** and **Operadores**; to the
  node, **Órdenes del Hub** ("Por aprobar" above) and the limits of what it delegates. All in one page:
  entries of their own can wait until there are more instances than fit in it.
- Phase 2 has one screen on each side: instances and invitations on the Hub, link and delegation on the
  node, and the last events on both. The other entries come with what they show.

## 18. Docker strategy

| Deployment          | How                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Standalone          | `docker-compose.yml`, unchanged                                                                                                   |
| Full Hub, node      | The same file, with `FEDERATION_MODE` in `.env`                                                                                   |
| Light Hub           | `docker-compose.hub.yml`: Postgres, app, gateway and database backup. Used alone, not on top of the other                         |
| Node behind NAT     | Nothing else: it only goes out by 443                                                                                             |
| Node behind a proxy | As today; the guide adds buffering and timeouts for the Hub's proxy                                                               |
| Kubernetes          | There are no manifests. First, requirements in writing: Postgres, a volume for secrets, one entry for HTTP. A chart, if asked for |
| Test bench          | `tests/federation/compose.yml`: a Hub and nodes A, B and C                                                                        |

No federation overlay is needed, because no mode adds a container. The light Hub cannot be an overlay
either: `app` waits for `redis`, `minio` and `minio-init`, and Compose files are merged, not
subtracted; the tag that resets a key depends on the Compose version and would leave
`podman-compose` out (**Unverified**).

Variables, passed empty in `docker-compose.yml`:

| Variable                                | Default      |                                                                                 |
| --------------------------------------- | ------------ | ------------------------------------------------------------------------------- |
| `FEDERATION_MODE`                       | `standalone` | `standalone`, `hub`, `node`. Anything else stops the start with a clear message |
| `FEDERATION_HUB_PROFILE`                | `full`       | `full`, `light`                                                                 |
| `FEDERATION_HEARTBEAT_INTERVAL_SECONDS` | `60`         | On the Hub, which tells the nodes                                               |
| `FEDERATION_OFFLINE_TIMEOUT_SECONDS`    | `180`        | On the Hub                                                                      |

The Hub's address and the joining code are typed on the screen and never put in the environment.

The new Compose file keeps what the current one does (`no-new-privileges`, dropped capabilities,
private networks, health checks, images for amd64 and arm64) and adds limits of memory and of logs
(10 MB × 5). No privileged container, no Docker socket, no new port. Adding a log limit to
`docker-compose.yml` is a separate proposal, since it affects existing installations.

## 19. Test strategy

- **Unit** (`tests/domain/federation/`, `tests/server/federation/`): schemas, signature and each
  reason to refuse, every pair of states, ceiling, intersection, idempotency, retention, comparison
  of policies, chain of the audit. In `npm test`.
- **Integration** (two apps and two databases, no browser): registration, heartbeats, reconnection,
  lost answers, approval, revocation, rotation, page by page, several replicas.
- **End to end**, on the test bench below, with Playwright where a person decides.
- **Standalone regression:** the existing suites with the new image and no variable, plus: no
  outgoing connection, routes answer 404, nothing new on any screen, same permissions in Roles.

### 19.1 Bench: Hub and nodes A, B and C

Each node has its own network, Postgres, storage, keys, people and organizations; only the Hub's
gateway is reachable by all, by TLS with a test CA. A runs the full set with encryption, B is minimal,
C runs the previous release once there is one. All data is synthetic.

| The brief's check                | How it is proved                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| 1–2 Nodes join and are monitored | Through the screens; compared with each node's own figures                          |
| 3 Only what is delegated         | **Every** operation of the registry, delegated and not, generated from the registry |
| 4, 9 Documents stay              | The storage test                                                                    |
| 5 Local work without the Hub     | Hub stopped; sign-in, documents, search, WebDAV, MCP and backup on A                |
| 6 Revocation                     | One waiting, one new, one in course                                                 |
| 7 A cannot reach B               | No network path; A's key with B's ids                                               |
| 8 Audited                        | Both sides, by correlation id                                                       |
| 10 Standalone                    | The regression above                                                                |

Security cases: invalid certificate, revoked key, expired message, invitation used twice and by two at
once, repeated message, duplicated identity, no permission, suspended node, altered payload,
escalation, documents without a share, SSRF, brute force, excessive payload, full queue, unknown
operation, and access to keys.

Independence: stop the Hub, a node, the network, Postgres and Redis; restore an old backup in place
and on another server; revoke; mix versions.

### 19.2 The critical test of storage

1. Link A. Wait for ten heartbeats. Record the size of each table, volume, log and temporary folder of
   the Hub.
2. Add to A 5,000 synthetic documents, 5 GB, each with **unique marks** in its name, text and
   binary content. Index them. Add mail, chat and versions with marks too.
3. Run a fixed list of heartbeats, queries and commands; as a control, run the same list for the same
   time on B, with no documents.
4. Measure again, then **look for the marks** in a full dump of Postgres, the Redis snapshot, MinIO
   and Grafeno if the Hub has them, logs, `/tmp`, nginx's temporary folders and the Hub's backup:
   plain, base64 and gzip.
5. From Phase 9, search for marks from the Hub and repeat 4 once the answer has been shown.

Passes only if there are **0 marks**, the growth is under 20 MB, and the difference between A and B
is under 1 MB. Size alone would not notice a small leak; the marks do. The names of documents that
Phase 8 references were to be the one expected exception; its [design](FEDERATION-SHARING-DESIGN.md) seals them, and needs none.

CI runs unit tests always, and the integration ones and a small bench when federation, migrations or
Compose change, as `.github/workflows/compose.yml` does. The full bench is run by hand and noted in
`TEST.md`.

## 20. Roadmap adapted to the code

The brief's phases and numbers are kept. What moves, and why:

- **The smallest Compose for a light Hub goes to Phase 2**, since it already starts and the bench needs
  it. Phase 6 keeps the light profile, the load test and recovery.
- **Phase 3 includes the backup report**, or the panel would have nothing to show.
- **The common ceiling of finding 2 is a condition of Phase 4**, and comes as a change of its own.

| Phase | Delivers                                                                                                                                                                                     | Main files touched                                                 |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 0     | This document                                                                                                                                                                                | —                                                                  |
| 1     | Modes, instance identity, message signing and checking, registry of capabilities, states, audit table. **No connection is opened yet**                                                       | New folders; `src/server/background.ts`                            |
| 2     | Invitations, registration, delegation, minimal heartbeat, rotation, revocation, clones; bench; minimal light Hub                                                                             | `src/server/mail/web.ts`, `src/start.ts`                           |
| 3     | Reports, metrics, alerts, retention, Hub panel                                                                                                                                               | `src/server/admin.functions.ts`, `docker/backup/grafito-backup`    |
| 4     | Queries, commands, approval; users, roles, organizations, spaces                                                                                                                             | `src/server/admin.functions.ts`, `src/server/orgs.ts`              |
| 5     | Policies, compliance, exceptions, going back                                                                                                                                                 | The settings of 9.4                                                |
| 6     | Light profile, load test, limits, recovery of the Hub                                                                                                                                        | `src/server/background.ts`, `src/components/admin/AdminScreen.tsx` |
| —     | **Administrative MVP: the brief's 20 criteria**                                                                                                                                              |                                                                    |
| 7     | Federated people: `(instance, id)` as identity, never the email; OIDC between instances; no shared passwords, cookies or silent impersonation                                                | `src/lib/auth/server.ts`, which today knows a single OIDC provider |
| 8     | Shares between instances. The owner decides on each read. Straight from the node, and never through the Hub, as [its design](FEDERATION-SHARING-DESIGN.md) explains                          | `src/server/share.ts`, `src/server/file-links.ts`                  |
| 9     | Search asked by the browser to each instance where the person has been, partial answers, a part for each one and no common order. No change to Grafeno. [Built](FEDERATION-SEARCH-DESIGN.md) | `src/server/index/query.ts`, `src/server/share.ts`                 |
| 10    | Read-only MCP tools, off by default, with a key of their own. [Built](FEDERATION-MCP-DESIGN.md)                                                                                              | `src/domain/token-scope.ts`, `src/server/mcp/tools.ts`             |
| 11    | Chat (evaluate Matrix and MLS before anything of our own), calendar (iCalendar and iTIP, whose `.ics` base exists), calls hosted by one node, with guests' passes signed by it               | `src/server/chat.ts`, `src/server/livekit.ts`                      |
| 12    | Ask for updates and schedule them. An agent that applies them is a separate project, only if justified                                                                                       | `src/server/version.ts`                                            |
| 13    | Evaluate regional Hubs. No transitive trust                                                                                                                                                  | —                                                                  |

Phases 7 to 13 are directions, not finished designs: each one starts with its own design and threat
model. Each phase ends with the delivery of the brief's section 43 and a separate approval.
`docs/FEDERATION.md` and the other guides are written with the phase that makes them true.

## 21. Acceptance criteria per phase

| Phase | Accepted when                                                                                                                                                                                                                                                              |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | The 24 points are covered, claims about the code are checked, and no production code changed                                                                                                                                                                               |
| 1     | Without variables, every existing test passes and no screen, permission or connection changes. Identity survives restarts, and two replicas starting at once agree on it. Altered, expired, repeated or misaddressed messages are refused. An invalid mode stops the start |
| 2     | A, B and C join. Used, expired and simultaneous invitations fail. A false Hub never receives the secret. Revoking works on the next request; suspending locally works with the Hub off. A restored backup and a cloned volume do not leave two active nodes                |
| 3     | Figures match each node's. Unknown is shown as unknown. Offline appears within the limit. 100 simulated nodes for a day keep one state row each                                                                                                                            |
| 4     | Every operation of the registry is refused without delegation. Nothing above the ceiling works remotely. A lost answer does not repeat an effect. **The storage test passes**                                                                                              |
| 5     | A weaker policy never applies. Going back restores the value. What is not supported says so                                                                                                                                                                                |
| 6     | The light Hub runs with 4 containers and a target of 100 simulated nodes, with CPU, memory, disk and delay published. The Hub is recovered from its backup without linking nodes again                                                                                     |
| MVP   | The 20 criteria of section 40, each with its test                                                                                                                                                                                                                          |
| 7     | Two people with the same email in two nodes are never confused. Removing someone at the origin ends their access                                                                                                                                                           |
| 8     | Withdrawing a share stops the next read. `restricted` never leaves. The storage test passes with shares in use                                                                                                                                                             |
| 9     | A slow node does not hold the rest. Nothing reveals that a forbidden document exists, by count, time or error                                                                                                                                                              |
| 10    | Instructions in a remote document get nothing the token did not have. Writing tools are absent                                                                                                                                                                             |
| 11    | End-to-end encryption still holds; what is stored on two sides is documented                                                                                                                                                                                               |
| 12    | No arbitrary command, no volume deleted, no return to an incompatible version                                                                                                                                                                                              |
| 13    | A decision, with cycles and revocation analyzed                                                                                                                                                                                                                            |

### 21.1 The 20 criteria of the administrative MVP

The tests are in `tests/server/federation/` (`*.test.ts`, in `npm test`) and `tests/federation/`
(`*.e2e.mjs`, run by hand on the bench and noted in `TEST.md`).

| #   | Criterion                                         | Where it is shown                                                                                                                                                            |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Standalone, with no visible change                | `federation.test.ts`, "standalone leaves nothing behind"; the full Compose without `FEDERATION_MODE`, by hand in each round                                                  |
| 2   | An instance works as a Hub                        | `federation.e2e.mjs`; as a light one, `light.e2e.mjs`                                                                                                                        |
| 3   | Others register as nodes                          | `federation.e2e.mjs`, A, B and C; `trust.test.ts`                                                                                                                            |
| 4   | Each node keeps its own infrastructure            | The bench: a network and a database for each. `federation.e2e.mjs`, "from A there is no way to B"                                                                            |
| 5   | The Hub monitors them                             | `status.test.ts`; `federation.e2e.mjs`, "the same figures on both sides"                                                                                                     |
| 6   | Delegated administration                          | `remote.test.ts`, `work.test.ts`; `operations.e2e.mjs`                                                                                                                       |
| 7   | Local administrators limit and withdraw           | `remote.test.ts`, `work.test.ts` ("withdrawn or suspended", "limits of a delegation"); `operations.e2e.mjs`                                                                  |
| 8   | Operations are authenticated and recorded         | `federation.test.ts` ("each reason to refuse a message", "the record"); `work.test.ts`                                                                                       |
| 9   | Nodes go on without the Hub                       | `federation.e2e.mjs`, "without the Hub, A works"                                                                                                                             |
| 10  | No documents are copied                           | `operations.e2e.mjs`, "nothing of the documents of A is on the Hub"                                                                                                          |
| 11  | The Hub keeps no key of the nodes                 | `trust.test.ts`, "no private key is in a database"; `federation.e2e.mjs`, "what the Hub keeps has no private key"                                                            |
| 12  | The Hub needs no access to their databases        | The bench gives it none; every operation goes by the node's own requests                                                                                                     |
| 13  | Operations are idempotent                         | `work.test.ts`, "an answer that is lost, wherever, does not repeat the effect"                                                                                               |
| 14  | Installation is documented                        | [FEDERATION.md](FEDERATION.md), `docker-compose.hub.yml`, `.env.example`                                                                                                     |
| 15  | Automated tests                                   | These, in `.github/workflows/ci.yml` through `npm test`; the bench is by hand                                                                                                |
| 16  | A reproducible environment of several             | `tests/federation/compose.yml`                                                                                                                                               |
| 17  | Storage is shown to be independent                | `operations.e2e.mjs`, the growth of the Hub with 5.49 GB in A ([section 13](#13-minimum-central-storage))                                                                    |
| 18  | File encryption stays as it was                   | No file of `src/server/file-crypto/` changes how files are sealed; its tests in `npm test`. No operation reads or sends its keys                                             |
| 19  | Current installations go on                       | The migrations only add tables and columns of the federation; an installation updated with its data keeps it                                                                 |
| 20  | No known critical vulnerability without treatment | `.github/workflows/security.yml` and `npm audit`. What the audit of the code found was corrected in the phase that needed it. It says what is known, not that there are none |

## 22. Complexity

Relative sizes, compared with work already in this repository. They are not dates.

| Phase | Size                   | Uncertainty | Why                                                                                  |
| ----- | ---------------------- | ----------- | ------------------------------------------------------------------------------------ |
| 1     | M                      | Low         | Pure rules and one table of identity                                                 |
| 2     | L                      | Medium      | Security-critical exchange, clones, and a new test bench                             |
| 3     | M                      | Low         | Mostly separating what is already measured                                           |
| 4     | XL                     | Medium      | Moving administration out of its handlers without changing it, approval, idempotency |
| 5     | L                      | Medium      | Half of the policies need settings that do not exist                                 |
| 6     | M                      | Medium      | Depends on what the load test finds                                                  |
| 7     | L                      | High        | Sign-in assumes one OIDC provider and local accounts                                 |
| 8     | XL                     | High        | Reachability, classification and WOPI between installations                          |
| 9     | L                      | High        | Mixing ranks, and not revealing by time                                              |
| 10    | M                      | Medium      | Tools exist; the risk is in agents                                                   |
| 11    | XL                     | High        | Three projects: encryption, scheduling and media networks                            |
| 12    | M, or XL with an agent | High        | Applying updates needs power over the host                                           |
| 13    | Evaluation only        | High        | —                                                                                    |

## 23. Dependencies between phases

```mermaid
flowchart LR
  P0["0 Design"] --> P1["1 Foundations"] --> P2["2 Trust"] --> P3["3 Monitoring"]
  R["Common ceiling"] --> P4
  P2 --> P4["4 Administration"]
  P3 --> P5
  P4 --> P5["5 Policies"]
  P3 --> P6["6 Light Hub"]
  P4 --> P6
  P5 --> MVP(["MVP"])
  P6 --> MVP
  P4 --> P7["7 Identity"] --> P8["8 Documents"] --> P9["9 Search"] --> P10["10 MCP"]
  P7 --> P11["11 Communication"]
  P8 --> P11
  P5 --> P12["12 Updates"]
  MVP --> P13["13 Hierarchy"]
```

After Phase 2, monitoring (3) and the engine of operations (4) can advance side by side.

## 24. Risks and open decisions

### Risks

| Risk                                                             | Answer                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Moving administration out of its handlers breaks something local | First tests over current behavior, then the move with no other change, in commits of its own |
| The Hub becomes a tempting target                                | Little delegated by default, approval, ceiling, and an easy local way out                    |
| Administrators approve without reading                           | The request says what will change, in words; few kinds need it                               |
| Clocks that differ                                               | An error of its own and a warning on the screen                                              |
| Proxies that buffer or cut requests                              | 25 s holds, a connection test when linking, a guide                                          |
| Hub and nodes with different versions for years                  | Two majors supported; C on the bench runs the previous release                               |
| Personal data of one organization seen by another                | Off by default, scope by organization, audit; the legal basis is theirs to settle            |
| Grafito grows more than one maintainer can hold                  | Stop after the MVP and decide again                                                          |

### Decisions for the owner

| #   | Question                                                                | Recommendation                                                                                                             |
| --- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| D1  | Signed messages over TLS, with mutual TLS as a later extra?             | Yes. The gateway does not terminate TLS, and requiring client certificates would ask every institution to change its proxy |
| D2  | One variable, `FEDERATION_MODE`, instead of two?                        | Yes. `ENABLED=false` with `MODE=hub` has no meaning                                                                        |
| D3  | Add the common ceiling of finding 2 now, as a change of its own?        | Yes, whatever happens with federation. It affects local administration, so it is the owner's call                          |
| D4  | Does a restored node need linking again?                                | Yes. It costs a few minutes in a disaster, and prevents two active copies                                                  |
| D5  | Default retention of federation's audit                                 | 90 days on the Hub, configurable from 7 to 3650 like the current one                                                       |
| D6  | May a node belong to several Hubs?                                      | Not in the first version                                                                                                   |
| D7  | Accept the changes of order in section 20?                              | Yes                                                                                                                        |
| D8  | Who answers for the personal data seen through `federation.users.read`? | The institutions, in writing, before it is delegated. Not a technical decision                                             |

None of these but D1, D2 and D4 affects Phase 1.

## 25. Decision records

All **proposed, 2026-12-23**. Once accepted, each becomes a file in `docs/adr/`, from 0002.

### F1. The mode is a variable, not an extension

An extension (`app_plugin`) can be switched by anyone with `plugins.manage`, and a missing row counts
as on. Belonging to a federation is a decision of whoever runs the server, so it is read from the
environment on start. Cost: changing it needs a restart.

### F2. The node calls, by long polling

See [section 10](#10-connectivity). It passes NAT and firewalls, exposes nothing, and removes SSRF from
the Hub. Cost: a node that is offline is not told anything until it returns, revocation included. That
is safe, because meanwhile it cannot ask the Hub for anything either.

### F3. Signed messages over TLS, with mutual TLS as an extra

TLS ends outside Grafito, so a certificate would reach the app as a header, and the gateway passes
headers it does not know. With a signature on each message, a proxy in the middle can neither forge
nor alter one, and stored operations and policies can be verified later. JWS with Ed25519 through
`jose` was preferred to HTTP Message Signatures (RFC 9421), which would need code of our own, and to
bearer tokens, which can be stolen and reused.
Cost: about a third more bytes, and a proxy can still **read** the traffic, as with any TLS that ends
there. If mutual TLS is added, the gateway must first erase that header from every request and set it
only from a verified connection.

### F4. The node's key stays out of its backups

Restoring a database is then never enough to become the node. Rejected: sealing the key in the
database, which would copy it into every dump. Cost: a real recovery needs both administrators. A copy
of the `grafito_secrets` volume still carries it, which is what the continuity value is for.

### F5. Trust is stored, connectivity is derived

`OFFLINE` and `DEGRADED` follow from the last contact and report. Storing them needs a process that
writes when nothing happens, and allows contradictions.

### F6. Queries in memory, commands in Postgres

What is not stored does not have to be deleted. Rejected: one queue for both, simpler, whose results
would leave remote people's data in tables, WAL and backups. Cost: with several replicas, the Hub needs
Redis.

### F7. No message broker

`mail_job` shows the pattern works here with several workers. A hundred nodes need a few messages per
second. Kafka or RabbitMQ would add a service to run, copy and secure, with no requirement behind it.
Reconsider if a measured load exceeds Postgres.

### F8. The node holds the authority, and nobody is impersonated

The Hub keeps a copy of the delegation only to draw its screen. Operations run as "the federation, on
behalf of X", under a ceiling, rather than as a local administrator or a hidden account, which would
inherit every permission added later.

### F9. The light Hub has a Compose file of its own

See [section 18](#18-docker-strategy). Cost: two files that share an image version and security options;
a test compares them.

### F10. A table of its own for the audit

`audit_event` has no correlation, instance or chain, and its text may name documents. Federation writes
its complete record in `federation_event`, and one ordinary line in `audit_event` so that the local
**Auditoría** shows it too. Cost: events are inserted one at a time to keep the chain.

### F11. MCP is not the administrative protocol

MCP serves agents acting for a person. Sharing its route or tokens would put administration within
reach of a prompt. They only meet in Phase 10, for reading.

## Approval requested

**Phase 12:** [updates between instances](FEDERATION-UPDATES-DESIGN.md). Its three parts are
built.

**Phase 11:** [chat, calendar and calls between instances](FEDERATION-TOGETHER-DESIGN.md). It goes in parts that
are approved one by one, and the four are built: hearing at home, chat, calendar and calls. Phase 10,
[MCP between instances, for reading](FEDERATION-MCP-DESIGN.md), is built.
Nothing after the administrative MVP is needed to use what is there.
