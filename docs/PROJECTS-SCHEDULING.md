# Projects & Tracker: scheduling and resources

> Part of [Projects & Tracker: design](PROJECTS-DESIGN.md), Phase 0 (2026-12-27). Calendars, dependencies, critical path, Gantt, load and hours.
> Where it differs from the design, the design decides.

Read-only study of `main` at `838abd7`, 27 December 2026. Nothing in the repository was changed.
Everything marked **new** does not exist yet. Names of projects and packages (`project`, `work_package`,
`end_date`, `applyChanges`, levels 1 read, 2 work, 3 manage) are those of [the work engine](PROJECTS-ENGINE.md), the work engine, also a proposal.

## 0. Summary

- **One pure function**, `schedule(input)`, new, in `src/domain/projects/`. It receives packages,
  dependencies, compiled calendars and a date; it returns dates, floats, the critical set and warnings. No
  database, no clock, no React. The same function serves the preview, the simulation and the real change.
- **Plans are made of days, effort of minutes.** A planned date is a local date (`YYYY-MM-DD`), the finish
  included. It has no time zone, so UTC and clock changes cannot move it.
- **Two modes.** Manual: the person's dates are never moved, only warned about. Automatic: the engine sets them.
  A manual package without dates is simply not planned, which is how an incident enters.
- **Nothing moves by itself.** Neither the passing of days nor a new holiday changes a date. If an edit moves other
  packages, the person sees which ones first, and what is written is exactly what they saw.
- **Dates are stored; floats and the critical path are not.** They are calculated when the schedule is opened,
  so they can never be out of date.
- **Resource levelling is out.** The engine shows over-assignment; it never moves work to solve it.
- Checked with a throwaway prototype: 35 cases calculated by hand, and random networks against
  a second, naive program (60,000 different ones when the engine was written). That second program found an error the hand-made cases had missed (section 4.3).

What the repository already gives, and is reused:

| What                                                                              | Where                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Dates as text or day number, weekday, `local()`, `instant()`, `isTimeZone()`      | `src/domain/calendar/time.ts`                                |
| Pure code, imports with `.ts`, tested with `node --test`                          | `src/domain/`, `tests/domain/`                               |
| Subtrees and refusal of cycles in a tree                                          | `src/domain/hierarchy.ts`, `src/domain/orgs.ts`              |
| A calendar made of something else, never copied as events («Correos programados») | `SCHEDULED` in `src/server/calendar.functions.ts`            |
| Showing or hiding any calendar; `calendar_pref.calendar_id` has no foreign key    | `migrations/0071_calendar.sql`                               |
| Changes that say which version they were made on                                  | `src/server/calendar-events.ts`                              |
| `sql.transaction`, row locks (`for update`), advisory locks                       | `src/lib/db.ts`, `src/server/chat.ts`, `src/server/calls.ts` |
| Periodic work done by one instance only                                           | `claimJob` in `src/server/jobs.ts`                           |
| Notices in the bell, told live                                                    | `src/server/notices.ts`                                      |
| Virtual rows of fixed height, without a library                                   | `ROW_HEIGHT` in `src/components/vault/TableView.tsx`         |
| Work in a browser worker                                                          | `src/components/vault/graph3d.worker.ts`                     |
| Finger or mouse, long press                                                       | `src/app/touch.ts`                                           |

What it does not have: working hours, holidays, absences or capacity (a search found none), nor a time zone of the
installation, the organization or the person. The calendar takes the browser's (`zone()` in
`src/app/calendar/dates.ts`); `TZ` is only for dates in emails.

---

## 1. Semantics

### 1.1 A planned date is a local date

| Datum                             | What it is                                 | Stored as                   |
| --------------------------------- | ------------------------------------------ | --------------------------- |
| Planned start, planned finish     | Whole days, **both included**              | `date`                      |
| Deadline, not-before date         | A day                                      | `date`                      |
| Actual start, actual finish       | The day it happened, in the project's zone | `date`                      |
| Day of a time entry               | The day the person says they worked        | `date`                      |
| When a row was created or changed | An instant                                 | as the work engine's tables |

- `src/lib/db.ts` already returns `date` as `YYYY-MM-DD` text with Postgres and with PGLite, so `date` is safe and
  checks itself. (`calendar_event` keeps its days as `text`; `date` is better here because SQL compares ranges.)
- **The finish is included**: «4 to 8 January» is five days if all are worked. It is what a person reads.
- **The calendar of Grafito does the opposite**: `calendar_event.end_date` is the day after. The conversion lives in
  one new function with its own test, or milestones will appear a day off.
- Inside the engine a finish is kept as the **boundary** after it (`finish + 1`). Then every type of dependency
  compares two boundaries, without special cases of one day.

### 1.2 Day as the smallest unit of a plan

The MVP plans in days, not hours. Two tasks of 4 hours that depend on each other take two days, unless a
lead of one day is given. Reasons: the date in the assignment's own example is a day; hours would need a start hour for every
package and person; and nobody keeps such a plan up to date. Hours do count for effort, capacity and load. The
working hours of a calendar are kept as intervals, so a finer engine, or the SLA of phase 12, can use them later.

### 1.3 Four measures that are never mixed

| Measure      | Unit in the database                   | Example              |
| ------------ | -------------------------------------- | -------------------- |
| Duration     | Working days of the package's calendar | 5 days               |
| Elapsed time | Calendar days, calculated              | Friday to Tuesday: 5 |
| Effort       | Minutes: estimated and remaining       | 16 h = 960           |
| Logged time  | Minutes                                | 3 h 30 = 210         |

Minutes are integers, so no sum has rounding errors. «One day» of effort does not exist in the engine: 16 h typed as «2 d»
would need to assume eight hours. The interface asks for hours.

A package has a duration in one of two ways:

- **Fixed** (the default): the person says «3 working days». The calendar is the project's.
- **By effort**: the engine takes the estimated effort and the working minutes of the main assignee, day by day.
  16 h are two days for somebody at 8 h, four at 4 h, and more if they are away. Only these packages move when an
  absence changes, and only when somebody replans.

### 1.4 Milestones

A milestone has duration zero and one date. It **happens at the end of that day**, and that day is a working one.

- Work finishes on Friday 8: its milestone is Friday 8, not Monday 11. What follows starts on Monday 11.
- A kick-off dated Monday 4 «uses» Monday: what follows it starts on Tuesday 5. If the work begins that same day, the kick-off
  needs no dependency, or a lead of one day. This is the cost of the rule, and the help text says so.

### 1.5 Time zones and daylight saving

- A project's calendar has **one time zone**. It only answers «what day is it today for this project?», for
  overdue, for «replan from today» and for the hour of reminders: `local(Date.now(), zone).date`.
- The zone of who looks never moves a bar: the 4th is the 4th everywhere.
- Clock changes: day arithmetic uses day numbers, never 24 hours. Working minutes are those of the wall clock, so
  a day of 08:00-12:00 and 13:00-17:00 is always 480.
- People in other zones: no hours are matched. A documented limit.

---

## 2. Working calendars

### 2.1 Levels

A calendar (**new**, `work_calendar`) belongs to one of: the instance, an organization, a project, a person. It holds:

