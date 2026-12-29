# Projects & Tracker: design

> **Status: phases 1 to 11 are built (2026-12-27); the rest is design.** Analysed commit: `838abd7`, version 0.1.1, 102 migrations.
> The owner asked to take the recommended option at each decision and to go on through the phases; every decision is below and may
> be changed.

A native extension of Grafito, off by default, to plan, assign and follow the work of an institution. **One engine of work packages,
and many views of it**: project, person, team, tracker, Kanban, Gantt, calendar, graph, REST and MCP show the same row.

| Part                                             | Holds                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| This document                                    | Architecture, decisions, how the parts fit, roadmap and acceptance                                     |
| [PROJECTS-AUDIT.md](PROJECTS-AUDIT.md)           | What the repository has, what is reused, extended or new, and how each module plugs in                 |
| [PROJECTS-RESEARCH.md](PROJECTS-RESEARCH.md)     | OpenProject and JTrac compared, feature matrix, Gantt libraries and licences, imports, webhooks        |
| [PROJECTS-ENGINE.md](PROJECTS-ENGINE.md)         | Domain model, tables, permissions, workflows, custom fields, tracker, REST, MCP, threats, tests        |
| [PROJECTS-SCHEDULING.md](PROJECTS-SCHEDULING.md) | Calendars, dependencies, critical path, progress, baselines, load, hours, Gantt, and worked test cases |

It aims at the practices of the references it mentions. It is neither a certification nor a statement of legal compliance.

## 1. Architecture

```mermaid
flowchart TB
  subgraph views[Views]
    W[Window: lists, table, Kanban, Gantt]
    C[Calendar, read only]
    R[REST /api/v1]
    M[MCP]
  end
  subgraph engine[Work engine]
    G[One door: extension, session, permission, project_access]
    Q[query: the only bulk reader]
    A[applyChanges and transition: the only writers]
    S[schedule: pure calculation]
  end
  P[(PostgreSQL: the truth)]
  F[(Files: MinIO)]
  X[(Grafeno: a copy that can be rebuilt)]
  views --> G
  G --> Q --> P
  G --> A --> P
  S --> A
  A --> F
  P -.-> X
```

- **No new container, database or service**, and no paid library. Our own Gantt; nothing is added to `package.json` for the MVP.
- Pure code in `src/domain/projects/`, shared by server and browser: workflows, forms, identifiers, scheduling.
- Projects, tracker, automation and, later, Service Desk are uses of the same tables. There is no second table of tasks.
- Off means off: no window, API, tools, notices nor dates in the calendar. The data stays.

## 2. Where the parts differed

| Matter                              | Decided                                                                                                                                       | Why                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| May a project have no organization? | No. Always one, and an organization with projects is not deleted                                                                              | One owner for permissions, federation limits and deletion                    |
| Screenshots and logs of a package   | Files of the package (`work_file`), as those of the chat. Its table joins **both lists of `docker/backup/grafito-backup` in the same change** | Whoever sees the package opens them; and the backups must not call them lost |
| Evidence of a formal approval       | A frozen copy with its hash. Everything else is a link                                                                                        | Versions of documents are pruned and saved over today                        |
| Which organizations have it         | `project_org_enabled`: those written there; none written, all                                                                                 | The switch of the extension keeps its meaning                                |
| Bell                                | After the change is saved, grouped: one notice for each replanning. The queue that survives a fall comes with the automations                 | The rest of Grafito does the same, and it is smaller                         |
| Live event                          | `{type: "work", projectId, ids}`, without titles                                                                                              | Each browser asks for what it may see                                        |
| Dates from the calendar             | Read only, with a link                                                                                                                        | A second place with previews can come later                                  |
| Permissions of the installation     | `projects.use`, `projects.create`, `projects.admin`, and in phase 7 `resources.view` and `resources.manage`                                   | What an assignment of 28 keys separates is the role in each project          |
| The Hub and the new permission      | `projects.use` goes to `miembro` **and into `WITHIN_REACH` in the same change**                                                               | Otherwise the Hub stops managing ordinary members                            |
| Assistants                          | They read, and later propose. They never approve, delete nor apply a plan                                                                     | A person answers for the change                                              |

