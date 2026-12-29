# Projects REST API

This is the REST API of Projects & Tracker. It reads and changes projects and work packages.

All routes are under `/api/v1`. The examples use `https://grafito.example` as the address and a
personal token in `$GRAFITO_TOKEN`:

```sh
export GRAFITO_TOKEN=gft_...
```

## Access

- Send a personal token as `Authorization: Bearer $GRAFITO_TOKEN`. Make it in Account → API, with
  the REST surface. A browser session of the same site also works.
- The extension «Proyectos» must be on. If it is off, every route answers `403`.
- The role of the caller needs `projects.use`. Without it, every route answers `403`.
- Inside a project, the role of the caller decides the rest: read (1), work (2) or manage (3).
- A read-only token can only use `GET`. Any other method answers `403` with
  `"Este token es de solo lectura."`.
- Something that does not exist and something the caller does not reach give the same `404`. This
  is true for projects, packages, relations and documents. A reserved package is not there for who
  is not in it.
- When a system administrator reads a project that nobody gave them, the audit log keeps a note.

## Limit

Each person may make **300 requests a minute** to these routes. All their tokens and sessions count
together. Past the limit, the answer is `429` with `Retry-After: 60` and `"code": "limit"`.

## Errors

Errors are JSON. `error` is a sentence in Spanish. Errors of the projects also carry `code` and
`fields`:

```json
{
  "error": "La petición tiene algo que corregir.",
  "code": "invalid",
  "fields": [{ "field": "status", "message": "Ese campo no existe o no se cambia por aquí." }]
}
```

| Status | `code`      | When                                                                   |
| ------ | ----------- | ---------------------------------------------------------------------- |
| 400    | `invalid`   | A bad body or parameter. An unknown field or parameter is also a 400   |
| 401    |             | No token, or a token that is not valid                                 |
| 403    | `forbidden` | The extension is off, or the role in the project does not allow it     |
| 403    |             | No `projects.use`, or a read-only token on a write                     |
| 404    | `missing`   | Not there, or not reachable                                            |
| 409    | `conflict`  | Somebody changed the same field first, or an `id` that is already used |
| 428    | `version`   | A change without a version                                             |
| 429    | `limit`     | Too many requests this minute                                          |

## Versions

Projects and packages have a `version`. It goes up with each change.

- Answers about one project or one package carry it as `ETag: "3"`.
- A change (`PATCH`, and a transition) needs the version it was made on. Send `version` in the body
  or the header `If-Match: "3"`. If both are sent, they must be the same.
- Without a version, the answer is `428`.
- A package keeps changes by others to other fields. If somebody changed the same field after your
  version, the answer is `409`. A project answers `409` to any change after your version.

## Pages

`GET /api/v1/work-packages` gives 50 packages, or `limit` (up to 200). If there are more, `next`
is a text. Send it back as `after`, with the same filters, to get the next page. On the last page,
`next` is `null`. Pages do not miss or repeat a package.

## Repeats

`POST /api/v1/work-packages` accepts an `id` made by the client, a UUID. Send the same request again
with the same `id`, and you get the same package (`200` instead of `201`). It does not make another
one, use a number or tell anybody again. This is safe also when two requests arrive at once. If
that `id` is already used for anything else, the answer is `409` and nothing more.

## Projects

### `GET /api/v1/projects`

The projects the caller reaches.

| Parameter   | Meaning                                                                         |
| ----------- | ------------------------------------------------------------------------------- |
| `q`         | Part of the name or the code                                                    |
| `archived`  | `true`: the archived ones instead of the open ones                              |
| `templates` | `true`: the templates instead of the projects                                   |
| `all`       | `false`: only those they are in, for a system administrator, who gets every one |