- **A week**, or none: for each weekday, a list of intervals in minutes. `[[480,720],[780,1020]]` is 08:00-12:00 and
  13:00-17:00. An interval ends after it starts, does not cross midnight and does not overlap another.
- **Exceptions**: a range of dates, with no hours (holiday, absence) or with other hours (short day, a Saturday worked).
- **A time zone**, or none (not for people).

Teams have none in the MVP: a team's capacity is the sum of its people. A project can carry the exception a team needs.

### 2.2 How they combine

For a project: project, its organization, each organization above it, the instance. For a day:

1. The **nearest exception** that covers the day decides. The project can say «we do work this holiday».
2. If there is none, the **nearest week** decides.
3. If nobody has a week, the extension is not configured: automatic planning is refused with a clear message.

Rule 1 goes before rule 2 on purpose: a project with its own week (Monday to Saturday) still observes the holidays of its
organization.

For a person: their own calendar, the organization chosen as their base and those above it, the instance. The base has to be
**stated**, because `app_org_member` lets a person be in several organizations and nothing says which one is theirs. With
one organization it is that one; with several and none chosen, the instance's calendar is used and the screen says so.

For a package planned by effort, a day counts if **the project works that day and the person has minutes**. The minutes
are the person's, times the package's dedication (100% unless changed).

### 2.3 No assumption of eight hours

- No constant of 8 h, 5 days or 40 h in the engine. The instance's calendar is created when an administrator turns the extension
  on, from a form that proposes Monday to Friday, 08:00-12:00 and 13:00-17:00, and asks for the time zone. The
  administrator confirms it.
- Half days, three-day weeks and different hours each day are weeks like any other.
- If a person has no minutes within the horizon, the package is returned with `no_capacity` and keeps its dates.

### 2.4 Holidays and absences

- A holiday is a row per year. No yearly repetition: many move. An `.ics` of holidays can be
  imported later with the existing `parseIcs` (`src/domain/calendar/ics.ts`).
- **An absence keeps no reason.** Neither «medical» nor «holiday»: only «not available», the dates and who wrote it.
  What is not kept cannot leak, and the engine does not need it.
- A change of calendar **moves nothing**. Projects whose last planning is older than the change show «The working calendar
  changed: review the dates», which opens the preview.

### 2.5 Compiled form

For the engine, a calendar becomes an array of minutes per day plus two cumulative sums (working days, minutes). Then «the third
working day after this one» is one lookup, and «when do these 960 minutes end» a binary search. The number of levels and
exceptions stops mattering after compiling.

---

## 3. The engine

### 3.1 Files, all new

```text
src/domain/projects/
  work-calendar.ts   resolve levels, compile, step and lag over a compiled calendar
  schedule.ts        schedule(): graph, two passes, floats, critical set, warnings
  plan-diff.ts       what changes between the stored dates and a result, and its fingerprint
  load.ts            spread effort over days, compare with capacity
  progress.ts        progress methods
src/server/projects/
  planning.ts        load the input, preview, apply inside a transaction
tests/domain/projects/  one test file for each
```

### 3.2 Signatures

```ts
/** Minutes of work of each day from `base` (a day number of domain/calendar/time.ts), with sums. */
export type CompiledCalendar = {
  base: number;
  minutes: Uint16Array;
  /** Working days, and minutes, before each day; and the day of the nth working day. */
  daysBefore: Int32Array;
  minutesBefore: Float64Array;
  nth: Int32Array;
};
export type CalendarLevel = {
  /** Monday to Sunday, minutes of each; null: this level does not say. */
  week: readonly number[] | null;
  exceptions: readonly { from: string; to: string; minutes: number }[];
};
/** Levels from the nearest to the furthest. `within`: only the days another calendar works. */
export function compileCalendar(
  levels: readonly CalendarLevel[],
  range: { from: string; to: string },
  within?: CompiledCalendar,
): CompiledCalendar;

export type PlanItem = {
  id: string;
  parentId: string | null;
  mode: "manual" | "auto";
  amount:
    { kind: "days"; days: number } | { kind: "effort"; minutes: number } | { kind: "milestone" };
  /** Key in `calendars`: "project", or the one of a person. */
  calendar: string;
  /** Those stored. Of a manual package they decide; null: it is not planned. */
  start: string | null;
  finish: string | null;
  notBefore: string | null;
  deadline: string | null;
  actualStart: string | null;
  actualFinish: string | null;
  cancelled: boolean;
};
export type Dependency = {
  id: string;
  from: string;
  to: string;
  type: "FS" | "SS" | "FF" | "SF";
  /** Positive: lag. Negative: lead. */
  lag: number;
  lagUnit: "working" | "calendar";
};
export type PlanInput = {
  projectStart: string;
  /** Null: the passing of time moves nothing. A date: replan from that day. */
  statusDate: string | null;
  calendars: ReadonlyMap<string, CompiledCalendar>;
  items: readonly PlanItem[];
  dependencies: readonly Dependency[];
};

export type PlannedItem = {
  start: string;
  finish: string;
  lateStart: string | null;
  lateFinish: string | null;
  /** Working days of its calendar; null for finished work and for parents. */
  totalFloat: number | null;
  freeFloat: number | null;
  critical: boolean;
};
export type PlanWarning = {
  code:
    | "conflict"
    | "out_of_sequence"
    | "deadline"
    | "non_working"
    | "undated"
    | "no_capacity"
    | "no_effort"
    | "ignored_dependency";
  /** Of the package, or of the dependency in the last one. */
  id: string;
};
export type PlanResult =
  /** `path`: package ids; of a cycle, in its order. */
  | { ok: false; code: "cycle" | "own_ancestor" | "parent_dependency" | "horizon"; path: string[] }
  | {
      ok: true;
      finish: string | null;
      items: ReadonlyMap<string, PlannedItem>;
      criticalDependencies: readonly string[];
      warnings: readonly PlanWarning[];
    };
export function schedule(input: PlanInput): PlanResult;

type Dates = { start: string | null; finish: string | null };
export type PlanChange = { id: string; before: Dates; after: Dates };
export function planChanges(items: readonly PlanItem[], result: PlanResult): PlanChange[];
/** The same changes give the same text, whatever their order. */
export function planFingerprint(changes: readonly PlanChange[], finish: string | null): string;
/** A what-if: the same input with some items changed. Writes nothing. */
export function withOverrides(
  input: PlanInput,
  changes: ReadonlyMap<string, Partial<PlanItem>>,
): PlanInput;
```

### 3.3 Steps

**1. Graph.** Nodes are the packages without children («leaves»), and an entry and an exit for each parent. Cancelled packages are out.
Dependencies are edges; the entry goes before every child and the exit after every child.

**2. Order** (Kahn). What is left over holds a cycle: it is walked back to return the packages in it. The order of ties does not
matter: each date is the maximum of its bounds, so there is one solution only. Cycles and lists are returned by id, so the same
input always gives the same output.

**3. Forward.** Each package takes the greatest of its bounds. `s` and `f` are the boundaries of its predecessor (`f` = the day
after the last one), and `lag()` steps over the project's calendar:

