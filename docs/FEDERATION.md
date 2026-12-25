# Federation

One Grafito, the **Hub**, governs others, the **nodes**, that keep their own servers, documents, keys,
users and backups. The Hub sees how each one is, can ask a node for its people, roles, organizations and
workspaces and change them, and can write policies for them, **only as far as the node's administrator
delegates**. It is new, and tested with 100 simulated nodes but not yet in a real federation. Signing in
or sharing between instances does not exist. The design and what comes next are in
[FEDERATION-DESIGN.md](FEDERATION-DESIGN.md).

It is off unless `FEDERATION_MODE` is set, and then nothing of it shows or runs.

## Turning it on

| `FEDERATION_MODE` in `.env` | What it does                                               |
| --------------------------- | ---------------------------------------------------------- |
| Empty, or `standalone`      | Nothing                                                    |
| `hub`                       | This Grafito invites others                                |
| `node`                      | This Grafito joins a Hub, only one, and calls it by itself |

After `docker compose up -d`, the system's administrators have **Administración → Federación**.

The Hub needs an address with HTTPS that the nodes reach. A node needs no open port: it only goes out.
Its containers must be able to reach the Hub, and both clocks must be right, within a minute.

### A light Hub

A Hub that only governs needs four containers: `docker-compose.hub.yml`, whose first lines say how to
start it. It opens in the administration, and it has **no documents**: no desktop, files, search, WebDAV,
MCP, API, chat, mail accounts nor calls. Uploading to it is refused with the reason. What remains is people,
roles, organizations, sign-in, outgoing email, sessions, monitoring, audit and the federation. It has no
bell: the alerts are on its first screen.

`FEDERATION_HUB_PROFILE=light` does it, and that file sets it. On a Hub that already has documents it
hides them and deletes nothing: without it they are there again.

