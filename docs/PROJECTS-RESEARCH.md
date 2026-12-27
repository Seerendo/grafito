# Projects & Tracker: research

> Part of [Projects & Tracker: design](PROJECTS-DESIGN.md), Phase 0 (2026-12-27). OpenProject, JTrac, libraries and their licences, imports and webhooks.
> Where it differs from the design, the design decides.

- Phase 0 research note. No product code. Commit read: `838abd756956fb5d4ab3f5c7505b0a3cb6d53f02` (`main`).
- Date of the research: 2026-12-27. Versions and prices are those shown on that day.
- Grafito is `AGPL-3.0-only`, React `^19.2.0`, TypeScript `^5.7.0`, Vite `^8.2.0` (`package.json`).
- Functions only. No code, text or design of another product was copied, and none should be.
- Marks: **[V]** the maker's own claim, not tested by us. **[I]** our inference. **[NV]** not verified.
- Phases are those of section 74 of the assignment (0 to 14).

## 0. Summary

1. **Gantt: build our own component**, HTML rows and bars plus one SVG layer for the arrows, with no new dependency. Every free edition we read leaves out some of what section 25 asks for, and all dates come from our server engine anyway. **Plan B: the `timeline` entry of `frappe-gantt`** (MIT, no paid edition), if our prototype fails its gate (3.7). Libraries that keep needed functions in a paid edition are discarded (3.8).
2. The licence picture changed in 2025-2026: SVAR moved from GPL-3.0 to MIT, DHTMLX from GPL-2.0 to MIT (v10, June 2026), and Bryntum published an MIT Community tier (v8, November 2026). Older advice is out of date.
3. In the free tiers of all three, **critical path, baselines and working calendars or constraints are paid** (details per product in 3.3).
4. Drag and drop, virtual tables and workflow editor: **add nothing**. Grafito already has each base.
5. OpenProject's API is good enough for an importer. **History comes as formatted sentences, not as data**, and past states older than one day need an Enterprise token.
6. JTrac is alive but slow (last release 2.3.3, June 2024). Its Excel export is not enough for a faithful import; its source has an XML API with history that is much better, but attachments need the `data` folder.
7. Grafito's Git hook accepts GitLab's plain token. GitLab now recommends signed webhooks (19.0+): support both.

## 1. Functional comparison

### 1.1 OpenProject