| Type | Bound on the successor              | With lag 0, in words                             |
| ---- | ----------------------------------- | ------------------------------------------------ |
| FS   | its start ≥ `lag(f)`                | starts the next working day                      |
| SS   | its start ≥ `lag(s)`                | may start the same day                           |
| FF   | the day after its finish ≥ `lag(f)` | may finish the same day                          |
| SF   | the day after its finish ≥ `lag(s)` | finishes the working day before the other starts |

Then, for an automatic package:

- Start = first working day not before the project's start, its `notBefore`, `statusDate` and the bounds on its start.
- If there is a bound on its finish, the start is the first working day **whose finish reaches it**.
- Finish = start plus its duration, or the day its minutes run out.
- Milestone: the first working day whose end is not before the bounds.

**4. Backward**, from the last finish of the project. The same edges the other way round, with the exact inverse of `lag()`: «the
latest boundary that still gives this date». Deadlines limit the late finish of their package.

**5. Floats**, in working days of the package's own calendar:

- **Total**: how many days its start can slip without moving the project's finish, breaking a deadline, or running into
  a manual date.
- **Free**: how many without changing the date of any other package. Never negative, and with a deadline of its own never beyond it.
- **Critical**: total float of zero or less. Negative says how many days are missing.
- **Critical dependency**: both ends are critical and the edge is the one that sets the successor's date. This is what the Gantt draws
  in red; there may be several paths, and they are all shown.

### 3.4 Modes and constraints

| Case                                 | What the engine does                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Automatic, not started               | Sets both dates                                                                                                      |
| Manual, with dates                   | Leaves them. `conflict` if a dependency is not met, `non_working` if they fall on a day off. Its successors use them |
| Manual, without dates                | Not planned: not drawn, and holds nobody (`undated`)                                                                 |
| Started (`actualStart`)              | Its start is fixed. Its finish is the start plus the duration, and not before `statusDate`                           |
| Finished (`actualFinish`)            | Both are fixed at what happened. No float                                                                            |
| Started before a predecessor allowed | `out_of_sequence`; its start is not touched                                                                          |
| Cancelled                            | Out. Its dependencies are ignored and listed: whoever depended on it decides                                         |

Constraints of the MVP are only two, besides manual mode:

- `notBefore`: start no earlier than.
- `deadline`: moves nothing; warns and gives negative float.

«Must start on» and «must finish on» are what manual mode is. «As late as possible» is left for later: it needs a third
pass and is seldom understood.

New packages are **manual and without dates**. A tracker of incidents never meets the engine, and an incident enters the
schedule by getting dates, without being copied.

### 3.5 Parents

- Their dates are always the first start and the last finish of what is under them. They cannot be typed. A phase planned from the top
  is a package with dates until it gets its first planned child. Its own dates are then kept in the history.
- Manual parents, with a gap between their dates and their children's, are left out: two truths for one bar.
- A dependency of a parent **means the same dependency for each leaf under it**. That holds exactly, both forwards and backwards, for:
  into a parent, FS and SS; out of a parent, FS and FF. The other four are refused with an explanation: they would need «at
  least one child», which has no exact float.
- A dependency between a package and its own ancestor is refused.
- A package with FF or SF into it, or SS or SF out of it, cannot get children until those change.
- The entry and exit nodes avoid `children × successors` edges. They can also refuse a few networks that a person could solve by hand
  (after one child and before another of the same parent, through the parent). The message shows the path.

### 3.6 Several projects

One planning run covers **one project**. A predecessor in another project comes in as a fixed date; if it moves, the project
that depends on it shows «A date you depend on changed: review». Nothing is written in it.

This keeps permissions, locks and history inside one project, and avoids that a change by A moves the plan of B, who never saw it.
Subprojects are projects: their parent shows their dates and does not plan them.

Cycles are refused over **all** projects when a dependency is created: a recursive query from its target that must not reach its
origin, inside the same transaction as the insert and under one advisory lock for the whole extension (two people adding A→B and B→A at once
would otherwise both pass). If the path crosses a project the person cannot see, the message only says that it goes through another project.

### 3.7 «Recalculate only what is affected»

The assignment asks for it «when possible». Proposal: **calculate the project whole, write only what changes.**

- The calculation is `O(packages + dependencies)`, and `O(log days)` more for each package by effort. Section 4.4 has the measures.
- A partial calculation gives the same dates for the successors, but floats need the whole project anyway: moving the last
  finish changes the float of everybody.
- What costs is rows written, history and notices. The diff limits those to the packages whose dates change.

The list of affected packages is that diff. If a measure in phase 5 says otherwise, the forward pass can start at the changed node and stop where dates
do not change, without touching the signature.

### 3.8 Preview, apply, simulate

```text
edit ─▶ load the project ─▶ schedule(with the edit) ─▶ diff ─┬─ only this package changes ─▶ write
                                                            └─ others change ─▶ show, with fingerprint
confirm(edit, fingerprint) ─▶ lock ─▶ load again ─▶ schedule ─▶ same fingerprint? ─┬─ yes ─▶ write
                                                                                  └─ no ─▶ show the new preview
simulate(overrides) ─▶ load ─▶ schedule ─▶ diff, finish, critical set                (no write path)
```

- The preview shows each package with its dates before and after, the project's finish before and after, new warnings, and those that enter or leave the critical
  path.
- A simulation is the preview without the button. «What if this slips three days?» adds three to the duration or to `notBefore`. It is not
  stored: it can be repeated from its link. Saving scenarios is left for later.
- `schedule()` could also run in the browser. It is not used to decide: the browser may not hold every package.

### 3.9 Known limits, to be written in the user guide

1. **Several calendars.** «Float zero» and «on the longest path» stop being the same. A package that works on weekends and finishes on Friday
   has two days of float before a Monday start, and still sets that start (case T31). It is shown as «sets the date of…», not as critical.
2. **Manual dates** cut the path: before one, float is measured up to it; it does not say that the project's finish moves.
3. **Deadlines not met** give negative float to all that leads to them; the most negative one is where to look first.
4. **People are not a limit.** Two packages of one person on the same days are both planned. The load view shows it (section 6). The real finish may
   be later than the calculated one, and the screen says so.
5. **Whole days** (1.2).
6. **Horizon.** Calendars are compiled for the years of the project plus a margin, 20 years at most. Beyond, `horizon` is returned.
7. **One main assignee** sets the pace of a package by effort. Collaborators do not shorten it.

---

## 4. Test cases

### 4.1 Worked by hand

Unless said: project from **Monday 4 January 2027**; Monday to Friday, 8 h; weekend 9-10 January; `d` = working days; T =
total float, F = free float. Dates are days of January 2027.