Answer: `{ "projects": [...], "more": false }`. `more` is `true` when there are more than 500.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" "https://grafito.example/api/v1/projects?q=web"
```

### `POST /api/v1/projects`

Makes a project. The caller needs `projects.create` and then manages it: as its
first member, or, a system administrator, without being in it.

| Field        | Required | Meaning                                       |
| ------------ | -------- | --------------------------------------------- |
| `name`       | yes      | Up to 160 characters                          |
| `code`       | yes      | Up to 10 characters, made upper case          |
| `orgId`      | yes      | The organization                              |
| `kind`       | no       | `project` (default), `program` or `portfolio` |
| `parentId`   | no       | A project the caller manages                  |
| `templateId` | no       | A template to start from                      |
| `template`   | no       | `true` to make a template                     |

Answer: `201` and `{ "project": {...} }`.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Web","code":"WEB","orgId":"org-1"}' https://grafito.example/api/v1/projects
```

### `GET /api/v1/projects/:ref`

One project, by id or code (also an old code). With its members and the projects inside it that the
caller reaches.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" https://grafito.example/api/v1/projects/WEB
```

### `PATCH /api/v1/projects/:ref`

Changes a project. Only who manages it. The body may have `name`, `code`, `kind`, `orgId`,
`parentId`, `description`, `goals`, `scope`, `stateId`, `priorityId`, `leadId`, `visibility`
(`members` or `org`), `classification`, `startDate`, `endDate`, `labels` and `version`.

```sh
curl -X PATCH -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -H 'If-Match: "4"' -d '{"endDate":"2027-03-31"}' https://grafito.example/api/v1/projects/WEB
```

### `GET /api/v1/projects/:ref/members`

`members`: who was given the project (people, teams and organizations), with their role. `people`:
every person who takes part through them. Members are changed in the interface.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" https://grafito.example/api/v1/projects/WEB/members
```

## Work packages

### `GET /api/v1/work-packages`

The packages the caller reaches. Without `project`, those of every open project given to them. Of
one project, in the order of its board; of several, the last changed first.

Each filter takes one value or several separated by commas. `me` is the caller. `none` is nobody.

| Parameter     | Meaning                                                                |
| ------------- | ---------------------------------------------------------------------- |
| `project`     | Ids or codes. It can also be repeated                                  |
| `inside`      | `1` or `true`: also the projects inside those                          |
| `assignee`    | Ids of people, `me` or `none`                                          |
| `responsible` | Ids of people, `me` or `none`                                          |
| `author`      | Ids of people or `me`                                                  |
| `team`        | Ids of teams                                                           |
| `type`        | Ids of types, like `task`                                              |
| `status`      | Ids of states, like `status-doing`                                     |
| `priority`    | Ids of priorities or `none`                                            |
| `closed`      | `false` (default): open ones. `true`: closed ones. `all`: both         |
| `late`        | `true` or `false`                                                      |
| `blocked`     | `true` or `false`: an open package that blocks it                      |
| `q`           | Part of the title, or a reference like `WEB-0042`                      |
| `sort`        | Up to 3 fields; `-` in front is descending: `due,-updatedAt`           |
| `after`       | `next` of the page before                                              |
| `limit`       | 1 to 200; 50 by default                                                |
| `today`       | The caller's day, `YYYY-MM-DD`, for «late». Without it, the day in UTC |

The fields of `sort` are `position`, `ref`, `title`, `type`, `project`, `status`, `priority`,
`severity`, `assignee`, `responsible`, `startDate`, `endDate`, `deadline`, `due`, `durationDays`,
`actualStart`, `actualEnd`, `estimatedMinutes`, `remainingMinutes`, `createdAt`, `updatedAt` and
`closedAt`. Any other parameter is a 400. There is no parameter to filter by the planning fields:
the table of the window has those filters.

Answer: `{ "packages": [...], "next": null }`. Packages in a list have no description. They carry
`scheduleMode`, `durationDays`, `notBefore`, `actualStart`, `actualEnd`, `estimatedMinutes` and
`remainingMinutes`.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" \
  "https://grafito.example/api/v1/work-packages?project=WEB&assignee=me&sort=due&limit=100"
