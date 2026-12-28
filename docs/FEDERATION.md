# Federation

One Grafito, the **Hub**, governs others, the **nodes**, that keep their own servers, documents, keys,
users and backups. The Hub sees how each one is, can ask a node for its people, roles, organizations and
workspaces and change them, and can write policies for them, **only as far as the node's administrator
delegates**. The people of one can also [sign in to another](#people-of-other-instances), if both want it.
They can also [share documents](#sharing-with-another-instance) with each other, and
[search](#searching-at-another-instance) in them from home, or [read them with an
assistant](#reading-with-an-assistant).
It is new, and tested with 100 simulated nodes but not yet in a real federation. The design and what comes next are in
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

**Pedir que se actualice** sends the plan of its [update](#asking-for-an-update): version, day and state. Every heartbeat says too the
name of the last migration, that tells apart two builds with the same version.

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

## Asking for an update

**Nobody updates an instance from the Hub.** It asks, and a person does it at the server of the instance.

To know of new versions, turn on **Mirar una vez al día en GitHub si hay una versión nueva** in **Actualizaciones**, on the Hub. It is
off at first. The Hub asks GitHub for the last release of Grafito, needs outbound HTTPS to `api.github.com`, and sends nothing of the
installation; GitHub sees its address. Who manages the federation gets the bell, and the version is already written for the request.

1. The instance delegates **Pedir que se actualice**. Its approval is always asked for.
2. On the Hub, **Actualizaciones**: mark the instances, write the version (`0.2.0`), the last day, and whether it corrects a security
   problem.
3. The administrator of the instance sees it in **Órdenes del Hub**, and approves it with a day and an hour, or refuses it. The same
   version or an older one is refused by itself.
4. From the day before, everybody at the instance reads over the taskbar when Grafito will stop, and its administrators get the bell.
   Nobody is thrown out.
5. **Actualización de esta instancia** says what is missing (copies, space, calls going on) and links to
   [the steps](../README.md#updating-and-migrating). What says **No se sabe** has to be looked at by hand.
6. With the new version running it is done by itself, and the Hub sees it. If the hour goes by it is **pendiente**.

The day can be changed or taken away there at any time, and the Hub sees that too.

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

## People of other instances

Somebody of **Sede A** signs in to **Sede B** with their account of A. B never sees their password nor their email,
shows them as **Ana Pérez · Sede A**, and decides what they may do. No server calls another one: the
browser goes to A and comes back, so it has to reach both.

1. In **Federación → Personas de otras instancias**, the administrators of A and B turn it on. It needs the
   `https` address of each one in `BETTER_AUTH_URL`.
2. In the Hub, **Presentaciones** introduces A and B. In a minute each one sees the other.
3. Both administrators compare the fingerprints by telephone, and accept: A marks **Los nuestros pueden entrar
   allí**, and B **Los suyos pueden entrar aquí**. The other way round is decided apart.
4. In A, the roles whose people may go get **Entrar en otras instancias**. None has it at first.
5. The sign-in page of B has a button **Sede A**. Whoever is new waits until B approves them, unless B turns that
   off.

What they may do in B is in **Roles**, in **Personas de Sede A**: at first, reading and downloading what is
shared with them. It can have more, but never sharing, publishing, tokens, WebDAV, mail or
administration, nor MCP but for [reading, if B allows it](#reading-with-an-assistant), and they find only the people who share something with them.

| To end it                                                                          | When                                      |
| ---------------------------------------------------------------------------------- | ----------------------------------------- |
| B closes a person, or stops taking those of A                                      | At once                                   |
| A deletes the account, takes the permission from their role, or stops sending to B | In some two minutes                       |
| The person, in **Cuenta → Otras instancias → Dejar de entrar**                     | In some two minutes                       |
| The Hub removes the introduction, or suspends or revokes A                         | In the next contact of B, within a minute |
| Nobody hears of it, because the Hub is down                                        | At most 8 hours after they signed in to B |

Accepting A is trusting whoever administers it: they could sign in to B as anybody **of A**, within that limit. If the
key of A changes without following from the one before, nobody of A comes in until B compares it again. Without the
Hub, people go on signing in for a day. What they wrote in B stays there. A light Hub sends its people and takes nobody.

## Sharing with another instance

Beatriz, of **Sede B**, shares a document or a folder with Ana, of **Sede A**. Ana sees it at home, in **Compartidos
conmigo**, and it opens in B with her account of A. The document never leaves B, and the Hub knows neither what is
shared nor with whom. It needs [people of A to be able to come in](#people-of-other-instances), and the browser of Ana
to reach B.

1. In B, the roles that may do it get **Compartir con otras instancias**, besides **Compartir**. None has it at first.
2. Beatriz opens **Compartir** → **Compartida** → **Alguien de otra instancia**, chooses Sede A and writes the user that
   Ana has there. If it does not exist, nobody tells her: it stays as **Enviado**, for 30 days at most.
3. Ana gets a notice. The first time she opens it, B approves her if it approves everybody new. Then she ends in the
   document, and Beatriz is told her name.

Whoever has been in B already is chosen in the ordinary list, and is told at home just the same.

**What goes out** is decided by the [classification of the folder](OPERATIONS.md#folder-classification), each time it
is read: Público and Interno do, Confidencial only if the administrator opens it, and Restringido never. What nobody
classified is Interno. What does not go out does not show, not even inside a shared folder.

They read, or edit if they are allowed to and their role has it. They cannot share it on.

| To end it                                                                      | What was shared                    | In the list of Ana  |
| ------------------------------------------------------------------------------ | ---------------------------------- | ------------------- |
| Beatriz revokes it, its date comes, it is deleted or its level does not go out | Closed at the next read            | In some two minutes |
| Nobody took it, or whoever sent it may not share outside any more              | Nobody can take it                 | In some two minutes |
| B stops taking people of A                                                     | Closed, and kept if they come back | Stays               |

What was already read, downloaded or copied cannot be taken back. An Office document that is open closes when its editor
asks again. Ana may take something out of her list, or **Dejar de recibir** from B; Beatriz is not told.

An instance that has not updated since before this says so in **Compartir**, and people go on signing in. A light Hub
receives, in **Cuenta**, and shares nothing. Whoever administers A could take what is sent to its people: accepting A
is trusting them.

## Searching at another instance

Whoever has been at another instance finds there, from the search box of their own (Ctrl+K), what is shared with them. The
box gets a tab for each instance, and **Todas** when there are two or more. There is nothing to turn on: it comes with
[people of other instances](#people-of-other-instances).

- In the tab of another instance nothing is sent until Enter is pressed. The words go straight from the browser to that
  instance: neither the server of home nor the Hub gets them, and nobody writes them down. The records only say that
  somebody searched.
- Only what they may read there at that moment is found, by the same rules as [when it is opened](#sharing-with-another-instance).
  A result opens there, in its document.
- What each one finds is not mixed. If one does not answer in 8 seconds, it says so and the others stay.

The browser has to reach that instance. When home is on the internet and the other one on a local network, Chrome asks once
for permission; without it, the tab offers to open the instance and search there. An instance that has not updated since
before this has no tab, and neither has a light Hub, that has no documents.

## Talking with another instance

Beatriz, of B, wants to talk with Ana, of A, who may never have been there. The conversation lives at B, and Ana comes to it
with her account of A. Two things have to be so in B: the role of Sede A has **Chat** (**Usuarios → Roles**), and Beatriz has
**Compartir con otras instancias**. Both instances need this version of Grafito.

1. In **Chat → Nueva conversación → Invitar a alguien de otra instancia**, Beatriz writes the user that Ana has in A. Nobody
   tells her whether it exists, and an invitation that nobody takes ends after 30 days. She may take it back.
2. Ana gets a notice in A, in some two minutes. She opens it, enters B, and the conversation is there. Until then Beatriz cannot
   write to her: there is nobody to encrypt for.
3. So as to hear in A of what she is written in B, Ana marks **Avisarme aquí de los mensajes y las llamadas que me lleguen allí** in **Cuenta →
   Otras instancias**. It is off at first, and is chosen for each instance, five at most.

- The bell of A says who and how many, and never what: the text stays in B. It only works with Grafito open in A and if her browser
  reaches B; the browser may ask for permission when B is in a local network.
- While she listens B knows when she has Grafito open. The people of B do not: it does not show her as connected. A knows that she
  listens, and not what she is told. The Hub sees neither.
- Messages are encrypted as inside an instance, with **another recovery code for each instance**. Whoever controls the server of B
  gives out the keys and the page, so it does not protect from them.
- They stay in B, for as long as B keeps them. A has no copy of them.
- Whoever comes from another instance does not create groups in B, and calls only from a conversation where they are.

## Seeing the calendars of another instance

Beatriz, of B, shares a calendar with Ana, of A, who sees it in A next to her own. The calendar stays at B. In B, the role of
Sede A needs **Calendario** (**Usuarios → Roles**) and Beatriz needs **Compartir con otras instancias**. Both instances need this
version of Grafito.

1. In the menu of the calendar, **Compartir → Compartir con alguien de otra instancia**, Beatriz writes the user that Ana has in A,
   and whether she sees it or schedules in it. As with a conversation, nobody tells her whether that user exists. Whoever came to
   B already is found by name, as anybody else.
2. Ana gets a notice in A, in some two minutes, and the calendar is hers when she enters B.
3. In A, **Calendario** has the group **Otras instancias**. Ana marks **Sede B**, and what she has there shows with the rest. It is
   off at first, and five instances can be marked at most.

- **All of the calendar goes out, also what is written later.** Calendars have no classification.
- In A they are only seen: title, hours, place and whether it repeats. The description is read in B, and changes are made there:
  **Abrir en Sede B**. **Añadir a mi calendario** writes a copy of that day, that does not follow the original.
- A keeps nothing of what is in them, only which ones Ana hid and their color. There are no reminders in A for them.
- What changes in B is seen when the window comes to the front, or in two minutes. If her browser does not reach B, its group says so
  and the rest is seen.
- While Ana has it marked, B knows when she looks at her calendar.
- Taking the calendar from her is done as with anybody. One shared before this version stays, but giving more needs the permission.
- The calendar of an organization of B is seen by the people of A who are in it.
- **Not there:** being invited to one event and answering. The calendars of mail accounts do it by email.

## Citing the packages of another instance

A package of A can cite packages of the projects of B, and say how they go. Each project stays at its instance: no date of A depends on
one of B, and nothing is changed from outside. It needs **Proyectos** on at both, and this version of Grafito.

1. Ana, of A, has come to B once. Whoever manages the project at B adds her in **Participantes**, with a role that only reads.
2. In B, somebody copies the address of the package with **Copiar enlace** and gives it to her.
3. In her package of A, **En otras instancias**, she pastes it and presses **Citar**.

- **Each person sees what B lets them see.** The browser of whoever looks asks B, for them: the reference, the title, the state and the
  date. Who takes no part in that project reads only that a package of Sede B is cited, the same as when it was deleted.
- A keeps three ids, who cited it and when. The title never reaches the server of A, nor the history of the package.
- **People of another instance only look**, whatever the role, the team or the organization that brings them. They do not enter
  **Proyectos** at B, nobody can give them a package, and they do not count as who manages a project.
- They are not added by name to a project whose classification does not go to other instances (**Administración → Seguridad**). Whatever
  brings them, a reserved package or one of such a level is not told, also if it was cited before.
- B writes in its record that somebody looks from A. Twenty citations in each package at most.

## Calls with another instance

A call is always at the instance that starts it, with its server, its limits and its recordings. In B, the role of Sede A needs
**Videollamadas** (**Usuarios → Roles**).

- **It rings at home.** If Ana hears of B (**Cuenta → Otras instancias → Avisarme aquí**) and has Grafito of A open, a call of
  Beatriz rings there. **Contestar en Sede B** opens B in another tab, at the call. **Rechazar** tells Beatriz.
- **By its link.** On the page of B, Ana chooses **Sede A** and comes to the call. If she was not invited, she waits at the door until
  who runs it lets her in. If B approves each new person, that comes first: do it before the day of the call.
- **Her network has to reach the media ports of B**, `7882/udp` or `7881/tcp` ([CALLS.md](CALLS.md#reaching-the-server)). If they
  are only open inside B, she needs its network or its VPN, whatever the federation says. It is tested before entering, and the
  screen says so when they are not reached. In Firefox that is only known when entering.
- **If it is being recorded she is told before entering**, and that the recording stays in B. She cannot record.
- She can start a call from a conversation where she is, and no other.
- The people of an instance take half of the places in calls of B at most.
- With Grafito closed at home nothing rings, and there is no notice of a missed call.

## Reading with an assistant

Somebody of **Sede A** may read with an assistant (Claude, an IDE, any [MCP client](MCP.md)) what is shared with them at
**Sede B**. The assistant connects to B, with a key made there: neither A nor the Hub gets what is asked or read. It is
**off at first**.

1. In B, **Federación → Personas de otras instancias**, the administrator marks **Permitir asistentes (MCP)** under Sede A.
2. Ana enters B, and in **Cuenta → Asistentes (MCP)** creates a key. It is shown once.
3. She adds B to her assistant as one more MCP server, with the address that is shown there
   (`https://sede-b/api/federation/mcp`) and `Authorization: Bearer gfa_…`, as in [MCP.md](MCP.md). An assistant that connects
   from the cloud of its provider needs B on the internet.

**What it reads leaves B for the company of the assistant, and cannot be taken back.** Whoever opens **Compartir** is
told that people of A may read with an assistant; whoever shared before it was turned on is not.

- It only lists folders and documents, searches, and reads documents and tables. It changes nothing.
- It reaches what Ana may read there, of the levels that allow both **Agentes (MCP)** and **Otras instancias**: at first,
  Público and Interno.
- Everything comes marked as text of others, that is not to be obeyed. An assistant may ignore the mark, and it may have
  other tools that do write or send: a document can carry instructions meant for it.
- B writes down who called, with which tool and for which document, and not the words that were searched.

| A key ends                                                                   | When                |
| ---------------------------------------------------------------------------- | ------------------- |
| Ana revokes it, or its 1, 7 or 30 days are over                              | At once             |
| B turns off the assistants, closes Ana, or stops taking people of A          | At once             |
| A deletes her account, or lets her go to B no more; or she stops entering it | In some two minutes |
| Ana does not enter B for 7 days, or B has no news of the Hub for a day       | Until it changes    |

After restoring a backup of B, look at who has keys: one revoked after the copy is good again until it ends. Turning the
assistants off and on ends them all.

## Who may do what

| Permission of the role                    | On   | Allows                                                                                                                         |
| ----------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| Ver la federación (`federation.view`)     | Hub  | See the instances, their state, alerts and record                                                                              |
| Administrar la federación (`.manage`)     | Hub  | Also invite, approve, suspend, revoke, and choose the operators                                                                |
| Operar instancias (`.operate`)            | Hub  | See and ask only the instances and subjects assigned in **Operadores**                                                         |
| Escribir políticas (`.policies`)          | Hub  | See the instances, write and assign policies, and answer exceptions                                                            |
| Delegar en el Hub (`federation.delegate`) | Node | The whole section: delegate, approve, policies, suspend, leave                                                                 |
| Entrar en otras instancias (`.travel`)    | Both | Sign in to the instances that were accepted. It is not of the administration                                                   |
| Compartir con otras instancias (`.share`) | Both | Share documents and calendars with people of other instances, and invite them to talk. Neither is this one, nor on a light Hub |

The system's administrators have them all, and only they can give them. For all but the last two, the role also needs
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