| Case | Input                                                                         | Expected                                                                 |
| ---- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| T01  | A 3d, B 2d, FS                                                                | A 4-6, B 7-8; T0 F0 both                                                 |
| T02  | A 5d, B 2d, FS over the weekend                                               | A 4-8, B 11-12                                                           |
| T03  | A 3d, B 2d, FS lag 2                                                          | A 4-6 (7 and 8 waited), B 11-12; T0                                      |
| T04  | A 5d, B 2d, FS lead 1                                                         | A 4-8, B 8-11 (they overlap on the 8th)                                  |
| T05  | A 5d, B 1d, FS lag 2 **calendar** days                                        | B 11 (Saturday and Sunday are the lag)                                   |
| T05b | The same with 2 **working** days                                              | B 13                                                                     |
| T06  | A 5d, B 4d, SS lag 2                                                          | A 4-8, B 6-11; T0 both                                                   |
| T07  | A 5d, B 2d, FF                                                                | A 4-8, B 7-8                                                             |
| T08  | A 5d, B 2d, FF lag 1                                                          | B 8-11                                                                   |
| T09  | A 3d not before the 13th; B 3d, SF from A                                     | A 13-15 T0; B 8-12 T3                                                    |
| T10  | A 3d, B 2d, FS; holiday on Wednesday 6                                        | A 4-7, B 8-11                                                            |
| T11  | T10's A; the organization has the holiday, the project works that day         | A 4-6                                                                    |
| T12  | A 6d, B 1d, FS; Saturday 9 worked, 4 h                                        | A 4-9, B 11                                                              |
| T13  | A by effort, 16 h; person at 8 h                                              | A 4-5                                                                    |
| T14  | 16 h; person at 4 h, Monday to Friday                                         | A 4-7                                                                    |
| T15  | 16 h; person at 6 h on Monday, Wednesday and Friday                           | A 4-8 (6 + 6 + 4)                                                        |
| T16  | T14, away on the 5th and 6th                                                  | A 4-11 (4, 7, 8, 11)                                                     |
| T17  | A 5d → milestone M → B 1d                                                     | A 4-8, M 8, B 11; T0 all                                                 |
| T18  | A 5d → M lag 1; kick-off K → C 1d                                             | M 11; K 4, C 5                                                           |
| T19  | A 2d, not before Saturday 9                                                   | A 11-12                                                                  |
| T20  | A 5d, deadline on the 7th                                                     | A 4-8, T −1, critical, `deadline`                                        |
| T21  | A 2d → B 3d, C 3d, E 1d → D 1d                                                | A 4-5; B and C 6-8; E 6, T2 F2; D 11. Two critical paths: A-B-D, A-C-D   |
| T22  | A 2d → B 5d → D 1d; A → C 2d → C2 1d → D                                      | B 6-12 T0; C 6-7 T2 **F0**; C2 8 T2 F2; D 13                             |
| T23  | T22 with C three days longer (simulation)                                     | C 6-12 T0; C2 13 T0; D 14; B now T1 F1: another critical path, finish +1 |
| T24  | A → B → C → A, and C → X                                                      | Refused: `cycle`, path A, B, C (not X)                                   |
| T25  | Parent P with child A: P → A; X → P as FF; P → X → A                          | Refused: `own_ancestor`; `parent_dependency`; `cycle`                    |
| T26  | Y 1d → P {A 2d → B 3d} → X 1d                                                 | Y 4; A 5-6; B 7-11; P 5-11; X 12                                         |
| T27  | A 3d → B 2d, not started; replan from the 11th                                | A 11-13, B 14-15                                                         |
| T28  | The same, A started on the 4th and not finished                               | A 4-11, B 12-13                                                          |
| T29  | A finished on the 12th                                                        | A 4-12, B 13-14                                                          |
| T30  | A 5d → B manual 7-8 → C 1d                                                    | B stays, `conflict`; A T −2; C 11                                        |
| T31  | A 5d in a calendar of seven days → B 1d in one of five                        | A 4-8 T2 F2, B 11 T0 (limit 1 of 3.9)                                    |
| T32  | A 2d from Friday 12 **March**, B 1d, FS; clocks change on the 14th in the USA | A 12-15 March, B 16 March                                                |
| T33  | Instant `2027-01-05T02:30Z`, project in `America/Mexico_City`                 | Today is the 4th, not the 5th                                            |
| T34  | A 1d after an incident without dates and after a cancelled package            | A 4; two warnings                                                        |

How two of them are calculated:

- **T09.** SF: B may finish the working day before A starts. A starts on Wednesday 13, so B finishes on Tuesday 12 or later: three days
  back from the 12th are 12, 11 and 8. The project finishes on the 15th, so B can slip 3 days (13, 14, 15).
- **T22, C.** The project's finish needs C2 done by the 12th. C2 can go from the 8th to the 12th, two working days (11, 12). C
  the same two; but if C slips one, C2 moves: free float 0.

### 4.2 Load

| Case | Input                                  | Expected per day                            |
| ---- | -------------------------------------- | ------------------------------------------- |
| L1   | 16 h left over 5 days of 8 h           | 192 min each day (3 h 12)                   |
| L2   | 12 h left; capacity 8, 8, 4, 0 and 4 h | 4, 4, 2, 0 and 2 h                          |
| L3   | 100 min over three equal days          | 33, 33, 34: the sum is exact                |
| L4   | 1 h left, person away all those days   | Nothing placed; 1 h shown as «without room» |

### 4.3 How they were checked, and what was not

The expected dates were written first, by hand, and then compared with a throwaway prototype (not in the repository):

- **All 35 cases above and the four of load match.**
- A second program solves random networks in another way: it walks day by day, expands parents into their children, repeats until
  nothing moves, and finds floats by really delaying each package one day at a time. **No
  difference.** The generator of the prototype repeated itself: of its 7,601 networks at most 559 were different. The test of the
  engine checks that none repeats, and was run once with 60,000 different ones and some 240,000 pairs of floats, also without
  differences (three seeds in the prototype; 3 to 10 packages, the four types, lags, leads, three calendars with exceptions, effort,
  milestones, manual dates, deadlines, one level of parents). In the 737 networks with a conflict only the dates were compared, and that some float was negative.
- **It found an error that the hand-made cases did not**: with a bound on the finish (FF, SF) of a package by effort, «the last start that finishes in time» is not
  «the first start that reaches it», because on days with other hours the finish jumps. The rule in 3.3 is the corrected one. So
  this second program must enter the repository as a test in phase 5, not only the table.
- Not covered by the random check, only by hand: started and finished packages, `statusDate`, packages without dates, cancelled ones, and SS or FF with a
  parent. Parents inside parents, `no_capacity`, `no_effort` and the 50% dedication were not tested at all.

### 4.4 Speed of the calculation alone

Prototype, Node 26.13, a Ryzen 7 7435HS laptop with other work running, 40 runs (10 for the last row). Random networks with
1.2 dependencies per package and 20 calendars. **It is only the function: no database, network or screen.**

| Packages | Median | P95      |
| -------- | ------ | -------- |
| 100      | 0.5 ms | 2 ms     |
| 1,000    | 4 ms   | 8 ms     |
| 5,000    | 24 ms  | 55 ms    |
| 10,000   | 47 ms  | 85 ms    |
| 100,000  | 951 ms | 1,096 ms |

Compiling 21 calendars of 100 years took 11-15 ms more. So a project of 10,000 packages can be calculated within a request; 100,000 in one project cannot,
as it would stop the server for a second. Proposal: a limit of **10,000 planned packages per project**, stated in the
error. The figures say nothing about whether the Gantt supports that many.

---

## 5. Progress, baselines and logged hours

### 5.1 Methods

The project chooses one. The figure always goes with the method's name and with what it leaves out: «62% · by effort · 14 of 20
packages have an estimate».