```

### `POST /api/v1/work-packages`

Makes a package. The caller works in the project (level 2 or more).

| Field       | Required | Meaning                                         |
| ----------- | -------- | ----------------------------------------------- |
| `projectId` | yes      | Id or code of the project                       |
| `typeId`    | yes      | A type used in the project, like `task`         |
| `title`     | yes      | Cut at 300 characters                           |
| `id`        | no       | A UUID made by the client (see Repeats)         |
| `today`     | no       | The caller's day, for fields that start with it |

It also takes the fields of `PATCH`, below. The state is the first one of its workflow.

Answer: `201` and `{ "package": {...} }`, or `200` if it is a repeat.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"id":"6f1c0f5e-8a2b-4d7e-9a51-3c2b1e0d9f44","projectId":"WEB","typeId":"task","title":"Fix the form"}' \
  https://grafito.example/api/v1/work-packages
```

### `GET /api/v1/work-packages/:ref`

One package, by id or reference (also an old reference). With its people, comments, relations,
documents, children, and `steps`: the transitions the caller may make now. A document the caller
cannot open has `view: null` and no title. A related package out of reach is not there.

It also has the planning fields of `PATCH`, `dependencies` (what it waits for and what waits for
it: `type`, `lag`, `lagUnit`, `back` and the other package; one out of reach is not there) and
`datesFrom`: `plan` when the plan writes its dates, `inside` when they are those of the packages
inside it, `null` when a person writes them.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" https://grafito.example/api/v1/work-packages/WEB-0042
```

### `PATCH /api/v1/work-packages/:ref`

Changes some fields. The body may have `title`, `description`, `acceptance`, `typeId`, `parentId`,
`priorityId`, `severityId`, `resolutionId`, `assigneeId`, `responsibleId`, `teamId`,
`classification`, `startDate`, `endDate`, `deadline`, `labels`, `foundVersionId`,
`targetVersionId`, `reserved`, `fields` (custom fields by their id), `sprintId` (a sprint of the
project that has not ended, or `null`), `storyPoints` (0 to 1000, or `null`) and `version`. There are
no routes for sprints or versions yet: the id of a sprint comes in `sprint` of its packages.

And the planning fields:

| Field               | Meaning                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| `scheduleMode`      | `manual` (default): a person writes the dates. `auto`: only the plan does    |
| `durationDays`      | Working days, 1 to 3660, or `null`                                           |
| `durationFrom`      | `fixed` (default): `durationDays`. `effort`: the estimate, over the assignee |
| `notBefore`         | `YYYY-MM-DD` or `null`: it does not start before                             |
| `actualStart`       | `YYYY-MM-DD` or `null`; not in the future                                    |
| `actualEnd`         | `YYYY-MM-DD` or `null`; not before `actualStart`                             |
| `estimatedMinutes`  | 0 to 6,000,000, or `null`: not known                                         |
| `remainingMinutes`  | The same                                                                     |
| `allocationPercent` | 1 to 100 (default 100): the part of the assignee's day                       |

`startDate` and `endDate` of an automatic package are refused with a 400, also when it is made: its dates are the plan's.
Change its duration or mode instead. The same for a package whose dates are those of the packages
inside it. A `PATCH` moves no other package, also when the plan would: the project shows them in
**Planificación**, where who manages it moves them. There are no REST routes for the plan or for
dependencies yet.

State, number, project and author are not there: sending them is a 400. The state changes with a
transition.

```sh
curl -X PATCH -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -H 'If-Match: "3"' -d '{"assigneeId":"user-7","deadline":"2027-01-15"}' \
  https://grafito.example/api/v1/work-packages/WEB-0042
```

### `GET /api/v1/work-packages/:ref/history`

The history, 50 entries at a time, the latest first. `before` is the `id` of the last entry seen.
Answer: `{ "changes": [...], "more": true }`.

```sh
curl -H "Authorization: Bearer $GRAFITO_TOKEN" \
  "https://grafito.example/api/v1/work-packages/WEB-0042/history?before=1200"