With 100 simulated nodes, the four containers together took 12% of one core and 247 MB of memory, and a heartbeat
was answered in 15 ms. A server of 2 processors, 4 GB of memory and 30 GB of disk is enough; copies are
the largest part of the disk (`BACKUP_KEEP_DAYS`). What was measured and how is in
[FEDERATION-DESIGN.md](FEDERATION-DESIGN.md#63-size).

## Linking a node

1. On the Hub: **Invitar una instancia**, with the address of the Hub. The code is shown once, works
   once and expires.
2. Send it to the other administrator by a means you trust.
3. On the node: paste it, compare the fingerprint of the Hub with its administrator, and choose what
   to delegate ([what each one sends](#what-travels)).
4. On the Hub: compare the fingerprint of the node, and **Aprobar**.

When the Hub is in a private network or has a certificate of its own authority, say so in **Red y
certificado**. The certificate is always checked.

## Ending it

- **Suspender** works from either side, and only whoever suspended it resumes it. On the node it counts
  at once, also when the Hub is down.
- **Desvincular** (node) and **Revocar** (Hub) are final: coming back takes a new code. No document,
  account or setting is touched.

## Backups and copies

- **A node's key is not in its backups.** After restoring one on another server, the node says that its
  key is missing: the Hub revokes it, and it is linked again with a new code.
- **Two copies of the same node** (a cloned machine, an old snapshot put back) are both suspended when
  the Hub hears them. Revoke it and link the right one again.
- **The Hub** comes back from its backup without linking its nodes again: below.

### Restoring the Hub

Before anything happens, on the Hub: set `BACKUP_PASSWORD`, so that its copies include its key, and in
**Recuperación del Hub** create the **recovery code** and keep it on paper, outside the server. There is one,
for good. The nodes learn its public half with their next heartbeat, and take no other. A copy made before
the code does not know it: make one then (`grafito-backup now`). Whoever has the code
can pass for the Hub.

| What happened                                 | What to do                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The database has to go back, on this server   | Restore it, as below                                                                                                 |
| Another server, with the address of the first | Bring `./backups-hub` and `BACKUP_PASSWORD`, restore as below, and then **Dar otra clave al Hub**, with the code     |
| The disk or the whole machine was put back    | **Volvió desde una copia**: from inside, the database cannot tell                                                    |
| The key of the Hub was stolen                 | Make the server safe first, then **Dar otra clave al Hub**. Each node stops believing the old key when it next calls |

```bash
docker compose -f docker-compose.hub.yml stop app
docker compose -f docker-compose.hub.yml up -d --wait postgres backup
docker compose -f docker-compose.hub.yml exec backup grafito-backup restore-db
docker compose -f docker-compose.hub.yml up -d
```

[OPERATIONS.md](OPERATIONS.md#restore-to-a-point-in-time) says how to choose a copy, and what a full Hub
needs besides. On another server, passwords stored in the database (outgoing email, LDAP) need the
`GRAFITO_ENCRYPTION_KEY` that `grafito-backup secrets` prints, in `.env` before the last step. It also prints
`federation-key`: written with that name in the `grafito_secrets` volume, before the last step too, it saves
typing the code.

The nodes come back by themselves with their next heartbeat, and the screen counts them. Then **check what
the copy cannot know**, and press **Ya lo revisé**:

- A node **revoked or suspended after the copy** is active again: revoke it again.
- A node **linked after it** is not known here: unlink it there, and link it with a new code.
- **Operators, policies and their exceptions** are those of the copy. A node keeps no policy the Hub no
  longer has, though what held stays as its own settings.
- Orders and invitations that were pending are cancelled, and are not sent again.

While each node has not called, a clone of it could come back in its place; the second of the two to speak is
noticed, as always. Without the key and without the code there is no way back: create a code then, give the Hub another key with
it, and link every node again.

## What travels

With each heartbeat, every minute: the name and version of the node, whether it is suspended there,
and the list of what it delegates. Then, only of what its administrator delegated:

| Delegated                     | What is sent                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| Ver el estado del servidor    | Processor, memory, and how long the server has been running                                |
| Ver el espacio usado          | The size of the database, and the disk of the files                                        |
| Ver los servicios             | Which are running, off or not answering                                                    |
| Ver las copias de seguridad   | When the last one was made and whether it went well, and its last check                    |
| Ver el estado de la seguridad | How many people there are and how many use a second factor, file encryption, the antivirus |

Figures and states: no names, documents, addresses nor messages of error. **Lo último que se envió**, on the node, shows it as it left. Nothing is sent before the
Hub approves the node, nor while it is suspended.

**Ver políticas** and **Aplicar políticas** send, for each [policy](#policies) the node was given, whether
each rule is met and its figure: how long a session lasts, or how many people have no second factor.

The rest of the list sends nothing by itself: it lets the Hub [ask](#asking-a-node).

A delegation made while it was only kept, before migration 0090 for these five, before 0092 for policies and
before 0091 for the rest, is withdrawn by it: choose it again.

## Asking a node

The node always has a request waiting at the Hub, so what is asked reaches it at once and it still needs
no open port. A proxy in front of the Hub must let a request wait 30 seconds.

On the Hub, **Administrar**, in an instance:

- **What is seen** (people, roles, organizations, workspaces, and the node's record of the federation) is
  asked when it is opened, page by page. It is shown and not kept: no table, log or backup of the Hub has it.
  The record says who asked for what and how many rows came.
- **What is changed** is an order. **Operaciones** shows how each one goes. If the node is away it waits up
  to seven days, and it can be cancelled until it starts. One that arrives twice is done once.

| Delegated                  | The Hub may                                                              | The node's approval         |
| -------------------------- | ------------------------------------------------------------------------ | --------------------------- |
| Administrar usuarios       | Create, change the name and role of, and delete people                   | To create or delete, always |
| Administrar roles          | Create, rename and delete roles, and change their permissions            | Always                      |
| Administrar organizaciones | Create, rename, move and delete organizations, and choose who is in them | To delete, always           |
| Administrar espacios       | Create workspaces and change their limit                                 | If its administrator wants  |

Where the approval is not fixed, it is asked for until the administrator of the node removes it.

**Whatever is delegated, the Hub never** touches an administrator of the node or anybody with a permission
of administration, gives such a permission, changes an email or a password, gets a link to enter, or opens a
document. The node checks it, not the Hub.

**On the node**, **Órdenes del Hub** shows who asks, exactly what would change and until when, and
the bell tells its administrators. A new person's access goes by the node's own mail; without it, the
node's administrator hands it over from **Usuarios**. What is delegated can be limited, all of it at once, to
some organizations with those inside them (then without **Administrar roles**, which reaches everybody) and to a
date. A person who is also in another organization is out of that limit.

Whoever holds the Hub can do all that was delegated without approval. Delegate with that in mind.

## Policies

On the Hub, **Políticas**: choose the rules, publish, and mark in **Detalles** the instances that get them.
Changing one publishes a new version, signed like the first. An instance has up to ten.

| Rule                                                                   | The Hub may                               |
| ---------------------------------------------------------------------- | ----------------------------------------- |
| Longest session, audit kept at least, what each classification forbids | Check and apply                           |
| Antivirus on, where it answers                                         | Check and apply                           |
| No documents deleted before, files encrypted, backup every, version    | Check                                     |
| Second factor for everybody                                            | Check                                     |
| Minimum password length over 8, longest life of tokens                 | Nothing yet: "Grafito no puede aplicarla" |

**A policy can only make a node stricter, and deletes nothing.** The node's own setting is not touched: the
stricter of both counts, and when the policy goes, or its rule is refused, the node's counts again.

On the node, **Políticas del Hub** shows what each rule asks for:

- **Aceptar** or **Rechazar**, rule by rule. With **Aplicar políticas** and without **Pedir mi aprobación**,
  what is stricter applies by itself, and it can still be refused.
- **Pedir una excepción**, with a reason that the Hub reads. The Hub gives it for 30 or 180 days, and can
  take it back.
- While a rule is accepted, the same setting in **Administración** cannot be saved below it.

Several policies add up, and the strictest of each rule counts. When the node leaves, is revoked or stops
delegating policies, what held stays as its own settings, to be changed as usual. Taking `FEDERATION_MODE`
away without leaving first is different: only the node's own settings count then.

## Who may do what

| Permission of the role                    | On   | Allows                                                                 |
| ----------------------------------------- | ---- | ---------------------------------------------------------------------- |
| Ver la federación (`federation.view`)     | Hub  | See the instances, their state, alerts and record                      |
| Administrar la federación (`.manage`)     | Hub  | Also invite, approve, suspend, revoke, and choose the operators        |
| Operar instancias (`.operate`)            | Hub  | See and ask only the instances and subjects assigned in **Operadores** |
| Escribir políticas (`.policies`)          | Hub  | See the instances, write and assign policies, and answer exceptions    |
| Delegar en el Hub (`federation.delegate`) | Node | The whole section: delegate, approve, policies, suspend, leave         |

The system's administrators have them all, and only they can give them. The role also needs
**Administrar**. Nobody assigns instances to themselves.

## On the Hub

- **Resumen** and each instance's **Detalles** show what the nodes said last, with its time. "Sin datos"
  is what a node could not tell, and "No delegado" what it does not want to.
- **Alerts** open and end by themselves: a node that does not call (`FEDERATION_OFFLINE_TIMEOUT_SECONDS`,
  three minutes), one to approve, a suspected copy, a service that does not answer, files on a disk 90 %
  full, 48 hours without a good backup or a check that failed, and the key of the encrypted files missing.
  The administrators also get them in the bell; a service or a disk, only after three minutes. There is no
  email.
- The figures are what the node says. The Hub cannot prove them.
- It keeps the last report, summaries by hour and by day, the alerts and the orders: who asked for each,
  about whom or what, and how it ended. The hours, the ended alerts and the record are kept 90 days (**Días
  que se guarda**, from 7 to 3650); the ended orders, 90 days; the days, two years.

The backups are told by the `backup` and `backup-files` containers. Copies made by other means are not
known.