| Method          | Formula                                                   | For                          |
| --------------- | --------------------------------------------------------- | ---------------------------- |
| By packages     | finished / counted                                        | The default: needs no data   |
| Weighted        | Σ(progress × weight) / Σ weight                           | Weights agreed beforehand    |
| By effort       | Σ(estimated − remaining) / Σ estimated, between 0 and 100 | Teams that estimate          |
| By deliverables | approved deliverables / deliverables                      | Contracts                    |
| Manual          | What an authorized person writes, with date and author    | When none of the others fits |

Example with four packages: 40 h, finished; 20 h with 10 left; one without an estimate, not begun; one cancelled. By packages: 1 of
3, 33%. Weighted, equal weights: (100 + 50 + 0) / 3 = 50%. By effort: 50 of 60 h, 83%, «2 of 3 have an estimate». Three
true figures: that is why the method is always shown.

### 5.2 What each one does

| Case                 | By packages                                                                                 | Weighted                             | By effort                                  | By deliverables                |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ | ------------------------------ |
| Parent               | Not counted: only leaves                                                                    | The same                             | The same; its own estimate is not added    | Counted if it is a deliverable |
| Milestone            | Not counted                                                                                 | Counted if it has weight             | Not counted (no effort)                    | Only if it is one              |
| Cancelled            | Out of both parts                                                                           | Out                                  | Out, also its logged hours                 | Out                            |
| Without estimate     | Counted                                                                                     | Counted                              | Out, and **said**                          | Counted                        |
| Blocked              | Counted, not finished                                                                       | With its progress                    | With its remaining effort                  | Counted                        |
| Reopened             | Not finished again                                                                          | Its progress is asked for; never 100 | Its remaining effort is asked for; never 0 | Not approved again             |
| Archived, finished   | Counted                                                                                     | Counted                              | Counted                                    | Counted                        |
| Archived, unfinished | Out, and said                                                                               | Out                                  | Out                                        | Out                            |
| Subproject           | Its leaves, by the parent's method. Only one way: never its percentage **and** its packages | The same                             | The same                                   | The same                       |

- A finished state means 100% and nothing left. «Finished» is a property of the state in the workflow, not its name.
- If nothing is counted, progress is «not available», never 0% nor 100%.
- Reducing the scope raises progress. The history of the project says when packages were cancelled, and the baseline shows it.
- A package's own progress: typed by its assignee, or from its remaining effort. One of the two for the whole project.

### 5.3 Baselines

A baseline is a copy of the figures at one moment: for each package its id, readable identifier, title, parent, type, dates, duration, effort, cost if used and whether it is a
milestone; and the dependencies. Never documents or descriptions.

- **Immutable**: a trigger refuses `UPDATE` of its rows. There are triggers in the repository already (`migrations/0071_calendar.sql`); none refuses a change yet (no `raise exception`
  found); [the work engine](PROJECTS-ENGINE.md) proposes the same for the history.
- Deleted only by whoever manages baselines, whole, with a reason, and audited in `audit_event`. It goes when the project is deleted for good.
- Compared by package id. Variation = current − baseline, start and finish in **calendar days** (the working calendar may have changed since), duration in
  working days, effort in minutes. Packages added or gone since are their own groups.
- Three rows can be drawn: baseline, current plan, actual dates.
- Titles are personal or confidential like the package's: reading a baseline checks the access to **each** package as it is now. What is hidden is
  only counted.
- Limit of 20 per project, so 10,000 packages are 200,000 rows at most.

### 5.4 Logged hours

- One entry: who, package, day, minutes (1 to 1,440), kind of work, note. The project is the one of the package.
- **Duplicates**: the browser makes the id of the entry; a repeated send hits the primary key and does nothing.
- More than 24 h in a day by one person: refused. More than their working hours: allowed, with a warning.
- An entry changes only its own total. It does not touch the remaining effort: the form **proposes** «remaining: 6 h» and the person confirms. Logged and
  remaining are different facts.
- Corrected by its author until it is approved; later, only by whoever approves. The value before stays in the history.
- Allowed on a parent (meetings of the phase) and on a finished package. On a cancelled one, only days before it was cancelled.
- No figure per person is called «productivity», there is no ranking and no estimated-against-logged by person. By package and by project, yes.

---

## 6. Capacity and load

### 6.1 Calculation

- **Capacity** of a person on a day: the minutes of their calendar, minus what is reserved (a percentage for support, meetings).
- **Load**: the _remaining_ effort of each unfinished package goes to its **main assignee**, over the days from today (or its start) to its
  finish, in proportion to that person's capacity each day. A half day gets half. The minutes always add up to the total.
- Past days show logged hours, in another tone and with their name. They are not load.
- **Over-assigned**: load above capacity. The week decides the alert; the day only shades the cell. Spreading is an assumption, and on
  Tuesday nobody follows it to the hour.
- Never lost, always shown apart: work that is overdue, work without room (person away), packages without an estimate (counted), without dates, and assigned to a
  team without a person.
- Collaborators and reviewers have no load in the MVP. If it is needed, a table with minutes per person and package is added, and the main assignee is one of its rows.

### 6.2 Views

1. **Person × project**: open packages, or remaining hours, by choice. The assignment's first matrix.
2. **Person × day, week or month**: load / capacity. The assignment's second one. A cell opens the packages behind it.
3. **One person**: their packages, overdue, blocked and critical ones, with their free capacity.

Overload is told by figure and icon, not only by color. A simulated reassignment uses `schedule()` and `load.ts` with overrides, and writes nothing.

They are not filled package by package: one query brings the open packages of the visible people (50 per page) and the calculation is done in the server.

### 6.3 Who may see it

Hours, absences and load are **personal data about work**.

| Who                               | Sees                                                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The person                        | All of theirs, and who may see it                                                                                                                                                                         |
| Somebody else in the project      | Assignments and dates, like any package. Neither hours, nor capacity, nor absences                                                                                                                        |
| Who manages the project (level 3) | The load of its people **in that project**, their free capacity by week, and «not available» days                                                                                                         |
| New key `resources.view`          | The matrix of the people of the organizations **they run** (`administeredOrgs`, `src/server/share-admin.ts`) and those below. Work in projects they cannot see is one figure, «other work», without names |
| New key `resources.manage`        | The same, and changes calendars and absences                                                                                                                                                              |
| System administrator              | Not automatically: they need the key. Granting it to oneself must be audited                                                                                                                              |

- «Other work» does tell that hidden work exists. Without it an overloaded person looks free. It is decision D8.
- The engine gives dates by effort: whoever sees such a package may guess an absence from its finish. It is a reason for fixed duration to be the default.
- Not sent to the graph, to federation, nor to MCP except the person's own, until it is decided apart.
- Exports are audited. `docs/PRIVACY.md` and `SUBJECTS` in `src/server/personal-data.ts` get the new tables in the same change that creates them.
- Retention: absences are deleted a year after they end (configurable). Entries stay with the project; when an account is deleted they keep the name as text, as
  comments do, not anonymous (D9).

---

## 7. Gantt and timeline as a view

### 7.1 Principles

- The view draws `PlannedItem`s and sends **intentions**: «start on the 12th», «duration 4», «FS from A to B». It never writes a date it calculated.
- The timeline (by person, team, organization, several projects) reads the same data with other rows. There is no second set of dates. It does not plan, and only shows
  the main dependencies.
