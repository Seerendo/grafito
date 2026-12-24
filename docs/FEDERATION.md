# Federation

One Grafito, the **Hub**, will govern others, the **nodes**, that keep their own servers, documents,
keys, users and backups. It is in development: today instances can be linked, seen online, suspended
and revoked. **The Hub cannot read or change anything on a node yet.** The design and what comes next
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
   to delegate. For now the choice is only kept.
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
and the list of what it delegates. No people, documents or figures. Both sides keep a record of what
happened, 90 days, in **Actividad**.