```

### `POST /api/v1/work-packages/:ref/transitions`

Takes one of the `steps` of the package.

| Field        | Required | Meaning                                     |
| ------------ | -------- | ------------------------------------------- |
| `transition` | yes      | The `id` of a step                          |
| `version`    | yes\*    | Or `If-Match`                               |
| `comment`    | no       | Needed when the step asks for it            |
| `patch`      | no       | Fields the step asks to fill, as in `PATCH` |

If the step needs an approval, `waiting` is `true` and the state does not change yet.

A step to a state that starts the work writes `actualStart` if it had none; one that finishes it
writes `actualEnd` too, the day of the project. Going back to an open state takes `actualEnd`
away. `patch` may give other days.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"transition":"start","version":3}' \
  https://grafito.example/api/v1/work-packages/WEB-0042/transitions
```

### `POST /api/v1/work-packages/:ref/comments`

Adds a comment: `body` (required), `replyTo` (the id of a comment) and `mentions` (up to 50 ids of
people to tell; only those who reach the package hear). Answer: `201`.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"body":"Done in the staging site."}' \
  https://grafito.example/api/v1/work-packages/WEB-0042/comments
```

### `POST /api/v1/work-packages/:ref/relations`

Relates the package to another one: `kind`, `other` (id or reference) and `back` (`true`: the
other one is who blocks, duplicates, causes… this one). `kind` is one of `blocks`, `relates`,
`duplicates`, `implements`, `fixes`, `verifies`, `replaces`, `causes`, `affects`, `requires` and
`delivers`.
Answer: `201`.

`DELETE /api/v1/work-packages/:ref/relations?id=…` takes a relation away. Answer: `204`.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"kind":"blocks","other":"WEB-0040","back":true}' \
  https://grafito.example/api/v1/work-packages/WEB-0042/relations
```

### `POST /api/v1/work-packages/:ref/documents`

Cites a document or a folder that the caller can open: `kind` (`document` or `portfolio`), `id`,
`shareId` (when it is shared with the caller) and `purpose`: `reference` (default), `evidence` or
`deliverable`. It opens the document to nobody. Answer: `201`.

`DELETE /api/v1/work-packages/:ref/documents?id=…` takes the link away. Answer: `204`.

```sh
curl -X POST -H "Authorization: Bearer $GRAFITO_TOKEN" -H "Content-Type: application/json" \
  -d '{"kind":"document","id":"doc-123"}' \
  https://grafito.example/api/v1/work-packages/WEB-0042/documents
```

## MCP

The MCP server (`/api/mcp`) has these tools:

- **To read**: `list_projects`, `read_project`, `list_project_options` (the ids of organizations,
  types, priorities, teams and people that the others ask for), `list_work_packages`, `read_work_package`,
  `read_project_schedule`, `read_work_calendar`, `read_workload` (figures of the plan, not of how anybody works) and
  `simulate_schedule_change`, which writes nothing.
- **To write**, as the person and with `via: mcp` in the history: `set_work_calendar`, `set_project_member`, `create_project`,
  `create_work_package`, `update_work_package`, `transition_work_package`, `comment_work_package`,
  `link_work_packages`, `link_project_document` and `log_work_time`. A read-only key does not get
  them. A change that would move other packages of the plan is answered as a preview, with
  `written: false`: a person makes it in Grafito.
- **To propose**: `propose_work_plan` leaves a list of packages, changes and dependencies. A person
  sees in **Planificación** what it would do, and applies all of it or discards it.

`set_work_calendar` writes the working days, the time zone and the holidays of the installation or of an
organization, for whoever configures the projects, or of a project, for whoever runs it. What is not
said stays, and no package moves. The calendars of people are not reached.

`create_project` takes the organization by its id or its name; without it, that of the project above.
A package is only assigned to somebody who is already in the project.

`set_project_member` puts a person, a team or an organization in a project with a role, or gives them
another, for whoever runs it. It wants an exact name, login or id: otherwise it writes nothing and
answers who it may be. It takes nobody out, does not change one's own role and leaves out people of
other instances.

None deletes, approves or changes a level.

They need `projects.use` and the extension on.
Assistants of other instances do not get them. What the classification keeps from assistants is not
listed, counted or shown: not as a project, a parent, a child or a relation. Text written by people
comes under `untrusted_content`.