- The library is chosen in another note. Whichever it is, it must accept dates from outside without recalculating them, inclusive finishes,
  custom keyboard handling, and rows drawn on demand. One that plans by itself has to let that be turned off.

### 7.2 Interactions

| Gesture               | Intention sent                          | Server                                                   |
| --------------------- | --------------------------------------- | -------------------------------------------------------- |
| Drag a bar, automatic | `notBefore` = that day                  | Preview if others move                                   |
| Drag a bar, manual    | Start; the duration is kept             | The same; warnings                                       |
| Stretch               | Duration (fixed), or finish (manual)    | The same. By effort: refused, it explains why            |
| Link two bars         | Dependency, FS unless another is chosen | Cycle, permissions, preview                              |
| Delete a link         | That dependency                         | Preview: things may move earlier                         |
| Drag a parent         | Not in the MVP                          | «Move the project» is an action of its own, with preview |
| Change progress       | Progress                                | Ordinary edit                                            |

While dragging, a ghost follows the pointer; Escape leaves all as it was, as `src/components/calendar/views.tsx` does. On letting go the bar stays as «pending» until
the server answers, and goes back with a message if it refuses. No optimistic change of other bars.

Dragging an automatic package backwards against its dependencies has no effect. It must be said («it depends on GRAF-12, which finishes on the 8th»), or it looks broken.

### 7.3 What is loaded and drawn

- Rows: only the visible ones and a few more, with a fixed height, as in `TableView.tsx`.
- Time: only the visible range and a margin on each side. Zoom changes the grid, not the data.
- Dependencies: those with one end in view. Above a number of lines (to be measured), only those of the selected package and the critical ones.
- Data: a light row per package (id, parent, title, dates, state, assignee, float, critical), without descriptions. Collapsed branches come when they are opened. The server calculates the
  whole project in any case.
- Each request can be cancelled, and a late answer never replaces a newer one.

### 7.4 Keyboard, screen readers, phone

- **It is a tree table with a drawing next to it.** Everything the drawing says is also in columns: start, finish, duration, progress, predecessors, float,
  critical. The drawing is hidden from the screen reader. I found no `grid` or `treegrid` role in `src/components`: this would be the first.
- Keys: up and down for rows; right and left open and close a branch; Enter opens the package; one key opens «Change dates», a form that does the same as dragging. **Nothing
  is possible only by dragging.** The calendar turns its keys off inside text boxes and dialogs (`CalendarScreen.tsx`); the same here.
- The preview is a table in a dialog, with the number of changes in its title.
- Critical, overdue and blocked have a shape or an icon besides the color; checked in the light and dark themes.
- **Phone**: a list by date with a small bar, and the form for changes. Bars are not dragged with a finger, which scrolls: the calendar does so already (it ignores
  `pointerType === "touch"`). The full Gantt can be opened to look at. It follows the component's width and not the window's, as the calendar does below 640 px.
- Printing: the table and the drawing in pages, with the date and who printed it.

### 7.5 Measuring 100, 1,000, 5,000 and 10,000 rows

Nothing is «supported» until this has been run. Protocol, new `tests/e2e/projects-gantt-load.mjs`, in the manner of `tests/e2e/scale.mjs`:

1. **Data** from a fixed seed: trees of 3 levels, 1.2 dependencies per package, 5% milestones, 20 calendars, titles of real length. All expanded: the worst case.
2. **Production build** on the test stack, never the development server. Machine, browser, Node and commit are written with each result.
3. Browser with an empty cache, a window of 1440 × 900, and again with the processor slowed 4 times.
4. **What is measured**, 30 times each, giving P50, P95 and the worst, not the average:

| Measure                                              | Target to be evaluated, not a promise   |
| ---------------------------------------------------- | --------------------------------------- |
| From opening to being able to act                    | P95 ≤ 2 s with 1,000; ≤ 5 s with 10,000 |
| Frame time while scrolling, both ways                | P95 ≤ 33 ms                             |
| Letting go of a bar → preview shown                  | P95 ≤ 1 s with 5,000                    |
| Applying 1,000 changes                               | P95 ≤ 3 s                               |
| Size of the answer, compressed                       | Written down                            |
| Memory after 5 minutes, and after closing            | It goes back down                       |
| Elements in the page                                 | The same with 1,000 as with 10,000      |
| Server: calculation, SQL and event loop delay, apart | Written down                            |

5. 1, 10 and 50 people looking while one replans.
6. The result is published with what fails. The limit in the product is the largest size that passes, not the largest that opens.

---

## 8. Tables, additive

Note 3 plans up to `0106`; these would follow, one per phase. The statements below run on PGLite over stand-in tables; indexes still have to be measured.

```sql
create table if not exists work_calendar (
  id text primary key,
  scope text not null check (scope in ('instance', 'org', 'project', 'person')),
  org_id text unique references app_org(id) on delete cascade,
  project_id text unique references project(id) on delete cascade,
  user_id text unique references "user"(id) on delete cascade,
  -- Of a person: the organization whose week and holidays they follow.
  base_org_id text references app_org(id) on delete set null,
  -- Monday to Sunday, intervals in minutes of the day; null: the level above decides.
  week jsonb,
  time_zone text,
  -- Of a person: the part of each day kept for other things.
  reserved_percent integer not null default 0 check (reserved_percent between 0 and 100),
  updated_at bigint not null,
  version integer not null default 1,
  check (num_nonnulls(org_id, project_id, user_id) = case when scope = 'instance' then 0 else 1 end),
  check ((scope = 'org') = (org_id is not null)),
  check ((scope = 'project') = (project_id is not null)),
  check ((scope = 'person') = (user_id is not null)),
  check (scope = 'person' or (base_org_id is null and reserved_percent = 0)),
  check (scope <> 'instance' or (week is not null and time_zone is not null))
);
create unique index if not exists work_calendar_instance on work_calendar (scope)
  where scope = 'instance';

create table if not exists work_calendar_exception (
  id text primary key,
  calendar_id text not null references work_calendar(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  -- Null: not worked. Otherwise the intervals of those days.
  hours jsonb,
  -- The name of a holiday. Always empty for a person: no reason is kept.
  label text not null default '',
  created_by text references "user"(id) on delete set null,
  created_at bigint not null,
  check (to_date >= from_date and to_date - from_date <= 366)
);
create index if not exists work_calendar_exception_dates
  on work_calendar_exception (calendar_id, from_date);

-- Only what plans. «Related to», «duplicates»… are in the relations of the work engine.
create table if not exists work_package_dependency (
  id text primary key,
  from_id text not null references work_package(id) on delete cascade,
  to_id text not null references work_package(id) on delete cascade,
  type text not null default 'FS' check (type in ('FS', 'SS', 'FF', 'SF')),
  lag integer not null default 0 check (lag between -366 and 366),
  lag_unit text not null default 'working' check (lag_unit in ('working', 'calendar')),
  created_by text references "user"(id) on delete set null,
  created_at bigint not null,
  check (from_id <> to_id),
  unique (from_id, to_id)
);
create index if not exists work_package_dependency_to on work_package_dependency (to_id);

create table if not exists project_baseline (
  id text primary key,
  project_id text not null references project(id) on delete cascade,
  name text not null,
  reason text not null,
  end_date date,
  created_by text references "user"(id) on delete set null,
  created_by_name text not null default '',
  created_at bigint not null
);
create table if not exists project_baseline_item (
  baseline_id text not null references project_baseline(id) on delete cascade,
  -- No foreign key: the baseline outlives the package.
  package_id text not null,
  identifier text not null,
  title text not null,
  parent_id text,
  milestone boolean not null,
  start_date date,
  end_date date,
  duration_days integer,
  estimated_minutes integer,
  primary key (baseline_id, package_id)
);
-- And project_baseline_dependency: baseline_id, from_id, to_id, type, lag, lag_unit.

create table if not exists work_time_entry (
  -- Made by the browser: sending it twice writes it once.
  id text primary key,
  package_id text not null references work_package(id) on delete restrict,
  user_id text references "user"(id) on delete set null,
  user_name text not null default '',
  spent_on date not null,
  minutes integer not null check (minutes between 1 and 1440),
  kind text not null default '',
  note text not null default '',
  state text not null default 'open' check (state in ('open', 'approved', 'rejected')),
  decided_by text references "user"(id) on delete set null,
  created_at bigint not null,
  updated_at bigint not null,
  version integer not null default 1
);
create index if not exists work_time_entry_package on work_time_entry (package_id, spent_on);
create index if not exists work_time_entry_user on work_time_entry (user_id, spent_on);
```

