# Modules: design

> **Status: phases 0 to 7 are built (2026-12-30): twenty modules have a switch, go through one door, can be for only some organizations, a new installation starts with the core, and the first module of the ERP, Inventario, is made only with the registry.** Analysed commit: `effbffc`, version 1.0.0,
> 139 migrations.
> The recommended option was taken at each decision ([section 9](#9-decisions)); any of them can be changed before its phase.

Grafito becomes a small core plus modules that are turned on one by one, for the installation, for some organizations and,
through roles, for some people. It is the base for treating it as an ERP. Two rules are above everything else here:

1. **Nothing is lost.** Everything Grafito does today is in [MODULES-INVENTORY.md](MODULES-INVENTORY.md) with its module, and a
   test keeps it so.
2. **An installation that updates sees no change.** Whatever it uses stays on. Only somebody who runs it turns things off.

## 1. What there is

It is one application, and it stays one: one image, one database, one release. A module is a switch and a boundary in the code,
not a separate program.

There is already a system of extensions (`app_plugin`, `src/server/extensions.ts`) with eight switches, and three things to build on:

| Exists                                                              | What it gives                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| The light Hub (`src/domain/federation/light.ts`, `src/start.ts`)    | Whole files of functions and routes refused at **one door**, not one by one |
| `extension` in each assistant tool (`src/server/mcp/tools/tool.ts`) | A tool of something that is off is not offered                              |
| `project_org_enabled`                                               | A module only for some organizations and those below them                   |

### What is wrong today

Read in the code while designing this. Each one is corrected in the phase it says; those of phases 1 and 2 (H1 to H6, H9) already are.

| #   | Finding                                                                                                                                                                                  | Phase |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| H1  | The switch of **Vínculos does nothing**: no code reads it                                                                                                                                | 1     |
| H2  | With **Correo off, `mail-sync` goes on synchronizing** the accounts; only the window, the functions and what is scheduled look at the switch                                             | 1     |
| H3  | The mail tools are still offered to assistants with Correo off, and answer with an error when called                                                                                     | 1     |
| H4  | The bell, the calls and the changes of the projects **travel by the connection of the chat** (`/api/chat/stream`, `chat-hub.ts`). Turning the chat off with that route kills all of them | 2     |
| H5  | The pass of the chat (`sweepChat`) also cleans the bell and the projects, and writes down the days of the sprints. Stopping it with the chat stops those                                 | 2     |
| H6  | Pieces of the interface that everybody uses live in the chat (`Sure`, `Avatar`, `Formatted`)                                                                                             | 2     |
| H7  | In `project_org_enabled` an empty list means "all". Deleting the only organization chosen **opens the projects to every other one**                                                      | 5     |
| H8  | Tables, applications, Office, signatures, drawings and WebDAV have no permission of their own: they go by those of notes and files                                                       | 3, 4  |
| H9  | A missing row in `app_plugin` means on, except for Git, where it means off                                                                                                               | 1     |

## 2. The modules

The eight that exist keep their identifier, so what each installation chose is kept.

| Module             | Name                 | Holds                                                                        | Needs       | Works better with                      | Service                                         |
| ------------------ | -------------------- | ---------------------------------------------------------------------------- | ----------- | -------------------------------------- | ----------------------------------------------- |
| `nucleo`           | Núcleo               | See below. Cannot be turned off                                              |             |                                        | postgres, redis, minio, grafeno, clamav, backup |
| `vinculos` \*      | Vínculos             | References and calls between documents, and to a phrase of a PDF             |             |                                        |                                                 |
| `grafo` \*         | Grafo                | The map of documents                                                         |             | `vinculos`, `proyectos`                | grafeno                                         |
| `descubrimiento`   | Descubrimiento       | Search by topic, saved searches, passages, research alerts, suggested folder |             | `grafo`                                | grafeno, encoder (optional)                     |
| `mermaid` \*       | Mermaid              | Diagrams inside notes                                                        |             |                                        |                                                 |
| `tablas`           | Tablas y formularios | Tables, charts, dashboards, forms and their links                            |             | `calendario`                           |                                                 |
| `aplicaciones`     | Aplicaciones         | Applications on the data of tables, and those published                      | `tablas`    |                                        |                                                 |
| `office`           | Office               | Editing Word, Excel and PowerPoint                                           |             |                                        | collabora                                       |
| `firmas`           | Firmas               | Asking for signatures and signing PDFs                                       |             |                                        |                                                 |
| `dibujos`          | Dibujos              | Excalidraw drawings                                                          |             |                                        |                                                 |
| `latex` \*         | LaTeX                | Writing and compiling                                                        |             |                                        | latex                                           |
| `calendario`       | Calendario           | Calendars, events, alerts, sharing                                           |             | `correo`, `proyectos`, `videollamadas` |                                                 |
| `chat`             | Chat                 | Conversations, groups, channels, encryption and copies                       |             | `proyectos`, `videollamadas`           |                                                 |
| `videollamadas` \* | Videollamadas        | Calls, planned calls and recordings                                          |             | `chat`, `calendario`                   | livekit, call-recorder                          |
| `correo` \*        | Correo               | Mail accounts of people                                                      |             | `calendario`                           | mail-sync                                       |
| `proyectos` \*     | Proyectos            | Projects, packages, Gantt, sprints, hours, reports, rules, imports           |             | all of the above                       |                                                 |
| `mesa`             | Mesa de ayuda        | Queues, portal, SLA                                                          | `proyectos` | `correo`                               |                                                 |
| `git` \*           | Git                  | Folders synchronized with GitHub or GitLab                                   |             |                                        |                                                 |
| `api`              | API REST             | `/api/v1`                                                                    |             |                                        |                                                 |
| `asistentes`       | Asistentes           | MCP                                                                          |             |                                        |                                                 |
| `inventario`       | Inventario           | Items, warehouses, stock and movements                                       |             |                                        |                                                 |
| `webdav`           | WebDAV               | The vault as a disk                                                          |             |                                        |                                                 |

\* Exists today as an extension.

- **Needs** is hard: turning on `aplicaciones` turns on `tablas`, and `tablas` cannot go off while `aplicaciones` is on. The screen
  says so before doing it.
- **Works better with** is soft: each works alone and shows less. A call without the chat has no conversation to come from, but it
  is started, planned and entered as today.
- **The federation is not a module.** It is about several installations, it is off unless the server sets `FEDERATION_MODE`, and it
  stays there. A module that is off answers another instance as "unavailable", which the protocol already has.

### The core

What is always there, with every other module off:

- Accounts, sign-in (LDAP, OAuth, SSO, second factor), roles, permissions, **organizations**.
- **Carpeta Personal**, **Compartido conmigo** and **Espacios de trabajo**: folders, Markdown notes, uploading, downloading,
  previewing (PDF, pictures, video, text, and Office as far as it is seen without Collabora), comments, versions, trash, moving,
  transferring, colours, sharing with people, organizations and by link.
- Search by name and by content.
- The bell, the notices by mail, and the live connection of the browser.
- What protects all of it: administration, audit, classification, encryption, antivirus, retention, quotas, backups, personal data.

Notes and search are in the core because the folders are of little use without them, and comments because they are part of sharing.

## 3. When something is on

One question, asked in one place on the server:

```
usable(person, module, place) =
      on for the installation
  and its service answers            (as today: it pauses and comes back by itself)
  and the modules it needs are usable
  and on for the organization of the place
  and the role of the person has its permission
```

The **place** is what decides the organization, and depends on what is touched:

| What                                               | Whose switch counts                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| A document of a workspace, a project, a channel    | The organization that owns it, wherever the person who opens it is from |
| A document of a Carpeta Personal                   | The organizations of its owner: any of them is enough                   |
| Mail, calls, assistants, API, WebDAV, own calendar | The organizations of the person: any of them is enough                  |
| Somebody with no organization                      | A switch of its own in each module, on by default                       |

An organization has what is on for one above it, as the projects do today. Being a system administrator passes every permission
but **not** the switches: off is off for everybody.

### Data

| Table                 | Change                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `app_plugin`          | New rows. Two columns: `scope` (`all`, `chosen`; default `all`) and `without_org` (default true)                 |
| `module_org`          | New: `module_id`, `org_id`, both with `on delete cascade`. Only counts when `scope = 'chosen'`                   |
| `project_org_enabled` | Copied to `module_org`. `proyectos` becomes `chosen` if it had rows. The table stays, unused, and is not deleted |

With `chosen` and no rows, nobody has it: that ends H7. A row is written for every module, so "missing means on" is only
there for a module of a later version.

### Permissions

Roles say who; switches say where. Modules without a key get one, `module.use`, to **create and change**. Reading what is shared with
one still goes by the sharing, so nobody loses sight of a document.

| New key                                                                                                | Who gets it in the migration                            |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `tables.use`, `apps.use`, `office.use`, `signatures.use`, `drawings.use`, `latex.use`, `discovery.use` | Every role that has `notes.read` today                  |
| `mcp.use`                                                                                              | Every role that has `api.use`: today one key opens both |
| `webdav.use`                                                                                           | Every role: today it asks for none                      |

- They are **added** to the ones asked for today (`notes.edit`, `files.upload`...), never put in their place. So the migration gives
  nobody anything new.
- A person without a role is checked in the phase that adds each key, before writing its migration.
- `mesa` goes by the roles of its project, as now.
- All of them enter `WITHIN_REACH` in the same change. Otherwise the Hub would stop managing whoever has them.

## 4. What off means

| Surface                                    | With the module off                                                                                  |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Window, desktop icon, menus, buttons, tabs | Not there. The place of the icon is remembered                                                       |
| Windows open at that moment                | Told by the live connection. What was not saved stays on the screen, to be copied; saving is refused |
| Server functions and routes                | Refused at the door, always with the same answer: `403`, `"code": "module_off"`                      |
| Assistants, REST                           | The tools are not listed; the routes answer the above                                                |
| Search, graph, bell                        | Nothing of it is found or drawn. Its notices are not shown, nor counted as unread                    |
| Public links (forms, applications, portal) | A page that says it is not available, with no more detail. They work again when it is on             |
| Background work                            | Stopped, except what is promised below                                                               |
| Administration                             | Only its switch                                                                                      |
| Its data                                   | **Stays, whole.** Counted in the space used, copied in the backups, exported with the personal data  |

**Documents of a module that is off** (`.tabla`, `.aplicacion`, `.excalidraw`, `.tex`, Office) are still files of the core: they are
listed, moved, shared, downloaded and thrown away. They open to be read where that needs no service, without editing. A signature
already on a PDF is part of the PDF and is always seen.

**What never stops**, because it protects somebody: deleting what retention said would be deleted, erasing a person or an
organization, transferring, encrypting and changing keys, backups, the audit, and withdrawing what was shared. A module that is
off is not a way to keep what should be gone.

### What it costs

A module that is off costs nothing that grows with their number, so an installation that uses one is not slowed down by a hundred:

- **Which are on** is one question to the database every 5 seconds, for all of them. For those chosen for some organizations, one more
  for each person who asks (Projects ask again, so whoever is put in their first one hears of it at once).
- **Background work** is in `server/module-loops.ts`: the code of a loop is not read until its module is on, and one look every 5 seconds
  serves all that wait. Turned off later, its loop ticks and does nothing until the next start. Calls start too when one was
  going on, for it to be ended.
- **In the browser** each window is a download of its own, made when it is opened.
- **Services** (Office, LaTeX, calls, email) are containers, and the app cannot stop them. `scripts/module-services.sh` stops those of
  the modules that are off and starts those of the ones that are on ([OPERATIONS.md](OPERATIONS.md#services-of-the-modules)).

At rest, nobody connected, in the test installation:

| The server by itself           | All off, before | All off, now | All on, now |
| ------------------------------ | --------------: | -----------: | ----------: |
| Transactions a minute          |             804 |          626 |       2,107 |
| Processor, milliseconds/minute |             629 |          502 |       1,243 |
| Memory of the container        |           94 MB |        90 MB |      115 MB |

What is left with all off is of the core: the index of the contents, notices, the queue of deletions. The four services that the script
stops held 625 MB. Two stay: the antivirus (1 GB) is of the core, and Grafeno (600 MB) also finds what is alike for the search.

Not solved: the texts in English are one download with those of every module, and the server keeps in memory what it once read.
`module-cost.test.ts` guards the first two.

**On coming back** it goes on from where it was and does not repeat the past: notices, reminders and repetitions that fell due while it
was off are passed over, not sent all at once. The clocks of the service desk do not count that time.

## 5. In the code

A registry, `src/domain/modules/catalog.ts`, with one declaration for each module. It is plain data, shared by server and browser:

```ts
{
  id: "tablas",
  name: "Tablas y formularios",
  functions: ["table"], // src/server/table.functions.ts
  routes: ["/api/v1/tables", "/f", "/formularios", "/forms"],
  tools: ["create_table", "query_table" /* … */],
  notices: ["form"],
  tables: ["data_*"],
}
```

The closest name decides: `organize` is of the core and `organize/recommendFolder` of the discovery. Later phases add what they
need and nothing before: its permission, its service, the documents it opens, and the functions that answer by themselves that it is off.

| Where                                                     | What reads it                                                                                |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `src/start.ts`                                            | The door: function or route → module → refused. Next to that of the light Hub                |
| `src/server/background.ts`                                | Starts the loops; each pass asks whether its module is on                                    |
| `src/mail-worker/`                                        | The same question, before synchronizing. Its heartbeat goes on, or it could not be turned on |
| `src/server/mcp/tools.ts`                                 | `extension` of each tool comes from the registry, with no tool without a module              |
| Search, graph, bell, calendar, chat cards                 | Ask before looking in another module                                                         |
| Taskbar, desktop, menus, windows, account, administration | `useModule(id)`, in place of the several ways of asking today                                |

The door knows the installation and the person. The organization of the place is asked where the document or the project is
already looked up (`share`, `workspace-access`, `projects/access`), because only there is it known.

**Modules do not import each other.** What one offers to another goes through a point of the core: today the projects have 35
imports of the chat and 36 of the calendar. An `eslint` rule starts by listing what there is and only refuses new ones; the list
gets shorter with each phase and none has to be cleared for a phase to ship.

Performance: what is on is kept 5 s in each process, as now, and changing it clears it. No request asks the database for more than
it does today.

## 6. How it is guaranteed

| Guard                         | What it does                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Inventory**                 | A test reads functions, routes, tools, loops, notices, windows, permissions and tables from the code. One with no module, or in two, fails    |
| **Nothing disappears**        | `tests/server/modules-start.json` keeps what there was. Taking something out fails until the same change says why in `DECIDED`                |
| **Everything on = as before** | Same tools, permissions for each role, routes and menus as in 1.0.0, compared with what was saved. The whole of the existing tests, unchanged |
| **Each one off**              | One run for each module: it is on nowhere, its functions refuse, its data does not change, and the tests of the others pass                   |
| **Only the core**             | The minimum: folders, notes, sharing, workspaces, organizations, search, trash                                                                |
| **Off and on again**          | With data inside: the same rows and files before and after, and no flood of notices                                                           |
| **Updating**                  | From the published 1.0.0, with data: accounts, documents, roles and what is on are the same                                                   |

The first two are built. The third is in part: what each tool asks for, what each role may do and which extensions start on are
compared; the menus are not. The inventory counts what can be counted. What is only interface (printing, a view of a board, a
shortcut) is held by the browser suites of `tests/e2e/`; the features that have none are in
[the inventory](MODULES-INVENTORY.md#what-has-no-test), and get it before their module is touched.

## 7. Phases

Each is released by itself, leaves Grafito whole and can wait for the next as long as needed. **Until phase 6 nothing is off
that was not off before.**

| Phase                                | What it brings                                                                                                                             | Ready when                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **0. Inventory** (done)              | The registry with every module declared and the guards. Nothing changes for anybody                                                        | A function with no module fails the tests; the pictures of 1.0.0 are saved                         |
| **1. One door** (done)               | The eight extensions go through it. H1, H2, H3, H9                                                                                         | Each of the eight, off, passes "each one off"                                                      |
| **2. Untying** (done)                | The live connection, the cleaning passes and the shared pieces of interface go to the core. Calls work without a conversation. H4, H5, H6  | With the routes of the chat refused, bell, calls and projects still arrive                         |
| **3. People's modules** (done)       | Switches for `calendario`, `chat`, `api`, `asistentes`, `webdav`; `mcp.use` and `webdav.use`                                               | The same, for the five. Phones, disks and assistants already connected go on without touching them |
| **4. Documents' modules** (done)     | `tablas`, `aplicaciones`, `office`, `firmas`, `dibujos`, `descubrimiento`, and `mesa` apart from `proyectos`, with their keys              | A document of each opens to be read with its module off; links come back                           |
| **5. By organization** (done)        | `scope`, `module_org`, and the choice in the administration. H7                                                                            | Two organizations with different modules, and a person in both                                     |
| **6. The minimum by default** (done) | Profiles, for **new** installations only: Núcleo, Colaboración, Completo. `docker-compose.core.yml` without the services that are not used | A new one starts with the core; one that updates changes nothing                                   |
| **7. The first of the ERP** (done)   | A new module made only with the registry, to prove the contract                                                                            | It touches no file of another module                                                               |

Order matters in one place: **2 goes before 3**, or turning the chat off would silence the bell.

### So that nothing breaks

- **Vínculos (H1).** Whoever turned it off still has it working, because the switch did nothing. The migration turns it on, and from
  then on it works.
- **Existing or new.** No migration turns anything off. What to start with is chosen when the first administrator is made, and only if there
  has never been an account. A restored backup has them, so it is never taken for new.
- **Containers.** `docker-compose.yml` does not change: giving its services a `profile` would leave them stopped on the next update of
  everybody. The small one is another file, as `docker-compose.lite.yml` is now.
- **Addresses.** No route, tool, permission or table is renamed. `/api/chat/stream` stays as another name of the new address, for
  the tabs still open.
- **Clients outside.** Scripts of the REST API, disks, assistants and other instances see no difference with everything on.
- **Going back.** Migrations only add. Turning the switch on undoes a problem of a module without going back in version. A previous
  version does not start on newer data, as today, so before updating there is a backup.
- **The light Hub** keeps its own list, and wins over the modules.
- **The tests** turn on everything at the start, so phase 6 does not change them.

### What phase 1 left

The door is `src/server/modules.ts`, asked by `src/start.ts` before any server function or address, with what the registry says:

- **A function** answers `{ ok: false, off: true, error }`, what the screens already understand. **An address** of `api`, `dav` or
  `wopi` answers 403 with `code: "module_off"`. Pages open Grafito as always.
- **`answers`** in the registry is what a module answers by itself while it is off: whether it is there, hanging up a call, the
  limits. A test calls every function of the eight with them off, and one that neither says no nor is in that list fails it.
- Another process or replica sees a switch within five seconds, as before.
- **Vínculos** off hides linking by hand and its panel, here and in what is shared. What was linked is kept, and stays in the graph.
  `[[Title]]` in a note is of the core and always works.
- **Correo** off neither brings nor sends mail. What was scheduled waits, and goes out when it is on again
  unless it is a day late, as always. Deleting what was to be deleted goes on.

Left for its phase: the service desk still reads its own mailbox with Correo off (4). Printing draws the Mermaid diagrams even with
the extension off, as it did.

### What phase 2 left

- **The live connection** is of the core: `GET /api/live` (`src/server/live-stream.ts`, `src/server/live-hub.ts`), and in the browser
  `src/app/live.ts`, which rings the bell. The chat, the calls and the projects listen there to their own (`onLive`). What only the
  chat understands (what is unread, opening what is encrypted) is `src/app/chat/live.ts`, that joins it. Whoever has no chat, by
  their role or because it is off, hears the rest. `/api/chat/stream` answers the same, for the tabs that were open.
- **The tidying** is three passes, each with its own turn: the chat's, the bell's (`notices-tidy`) and the projects' (`work-tidy`,
  with the days of the sprints). One that fails does not hold the others.
- **The shared pieces** (`Sure`, `Avatar`, `Formatted`) are in `src/components/ui/`. A test says what the rest of the interface may
  take from the chat: its window, how to open it, and what sends something to it.
- **Calls** start, ring and end with the chat off. From a conversation they do not start, and one that was going on ends without
  writing in it.
- `src/server/switches.ts` is what is on, and nothing else, so any part can ask without loading the services of the extensions.

### What phase 3 left

**Calendario**, **Chat**, **API REST**, **Asistentes (MCP)** and **WebDAV** are in **Extensiones**, all on.

- **`opens`** in the registry is the permission without which a module cannot be used. While it is off **nobody has that permission**,
  administrators included: `server/profile.ts` takes it out where permissions are read. So it is gone at once from everything that
  already asked for it: icons, buttons, uploads, the conversation of a project, the events of a table, what other instances hear. The
  role is not touched, and `off` in the profile says what it has and cannot use now.
- **`over`** is what goes through a module although it gives what is of others: all of `/api/v1`, and the assistants of whoever comes
  from another instance (`/api/federation/mcp`).
- **Permissions.** `mcp.use` went to every role with `api.use`, and `webdav.use` to every role except those of other instances, which
  cannot have it nor a password or token to open a disk. **A role made afterwards has to be given them.**
- **Tokens** are made by whoever has the API or the assistants in their role, only for what is on. WebDAV alone does not give them: a
  token gets in without the second factor. They are always seen and revoked.
- **The bell** neither shows, counts nor makes notices of a module that is off, of any of the thirteen. Those there were are kept.
- **Alerts of the calendar** that fall due while it is off go by without being sent. What of the scheduled mail did not go out is still
  told: it came with them.
- **Rules of the projects** that write in the chat skip that and do the rest.
- **Another instance** gets "unavailable" for the calendar, not "refused", so it does not take it as withdrawn.
- **The chat** goes on deleting what is past what is kept.

### What phase 4 left

**Tablas**, **Aplicaciones**, **Office**, **Firmas**, **Dibujos**, **Descubrimiento** and **Mesa de ayuda** are in **Extensiones**,
all on. Migration `0137_document_modules.sql`.

- **Permissions.** Seven, in the group **Herramientas**: `tables.use`, `apps.use`, `office.use`, `signatures.use`, `drawings.use`,
  `latex.use` and `discovery.use`. They went to every role with `notes.read`, those of other instances too, so nobody loses anything.
  They are asked for **besides** the ones there were, and only to create and change: whoever does not have one opens the
  document to read it. **A role made afterwards has to be given them.**
- **Off, a document opens to be read.** A table, an application, a drawing and a `.tex` are seen as by somebody who cannot change them,
  also in a window that was open. An Office file needs its editor to be seen, so it shows its name and can be downloaded, as when
  Collabora is not there; an editor that was open does not save. A PDF is seen as it is, with the signatures that were stamped in it.
- **Aplicaciones** needs **Tablas**: with Tablas off it is off too, and the administration says why.
- **What is out** (a form, an application, the portal of a queue) says it is not available, and is the same link when it is on again.
  Withdrawing it is always possible, off or without the permission, and so is declining a signature.
- **LaTeX** off is still only its compiler, as before: the source is read, changed and saved. `latex.use` is for creating and
  changing one.
- **Descubrimiento** off leaves the search of always. What was followed and the smart spaces are kept.
- **Mesa de ayuda** has no permission: it goes by the roles of the project. Off, the **Soporte** tab, the portal and its mailbox stop, and
  the projects go on. `desk_pause` keeps since when and until when it was off, by itself or with Proyectos, and
  the clocks leave that time out. The mail that arrived meanwhile becomes tickets when it is on again.
- **With Correo off** the service desk no longer reads its mailbox (it was left from phase 1). Its answers go on going out, as before.

Found and left as it was: whoever only reads a table sees the public link of its form, and **Rellenar**, which refuses.

Left from phase 3, as it was: the REST API does not look at `api.use` once a token is made, so taking it from a role does not stop the
tokens it had; turning the API off, or revoking them, does. Changing it could break programs that work today.

### What phase 5 left

In **Extensiones**, each one says which organizations have it: all, as before, or only some with those below them, and whether
whoever is in none has it too. Migration `0138_modules_by_org.sql`; nothing changes until somebody chooses.

- **Whose it is.** A workspace and a Carpeta Personal have an owner in the database, and that is enough to know the place of a
  document: `module_open(module, owner)`. `placed` in the registry says which modules go by it; the others go by the person. Asked
  for all, nothing more is read from the database; chosen, the answer is kept five seconds.
- **For a person**, a module their organizations do not have is as off: its permission is gone (`closedKeys`), and with it its
  windows, functions, notices, assistants, disks and tokens. They are not found in its lists of people either.
- **For a document**, the role still says who may, and the place whether it can be: `profileAt`. The browser knows by each share
  (`closed` of `sharedWithMe`), so what it offers is what the server allows.
- **Proyectos** keeps what the choice always meant: where new ones are made. Those there are go on for whoever is in them, and somebody put
  in one has the window at once. It is hidden only from whoever is in no project and in no organization with them, unless they set the projects up.
  What **Administración → Proyectos → Organizaciones** says is this same choice, with the permission it had.
- **Mesa de ayuda** goes by the organization of the project.
- **H7** is gone: with the only one chosen deleted it is for none, and both screens say so.
- **What waits**: mail is not brought nor sent, folders are not synchronized with Git, and alerts of the calendar go by unsent, for whoever
  goes without. It goes on when they have it again.

Left as it is:

- The copy of the vaults in Grafeno and the profiles of the discovery are made for everybody: it is only who may look that changes.
- The clocks of the service desk stop when it is off for all. In one organization that goes without it, they go on counting.
- A channel of the chat is seen by those of its organization who have the chat.

### What phase 6 left

A new installation starts with **Núcleo** unless something else is chosen in **Primera vez**. There is no migration.

| Start            | What is on                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| **Núcleo**       | Only the core                                                                                       |
| **Colaboración** | `calendario`, `chat`, `videollamadas`, `tablas`, `office`, `firmas`, `vinculos` and `mermaid`       |
| **Completo**     | All of them. More than what a new one had before: Correo, Proyectos and Git, which started off, too |

- They are in `src/domain/modules/starts.ts`. A start is only a first choice: it is not kept, and each module goes on by itself.
- `docker-compose.core.yml` goes on top of `docker-compose.yml` and leaves out `collabora`, `latex`, `livekit`, `call-recorder` and
  `mail-sync`. **Grafeno stays**: it is of the core, and it is what has the documents ready if Grafo is turned on.
- The guard **Only the core** is built: `modules.e2e.mjs` goes through folders, notes, sharing and search with all of them off.
- Until its administrator is made everything is on, but there is nobody to use it.

### What phase 7 left

**Inventario**: the items of an organization, its warehouses, what there is in each and every movement. Migration `0139_stock.sql`; off,
and only administrators have its permissions (`stock.use`, `stock.move`, `stock.manage`).

- **Why it is not a table.** What there is has to add up when two people take the same thing at once. Only a movement changes it, one
  after another for each item, and none leaves less than nothing. Movements are not changed nor deleted: a mistake is put right with
  another one, or with a count.
- **Whose it is.** Everything has its organization. A person sees that of theirs, if they have the module; administrators, that of all.
- **What it takes from the core**: people, organizations, roles, the log, the bell (whoever has `stock.manage` hears that an item is
  below its minimum), the personal data and the backup. An organization with movements is not deleted.
- **It touches no file of another module.** The desktop learnt once to open the window of any module (`domain/modules/windows.ts`,
  `app/module-windows.ts`), so the next one adds its line there and nothing else of the desktop changes.

- **Federation.** Its three permissions are out of reach of a Hub, as every new one until somebody decides otherwise: it neither gives
  them nor changes whoever has them.

### Families

A module can be `within` another one: **Salud** and **Admisión** are the first ([HIS-DESIGN.md](HIS-DESIGN.md)). It also `needs` it, so
with the parent off it does nothing, and **Extensiones** shows it under it. The family has one icon, and each part adds to its
window for whoever has its permission: a section, or something in one that is there.

What the next one touches of the core: its entry in the registry, its line in those two files, its permissions
(`domain/permissions.ts`), its notices (`domain/notices.ts` and the icon in the bell), its part of the personal data, what stops an
organization from being deleted, and its texts. The rest is its own: `server/<name>.functions.ts`, `server/<name>/`,
`components/<name>/`, `routes/<name>.tsx`, its migration and its tests.

Not made: costs and prices, serial numbers and batches, orders to suppliers, importing from a file, and tools for assistants and the
REST API.

### The window of a module

Made for **Salud** and for those that come (`components/modules/`):

- It takes the whole width, and so do its forms: the fields of a part share each line (`ROW` in `fields.tsx`), and no limit of width leaves a side empty. The menu on the left folds, and is remembered.
- Tabs on top (`TabStrip`, `tabs.ts`): one click in the menu looks, in a tab the next click uses again; a double click keeps it. Closing
  one goes back to the one before. They are there after reading the page again, without the names of what they show.
- Lists are tables (`DataTable`, `use-columns.ts`): the columns are chosen and ordered, and kept in the browser. A click selects,
  and a double click or Enter opens. There are no buttons in a table: what is done with the one selected is in a bar over it (`Bar`), which is
  always there so that the rows do not move.
- Something new is made in the place of the list, not in a dialog (`FormPage`): its head and its buttons stay in sight and only what is between
  moves. Going back, Escape, closing the tab or the window asks only when something written would be lost. The focus goes back to where it was.
- A module has no calendar of its own. What it has on days is shown in **Calendario**, with its own box, only while the module is on and
  for whoever may see it; the module keeps its table and its forms.
- What there is to say of something goes in tabs inside of it (`Panes.tsx`), and not one part under another. On top there is only its name.
- Each field has its name in sight and what is wrong next to it (`fields.tsx`). A date is written day, month and year, and said in words below.
- What is chosen from a list is found by writing (`Pick`), and whoever may makes another right there.
- What there is opens in its form, which is changed right there by whoever may. Colours are those of the theme.

## 8. New modules of the ERP

What a new one (stock, purchases, invoicing, staff...) must bring. Which ones, and in what order, is not decided here. The hospital information system has [its own design](HIS-DESIGN.md).

1. Its declaration, off by default, with its permission given to no role but the administrator's.
2. Its tables with its own prefix. People, organizations and documents are **those of the core**: it points to them, it does not
   copy them.
3. An organization in everything it keeps, so the switch by organization works from the first day.
4. What it does with its data on erasing a person, on erasing an organization, in the backup and in the personal data.
5. Other modules only through the core: a notice, an event in the calendar, a task, a document, a card. If the other is off, it
   goes on without it.
6. Its tests of off, and of off and on again.

Before writing one, look at whether `tablas` with `aplicaciones` and the rules of the projects are enough. For many lists they are.

### Later: installed and turned on, apart

Not decided nor started. Today every module comes with Grafito and is on or off, so one that nobody wants is still listed in
**Extensiones**, and its permissions in the roles. Proposed on 2026-12-31:

- **A state before the switch**: a module is installed or not. One that is not is nowhere: not in **Extensiones**, the roles, the menus nor
  **Nuevo**. Installed, an administrator turns it on and off as today.
- **A command on the server** to list, install and remove modules. Installing one brings those it needs, and downloads and starts its
  containers. Removing one stops them and keeps its data; deleting the data would be another order, asked twice.
- **By default** the core and the graph. A line in `.env` says what a new installation starts with, and after that the command decides.
- **One that updates** keeps what it has on or has data in. A module that is new in a version comes not installed.
- **What it saves** is in the containers. Measured on 2026-12-31: the image takes 505 MB, of which Grafito with all its modules is about 100
  and Salud less than 1; Office takes 1.9 GB and LaTeX 4 GB. So the code of the modules stays in the one image.
- **Left aside**: two editions, which would save some tens of MB and double what is tested and published; and a package for each module, which
  needs the shared tables separated (the calendar and the mail, the notices and the chat), versions that go together and signed packages. It
  would make sense if others wrote modules. The state above is needed for it too.

## 9. Decisions

| #   | Question                                                 | Taken                                            | Why                                                                               |
| --- | -------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| D1  | Separate programs, or one with switches?                 | One                                              | One backup, one update, one sign-in. Separating would break what they share today |
| D2  | Use the federation for this?                             | No                                               | It joins installations with their own data; it does not divide one                |
| D3  | Are notes in the core?                                   | Yes                                              | A folder, a shared document and a workspace are made of them                      |
| D4  | And the calendar and the chat?                           | No, modules                                      | The minimum asked for is folders, sharing, workspaces and organizations           |
| D5  | Do documents of a module that is off disappear?          | No, they open to be read                         | Hiding them looks like losing them                                                |
| D6  | Whose switch counts for a shared document?               | That of whoever owns it                          | The same document cannot be a table for some and not for others                   |
| D7  | Can an administrator of an organization turn modules on? | Not in this version: only a system administrator | It spends services of everybody                                                   |
| D8  | Do system administrators pass the switches?              | No                                               | They would not see what the rest sees                                             |
| D9  | Can one be uninstalled, deleting its data?               | Not in this version                              | Off is always undone; deleting is not                                             |
| D10 | Can the Hub turn modules on in its nodes?                | Not in this version                              | It would be another delegated capability, with its own review                     |

## 10. Risks

| Risk                                                             | What is done                                                                  |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Something shared by two modules goes off with one of them        | "Each one off" runs all the other tests. H4 and H5 are two found by reading   |
| A place shows data of a module that is off (search, graph, bell) | They are listed in section 4, and each has its test in every module           |
| Permissions given or lost in a migration                         | What each role may do is compared before and after, on a copy of real data    |
| Too many switches for whoever runs it                            | Profiles, and only what is on is seen in the administration                   |
| It takes long and stops halfway                                  | Each phase is useful alone, and with everything on it is the Grafito of today |

**Not verified:** the findings of section 1 come from reading the code. The memory each profile saves is not measured,
nor what a person without a role can do today in WebDAV.