What scheduling needs from the engine is part of it: a batch in one statement with an operation id in the history; conflicts by field;
dates of an automatic package refused from every door; a package with logged hours is not deleted for good; and moving a package keeps
its dependencies.

## 3. Decisions

Those that are **expensive to change later** come first.

| #   | Decision                                                                                                    | From       |
| --- | ----------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | A subproject does not take the members of its parent; copying them is offered                               | Engine     |
| 2   | A code (`MPI`) is unique in the whole installation, for ever                                                | Engine     |
| 3   | It is planned in days; effort, load and hours are kept in minutes                                           | Scheduling |
| 4   | A parent package has no dates of its own: they come from its children                                       | Scheduling |
| 5   | A project never moves the packages of another: it warns                                                     | Scheduling |
| 6   | Every project belongs to one organization                                                                   | Audit      |
| 7   | System administrators reach every project, and it is audited                                                | Audit      |
| 8   | At first only Administrador makes projects; the permission can be given to other roles                      | Engine     |
| 9   | Managing a project does not skip a workflow                                                                 | Engine     |
| 10  | Types and workflows are common to the installation, and each project picks                                  | Engine     |
| 11  | Custom fields: JSONB with an index, beside real columns for what every type has                             | Engine     |
| 12  | Teams are new, belong to an organization and give nothing by themselves                                     | Audit      |
| 13  | Any change that moves another package shows a preview first                                                 | Scheduling |
| 14  | Progress by packages closed, always with the name of the method                                             | Scheduling |
| 15  | No automatic levelling of resources: overload is shown and simulated                                        | Scheduling |
| 16  | Load in hidden projects is one figure without a name; absences without a reason, one year                   | Scheduling |
| 17  | Our own Gantt, once a prototype with up to 10,000 rows is measured; `frappe-gantt/timeline` (MIT) is plan B | Research   |
| 18  | Imports: CSV, then OpenProject; JTrac only with a real export to test with                                  | Research   |
| 19  | People of other instances stay out until the federation phase                                               | Engine     |
| 20  | A link to a chat that exists, and no new kind of channel                                                    | Audit      |
| 21  | REST in `/api/v1/projects` and `/api/v1/work-packages`                                                      | Audit      |

Decision 16 is about people's working life and may depend on the local law: it deserves a look before phase 7.

### What changed when it was built