- `unique (from_id, to_id)`: one dependency for each pair. Two at once (SS and FF for the same pair) can be allowed later by adding `type` to the key.
- `on delete restrict` on entries: a package with hours is archived, not deleted. So the sweep that empties the trash of packages has to skip those.
- A trigger for `project_baseline*` that refuses `UPDATE`.

### 8.1 What the work package must have

Note 3 gives `start_date`, `end_date`, `deadline`, `parent_id`, `assignee_id`, `closed_at`, `deleted_at`, `version`, the kind of the state (done, cancelled) and the
`planning` of the type (`work`, `summary`, `milestone`; a summary without planned children is planned as work). Phase 5 adds:

| Field                                    | Type    | Notes                                                                       |
| ---------------------------------------- | ------- | --------------------------------------------------------------------------- |
| `schedule_mode`                          | text    | `manual` (default) or `auto`. Dates of an automatic one, only by the engine |
| `duration_days`                          | integer | ≥ 1; null for milestones and parents                                        |
| `duration_from`                          | text    | `fixed` (default) or `effort`                                               |
| `not_before`                             | date    |                                                                             |
| `actual_start`, `actual_end`             | date    | Proposed by the workflow on starting and finishing                          |
| `estimated_minutes`, `remaining_minutes` | integer | ≥ 0 or null: null is «not known», not zero                                  |
| `allocation_percent`                     | integer | 1 to 100, 100 by default                                                    |
| `progress`, `weight`                     | integer | 0 to 100; weight ≥ 0, 1 by default                                          |

And the project: `progress_method` and `planned_at` (last planning, to know whether a calendar is newer). Its `end_date` acts as its deadline. Packages in the trash are out of the
plan, like cancelled ones.

Not stored: early and late dates, floats, critical, a parent's effort. A parent's dates are stored, because lists sort and filter by them.

`work_package_assignee`, of [the work engine](PROJECTS-ENGINE.md), serves load; whether it needs `end_date` is measured in phase 7.

---

## 9. Concurrency, transactions and the calendar

### 9.1 Changing the plan

```text
1. begin
2. advisory lock of the project                            one plan change at a time per project
3. check permissions again, and the dates of the edited package that the person saw
4. load packages, dependencies, calendars; schedule(); diff; fingerprint
5. fingerprint ≠ the one approved → rollback, 409 with the new preview
6. applyChanges: packages and history in one statement each; planned_at
7. commit, and only then tell those looking and leave notices
```

- **The fingerprint covers all**: another person's edit, a new holiday, a changed date in another project. If the result is the one approved, it does not matter what changed in between.
- Every write that affects the plan takes that lock: dates, duration, dependencies, parent, mode, estimates of packages by effort, assignee of those, cancelling, and actual dates.
- The advisory lock is the one per project that [the work engine](PROJECTS-ENGINE.md) uses to move packages inside it. Moving one between projects takes both, in order of id. Creating a dependency takes the general lock of 3.6 first and then the project's, always in that order.
- Rows are written through `applyChanges`, which raises their `version`. As it compares conflicts **by field**, a replanning of 800 packages does not make anybody lose
  the description they are writing; that rule has to stay.
- All or nothing: there are no half-applied plans. The assignment asks for partial results in bulk operations of the table (each package with its own permission); a plan is not one of those.
- PGLite has one connection: inside a transaction, only its own `Sql` is used, as `src/lib/db.ts` warns.
- Calculation is some tens of milliseconds within the lock (4.4). Preview takes no lock.
- History: one entry per package, «Planned again by … because of GRAF-12», with a common id for the operation. The bell gets **one notice per person** for the operation, not one per package.
- Undo is a new change with the dates before, refused if something changed since. Phase 6.

### 9.2 Who may

- **Level 3 (manage) plans**: any change, also those that move other packages, dependencies, modes and baselines.
- **Level 2 (work)** changes dates and dependencies of the packages they may edit **as long as nothing else moves**. If something would, they see the preview and
  «whoever manages the project has to accept it». No new permission key is needed.
- An actual date may move what follows. It is saved, **nothing else moves**, and the project shows «There are changes to plan».
- Packages the person cannot see (classification) do take part in the calculation: without them the dates would be false. In the preview they are «and 3 packages you cannot see», without id or title. In
  an API answer, the same.

### 9.3 Grafito's calendar

Dates of packages are **read, never copied** to `calendar_event`. It is what «Correos programados» does today:

- Two kinds of virtual calendar: «My tasks», and one for each project the person turns on. Their ids (`tasks`, `project:<id>`) go in `calendar_pref`, which has no foreign key on the calendar.
- `calendarEvents` asks the packages of the visible range and adds them, with their own `kind`. A package of several days shows its start and its finish; milestones and deadlines their day. Not the whole
  bar: 30 long packages would cover the month.
- As they are not stored, changing a date cannot leave a duplicate or an orphan, and access is checked on each reading.
- **Read only in the MVP.** A click opens the package. Later, dragging one sends the same intention as the Gantt, with its preview.
- An independent event (a meeting) stays an event, with a link to the package. It does not change the plan.
- An event «Holidays» in a personal calendar is not read as an absence: it would be guessing from a title, and from private data.
- A private `.ics` link for phones would be a new exit for data. Not in the MVP.

Reminders («due soon», «overdue») come from a daily job, claimed with `claimJob`, at the project's hour, grouped in one notice per person.

---

## 10. Agile, only what touches this model

- **A sprint has two dates and gives none.** Putting a package in a sprint does not change its dates or mode. If a package's planned finish is after the sprint, it warns.
- Packages of a sprint usually have no dates of their own. Their load is spread over the sprint's days. It is the only exception to «no dates, no load», and it is labelled.
- **Sprint capacity**: the sum of its people's capacity between its dates, from `load.ts`.
- **Story points are not hours**, are never converted, and do not enter the engine, the load or any view by person. Velocity is of the team.
- **Burndown needs a photo of each day**; remaining effort of the past cannot be calculated from the present. New table `sprint_day (sprint_id, day, remaining_minutes, remaining_points, scope_minutes, scope_points)`, written by the daily job
  at the end of the project's day. If the server was off, the day is a gap and is drawn as such, not filled in.
