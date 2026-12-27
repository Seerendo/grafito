# Updates between instances: design of Phase 12

> **Status: built. 12.1 and 12.2 on 2026-12-26; 12.3, the Hub looking at GitHub, on 2026-12-27.** It follows
> [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and stands on its operations (Phase 4) and policies (Phase 5). What was built, and where it
> differs, is in [section 12](#12-what-was-built). The marks **New** and **Modify** describe commit `932ebd5`, before it.

The Hub asks an instance to move to a version, before a date. The administrator of the instance says yes and chooses when. Grafito
reminds them, tells the people, checks what it can before, and the Hub sees who is up to date. **Whoever applies it is still a
person, at the server of the instance.**

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                         | It does not                                                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Ask one or several instances for a version, with a date         | Apply it, restart anything, or touch Docker, images or volumes                           |
| Let the instance accept, choose the moment, change it or refuse | Impose it. Time passing is not a yes                                                     |
| Say what is missing before: the copy, space, a call going on    | Make the copy, or replace [the steps of the README](../README.md#updating-and-migrating) |
| Tell the people of the instance that it will stop               | Close their sessions or keep them out                                                    |
| Tell the Hub: asked, planned, done, late                        | Prove it: it is the word of the instance, as with policies                               |
| Refuse to start an older Grafito over newer data                | Undo a migration                                                                         |

## 2. What there is today

| Part                         | Where                                                                                                     | For this phase                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The version of an instance   | `APP_VERSION` in `src/server/version.ts`. It travels in each heartbeat (`software`), and the Hub shows it | **Modify**: it is not enough ([3.1](#31-the-version-does-not-tell-builds-apart)) |
| A minimum version, as a rule | `version.min` in `src/domain/federation/policies.ts`                                                      | Reused: it checks and asks for nothing                                           |
| Commands with approval       | `src/domain/federation/operations.ts`, `src/server/federation/inbox.ts`                                   | Reused, with one more command                                                    |
| Last copies and their check  | `readBackups` in `src/server/measure.ts`                                                                  | Reused                                                                           |
| Migrations, at each start    | `applyPostgresMigrations` in `src/lib/db.ts`, `pendingMigrations` in `scripts/migration-plan.mjs`         | **Modify** ([3.2](#32-an-older-grafito-starts-over-newer-data))                  |
| Releases                     | `release.yml` (a draft with the archive and its checksum) and `images.yml` (images, for each tag)         | **Modify**: the digests ([5](#5-which-version-and-from-where))                   |
| How to update and go back    | [README](../README.md#updating-and-migrating)                                                             | Linked, never copied by the Hub                                                  |

## 3. What was found while looking

### 3.1 The version does not tell builds apart

`package.json` has said `0.1.1` since 2026-12-16, and there are more than 160 commits after that release. An instance that follows
`main` says the same version before and after each update, so the Hub cannot know whether it was done. Besides, **no release
includes the federation yet**: `v0.1.1` has none of its files, and its migrations end at `0059`, when there are 101 now.

- The heartbeat would also carry the name of the last migration that the build knows (**New**, optional: a Hub of before ignores
  it). It tells which one is older, needs nothing when building, and is what decides whether one may go back.
- An instance is asked for a **released** version. To follow `main` stays possible, and is shown as "after 0.2.0".
- So the phase is only useful **from the next release on**, whatever its number.

### 3.2 An older Grafito starts over newer data

`pendingMigrations` looks for what the database lacks. What the database has and the build does not know is not looked at: an older
version starts, and writes over tables that a newer one changed. The README warns of it, and nothing stops it.

At the start, if `_migrations` holds a name that the build does not know, **Grafito would not start**, and its log would say which
version is needed and where the steps are. No migration was ever renamed or deleted in this repository, and a test would keep it
so. It covers every installation, with or without federation, but only from the version that includes it: `0.1.1` and before will go
on starting over newer data.

## 4. The request and the plan

```mermaid
sequenceDiagram
  autonumber
  participant H as Hub
  participant N as Instance
  participant P as Its administrator
  H->>N: updates.request: version 0.2.0, before 15 January
  N->>P: The bell: it waits for approval
  P->>N: Yes, on Saturday at 22:00
  N->>H: With the heartbeat: planned, Saturday 22:00
  Note over N,P: The day before: the people are told, and what is missing is shown
  P->>P: Copy, new version, start (at the server)
  N->>H: The first heartbeat of the new version: done
```

### 4.1 The request

One command, `updates.request` (**New**), behind `federation.updates.request` (**New**), that nobody has until the local
administrator delegates it. **Its approval cannot be taken away.** It carries three things and no more:

| Field     | Shape                                     | Refused by the instance when                                         |
| --------- | ----------------------------------------- | -------------------------------------------------------------------- |
| `version` | Three numbers, `0.2.0`                    | It is not above the one that runs: **going back is never asked for** |
| `before`  | A date, from tomorrow to a year from now  | It is past                                                           |
| `urgent`  | Yes or no: it corrects a security problem | —                                                                    |

No free text, address, digest nor command: a sentence of the Hub beside a terminal is the easiest way to have somebody run something.
What the screen explains is written by the instance itself.

### 4.2 The plan

Approving asks for the day and the hour, and leaves a **plan** (**New**, a table with one row). It belongs to the instance: its
administrator changes it or drops it whenever they like, and the Hub sees that. A second request does not touch the plan until it is
approved too.

| State     | When                                                |
| --------- | --------------------------------------------------- |
| `planned` | There is a day                                      |
| `late`    | It passed, and the version is still the old one     |
| `done`    | The build that runs is that version, or a later one |
| `dropped` | The administrator took it away                      |

It travels with the heartbeat, only while the capability is delegated. The time travels as an instant, and each screen shows it in the
time zone of whoever looks.

### 4.3 Before, and at the hour

- **A list of what is missing**, from what Grafito already measures: a good copy of the database and of the files less than 24 hours
  old, the last check, free space, and calls or recordings going on. What is not known says so, and is not a yes.
- **The people are told** with a strip on the desktop, from the day before: "Grafito se detendrá el sábado a las 22:00 para
  actualizarse". Nobody is thrown out.
- **The administrators** get the bell the day before and at the hour, and the link to the steps of the README. The only thing put
  into them is the number of the version, once its shape is checked.
- After the start with the new version the strip goes away by itself. If the administrator updated without the plan, it is done too.

## 5. Which version, and from where

**Who says that there is a new one.** Today, whoever reads the page of the releases. Grafito could look at it once a day:

| Way                         | For                                                    | Against                                             | Verdict                    |
| --------------------------- | ------------------------------------------------------ | --------------------------------------------------- | -------------------------- |
| Somebody writes the number  | Nothing leaves the installation                        | Somebody has to remember                            | Always there               |
| **The Hub looks at GitHub** | One question a day for all; the others need no way out | GitHub learns the address of the Hub                | **Recommended**, off first |
| Each instance looks         | Works without a Hub                                    | Every institution tells GitHub that it runs Grafito | No                         |

It would ask one fixed address, without a key nor anything of the installation, and only take from the answer the number and the
date. It fails in silence: a limit of 60 questions an hour for each address is far away.

**That it is the true one.** The instance gets it from where its own `.env` or its `git` say, never from where the Hub says. To check
it:

- Today: the archive has a `.sha256` beside it, that whoever changed the archive could change too. The images can be asked for by digest
  (that of `0.1.1` was read from the registry without a key), but **no digest is published anywhere**.
- `images.yml` would add to the draft of the release a file with the digest of each image (**New**), and the README would say how to
  ask for them by digest.
- GitHub can close a release when it is published: its tag and files no longer change, and it gets a
  [signed attestation](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases), that
  [`gh release verify`](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)
  checks. The file with the digests would be covered. It is a setting of the repository, off for `v0.1.1`: **the owner turns it on**.

## 6. An agent that applies them

The general design left it as a separate project, only if justified. It was looked at again, and **it is not recommended**:

- It needs to give orders to Docker, and that is
  [the same as being root on the server](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html). Today no container of Grafito has it.
  With an agent, whoever took the Hub could reach the servers of all the institutions, and not only what they delegated.
- What is hard is not the download. It is a copy that is known to restore, and going back with the data when it fails: both need
  somebody who decides.
- The best known tool for it, Watchtower, [was archived in December 2025](https://linuxiac.com/docker-update-tool-watchtower-reaches-end-of-maintenance/).

If it is ever wanted: a program of the server and not a container, installed by the local administrator, that asks its own Grafito for
the plan, knows only "copy, check, this version by digest, start, check", and never takes an order from the Hub.

## 7. What is kept

| Where    | What                                                           | How long                              |
| -------- | -------------------------------------------------------------- | ------------------------------------- |
| Instance | One plan: version, day, who approved it, state                 | Until the next one                    |
| Instance | The request in its inbox, and its trace in the audit           | As the other commands                 |
| Hub      | The request; the plan of each instance: version, day and state | 90 days; the last plan, with the node |
| Hub      | The newest release known and when it was looked at             | Until the next look                   |

## 8. Threats

| Threat                                                    | What stops it                                                                                  | What remains                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **A taken Hub wants to run something at an instance**     | Nothing is run. Three fields with a closed shape, no text                                      | It may ask for an update that nobody needs                                      |
| It asks for an old version, with known holes              | It is refused if it is not above the one that runs                                             | One above, but not the last                                                     |
| It asks for a version that does not exist, or a false one | It says only the number; the instance gets it from its own source                              | If that source is taken: the digests and the attestation, if they are looked at |
| Hurrying with "urgent"                                    | It changes the colour and nothing else: neither the approval nor the steps                     | The trust in whoever asks                                                       |
| Knowing which institutions are behind, and when they stop | The Hub already has the version. The day, only with the capability; it is in no other instance | Whoever takes the Hub reads it                                                  |
| Losing data by going back                                 | Grafito does not start over newer data; the steps go back with the copy                        | Versions of before this one, and whoever erases by hand                         |
| The guard leaves somebody without Grafito                 | Only with a migration it does not know. It says what to do, and touches nothing                | Whoever used a build of their own, with migrations of their own                 |
| Many requests                                             | One plan; the limits of the operations                                                         | —                                                                               |

## 9. Tests

1. A build over a database with one unknown migration does not start, changes nothing, and says why. With the same or fewer, it starts.
2. No migration of the last release is missing nor changed its name.
3. Without the capability, `updates.request` is refused. With it, it always waits for approval, also if the delegation says otherwise.
4. Refused: the same version, one below, a past date, one field more, a version that is not three numbers.
5. Approved with a day, the Hub shows it at the next heartbeat. Moved, dropped and late are seen too.
6. Starting the new version ends the plan and the strip. Asked twice, or with the answer lost, there is one plan.
7. The list says "not known" without backups reported, and does not pass for good.
8. People see the strip from the day before, in both languages and at 375 px; who has no administration gets no button.
9. The Hub does not ask GitHub until it is turned on. With GitHub off, or answering anything, nothing breaks and nothing strange is shown.
10. **No process is started and no socket of Docker is used**: a test looks for it in the code of the phase.
11. On the bench, C with the image of before goes to the new one by the steps of the README: planned, stopped, started, done at the Hub. An instance of
    before neither gets the request nor breaks.

And without federation nothing changes but the guard of the start.

## 10. In which order

| Part | What                                                                            | Size | Needs                        |
| ---- | ------------------------------------------------------------------------------- | ---- | ---------------------------- |
| 12.1 | The guard at the start, and the digests in the releases. For every installation | S    | —                            |
| 12.2 | Asking, the plan, the list, telling the people, and what the Hub sees           | M    | 12.1, for the last migration |
| 12.3 | The Hub looks for new versions                                                  | S    | 12.2                         |

12.1 is worth having by itself: the sooner a release includes it, the fewer versions are left without the guard. For 12.2 to be used
between real instances a release with the federation has to be published, and that is another decision.

## 11. Decisions for the owner

| #   | Question                                                               | Recommendation                                                                                     |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| L1  | Does a person go on applying the updates, without an agent?            | Yes. An agent would give the Hub a way to the servers of everybody                                 |
| L2  | Does an older Grafito refuse to start over newer data?                 | Yes, for everybody. The price: going back without the copy, that seemed to work, stops working     |
| L3  | Is the approval always asked for, also when it is urgent?              | Yes                                                                                                |
| L4  | May the Hub write a message with the request?                          | No. For that there are the chat and the mail                                                       |
| L5  | May the Hub look at GitHub once a day?                                 | Yes, off until its administrator turns it on                                                       |
| L6  | Close the releases when they are published, in the settings of GitHub? | Yes. Only the owner can do it. A mistake in a published release is then corrected with another one |
| L7  | Does the plan exist without federation, for one installation alone?    | Not now: standalone stays as it is. It could be given later without redoing anything               |
| L8  | Build the three parts?                                                 | 12.1 and 12.2. 12.3 may wait                                                                       |

L1 to L8 were taken as recommended.

## 12. What was built

**12.1, for every installation**

- `refuseNewerData` (`scripts/migration-plan.mjs`): `src/lib/db.ts` and `scripts/migrate.mjs` ask it before applying anything. The mail
  process ends with the reason in its log. The application answers 503 to everything, with a page that sends to that log, and starts
  none of its background work (`src/start.ts`).
- `tests/scripts/migrations.txt` has the names there were: a test fails if one is missing or changed.
- `images.yml` adds `grafito-<version>.images.yml` to the draft of the release: a compose file with each image by its digest.

**12.2**

- `updates.request` and its rules: `src/domain/federation/updates.ts`; the plan: `src/server/federation/updates.ts`, migration `0102`.
- The heartbeat carries the last migration, always, and the plan, only while the capability is delegated. When it stops being so, the
  Hub forgets the plan and the instance does not.
- The day of the approval is of whoever approves: a request that brings one is refused.
- The strip shows from 24 hours before until one after. It can be closed, and moving the day shows it again.
- The Hub says of an instance whether its build is older or newer than its own, when both tell their last migration.

**12.3**

- `src/server/federation/releases.ts` asks `https://api.github.com/repos/Seerendo/grafito/releases/latest`, once a day and in one replica.
  It sends no key, no version and no name of the installation, follows no redirect, waits 10 seconds and reads up to 1 MB.
- Of the answer only `v` with three numbers, and its date, of a release that is not a draft nor a trial. Anything else counts as no
  answer: what was known stays, and the screen says that GitHub did not answer.
- It is off until who manages the federation turns it on, which is written in the record; then it asks at once. Turned off, it forgets.
- The bell rings once for each version above the Hub's own, for who manages the federation. In **Actualizaciones** the version is
  already written, the instances that lack it say so, and it links to its page in GitHub.
- It asks no instance for anything: that is still a person's click. It keeps the last answer in `app_setting`, without a migration.

**What remains.** Versions of before this one do not have the guard. "Done" is the word of the instance. The file with the digests is made by the next release: its script is tested, and the job
has not run yet.