| Phase | Change                                                                                                                                                                                                                                      | Why                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1     | What is common (roles, states, priorities, organizations) is set up in the projects window, not in **Administración**                                                                                                                       | `projects.admin` can be given to somebody who does not enter there                                                           |
| 1     | `project` has no `modules` column                                                                                                                                                                                                           | There is nothing to turn on or off in a project yet                                                                          |
| 1     | `project_access` takes a second argument, `passing`                                                                                                                                                                                         | To audit a system administrator only where they are not a member                                                             |
| 1     | `project_managed()` is one SQL function                                                                                                                                                                                                     | Five places asked whether somebody still manages it, and a team put away counted in some                                     |
| 1     | A team that is all who manages a project cannot be put away or emptied; an organization that takes part in one cannot be deleted                                                                                                            | Each left a project with nobody                                                                                              |
| 1     | The Hub may ask for roles with `projects.use` and `projects.create`, never with `projects.admin`                                                                                                                                            | As with the other extensions                                                                                                 |
| 2     | Adding a person, a relation, a comment or a document does not raise the version of the package                                                                                                                                              | It would refuse the edit of somebody who has it open, for nothing                                                            |
| 2     | The text of a comment taken out is not kept, and an entry of the history can be emptied by who manages the project                                                                                                                          | Somebody will paste a password                                                                                               |
| 2     | A relation asks for the level of work in both projects                                                                                                                                                                                      | It is written in the history of both                                                                                         |
| 2     | An edit holds its project `for key share`, and lets go of it before trying again if the package moved                                                                                                                                       | Making others does not wait for it; keeping the project of before left an edit and a move waiting for each other             |
| 2     | A package is held `for no key update`                                                                                                                                                                                                       | `for update` stops another from being put inside it, and two at once would wait for each other                               |
| 2     | Lists choose their rows first and read the rest of them after                                                                                                                                                                               | With 110,000 packages, 0.11 s instead of 0.78                                                                                |
| 2     | Files put in a package wait for phase 3, with the evidence                                                                                                                                                                                  | They need the encryption, the antivirus and the backup at once                                                               |
| 3     | The document given as evidence is not copied: its fingerprint is kept, and nobody approves over one that changed or that they cannot open. What has to stay as it was is put in as a file                                                   | A copy would open the document to all who see the package, and citing opens nothing                                          |
| 3     | An approval waits only for the version of the package it was asked on                                                                                                                                                                       | Whatever changes it, by any door, leaves the approval without effect                                                         |
| 3     | Whoever asked for an approval does not vote it, and the last vote checks again that they may still ask for it                                                                                                                               | Otherwise one person alone would do both, or somebody who is no longer in the project                                        |
| 3     | A reserved package is also for the team it has; only who manages the project takes it to another                                                                                                                                            | Those who manage the other one would see it                                                                                  |
| 3     | Starting a project from a template leaves out what is reserved, and the fields that name people, days or something else of it                                                                                                               | They are of that project                                                                                                     |
| 3     | A field keeps its type, its currency and the choices it had; a state with packages keeps its category                                                                                                                                       | What is written would mean another thing                                                                                     |
| 3     | In a package that has left its start, a type or a project with another flow is for who runs the project; the parts a flow counts with, too                                                                                                  | Anybody could go round a flow by taking the package where the rules are others, or by naming themselves the one who approves |
| 3     | «Not by the assignee» also counts who was assigned before                                                                                                                                                                                   | Giving the work away does not make it another's                                                                              |
| 3     | An approval that can no longer be done when the last vote arrives ends there, and it is written                                                                                                                                             | Left waiting, it would stop every other step                                                                                 |
| 3     | Going to another version of a flow does not close what is open                                                                                                                                                                              | Closing is what the steps are for                                                                                            |
| 4     | A view is asked with `POST`, although it changes nothing                                                                                                                                                                                    | A question with filters does not fit in an address, and an address is written in logs                                        |
| 4     | The place of a card in a column is no part of the package: it has no history and no version                                                                                                                                                 | Ordering a board would fill the history and clash with whoever edits                                                         |
| 4     | The limit of a column is of a saved board, and only dragging there asks for it                                                                                                                                                              | From the package itself the workflow rules, not a board                                                                      |
| 4     | With no project chosen, only what was given to them; an administrator names the project to see it                                                                                                                                           | They would have the packages of everybody among theirs                                                                       |
| 4     | What stops a package does not say so when it is a reserved one the reader cannot see                                                                                                                                                        | It would tell that it is there                                                                                               |
| 4     | A board counts its columns apart from ordering them, and shows 100 at most                                                                                                                                                                  | With 110,000 packages, 0.4 s instead of 2.6                                                                                  |
| 4     | What is done to a package and who is told live together in `doing.ts`                                                                                                                                                                       | The window, a board, several at once and REST tell the same                                                                  |
| 5     | The table, REST and the fields of a package write only that package. **Planificación** says that some dates are not where the plan puts them. Only `planChange` moves others; the page of a package with dependencies sends its dates there | Those doors have no place to show a preview, and nothing moves without one                                                   |
| 5     | The preview is the change itself, made and undone in the same transaction, under a short lock of the project. It is accepted with its fingerprint; if anything changed, the new one comes back `stale` and nothing is written               | Two calculations could differ; this one cannot say anything but what will be written                                         |
| 5     | The dates of the parents going up ask for no preview, and who works in the project (level 2) may do it. Moving packages nobody touched, planning again and moving what is left are for who manages it (level 3)                             | The dates of a parent are those of its children, not somebody's work                                                         |
| 5     | Turned automatic, a package stays where it was: «not before» is its start, and its duration the working days it took                                                                                                                        | Otherwise changing the mode would move it                                                                                    |
| 5     | A package in a state where its workflow keeps the dates counts as manual                                                                                                                                                                    | The plan does not write what the workflow protects                                                                           |
| 5     | Reserved packages count in the calculation. Who cannot see them is only told that something else moves: not which, nor how many                                                                                                             | A count would tell that they are there                                                                                       |
| 5     | A dependency belongs to the project of the package that waits. It asks for work in both projects and is written in the history of both packages                                                                                             | As a relation is                                                                                                             |
| 5     | Without a working calendar nothing is calculated; dates by hand go on working. The installation proposes one, which counts only once it is saved                                                                                            | A calendar nobody confirmed would give dates nobody chose                                                                    |
| 5     | Starting and finishing a package write its actual start and finish; opening it again takes the finish away                                                                                                                                  | Proposing them would ask one more thing at each step; they can be corrected                                                  |
| 5     | «Move what is left» keeps its day in the project (`planned_from`): later changes plan from it too                                                                                                                                           | The next change would take everything back                                                                                   |
| 5     | What already waited to be moved is not a consequence of a change: who works in the project writes theirs, and the rest goes on waiting for who manages it                                                                                   | Otherwise one date left over would stop everybody until the project is planned again                                         |
| 5     | A parent whose workflow keeps the dates still has those of what is inside it                                                                                                                                                                | Only a date written by hand is protected; that one is a sum                                                                  |
| 5     | A dependency that does not make sense with a parent is refused by what it has inside, dated or not, and a circle is looked for also through packages without dates                                                                          | Dating a package later, or closing it, must not stop the plan of the whole project                                           |
| 5     | A template takes along the mode, duration, effort and dependencies of its packages, not their dates                                                                                                                                         | How long each one takes and what it waits for are the plan; the days are of each project                                     |
| 6     | Our own Gantt, without a library: the server says every date, and the drawing only asks                                                                                                                                                     | Decision 17: no new dependency, and nothing that plans by itself                                                             |
| 6     | A simulation is not stored: it lives in the window until it is applied or thrown away                                                                                                                                                       | A stored scenario grows old with the plan it was made from                                                                   |
| 6     | A baseline says that something is hidden, never how much                                                                                                                                                                                    | A count would tell that it is there                                                                                          |
| 6     | What is printed or taken to a file goes through the classification, as the table does                                                                                                                                                       | Otherwise the drawing would be a way around it                                                                               |
| 7     | What an hour entry was before is kept apart from the history of the package                                                                                                                                                                 | Everybody in the project reads that history, and would read the hours of each person                                         |
| 7     | Who manages a project sees what each person has free, and not that they have other work                                                                                                                                                     | The least that lets them plan; the figure is for whoever has the key                                                         |
| 7     | An administrator needs the key too to see the load                                                                                                                                                                                          | It is personal data about work, and giving it to oneself is written down                                                     |
| 7     | The own progress of a package is shown only where the project weighs it                                                                                                                                                                     | Elsewhere it would be a figure that counts for nothing                                                                       |
| 9     | The events of the rules are written by a trigger of the database, not by `applyChanges`                                                                                                                                                     | Planning, sprints and moves write the history in bulk through other doors, and one that forgot it would be silent            |
| 9     | A rule acts with the access of who saved it last or turned it on, asked on each run, without a role of its own                                                                                                                              | A role of its own is one more thing to give by mistake                                                                       |
| 9     | A comment written by a rule has no author, only the name of the rule                                                                                                                                                                        | Nobody signs what they did not write                                                                                         |
| 9     | Trying a rule does it and undoes it, in the same code                                                                                                                                                                                       | A second version of the engine that only says would end up saying something else                                             |
| 9     | An event waits 24 hours at most, and a date is looked at from the day the rule was turned on and three days back                                                                                                                            | After a long stop, hundreds of late notices are worse than none                                                              |
| 9     | Templates do not copy the rules                                                                                                                                                                                                             | They name people and act with the access of somebody                                                                         |
| 9     | The mail of the notices keeps which package it is and not its title, and asks for the access again when it is sent                                                                                                                          | What waits for the summary may be of something taken away meanwhile                                                          |
| 9     | By mail, the title of a package goes only if it is public or internal and not reserved                                                                                                                                                      | The mail leaves the installation and stays in other machines                                                                 |
| 9     | A new deliverable or a critical incident is told with a rule, and has no notice of its own                                                                                                                                                  | Which ones matter, and to whom, depends on each project                                                                      |
| 9     | A webhook is approved by who configures the projects, and a rule only names it                                                                                                                                                              | Whoever directs a project does not decide alone where data of the installation goes                                          |
| 9     | Webhooks are signed as [Standard Webhooks](https://www.standardwebhooks.com) says                                                                                                                                                           | It is open, and the other side has libraries that check it                                                                   |
| 9     | A webhook says no names of people and nothing but the reference of a reserved or confidential package                                                                                                                                       | It leaves the installation, and who receives it was not looked at                                                            |
| 9     | GitHub and GitLab only tell; Grafito asks them nothing                                                                                                                                                                                      | There is no token of theirs to keep, and none that could be stolen. What was missed while it was off is not looked for       |
| 9     | Each project links its repository with a secret of its own, and a reference only leads to packages of that project                                                                                                                          | A commit cannot write in a project whose people did not link the repository                                                  |
| 9     | A delivery is known by the digest of its body, not by its id                                                                                                                                                                                | The id of GitHub goes outside the signature                                                                                  |
| 9     | Failures in a row of the same pipeline and branch are one event                                                                                                                                                                             | A rule that makes an incident would make one at every try                                                                    |
| 9     | Who wrote a commit is not kept                                                                                                                                                                                                              | It is not needed to follow the work, and it is personal data of people who may have no account                               |
| 9     | The reports are sent to Grafito with a token of one scanner                                                                                                                                                                                 | Grafito does not run scanners nor keep the keys of others, and that token serves for nothing else                            |
| 9     | A finding is known by its tool, target, vulnerability and component, without version, digest or line                                                                                                                                        | These change at every scan, and it would be a new one each time                                                              |
| 9     | What is no longer seen is said in its package, and closes nothing                                                                                                                                                                           | It may be that the scan failed, or looked at something else                                                                  |
| 9     | The packages of findings are born reserved, and the list is of who manages the project                                                                                                                                                      | It says where one can be attacked                                                                                            |
| 9     | SonarQube and Acunetix, not now                                                                                                                                                                                                             | They would need a token of theirs kept here. What can write SARIF can already send it                                        |
| 9     | The dates of the work are read by the calendar, and no event is made of them                                                                                                                                                                | The package is the only one that has them: nothing to keep alike, and nothing twice                                          |
| 9     | They are not dragged in the calendar                                                                                                                                                                                                        | A date may move others, or be of the plan: it is changed where that is seen                                                  |
| 9     | What a rule writes in a chat is its name and the reference                                                                                                                                                                                  | Who is in the chat may not see the project, and a note of the system is not encrypted                                        |
| 9     | The packages that a message names are found in the browser                                                                                                                                                                                  | The server does not read the conversations, and could not read those that are encrypted                                      |

## 4. Roadmap

Each phase is committed with its tests, documentation and a green CI before the next one. The extension stays off by default in all.

| Phase                              | Migration        | Size | Accepted when                                                                                                             |
| ---------------------------------- | ---------------- | ---- | ------------------------------------------------------------------------------------------------------------------------- |
| **1. Projects**                    | `0103_projects`  | M    | Projects and subprojects with people, teams and organizations. Off, nothing changes. An outsider gets nothing at any door |
| **2. Work packages**               | `0104`           | L    | Identifiers that survive a move; two people do not undo each other; the history says who, when, before and after          |
| **3. Tracker and workflows**       | `0105`           | L    | Types, states and flows without code; «only QA approves» holds at every door                                              |
| **4. People and views**            | `0106`           | L    | Mis tareas, person, team, table, Kanban; REST and reading MCP; each count opens the list that makes it                    |
| **5. Planning**                    | `0107`           | L    | The worked cases pass; a cycle is refused with its path; nothing moves without a preview                                  |
| **6. Gantt and timelines**         | `0108`, `0109`   | L    | The same dates as the table; every gesture has its key; measured with 100 to 10,000 rows                                  |
| **7. People and hours**            | `0110` to `0112` | L    | Load adds up to the remaining effort; nobody without permission reads it at any door                                      |
| **8. Agile**                       | `0113`, `0114`   | M    | Entering a sprint moves no date; a day without a photo is a gap; the target date of a version warns                       |
| **9. Automation and integrations** | `0115` to `0120` | L    | Rules, webhooks, Git, security tools. A rule cannot do what its author could not                                          |
| **10. Graph and assistants**       | `0121`, `0122`   | M    | Projection that `heal()` respects; proposals that a person applies                                                        |
| **11. Federation**                 | `0123`, `0124`   | M    | Figures by delegation; nothing copied to the Hub                                                                          |
| **12. Service Desk**               | `0125`, `0126`   | L    | Portal, queues, SLA, mail to ticket                                                                                       |
| **13. Imports and exports**        | `0127`           | L    | Simulation, repeatable import, report of what was lost                                                                    |
| **14. Consolidation**              | —                | M    | Load, security, accessibility, restore: §8.3 and §8.4 of the engine document                                              |

**The MVP is phases 1 to 7.** Numbers of migrations shift if another change takes one first.

The thirty criteria of the MVP are covered so: 1-2, 28 and 30 in phase 1; 3-4, 11-12 in 2; 7-10 in 3; 5-6, 13-14, 23-24 in 4;
17-18, 20-22 in 5; 15-16, 19 in 6; 25-27 in 7; 29 in all.

### 4.1 After phase 14: compared with OpenProject 18

Compared in December 2026 with OpenProject 18.0 installed on the same computer. These are **proposals**: none of them is built, unless it says so.

**Custom fields**

| What                                          | Grafito today                                                    | Proposal                           |
| --------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------- |
| Several values                                | Yes, in lists, people, teams, projects, packages and documents   | —                                  |
| Required                                      | Yes, by type, and a project may ask for more                     | —                                  |
| Can be filtered, and be a column of the table | Always, all of them; grouped by, lists and people with one value | —                                  |
| Active by type and by project                 | Yes: the form of the type, and the changes of the project        | —                                  |
| Found by the search of the text               | **No**: the search looks at the title and the reference          | A box «Se busca» in fields of text |
| Where it is used                              | Yes, a table by type and project                                 | —                                  |
| Hierarchies, formulas, length and pattern     | **No**                                                           | Only if somebody asks for them     |

**Phases proposed**, from what is missed the most. Each one is useful by itself, and none of them puts a document, a calendar or a workflow twice.

| Phase                              | What                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **15. Reading without leaving**    | A side panel with the package beside its list, wide as one wants, that says whole titles; the full page stays, and is what opens when narrow. Its parts are those of the page. Saved views that can be searched, three fields to sort by on the screen, and sums at the foot of the table |
| **16. A summary of one's own**     | Milestones in time with their state, what comes next, and blocks one chooses: a saved view as a table or a chart, calendar, documents, hours of the last seven days. Each figure opens the list that makes it, with the access of who looks                                               |
| **17. Boards with a purpose**      | Examples when a board is made (state, person, version, project, parent), each saying what a move changes. Moving to another project asks first and needs permission in both. The text of what will change while dragging is already there                                                 |
| **18. Each project, its own**      | Parts that a project turns off, so that there are fewer tabs; templates carry them. Categories with somebody assigned, made with the rules that exist. Phases with a gate, made with milestones and approvals                                                                             |
| **19. Hours for reports**          | Rows and columns one chooses, by project, date and person, to a spreadsheet and to PDF, with the permissions of the hours                                                                                                                                                                 |
| **20. Before changing a workflow** | Types, roles and projects reached by a workflow, with filters, before it is changed or archived. Today it says the types and how many projects, and asks before archiving                                                                                                                 |

**Reports, in detail** (phase 19, **built**). OpenProject has them in «Time and costs»: filters, axes of rows and columns, and units. Grafito has one page, «Informes», in a project, over all of them, and from any view («Hacer un informe con esto», with its filters, group and columns).

| What                      | How it is                                                                                                                                 | Where                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Rows and columns          | Up to three levels by two: lists, people, sprint, version, own fields, and days by day, week, month, quarter or year                      | `src/domain/projects/report.ts`, `report-shape.ts`              |
| What is added up          | Packages; estimated, remaining and logged hours; points; own numbers. The database adds each level by itself, not from the one under it   | `reportOf` in `src/server/projects/query.ts`                    |
| Lists                     | The packages under their groups, with the properties chosen and what they add up to                                                       | `gridOf` in `src/app/projects/report.ts`                        |
| Hours by person or by day | All to who manages the project, one's own to the rest, as in the hours of a package; without a person or a day, the total of each package | the same `reportOf`                                             |
| Templates                 | A saved view of another kind: the question and never its answer                                                                           | `src/server/projects/views.ts`, migration `0129_reports.sql`    |
| Files                     | XLSX and CSV, and a PDF with its text and not a picture of it; without what the classification keeps in, and saying how many are left     | `src/app/projects/paper-pdf.ts`, `src/domain/projects/paper.ts` |

**A report on paper, designed** (**built**). OpenProject takes its Gantt and its lists to a PDF, each by itself and with a few options. Here they are parts of one report: cover, text, data of the project, progress, Gantt and tables, in the order somebody gives them (`paperSchema` in `src/domain/projects/query.ts`). What each part says is read by `src/app/projects/paper.ts`, and `paper-pdf.ts` and `gantt-pdf.ts` find its place. The preview is the PDF itself and not an imitation of it, so nothing moves when it is downloaded. While it is only looked at, the same is left out as in the file, and the activity log does not say that something went out. A design is a saved view of another kind (migration `0134_paper.sql`). There is nothing new to install: `jspdf` and `pdfjs-dist` were already here.

Not there: parts side by side, pictures or a logo, money by hour rates, charts other than the states, and a report sent by mail every so often. A list in the preview shows its first 200 packages; its file, all.

**Rights by type** (phase 20, **built**). OpenProject gives permissions to a role, the same for all its types, and has the workflow by type and role. Here the workflow already says which roles take each step; what was missing is what a role does with each type outside its steps: `project_role_type` (migration `0130_type_rights.sql`). Without a row, the level of the role says it all. The most any role gives is what counts, as with the level, and who runs the project does everything. One that is not seen follows the rule of a reserved one (`work_seen`), so its people still see it. A project shown to a whole organization shows all its types to whoever only reads it that way.

OpenProject says that its boards other than the basic one are an add-on of its paid edition; here there would be no difference.

## 5. Risks

| Risk                                                 | Answer                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| One query that forgets the rule leaks a project      | One file reads in bulk, one function writes, and a test fails if another file names the table |
| A door that does not ask whether the extension is on | One gate, and a test that goes through all of them                                            |
| No way back after the first migration                | Additive migrations, the extension off, and a backup before, as in any update                 |
| PGLite does not prove locks between connections      | Tests of several people at once against the PostgreSQL 16 of the test stack                   |
| The scope is that of several products                | Each phase is useful by itself                                                                |
| Load and hours used to judge people                  | No figure of productivity; permissions of their own                                           |
| Titles and comments are plain text in the database   | Said in the documentation: encrypting files does not cover them                               |

**Not measured yet:** PostgreSQL 16 with 100,000 packages, and several connections. The Gantt is measured in [PROJECTS-SCHEDULING.md](PROJECTS-SCHEDULING.md), 7.5.