- Scope changes are in the history (when a package entered or left), so burnup shows the total next to what is done.
- A version has a target date. It works like a deadline for a group: it warns and does not move.
- Kanban does not use the engine. A move that starts or finishes a package proposes its actual date.

---

## 11. Roadmap for phases 5 to 8

Sizes are relative: S, M, L.

### Phase 5: planning engine (L)

| Piece                                                            | Size | Done when                                                                                                     |
| ---------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------- |
| 5.1 Working calendars: tables, resolution, administration screen | M    | T10-T16 pass; a holiday of the organization reaches its projects; nothing assumes 8 h                         |
| 5.2 `schedule()` and its tests                                   | M    | The table of section 4 and the random comparison run in `npm test`, also with started work and nested parents |
| 5.3 Dependencies: create, delete, cycles across projects         | M    | A cycle is refused with its path, also when two people close it at once                                       |
| 5.4 Preview and apply                                            | M    | If something changes between seeing and accepting, nothing is written and the new preview is shown            |
| 5.5 Dates in the package and in the table; milestones            | S    | Manual dates never move without a person; each change is in the history                                       |

It can be used without a Gantt: dates in the table and in the package.

### Phase 6: Gantt, timelines, critical path, baselines (L)

| Piece                                               | Size | Done when                                                                                |
| --------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------- |
| 6.1 Gantt to look at, with critical path and floats | M    | The same dates as the table; protocol of 7.5 run and published                           |
| 6.2 Gantt to change                                 | M    | Each gesture has its keyboard equivalent; no date is written without the server's answer |
| 6.3 Simulation                                      | S    | After simulating, no row of the database has changed (tested)                            |
| 6.4 Baselines and comparison                        | M    | `UPDATE` fails in the database itself; a hidden package is not revealed                  |
| 6.5 Timelines, printing, export                     | M    | They use the same query as the Gantt                                                     |

### Phase 7: people and hours (L)

| Piece                                                           | Size | Done when                                                            |
| --------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| 7.1 Personal calendars and absences                             | S    | Nobody without permission reads them by screen, API, MCP or export   |
| 7.2 Load and over-assignment                                    | M    | The minutes add up to the remaining effort; what has no room is seen |
| 7.3 Matrices and view of one person                             | M    | The rows of the table in 6.3 tested one by one                       |
| 7.4 Logged hours, corrections, approval                         | M    | Sending twice writes once; a correction leaves its value before      |
| 7.5 Privacy: `docs/PRIVACY.md`, export of one's data, retention | S    | A person's download includes their hours and absences                |

### Phase 8: agile (M)

| Piece                             | Size | Done when                               |
| --------------------------------- | ---- | --------------------------------------- |
| 8.1 Backlog, sprints, capacity    | M    | Entering a sprint moves no date         |
| 8.2 Versions and roadmap          | S    | The target date warns                   |
| 8.3 Daily photo, burndown, burnup | S    | A day without a photo is drawn as a gap |

If the MVP has to shrink, leave for later in this order: approval of hours, timelines by organization, SF, dedication, baselines of dependencies. Not the preview nor the random comparison.

### 11.1 Risks

| Risk                                                                             | Answer                                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| An error of one day in finishes, milestones or when showing them in the calendar | One conversion function; T17, T18; a browser test in two time zones                   |
| People believe the calculated finish although one person has triple the work     | The Gantt says how many people are over-assigned next to the finish                   |
| Load used to judge people                                                        | 6.3, no figures of «productivity», and what the owner decides in D8 and D9            |
| A replanning surprises others                                                    | Preview, one grouped notice, history with its cause, undo                             |
| The library plans by itself or does not work with a keyboard                     | Conditions in 7.1; test it with 7.5 before adopting it                                |
| A large project stops the server                                                 | Limit of 10,000; if the measures ask for it, a worker thread, as the function is pure |
| PGLite and Postgres behave differently with locks                                | Concurrency tests against the Postgres of the test stack, not only PGLite             |

### 11.2 Decisions taken

Taken with the recommended option, because the owner asked to go on without stopping. The design above already follows them.
The owner can still change any; D1, D5 and D6 are the expensive ones to change after phase 5, and D8 and D9 deserve a look before phase 7, as they are about people's data.

| #   | Question                                            | Decision                                                                                           | Reason: what the other option would bring                                                                |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| D1  | Plan in days or in hours?                           | **Days**; effort and load in minutes                                                               | Hours: another engine, start hours everywhere, clearly larger                                            |
| D2  | Default mode of a new package?                      | **Manual and without dates**; a project template can set automatic                                 | Automatic: each incident enters the schedule                                                             |
| D3  | When does a change need a preview?                  | **Whenever another package moves**                                                                 | A threshold: some moves go unseen                                                                        |
| D4  | Do a person's hours and absences move dates?        | **Only in packages «by effort»**, which are not the default                                        | Always: more real, less stable, and it reveals absences                                                  |
| D5  | Can a parent have its own dates?                    | **No**, they come from its children                                                                | Yes: two dates to explain                                                                                |
| D6  | May a project move packages of another?             | **No**: it warns the other one                                                                     | Permissions and locks over several projects                                                              |
| D7  | Who may move other people's packages?               | **Who manages the project**; the rest, dates that move nothing else                                | Everybody who works in it: quicker, less control                                                         |
| D8  | Do those who see load see hours of hidden projects? | **Yes, as one figure without a name**, and only with `resources.view`                              | No: overload goes unseen, and the screen must say «partial»                                              |
| D9  | Absences and hours: what is kept, and for how long? | **Absences without a reason, one year**; hours with the project, name kept on deleting the account | Anonymous hours: more private, worse reports. It may depend on the local law: ask whoever answers for it |
| D10 | Default progress method?                            | **By packages**, always with its name                                                              | By effort: needs estimates in all of them                                                                |
| D11 | Resource levelling?                                 | **Not in phases 5 to 8**; show overload and simulate                                               | A project of its own, without one correct answer                                                         |
| D12 | Approval of hours in the first version?             | **Optional by project, off**                                                                       | On: somebody has to approve each week                                                                    |
| D13 | Are dates changed from the calendar?                | **Not in the MVP**: read only, with a link                                                         | A second place with previews to build; [the audit](PROJECTS-AUDIT.md) would allow it for manual dates    |
| D14 | Limit of planned packages in a project?             | **10,000**, reviewed with the measures of phase 6                                                  | More: the calculation leaves the request                                                                 |

### 11.3 Taken as given from [the work engine](PROJECTS-ENGINE.md)

The design counts on these; whoever merges the notes has to carry them into the work engine.

1. `applyChanges` accepts a batch in one statement, and an operation id in the history to group a replanning.
2. Conflicts stay by field (9.1). Dates of an automatic package are refused there, also from REST and MCP.
3. A package with logged hours is not deleted for good.
4. On moving a package to another project, its dependencies stay and become dependencies between projects.
5. Two permission keys: `resources.view` and `resources.manage`.
