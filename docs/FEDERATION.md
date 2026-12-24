# Federation

One Grafito, the **Hub**, will govern others, the **nodes**, that keep their own servers, documents,
keys, users and backups. It is in development: today instances can be linked, suspended and
revoked, and the Hub sees how each one is. **It cannot ask a node for anything nor change anything on it
yet.** The design and what comes next
are in [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md).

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

A Hub that only governs needs four containers: `docker-compose.hub.yml`, whose first lines say how to
start it.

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
- **The Hub's key is in its backups** only with `BACKUP_PASSWORD`. Restoring a backup of the Hub is not
  solved yet: it no longer knows the last thing it told each node, takes them for copies, and they have
  to be revoked and linked again. The nodes go on working meanwhile.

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

Figures and states: no names, documents, addresses nor messages of error. The rest of the list is only
kept for now. **Lo último que se envió**, on the node, shows it as it left. Nothing is sent before the
Hub approves the node, nor while it is suspended.

Delegations of these five made before migration 0090, when they were only kept, are withdrawn by it:
choose them again.

## On the Hub

- **Resumen** and each instance's **Detalles** show what the nodes said last, with its time. "Sin datos"
  is what a node could not tell, and "No delegado" what it does not want to.
- **Alerts** open and end by themselves: a node that does not call (`FEDERATION_OFFLINE_TIMEOUT_SECONDS`,
  three minutes), one to approve, a suspected copy, a service that does not answer, files on a disk 90 %
  full, 48 hours without a good backup or a check that failed, and the key of the encrypted files missing.
  The administrators also get them in the bell; a service or a disk, only after three minutes. There is no
  email.
- The figures are what the node says. The Hub cannot prove them.
- It keeps the last report, summaries by hour and by day, and the alerts. The hours, the ended alerts and
  the record are kept 90 days (**Días que se guarda**, from 7 to 3650); the days, two years.

The backups are told by the `backup` and `backup-files` containers. Copies made by other means are not
known.