- Licence GPL-3.0. Last release **18.0.3, 2026-12-21**; 17.9.12 came out the same day ([releases](https://github.com/opf/openproject/releases)).
- Plans: Community (free), Basic, Professional, Premium, Corporate; each includes the ones below it ([pricing](https://www.openproject.org/pricing/)).

**In Community** ([feature table](https://www.openproject.org/pricing/)):

- Work packages, subtasks, phases and milestones; work breakdown structure; type variants (new in 18.0).
- Gantt, automatic and manual scheduling, working and non-working days, relations shown in the table.
- Boards: status, team, version, subproject and basic. Backlogs and sprints with burndown and burnup.
- Custom fields and custom workflows, project templates, groups and permissions, organizational structure.
- Time tracking, costs, budgets, time and cost reports, personal schedule and availability.
- Calendar, meetings, wiki, documents, forums, notifications, date alerts, e-mail summaries.
- REST API, MCP server, LDAP sign-in, 2FA, Jira migrator, CSV import of work packages.
- Baseline comparison **only against yesterday** ([baseline guide](https://www.openproject.org/docs/user-guide/work-packages/baseline-comparison/)).

**Only in Enterprise** ([enterprise guide](https://www.openproject.org/docs/enterprise-guide/), [table](https://www.openproject.org/pricing/)):

| Plan         | Add-ons that matter to us                                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basic        | Baselines against any date, form configuration, custom action buttons, team planner, placeholder users, read-only mode by status, Gantt PDF export, hierarchy fields, several active sprints |
| Professional | Internal comments, sharing a work package with outsiders, automatic subjects, exact time tracking, SSO, full sprint reports, text assistant                                                  |
| Premium      | Resource management, portfolio management, project initiation request, calculated values, custom life cycle, project-specific field values, LDAP group sync                                  |
| Corporate    | Antivirus scan, SCIM, Nextcloud Hub, openDesk, XWiki                                                                                                                                         |

Function details worth knowing:

- The Gantt lets the user drag, resize and add predecessor/successor links; only those links and parent/child are drawn, not "blocked by" and the like ([Gantt guide](https://www.openproject.org/docs/user-guide/gantt-chart/)).
- The API's relation types include `precedes`/`follows` with a lag; we saw **no** start-to-start, finish-to-finish or start-to-finish type ([relations API](https://www.openproject.org/docs/api/endpoints/relations/)). Lag counts working days and may be negative ([relations guide](https://www.openproject.org/docs/user-guide/work-packages/work-package-relations-hierarchies/)).
- We found no critical path in the Gantt guide or in the feature table. **[NV]** as an absence.
- Resource management plans by availability, skills and capacity, and is Premium ([guide](https://www.openproject.org/docs/user-guide/resource-management/)).

What this means: Grafito would offer openly several things OpenProject charges for (real baselines, workload,
form configuration, portfolio). That is a reason to do them well, not a reason to do them first.

### 1.2 JTrac

- Apache-2.0. **Last release 2.3.3, June 2024**; development resumed in December 2021 after a long pause ([project page](https://sourceforge.net/projects/j-trac/), [news](https://sourceforge.net/p/j-trac/news/)).
- The last commit in its repository is r1490, also of 2024-06-01 ([code](https://sourceforge.net/p/j-trac/code/HEAD/tree/)). No work is visible since then.
- Its files page still carries an old note naming 2.1.0 as the last release ([files](https://sourceforge.net/projects/j-trac/files/)); the news page is the one to trust.
- **Careful with addresses.** The official site is `j-trac.sourceforge.io`. The address in the assignment (`jtrac.sourceforge.net`) redirected us to an unrelated 2022 project. An old copy of the site at another domain has advertising inserted in its text: do not link it from the repository.
- A project named JTrac 3.x exists on GitHub. It calls itself an unofficial reimagining, not affiliated with the original ([repository](https://github.com/Jerophin123/JTrac)). It is not an upgrade of JTrac.

Functions ([features](https://j-trac.sourceforge.io/doc/html/features.html)):

- Any number of spaces (projects), each with its own fields, states, roles and workflow.
- Permissions per field, by role **and** state: a field can be editable in one state and fixed in another.
- Limited custom fields per space: 10 drop-downs, 5 texts, 3 numbers, 3 dates.
- History of every change and comment, attachments, full-text search, search across spaces, dashboard of counts.
- Links between items, e-mail notices, LDAP and CAS, anonymous read access, Excel export; Excel import since
  2.2.0 ([notes](https://sourceforge.net/p/j-trac/wiki/NewFeatures220/)); a wiki since 2.3.0.
- Not there: nested items, time tracking and saved custom reports are on its [roadmap](https://j-trac.sourceforge.io/doc/html/roadmap.html). No Gantt, scheduling or boards were found.

What is worth taking: **the matrix role × state × field** and one workflow per space with few concepts. Its fixed
number of custom fields is the thing not to repeat.

### 1.3 What to take from the others

| Product                 | Function worth taking                                                                        | Source                                                                                                                                    | Phase                        |
| ----------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Jira                    | Three separate moments in a transition: who may do it, is the data valid, what happens after | [advanced workflows](https://support.atlassian.com/jira-cloud-administration/docs/configure-advanced-issue-workflows/)                    | 3, actions in 9              |
| Jira                    | Separation of duties: who made one step may not make the next                                | same                                                                                                                                      | 3                            |
| Jira                    | Diagram editor with publish or discard of a draft                                            | [workflows](https://support.atlassian.com/jira-cloud-administration/docs/work-with-issue-workflows/)                                      | 3 matrix, diagram later      |
| Jira Service Management | SLA clocks that start, pause and stop by condition and calendar                              | [SLAs](https://support.atlassian.com/jira-service-management-cloud/docs/what-are-slas/)                                                   | 12                           |
| Redmine                 | Matrix of transitions per role and type; field read-only or required per state               | [tracking setup](https://www.redmine.org/projects/redmine/wiki/RedmineIssueTrackingSetup)                                                 | 3                            |
| Redmine                 | Configurable words in commit messages that reference or close an item                        | [settings](https://www.redmine.org/projects/redmine/wiki/RedmineSettings)                                                                 | 9                            |
| YouTrack                | One typed command changes several attributes of many items                                   | [commands](https://www.jetbrains.com/help/youtrack/server/commands.html)                                                                  | 4 (bulk edit), command later |
| YouTrack                | Rules attached to a project, switched on one by one                                          | [workflow guide](https://www.jetbrains.com/help/youtrack/server/workflow-guide.html)                                                      | 9                            |
| GitHub Issues           | Sub-issues and blocked-by / blocking links with little ceremony                              | [about issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues)                       | 2                            |
| Microsoft Project       | Several baselines per project (11), each with start, finish, duration, work and cost         | [baselines](https://support.microsoft.com/en-us/project/create-or-update-a-baseline-or-an-interim-plan-in-project-desktop)                | 6                            |
| Microsoft Project       | Four link types (FF, FS, SF, SS) with lag                                                    | [PredecessorLink](https://learn.microsoft.com/en-us/office-project/xml-data-interchange/predecessorlink-element?view=project-client-2016) | 5                            |

Not worth taking: free scripting in rules (YouTrack, Jira post functions). It opens a code-execution surface;
section 50 can be met with a closed list of conditions and actions. **[I]**

Last Redmine releases seen: 7.0.4, 6.1.7 and 6.0.13, 2026-12-02
([features page](https://www.redmine.org/projects/redmine/wiki/Features)).

## 2. Feature matrix

OP = OpenProject: `C` Community, `E` Enterprise only, `C/E` part in each, `—` not found. JT = JTrac: `yes`, `part`, `—`.
Sources: those of section 1.

| Feature                                    | OP                   | JT                             | Worth it for Grafito               | Phase            | Postponed, and why                                   |
| ------------------------------------------ | -------------------- | ------------------------------ | ---------------------------------- | ---------------- | ---------------------------------------------------- |
| Projects and subprojects                   | C                    | part (spaces, flat)            | Yes                                | 1                |                                                      |
| Programs and portfolios                    | E (Premium)          | —                              | Yes, as levels of the same tree    | 1 model, 4 views | Scoring of portfolios: no user need shown yet        |
| Project templates                          | C                    | part (copying fields **[NV]**) | Yes                                | 1                | Templates with relative dates wait for phase 5       |
| Teams and members                          | C                    | yes                            | Yes, over the present groups       | 1                |                                                      |
| Work packages and subtasks                 | C                    | — (no nesting)                 | Yes, the core                      | 2                |                                                      |
| Readable identifiers (`GRAF-0234`)         | C/E **[NV]**         | yes (prefix + number)          | Yes                                | 2                |                                                      |
| Assignee and accountable                   | C                    | part (assignee)                | Yes                                | 2                |                                                      |
| Comments and history                       | C                    | yes                            | Yes, history as data               | 2                |                                                      |
| Internal comments                          | E (Professional)     | —                              | Yes                                | 12               | Only makes sense with an outside portal              |
| Linked documents                           | C                    | part (attachments)             | Yes, over the vault                | 2                |                                                      |
| Own types and states                       | C                    | yes                            | Yes                                | 3                |                                                      |
| Workflow per type and role                 | C                    | yes                            | Yes, as a matrix                   | 3                |                                                      |
| Permission per field, role and state       | E (form / read-only) | **yes**                        | Yes, JTrac's best idea             | 3                |                                                      |
| Approvals in a transition                  | **[NV]**             | —                              | Yes, with separation of duties     | 3                | Chains of several approvers: 9                       |
| Visual workflow editor                     | **[NV]**             | part (read-only map)           | Yes, but second                    | 3 matrix         | Diagram after the matrix is in use                   |
| Severity apart from priority               | custom field         | custom field                   | Yes                                | 3                |                                                      |
| Duplicates and related items               | C                    | yes                            | Yes                                | 3                |                                                      |
| Bug fields (version, steps, cause)         | custom               | custom                         | Yes, as a ready template           | 3                |                                                      |
| My tasks, by user, by team                 | C                    | part (counts)                  | Yes                                | 4                |                                                      |
| Advanced table, filters, saved views       | C                    | part                           | Yes, over `TableView` ideas        | 4                |                                                      |
| Kanban                                     | C                    | —                              | Yes, moves go through the workflow | 4                |                                                      |
| WIP limits                                 | **[NV]**             | —                              | Yes                                | 4                |                                                      |
| Labels                                     | C (18.0)             | —                              | Yes                                | 4                |                                                      |
| Working calendars                          | C                    | —                              | Yes                                | 5                |                                                      |
| Automatic and manual scheduling            | C                    | —                              | Yes, on the server                 | 5                |                                                      |
| FS links with lag                          | C                    | —                              | Yes                                | 5                |                                                      |
| SS, FF and SF links                        | —                    | —                              | Yes                                | 5                |                                                      |
| Interactive Gantt                          | C                    | —                              | Yes                                | 6                |                                                      |
| Critical path and float                    | — **[NV]**           | —                              | Yes, a real difference             | 6                |                                                      |
| Baselines                                  | C (yesterday) / E    | —                              | Yes                                | 6                | Baseline of cost waits for costs                     |
| Gantt PDF export                           | E                    | —                              | Yes, with `jspdf`, already here    | 6                |                                                      |
| Time entries                               | C                    | — (roadmap)                    | Yes                                | 7                |                                                      |
| Workload and overallocation                | E (Premium)          | —                              | Yes                                | 7                | Skills matching: later, needs data nobody has loaded |
| Costs and budgets                          | C                    | —                              | Not in the MVP                     | after 7          | Needs currencies, rates and a permission of its own  |
| Backlog, sprints, burndown                 | C                    | —                              | Yes                                | 8                |                                                      |
| Velocity and advanced sprint reports       | E (Professional)     | —                              | Little                             | —                | Until sprints are in real use                        |
| Rules and automations                      | E (action buttons)   | —                              | Yes, closed list                   | 9                | Scripting: refused, security                         |
| GitHub and GitLab                          | C                    | part (Subversion) **[NV]**     | Yes                                | 9                |                                                      |
| Security findings as items                 | —                    | —                              | Yes                                | 9                |                                                      |
| iCalendar subscription                     | C                    | —                              | Yes, `ical.js` is here             | 9                |                                                      |
| MCP                                        | C (since 18.0)       | —                              | Yes, over Grafito's MCP            | 10               |                                                      |
| Federated projects                         | —                    | —                              | Yes, Grafito's own strength        | 11               |                                                      |
| Service desk, SLA                          | —                    | part (e-mail notices)          | Yes                                | 12               |                                                      |
| Import of OpenProject / JTrac / CSV / XLSX | C (Jira, CSV)        | part (Excel)                   | Yes                                | 13               | A simple CSV import could come in 4                  |
| MS Project XML                             | — (through Excel)    | —                              | Yes, small                         | 13               | `.mpp`: see 5.5                                      |
| Meetings, wiki, forums                     | C                    | part (wiki)                    | **No**                             | —                | Grafito has calendar, calls, notes and chat          |

## 3. Gantt options for React 19 and TypeScript

### 3.1 Licence against AGPL-3.0-only

| Licence          | Can it go inside Grafito?                                                           | Source                                                        |
| ---------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| MIT (Expat), ISC | Yes. Keep copyright and licence notice in the distributed copy                      | [GNU list](https://www.gnu.org/licenses/license-list.en.html) |
| Apache-2.0       | Yes with version 3 licences; not with GPLv2                                         | same                                                          |
| GPL-2.0-only     | **No.** GNU says neither GPLv3 nor AGPLv3 is compatible with GPLv2 alone            | same                                                          |
| EPL-2.0          | Only where the author names GPL as secondary licence                                | same                                                          |
| Commercial       | **No.** Whoever receives Grafito must be able to change and share all of it **[I]** | section 26 also forbids it without approval                   |

This is a technical reading, not legal advice.

### 3.2 State and licence

| Library                                                                               | Licence                                               | Last release        | Maintenance                                                       | React 19                                                                                |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`@svar-ui/react-gantt`](https://github.com/svar-widgets/react-gantt)                 | **MIT** since 2.4.3 (Dec 2025); GPL-3.0 before        | 2.8.6, 2026-12-22   | Active, one company                                               | Native React; peer `>=18`; README states 19                                             |
| [`dhtmlx-gantt`](https://github.com/DHTMLX/gantt)                                     | **MIT** since 10.0.0 (June 2026); GPL-2.0 until 9.1.4 | 10.1.2, 2026-12-18  | Active, one company                                               | Plain JS; [MIT wrapper](https://docs.dhtmlx.com/gantt/integrations/react/), peer `>=18` |
| [`@bryntum/gantt-community`](https://github.com/bryntum/bryntum)                      | **MIT**, first stable line 8.0                        | 8.0.4, 2026-12-22   | Active; the tier is under two months old                          | Plain JS; wrapper with no declared peer                                                 |
| [`frappe-gantt`](https://github.com/frappe/gantt)                                     | MIT                                                   | 1.4.2, 2026-12-21   | Active, busy in December 2026                                     | Plain JS, wrapper is ours                                                               |
| [`@visactor/vtable-gantt`](https://github.com/VisActor/VTable)                        | MIT                                                   | 1.26.9, 2026-11-20  | Active; 453 open issues and pull requests in the whole repository | Plain JS on canvas; the sister React package accepts 19                                 |
| [`vis-timeline`](https://github.com/visjs/vis-timeline)                               | Apache-2.0 or MIT                                     | 8.8.3, 2026-12-26   | Active                                                            | Plain JS; 9 peer packages, `moment` among them                                          |
| [`gantt-task-react`](https://github.com/MaTeMaTuK/gantt-task-react)                   | MIT                                                   | 0.3.9, July 2022    | **Archived**                                                      | Peer `^18` only                                                                         |
| [`@syncfusion/ej2-react-gantt`](https://www.syncfusion.com/products/communitylicense) | Commercial; free tier by income and staff             | 36.1.30, 2026-12-23 | Active                                                            | Not evaluated                                                                           |
| DevExtreme Gantt ([licence](https://js.devexpress.com/licensing/))                    | Commercial, per developer                             | 26.2.3, 2026-12-17  | Active                                                            | Peer accepts 19                                                                         |

Versions, dates, licences and peers come from each package's record at `registry.npmjs.org/<package>`, and activity
from the GitHub API. `wx-react-gantt` is the old SVAR package, now deprecated. Out by licence or neglect: Syncfusion,
DevExtreme, `gantt-task-react`. `vis-timeline` is a general timeline, not a Gantt with a task tree. **[I]**

### 3.3 What is paid

`free` = in the edition we could use. `PAID` = only in the commercial edition.

| Function (section 25)    | SVAR                        | DHTMLX                                                                  | Bryntum                                | frappe                       | VTable-Gantt                                                 |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------- | -------------------------------------- | ---------------------------- | ------------------------------------------------------------ |
| Task tree and milestones | free                        | free                                                                    | free tree; milestones **[NV]**         | groups, milestones           | tree; milestones **[NV]**                                    |
| Drag and resize          | free                        | free                                                                    | free                                   | free                         | free (README)                                                |
| Draw dependencies        | free, 4 types               | free, 4 types                                                           | free                                   | arrows shown                 | links exist; editing **[NV]**                                |
| Automatic scheduling     | PAID                        | PAID                                                                    | light version free                     | —                            | —                                                            |
| Critical path            | PAID                        | PAID                                                                    | PAID                                   | —                            | —                                                            |
| Baselines                | PAID                        | PAID                                                                    | PAID                                   | —                            | [free](https://visactor.io/vtable/demo/gantt/gantt-baseline) |
| Deadlines, markers       | PAID                        | deadlines PAID, markers listed free in one table and refused in another | indicators PAID                        | —                            | mark lines free                                              |
| Working calendars        | PAID (weekend shading free) | PAID                                                                    | PAID (Core) **[NV]**                   | days off                     | **[NV]**                                                     |
| Grouping                 | PAID                        | PAID                                                                    | **[NV]**                               | free                         | **[NV]**                                                     |
| Undo                     | PAID                        | PAID                                                                    | **[NV]**                               | —                            | **[NV]**                                                     |
| Load branches on demand  | free                        | PAID                                                                    | **[NV]**                               | —                            | **[NV]**                                                     |
| Row virtualization       | free                        | free                                                                    | free (its grid) **[NV]** for this tier | only in the `timeline` entry | canvas                                                       |
| PDF export               | PAID                        | through a service: see below                                            | PAID                                   | —                            | **[NV]**                                                     |

Sources: [SVAR prices and table](https://svar.dev/react/gantt/pricing/),
[SVAR overview](https://docs.svar.dev/react/gantt/overview/),
[DHTMLX editions](https://docs.dhtmlx.com/gantt/guides/editions-comparison/), the tier table in the README of
[`@bryntum/gantt-community`](https://www.npmjs.com/package/@bryntum/gantt-community), the
[frappe README](https://github.com/frappe/gantt), the
[VTable-Gantt README](https://github.com/VisActor/VTable/tree/develop/packages/vtable-gantt).

- **Prices.** SVAR PRO: 749 USD (1 developer, 1 project, no SaaS) to 6,799 USD, perpetual with a year of updates. Given only as a fact: no paid edition may be used (3.8).
- **DHTMLX exports leave the server.** By default PDF and PNG go to the maker's online service, with a watermark in the free case; a module for one's own server exists ([export guide](https://docs.dhtmlx.com/gantt/guides/export/)). For Grafito the online service must never be used.
- **DHTMLX's extra layers** (the way to draw a baseline yourself) are [PRO only](https://docs.dhtmlx.com/gantt/api/method/addtasklayer/). So the free edition cannot be completed cleanly.

### 3.4 Accessibility, theme, size

| Library       | Accessibility                                                                                                                          | Dark theme                                         | JavaScript size (not compressed)                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| SVAR          | Hotkeys. **We found no conformance statement**                                                                                         | Yes, CSS variables                                 | 132 KB own file plus 13+ packages; those we could read add about 400 KB     |
| DHTMLX        | Best documented: targets WCAG 2.2 AA, ARIA treegrid, [conformance report](https://docs.dhtmlx.com/gantt/guides/accessibility/) **[V]** | [Yes](https://docs.dhtmlx.com/gantt/guides/skins/) | 1.1 MB (classic file) or 1.4 MB (ES file)                                   |
| Bryntum       | **[NV]**                                                                                                                               | Yes, light, dark and high contrast theme files     | Several MB of modules over 5 packages; what remains after bundling **[NV]** |
| frappe        | None documented **[NV]**                                                                                                               | **[NV]**                                           | 65 KB; `timeline` entry 93 KB                                               |
| VTable-Gantt  | Canvas: rows and bars are not elements a screen reader can read **[I]**                                                                | Themes; dark **[NV]**                              | 2.4 MB minified                                                             |
| vis-timeline  | **[NV]**                                                                                                                               | **[NV]**                                           | 1.5 MB                                                                      |
| Own component | Ours to build: [treegrid](https://www.w3.org/WAI/ARIA/apg/patterns/treegrid/) pattern                                                  | Grafito's own variables, for nothing               | Tens of KB **[I]**                                                          |

Sizes are those of the published files (`unpkg.com/<package>@<version>/?meta`). Compressed sizes were not obtained.

### 3.5 1,000 to 10,000 rows

Nothing here was measured by us. All of it is the makers' word.

- **SVAR**: "thousands of tasks", with demos of 10,000 and 100,000 tasks and virtual rows ([overview](https://docs.svar.dev/react/gantt/overview/), [product page](https://svar.dev/react/gantt/)). No figures. **[V]**
- **DHTMLX**: a [benchmark](https://dhtmlx.com/blog/javascript-gantt-performance-benchmark-handling-up-to-100000-tasks/) from 1,000 to 100,000 tasks, 60 frames per second while scrolling. Written by the maker, compares itself with rivals, and [includes PRO functions](https://github.com/DHTMLX/gantt). The tool is public, so it can be repeated. **[V]**
- **Bryntum**: in that rival's benchmark (version 7.3.6, not the Community tier) 100,000 tasks took about 54 s to be ready and about 3 GB of memory. Not neutral, so only a hint.
- **frappe**: the classic chart has an [open performance issue](https://github.com/frappe/gantt/issues/486); the `timeline` entry of 1.3.0 draws only the rows on screen, but **all** the arrows ([README](https://github.com/frappe/gantt)).
- **VTable-Gantt**: "large-scale data" without figures. **[V]**
- **Own**: unknown until the prototype is measured. Section 26 forbids claiming more.

### 3.6 Our own component

What Grafito already has:

- `TableView.tsx:449`: virtual rows of fixed height (36 px) with overscan, no library.
- `src/lib/follow-pointer.ts`: dragging by pointer, Escape to cancel, scroll near the edges.
- `src/components/calendar/views.tsx`: moving and resizing blocks over time, the same gesture as a bar.
- `jspdf` for the PDF, theme variables, translations.

What the design would be:

- A left tree (`role="treegrid"`) and a right time area sharing **one** vertical scroll and one list of visible rows.
- Bars, milestones, progress, baseline, deadline and late marks: HTML elements placed by date.
- Arrows: **one** SVG over the visible rows. An arrow is drawn when its rows' range crosses the window, found by an index of links by row, not by walking all links on each scroll.
- Only the visible dates are drawn; the scale (day, week, month, quarter, year) sets pixels per day.
- The component receives dates, float, critical flag and baseline **already worked out by the server**. A drag sends a proposal, the engine answers with every date that changes, and the view paints that. Escape or a refusal goes back.
- Canvas: not at first. It loses accessibility and theme for free; keep it for a year view of 10,000 rows if needed.

Accessibility is not optional: WCAG 2.2 [2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html)
(level AA) asks for a way without dragging. So: arrow keys over rows, a form with dates and links for each bar, and
buttons to move a bar by a day. This is needed with **any** library too.

### 3.7 Recommendation

**Build our own component in phase 6.** Reasons, in order:

1. Critical path, baselines, deadlines and real calendars are what section 25 asks for, and are paid in SVAR and DHTMLX. With them we would pay for a library in size and rules, and still draw those parts ourselves.
2. Dates may not be decided in the browser (section 25). The hard half, the engine, is ours in every case; a library with its own scheduler would fight it. What is left is drawing and gestures, and Grafito has the pieces.
3. No new package, licence or company to depend on. Three makers changed licence within a year: this time to our benefit, but a later version could change again.
4. One look, one theme and one translation system.

**Cost, honestly:**

- Roughly 2,000 to 3,000 lines of interface plus tests **[I]**: scale and dates, rows, bars, arrows, gestures, keyboard, PDF. `TableView.tsx` alone is 2,921 lines, as a measure.
- The hard parts are arrows with thousands of links, keeping both halves aligned, touch, and screen readers.
- We maintain it for ever. No vendor fixes it.

**Gate, before writing the whole of it.** A throwaway prototype with 100, 1,000, 5,000 and 10,000 packages and 1.5
links each, measuring first paint, frames while scrolling, delay of a drag, and memory, on an ordinary laptop. It must
also pass a keyboard and screen-reader check. Record the numbers in the document; set the limits with the user.

**Plan B: the `timeline` entry of [`frappe-gantt`](https://github.com/frappe/gantt) (MIT).** It has no paid edition, no
dependencies and a 93 KB file; it draws HTML, only the rows near the screen, with groups, columns, milestones, days off,
arrows and dragging. It leaves the dates to the application, as we need. What it lacks (baseline, critical marks,
drawing links, keyboard) we would add in our own copy, which MIT allows. Risks: that entry dates from
2026-12-12, all arrows are drawn at once, fingers only scroll, and no accessibility is documented.

### 3.8 Rule: open source only

The owner's rule: open source first; where a library is paid, find a free
alternative or build one if feasible. An MIT edition whose needed functions sit in a paid edition does not pass.

| Discarded              | Why                                                        | Free alternative                                           |
| ---------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| SVAR React Gantt       | Critical path, baselines, scheduling and calendars are PRO | Our own; plan B `frappe-gantt/timeline`                    |
| DHTMLX Gantt           | The same, plus extra layers and loading by branches        | Our own; plan B the same                                   |
| Bryntum Gantt          | Critical path and baselines are Enterprise                 | Our own; plan B the same                                   |
| Syncfusion, DevExtreme | Commercial licence                                         | Our own; plan B the same                                   |
| AG Grid (4.2)          | Has a paid Enterprise edition, and is not needed           | The virtual rows of `TableView`; `@tanstack/react-virtual` |
| `bpmn-js` (4.3)        | Not paid, but its watermark condition                      | Matrix and `mermaid`; `@xyflow/react`                      |

**VTable-Gantt** (MIT, no paid edition found **[NV]**) does pass, and has baselines, but it is canvas and 2.4 MB: third choice.
**`@xyflow/react`** passes as well: the library is MIT and what is paid is examples, support and removing its credit.

No library that passes works out a critical path, so that part is ours in every case.

**What building it costs** (lines of code without tests, our estimate **[I]**, not measured):

| Part                                                                                | Lines           | Difficulty | Where              |
| ----------------------------------------------------------------------------------- | --------------- | ---------- | ------------------ |
| Shared virtual rows, taken out of `TableView`                                       | 100-150         | Low        | Browser            |
| Time scale, header, zoom, non-working days                                          | 300-400         | Low        | Browser            |
| Tree, bars, milestones, progress, late marks                                        | 500-700         | Medium     | Browser            |
| Dependencies: arrows, index by row, drawing a link                                  | 350-500         | **High**   | Browser            |
| Move and resize, with proposal and answer                                           | 250-350         | Medium     | Browser            |
| Baseline and critical path, drawing only                                            | 100-150         | Low        | Browser            |
| Keyboard, form without dragging, screen reader                                      | 250-400         | **High**   | Browser            |
| PDF                                                                                 | 150-250         | Medium     | Browser            |
| **The component**                                                                   | **2,000-2,900** |            |                    |
| Critical path and float: forward and backward pass, four link types, lag, calendars | 400-600         | **High**   | Server, phases 5-6 |
| Baselines: tables, saving and comparing                                             | 200-300         | Low        | Server, phase 6    |

The two server rows belong to the engine and would be written with any library that passes. The scheduling note is
the one that decides their design; if its figures differ, use those. Building it is feasible, so nothing paid is needed.

## 4. Drag and drop, virtual tables, workflow editors

### 4.1 Drag and drop — add nothing

- Here already: `TableBoards.tsx` (native HTML drag of cards between lanes), `follow-pointer.ts`, `use-tab-drag.ts`, `WidgetGrid.tsx`.
- What the Kanban of phase 4 lacks is ordering inside a lane, touch and keyboard. All three can stand on `followPointer` plus a "Move to…" menu, which 2.5.7 needs anyway.
- Do not extend the native drag of `TableBoards.tsx` for this: use pointer events. **[I]**

| If one day it is needed                                                         | Licence    | Last release                                          | Note                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Pragmatic drag and drop](https://github.com/atlassian/pragmatic-drag-and-drop) | Apache-2.0 | 4.0.2, 2026-12-20                                     | First choice. No React peer; accessibility left to the app through [guidelines](https://atlassian.design/components/pragmatic-drag-and-drop/accessibility-guidelines) |
| [dnd-kit](https://github.com/clauderic/dnd-kit)                                 | MIT        | `core` 6.3.1 (Dec 2024); new `react` 0.5.4 (Dec 2026) | Between two generations: old one still, new one below 1.0                                                                                                             |
| [`@hello-pangea/dnd`](https://github.com/hello-pangea/dnd)                      | Apache-2.0 | 18.0.1, Feb 2025                                      | Accepts React 19; brings Redux with it                                                                                                                                |

### 4.2 Virtual tables — add nothing

- `TableView.tsx` already draws only the visible rows. Take that calculation out into a small shared hook for the list, the Gantt and long Kanban lanes, in a commit of its own. Rows of fixed height keep it simple.
- With 100,000 packages the limit is the **query**, not the drawing: pages by cursor, filters and order in PostgreSQL.
- The present table sorts and filters rows in the browser. The package list must **not** copy that. **[I]**

| If rows of variable height were needed                           | Licence | Last release                                                                    |
| ---------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| [`@tanstack/react-virtual`](https://github.com/TanStack/virtual) | MIT     | 3.15.4, 2026-12-18; accepts React 19; the natural choice beside TanStack Router |
| [`react-window`](https://github.com/bvaughn/react-window)        | MIT     | 2.5.7, 2026-12-20; accepts React 19                                             |

### 4.3 Workflow editor — add nothing

- **Phase 3: the matrix** (state × state per role and type), as Redmine does. It is a plain table: accessible, printable and quick to audit. Section 19 asks for it too.
- **A picture for reading**: `mermaid` is already a dependency and is loaded only when needed (`MermaidDiagram.tsx:111`). Generate the diagram from the definition; state names must be escaped.
- **Editing by diagram, later**: `AppCanvas.tsx` already places and drags pieces on a canvas. A workflow has some 5 to 20 states, so no engine for large graphs is needed.
- The checks (unreachable states, no way to close) are server code in any case.

| If the diagram grows                                                   | Licence                                                  | Note                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@xyflow/react`](https://github.com/xyflow/xyflow) 13.1.0, 2026-12-10 | MIT                                                      | Best option. Keyboard and ARIA [built in](https://reactflow.dev/learn/advanced-use/accessibility). Shows a credit; the maker [asks for a subscription](https://reactflow.dev/remove-attribution) to remove it, so leave it on |
| [`rete`](https://github.com/retejs/rete) 2.0.6, June 2025              | MIT                                                      | Meant for programs made of nodes                                                                                                                                                                                              |
| [`bpmn-js`](https://github.com/bpmn-io/bpmn-js) 18.33.1, 2026-11-20    | [Own licence](https://unpkg.com/bpmn-js@18.33.1/LICENSE) | **Avoid**: the watermark may not be removed, an extra condition that sits badly with AGPL **[I]**                                                                                                                             |

## 5. Imports

Rules for all of them: dry run first, a table of correspondences (source, kind, outside id → our id) with a unique key
so that repeating changes nothing, users matched by hand or by verified e-mail, original author and date kept as
data of the import, and a final report that says what was **not** brought.

### 5.1 OpenProject, API v3

What it covers ([endpoints](https://www.openproject.org/docs/api/endpoints/)): projects, programs, portfolios, work
packages, relations, types, statuses, priorities, versions, categories, sprints, labels, memberships, users, groups,
time entries, attachments, activities, budgets, saved queries, working days, wiki pages.

| Point              | Fact                                                                                                                                                                                                                                                                                                                  | Consequence                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Format             | HAL+JSON; only what the user may see is returned ([introduction](https://www.openproject.org/docs/api/introduction/))                                                                                                                                                                                                 | Ask for a token of a user who sees everything, or say what is missing                                           |
| Sign-in            | API token, OAuth 2.0                                                                                                                                                                                                                                                                                                  | Token in memory during the import, or sealed; never in logs                                                     |
| Pages              | By offset, some by cursor ([collections](https://www.openproject.org/docs/api/collections/)); the administrator sets a [maximum size](https://www.openproject.org/docs/system-admin-guide/api-and-webhooks/), 1,000 by [default](https://github.com/opf/openproject/blob/dev/config/constants/settings/definition.rb) | Take the size returned, not the size asked                                                                      |
| Incremental        | Work packages have `updatedAt` and `lockVersion` ([work packages](https://www.openproject.org/docs/api/endpoints/work-packages/))                                                                                                                                                                                     | Order by `updatedAt`, reread a small overlap; deleted ones are **not** announced, compare id lists              |
| Custom fields      | Come as `customFieldN`; the name is in the schema of the project and type                                                                                                                                                                                                                                             | Read schemas first; map by hand                                                                                 |
| Subtasks and links | Parent link and relations with type and lag in days                                                                                                                                                                                                                                                                   | Two passes: packages, then links. Lag is in working days: our calendar must match                               |
| Dates              | `scheduleManually`, `derivedStartDate`, `derivedDueDate`                                                                                                                                                                                                                                                              | Bring dates as manual, compare with our engine, switch to automatic only afterwards                             |
| Attachments        | Name, size, type, checksum and download link ([attachments](https://www.openproject.org/docs/api/endpoints/attachments/))                                                                                                                                                                                             | Good: check the sum, pass Grafito's own limits. The link may lead to outside storage: only follow allowed hosts |
| Comments           | Text, author, date, internal or not ([activities](https://www.openproject.org/docs/api/endpoints/activities/))                                                                                                                                                                                                        | Good. An internal comment must not become public                                                                |
| **History**        | `details` is a list of **formatted texts**                                                                                                                                                                                                                                                                            | Keep it as read-only "imported history". It cannot rebuild states                                               |
| Past states        | `timestamps` gives old values, but over one day old **needs an Enterprise token** ([baselines API](https://www.openproject.org/docs/api/baseline-comparisons/))                                                                                                                                                       | Do not depend on it                                                                                             |
| Roles              | The endpoint says it is only a stub: id and name ([roles](https://www.openproject.org/docs/api/endpoints/roles/))                                                                                                                                                                                                     | Permissions are mapped by hand                                                                                  |
| Workflows          | No endpoint in the list                                                                                                                                                                                                                                                                                               | **Lost.** Define them in Grafito before importing                                                               |
| Filters            | "And" only, no "or" ([filters](https://www.openproject.org/docs/api/filters/))                                                                                                                                                                                                                                        | Fine                                                                                                            |

Lost or partial: workflows, permissions of roles, structured history, form layout, boards (as saved queries at best),
meetings, passwords (never). Rate limits: **[NV]**; use low concurrency and wait after errors.

Its CSV and XLS exports ([exports](https://www.openproject.org/docs/user-guide/work-packages/exporting/)) are a second
way when there is no API access, without comments' structure or attachments. **[I]**

Its own CSV import is a good yardstick ([guide](https://www.openproject.org/docs/user-guide/work-packages/importing/)):
check first, then import; 5,000 lines and 5 MB; it does not do hierarchies, relations or custom fields. Ours can do better.

### 5.2 JTrac

| Way                                                                                                                                                                 | What it gives                                                                                                                                                   | Assessment                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Excel export of a search ([features](https://j-trac.sourceforge.io/doc/html/features.html))                                                                         | Visible columns; with history shown, rows by change ([source](https://svn.code.sf.net/p/j-trac/code/trunk/jtrac/src/main/java/info/jtrac/util/ExcelUtils.java)) | Easy, but values are localized names, with no attachments or links. A last resort                                                                                               |
| **XML API** under `/api/*`, Basic sign-in ([source](https://svn.code.sf.net/p/j-trac/code/trunk/jtrac/src/main/java/info/jtrac/web/RestMultiActionController.java)) | Item, search, all items (administrator only), users of a space. Items carry links, custom fields with labels, state, assignee and **every history event**       | Best way for items. Undocumented: the manual still lists an XML API as [future work](https://j-trac.sourceforge.io/doc/html/roadmap.html). Must be tried on a real installation |
| Copy of the database ([mapping](https://svn.code.sf.net/p/j-trac/code/trunk/jtrac/src/main/resources/jtrac.hbm.xml))                                                | Everything: `items`, `history`, `spaces`, `metadata`, `users`, `user_space_roles`, `item_items`, `attachments`                                                  | The only way to states, roles and fields, which live as XML in `metadata.xml_string`                                                                                            |
| `data` folder ([installation](https://j-trac.sourceforge.io/doc/html/installation.html))                                                                            | Attachment files, named prefix + `_` + name ([source](https://svn.code.sf.net/p/j-trac/code/trunk/jtrac/src/main/java/info/jtrac/util/AttachmentUtils.java))    | Needed: the XML only gives the attachment's number                                                                                                                              |

- Facts for the reader: "all items" writes elements one after another **without a root element**, so it is not a valid XML document as a whole; the search answer does have a root ([source](https://svn.code.sf.net/p/j-trac/code/trunk/jtrac/src/main/java/info/jtrac/util/ItemUtils.java)).
- HSQLDB is the default database and Hibernate allows others. Node has no reader for HSQLDB files that we know of **[NV]**: ask for an SQL or CSV dump made by the administrator, never a live connection (section 67).
- `history` keeps a copy of the item's fields at each step, so **real structured history is possible**, better than OpenProject's.
- Never read `users.password`.
- Lost: wiki, saved searches, dashboards. Say "partial import" in the interface.
- Proposal: XML API or an administrator's export, plus the attachments folder as a ZIP. Before building it, **ask the user whether a real JTrac exists to migrate**; if not, postpone it.

### 5.3 CSV and XLSX

- **CSV: ready.** `src/domain/vault/table.ts` reads commas and semicolons, quotes and line breaks, and `toCsv` already guards against formulas. Missing: tab as separator, UTF-16, and size limits read as a stream.
- [OWASP](https://community.owasp.org/attacks/CSV_Injection) also lists line feed and the full-width forms of `=+-@` as dangerous starts, and warns that Excel may drop the protection when a file is saved again. `FORMULA_START` does not cover those two cases: small follow-up for the shared function.
- **XLSX: no reader today.** The repository only writes blank files (`office-blank.ts`); editing is done by the office service. Options:
  - Best: read it ourselves, since an XLSX is a ZIP of XML and `fast-xml-parser` is a dependency. A ZIP reader is missing as a direct one: `fflate` (MIT, no dependencies) is already in `package-lock.json` through others.
  - [`read-excel-file`](https://www.npmjs.com/package/read-excel-file) and `write-excel-file` (MIT, December 2026): live, small set of functions.
  - `xlsx` in npm is stuck at 0.18.5; its maker says so and serves 0.20.3 from [its own server](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/): awkward for Dependabot. `exceljs` has had no release since October 2023. Avoid both.
- Limits needed: size after unzipping, number of entries, rows, no external entities. Lost: formulas (take the stored value), merged cells, colours, comments.

### 5.4 ICS

- `ical.js` and `src/domain/calendar/ics.ts` (writes `VEVENT`) are here.
- **Export only.** Milestones and due dates as events, through a private link per person that can be revoked. That is also what OpenProject offers ([calendar](https://www.openproject.org/docs/user-guide/calendar/)).
- iCalendar has a task component (`VTODO`), with due date, progress and `RELATED-TO` ([RFC 5545](https://www.rfc-editor.org/info/rfc5545/)), but support in calendar programs is uneven **[NV]**, so use events.
- Import: not worth it. No real dependencies, hierarchy or work. Lost: nearly everything but title and dates.

### 5.5 Microsoft Project

- **XML (MSPDI): viable.** Documented by Microsoft: tasks, resources, assignments, calendars, custom fields and baselines ([introduction](https://learn.microsoft.com/en-us/office-project/xml-data-interchange/introduction-to-project-xml-data?view=project-client-2016), [tasks](https://learn.microsoft.com/en-us/office-project/xml-data-interchange/task-elements-and-xml-structure?view=project-client-2016)). The published schema is that of 2007.
- Traps: lag is in **tenths of a minute** ([LinkLag](https://learn.microsoft.com/en-us/office-project/xml-data-interchange/linklag-element?view=project-client-2016)); durations are ISO 8601 working time; hierarchy comes from outline level and order; links between projects are flagged and cannot be followed.
- `fast-xml-parser` is enough. Import dates as manual and compare with our engine: the two will not always agree.
- Lost or simplified: work spread over time, resource levelling, cost rates, views, macros, split tasks.
- **`.mpp`: no.** A binary format. [MPXJ](https://www.mpxj.org/) reads it, but it is Java, LGPL, and would add a Java or .NET service. Ask people to save as XML. OpenProject itself points to going [through Excel](https://www.openproject.org/docs/system-admin-guide/integrations/).

## 6. Webhooks and deduplication

### 6.1 Today in Grafito

`src/routes/api/git/hook/$id.ts` checks `X-Hub-Signature-256` over the raw body in constant time, or compares
`X-Gitlab-Token`; it limits the body to 1 MB and answers 202. It keeps no delivery id, which is fine because a repeat
only asks for another sync. **It is not enough for the tracker**, where a repeat could create an item twice.

### 6.2 GitHub

| Fact                                                                                                                          | Source                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HMAC-SHA256 of the raw body, hexadecimal, prefixed `sha256=`, in `X-Hub-Signature-256`. The SHA-1 header is only for old uses | [validating](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [events](https://docs.github.com/en/webhooks/webhook-events-and-payloads) |
| `X-GitHub-Delivery` is unique per event, and **the same when it is redelivered**                                              | [best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)                                                                    |
| Answer 2xx within 10 seconds; do the work afterwards                                                                          | same                                                                                                                                                                      |
| **Failed deliveries are not retried by GitHub**                                                                               | [failed deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)                                                                |
| Bodies up to 25 MB; larger events are not sent                                                                                | [events](https://docs.github.com/en/webhooks/webhook-events-and-payloads)                                                                                                 |

- There is no signed time stamp, and the delivery id is a header **outside** the signature **[I]**: somebody holding a captured body could change the id. So also make each action idempotent by its content (commit SHA, PR number and state).
- Because nothing is retried, a periodic reconciliation through the API is needed.

### 6.3 GitLab

| Fact                                                                                                                                                                                       | Source                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `X-Gitlab-Token` is the secret in plain text: it proves nothing about the body. Not recommended for new hooks                                                                              | [webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)     |
| **Signing token** since 19.0, general in 19.1. HMAC-SHA256 over `{webhook-id}.{webhook-timestamp}.{raw body}`, base64, prefix `v1,`. The key is what follows `whsec_`, decoded from base64 | same                                                                        |
| `webhook-signature` may hold several signatures separated by spaces: any match is valid                                                                                                    | same                                                                        |
| `webhook-id` (equal to `Idempotency-Key`, which exists since 17.4) stays the same across retries                                                                                           | same                                                                        |
| Four failures in a row suspend the hook for a while; 40 disable it. 4xx answers count                                                                                                      | same                                                                        |
| Events may arrive out of order in some configurations                                                                                                                                      | [events](https://docs.gitlab.com/user/project/integrations/webhook_events/) |

- Accept the signature when present and the plain token only for older servers. If a link has a signing token, a request without a signature must be refused, or the check could be skipped. **[I]**
- Id and time are signed here, so refuse old time stamps (five minutes is a usual margin **[NV]** for GitLab).

### 6.4 Proposed record

- Table of deliveries: provider, link, delivery id, SHA-256 of the body, event, received at, result. Unique on (link, delivery id). Insert **after** checking the signature and before acting, in the same transaction as the queue.
- Keep the body only while it is pending, and delete old rows. No tokens or bodies in the log.
- The state of an item changes only if its workflow allows it; if not, leave a note on the item.

### 6.5 Grype

- Apache-2.0, 0.124.0 of 2026-12-17 ([repository](https://github.com/anchore/grype)). It is a command, not a service: it sends no webhooks. The CI would post its JSON to a Grafito endpoint with a token of its own.
- Its inner fingerprint is vulnerability id + namespace + package id, and that package id contains name, version, type **and location** ([source](https://github.com/anchore/grype/blob/main/grype/match/fingerprint.go)). It is not in the JSON match ([model](https://github.com/anchore/grype/blob/main/grype/presenter/models/match.go)), and it changes when the package is updated or moved. **Do not use it as our key.**
- The JSON does give id, namespace, severity, related ids, package name, version, type, purl and locations, and for an image its tags and digests ([package](https://github.com/anchore/grype/blob/main/grype/presenter/models/package.go), [image](https://github.com/anchore/syft/blob/main/syft/source/image_metadata.go)).
- **Proposed key**: `grype` + image _repository name_ + vulnerability id (the CVE among the related ids when there is one) + package type and name. **[I]** Digest, version and location are data of each sighting, not part of the key: the digest changes with every build and would open a new item each time.
- The same CVE may come under a GHSA and a distribution id: group by the related ids.
- Gone from a scan → mark "not seen since", never close by itself (section 52). An image not scanned is not a fixed image.

### 6.6 Dependabot

- Event `dependabot_alert`. A GitHub App needs read access to Dependabot alerts ([event](https://docs.github.com/en/webhooks/webhook-events-and-payloads#dependabot_alert)). Actions with a published schema: created, dismissed, fixed, reintroduced, reopened ([schemas](https://github.com/octokit/webhooks/tree/main/payload-schemas/api.github.com/dependabot_alert)); the current event page also mentions changes of assignee, so accept unknown actions without failing.
- API: states `open`, `dismissed`, `fixed`, `auto_dismissed`; up to 100 per page; each alert has number, GHSA id, manifest path and the reason for dismissal ([API](https://docs.github.com/en/rest/dependabot/alerts)).
- **Key**: repository id (not its name, which can change) + alert number. To join it with Grype: GHSA or CVE + package.
- `fixed` proposes closing; it does not close. `auto_dismissed` is not the same as fixed.
- Other GitHub scanners: code scanning recognizes repeats through `partialFingerprints` in SARIF ([SARIF](https://docs.github.com/en/code-security/reference/code-scanning/sarif-files/sarif-support)): use it when present.

## 7. Could not be verified, and open questions

1. Real speed of any library, or of our own component, with 1,000 to 10,000 rows. Only the makers' word.
2. Compressed size of each library: the usual service refused automated reading.
3. `frappe-gantt/timeline`: speed, accessibility, dark theme and touch. SVAR: accessibility (now discarded, 3.8).
4. Bryntum Community: accessibility, bundled size, virtual rows and calendars in that tier. The tier is weeks old; its documentation pages did not give their content without a browser.
5. DHTMLX: time markers are free in the feature table but appear among PRO plugins in the text of the same page.
6. VTable-Gantt: editing of links, dark theme and accessibility.
7. OpenProject: rate limits of the API; WIP limits; critical path (not found, not proven absent); from which edition or version project-based identifiers exist.
8. JTrac: the XML API was read in the source, not run. Nobody here has tried it against a real installation.
9. Trivy, Acunetix, SonarQube, Prometheus and Grafana (section 52) were outside this task.
10. The plan table of OpenProject's enterprise guide is headed as a preview from May 2025; we took the pricing page as the current one, and both agree on what we cite.

## 8. Options taken, with the reason

Taken by recommendation so that the design can go on (the owner asked for it). They
stay open to change when the user reviews `docs/PROJECTS-DESIGN.md`.

1. **Gantt: our own component, `frappe-gantt/timeline` as plan B.** By the open-source rule (3.8), SVAR, DHTMLX and
   Bryntum are out: critical path and baselines are in their paid editions. The gate of 3.7 still applies.
2. **Imports: CSV first, then OpenProject; JTrac last, and only once a real installation or export exists to test with.**
   CSV reading is already here and serves every tool. OpenProject has a documented API. JTrac's XML API was only read
   in its source, so building on it blind would be guesswork. We do not know whether either installation exists.
3. **GitLab: accept both ways.** Signature when the link has a signing token, and then a request without it is refused;
   plain token only for links without one (servers before 19.0). This needs no knowledge of the version in use.
