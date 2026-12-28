import { alwaysClosed, LEVELS } from "@/domain/classification";
import type { OutputOf } from "@/domain/federation/operations";
import { progressOf, type ProgressItem, type ProgressMethod } from "@/domain/projects/progress";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";
import { extensionActive } from "@/server/extensions";
import { recordFederationEvent } from "@/server/federation/events";
import { Refused } from "@/server/federation/inbox";
import {
  holdOpenProject,
  holdProject,
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { daysOfProject } from "./calendars.ts";
import { lines, type Line } from "./progress.ts";

/**
 * The figures of the projects a node chose to show to its Hub (docs/PROJECTS-ENGINE.md, 6.11).
 * They are worked out from the node's own tables each time the Hub asks, as nobody of here: no
 * person's access counts. What is reserved, or of a level that may not go to other instances, is
 * left out before counting, and nothing says how much was left out.
 */

type Row = OutputOf<"projects.list">["rows"][number];
type Figures = OutputOf<"projects.figures">;
type Nearest = Figures["nearest"][number];
/** The delegated organizations with those below them; null: all of them. */
export type Orgs = ReadonlySet<string> | null;

const PAGE = 100;
const NEAREST = 20;
const SEVERITIES = 10;
const DAY_MS = 86_400_000;

const joined = (items: Iterable<string>) => [...items].join("\n");
const notShown = () => new Refused("refused", "Ese proyecto no se muestra al Hub.");

/** The levels that may go to other instances, with the Hub's floors. */
async function openLevels(sql: Sql): Promise<string[]> {
  if (!(await extensionActive(sql, "proyectos")))
    throw new Refused("unavailable", "Los proyectos no están activados.");
  const policy = await readPolicy(sql);
  return LEVELS.filter((level) => policy[level].outside && !alwaysClosed(level, "outside"));
}

/** The projects that go: shown, no template, of a level that goes, in the organizations given. */
async function reachOf(sql: Sql, open: readonly string[], orgs: Orgs): Promise<Set<string>> {
  const rows = await sql<{ id: string }>`
    select p.id from project_shown s join project p on p.id = s.project_id
    where not p.template and p.level = any(string_to_array(${joined(open)}, E'\\n'))
      and (${orgs === null} or p.org_id = any(string_to_array(${joined(orgs ?? [])}, E'\\n')))
  `;
  return new Set(rows.map((row) => row.id));
}

type Head = {
  id: string;
  code: string | null;
  name: string;
  program: string;
  titles: boolean;
  org_id: string;
  state: string;
  category: Row["category"];
  start_date: string | null;
  end_date: string | null;
  method: string;
  manual: number | null;
  baseline: string | null;
  no_calendar: boolean;
};

async function headsOf(sql: Sql, ids: readonly string[]): Promise<Head[]> {
  return sql<Head>`
    select p.id, c.code, p.name, s.program, s.titles, p.org_id, st.name as state, st.category,
      p.start_date::text as start_date, p.end_date::text as end_date,
      p.progress_method as method, p.progress_manual as manual,
      (select b.end_date::text from project_baseline b where b.project_id = p.id
        order by b.created_at desc limit 1) as baseline,
      not exists (select 1 from work_calendar k where k.week is not null and (k.scope = 'instance'
        or k.project_id = p.id or k.org_id in (
          with recursive up(id) as (
            select p.org_id
            union select o.parent_id from app_org o join up on o.id = up.id where o.parent_id is not null
          ) select id from up))) as no_calendar
    from project p join project_shown s on s.project_id = p.id
    join work_choice st on st.id = p.state_id
    left join project_code c on c.project_id = p.id and c.current
    where p.id = any(string_to_array(${joined(ids)}, E'\\n'))
    order by lower(p.name), p.id
  `;
}

type Counted = Line & {
  root: string;
  owner: string | null;
  type_id: string | null;
  title: string;
  severity: string | null;
  severity_at: number | null;
  due: string | null;
  finish: string | null;
  /** By the day it is where the project works. */
  overdue: boolean;
  under: boolean;
};

/**
 * The lines of progress.ts over the projects that go, without what does not: a package with only
 * those under it is no parent any more. Titles come only of milestones, and only of a project that
 * lets them go.
 */
const COUNTED = `
  select l.*, w.project_id as owner, w.type_id, v.name as severity, v.position as severity_at,
    case when l.milestone and h.titles then w.title else '' end as title,
    coalesce(w.deadline, w.end_date)::text as due, w.end_date::text as finish,
    exists (select 1 from work_package c join work_choice x on x.id = c.status_id
      join project q on q.id = c.project_id
      where c.project_id = w.project_id and c.parent_id = w.id and c.deleted_at is null
        and x.category <> 'cancelled' and not c.reserved
        and coalesce(c.level, q.level) = any(string_to_array($3, E'\\n'))) as under
  from (${lines("select unnest(string_to_array($1, E'\\n')) as project_id")}) l
  left join work_package w on w.id = l.id
  left join project p on p.id = w.project_id
  left join project_shown h on h.project_id = w.project_id
  left join work_choice v on v.id = w.severity_id
  where l.id is null
    or (not w.reserved and coalesce(w.level, p.level) = any(string_to_array($3, E'\\n')))`;

const stateOf = (category: string | null): ProgressItem["state"] =>
  category === "done" ? "done" : category === "cancelled" ? "cancelled" : "open";

const itemOf = (line: Counted): ProgressItem => ({
  state: stateOf(line.category),
  parent: line.under,
  milestone: line.milestone,
  archived: line.archived,
  deliverable: line.deliverable,
  approved: line.approved,
  progress: Number(line.progress),
  weight: Number(line.weight),
  estimated: line.estimated === null ? null : Number(line.estimated),
  remaining: line.remaining === null ? null : Number(line.remaining),
});

function progressFigure(head: Head, found: readonly Counted[]): Row["progress"] {
  if (head.method === "manual")
    return {
      method: "manual",
      percent: head.manual === null ? null : Number(head.manual),
      hidden: false,
    };
  const items = found.filter((line) => line.id).map(itemOf);
  return {
    method: head.method,
    percent: progressOf(items, head.method as ProgressMethod).percent,
    hidden: found.some((line) => !line.reached),
  };
}

const isOpen = (line: Counted) => line.category === "open" || line.category === "active";
const isLate = (line: Counted) => isOpen(line) && line.overdue;
const latest = (days: (string | null)[]) =>
  days.reduce<string | null>((most, day) => (day && (!most || day > most) ? day : most), null);
const earliest = (days: (string | null)[]) =>
  days.reduce<string | null>((least, day) => (day && (!least || day < least) ? day : least), null);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

function severities(open: readonly Counted[]): Row["incidents"] {
  const by = new Map<string, { count: number; at: number }>();
  for (const line of open) {
    const name = line.severity ?? "";
    const was = by.get(name) ?? {
      count: 0,
      at: line.severity_at === null ? -1 : Number(line.severity_at),
    };
    by.set(name, { ...was, count: was.count + 1 });
  }
  return {
    open: open.length,
    bySeverity: [...by]
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, SEVERITIES)
      .map(([name, { count }]) => ({ name, count })),
  };
}

/** Of the project itself: its projects inside are rows of their own, and a sum counts once. */
function rowOf(head: Head, found: readonly Counted[]): Row {
  const own = found.filter((line) => line.id && line.owner === head.id);
  const live = own.filter((line) => line.category !== "cancelled");
  const milestones = live.filter((line) => line.milestone);
  const deliverables = live.filter((line) => line.deliverable);
  const finish = latest(live.map((line) => line.finish));
  const issue = (...types: string[]) =>
    own.filter((line) => isOpen(line) && types.includes(line.type_id ?? ""));
  return {
    id: head.id,
    code: head.code ?? "",
    name: head.name,
    program: head.program,
    orgId: head.org_id,
    state: head.state,
    category: head.category,
    startDate: head.start_date,
    endDate: head.end_date,
    progress: progressFigure(head, found),
    milestones: {
      total: milestones.length,
      done: milestones.filter((line) => line.category === "done").length,
      late: milestones.filter(isLate).length,
      next: earliest(milestones.filter(isOpen).map((line) => line.due)),
    },
    deliverables: {
      total: deliverables.length,
      done: deliverables.filter((line) => line.category === "done").length,
      approved: deliverables.filter((line) => line.approved).length,
      late: deliverables.filter(isLate).length,
    },
    incidents: severities(issue("incident", "bug")),
    risks: severities(issue("risk")),
    schedule: {
      finish,
      baselineFinish: head.baseline,
      slipDays: finish && head.baseline ? daysBetween(head.baseline, finish) : null,
      lateOpen: live.filter(isLate).length,
      noCalendar: head.no_calendar,
    },
    at: Date.now(),
  };
}

/** The milestones nearest to today, first; with their titles only when the project says so. */
function nearestOf(head: Head, { today, found }: Measured): Nearest[] {
  const away = (day: string | null) =>
    day ? Math.abs(daysBetween(today, day)) : Number.POSITIVE_INFINITY;
  return found
    .filter((line) => line.id && line.owner === head.id && line.milestone)
    .filter((line) => line.category !== "cancelled")
    .sort((a, b) => away(a.due) - away(b.due))
    .slice(0, NEAREST)
    .map((line) => ({
      title: head.titles ? line.title : "",
      due: line.due,
      category: line.category ?? "open",
      late: isLate(line),
    })) as Nearest[];
}

type Measured = { today: string; found: Counted[] };

/** What each of these projects counts, all read at once. */
async function measured(
  sql: Sql,
  heads: readonly Head[],
  open: readonly string[],
  reach: Set<string>,
): Promise<{ head: Head; of: Measured }[]> {
  const ids = heads.map((head) => head.id);
  const rows = await sql.query<Counted>(COUNTED, [joined(reach), joined(ids), joined(open)]);
  const byRoot = new Map<string, Counted[]>(ids.map((id) => [id, []]));
  for (const row of rows) byRoot.get(row.root)?.push(row);
  const answer: { head: Head; of: Measured }[] = [];
  for (const head of heads) {
    const { today } = await daysOfProject(sql, head.id);
    const found = (byRoot.get(head.id) ?? []).map((line) => ({
      ...line,
      overdue: line.due !== null && line.due < today,
    }));
    answer.push({ head, of: { today, found } });
  }
  return answer;
}

/** A page of the projects that go, as `projects.list` answers it. */
export async function shownPage(
  sql: Sql,
  input: { query: string; page: number },
  orgs: Orgs,
): Promise<OutputOf<"projects.list">> {
  const open = await openLevels(sql);
  const reach = await reachOf(sql, open, orgs);
  const query = input.query.trim().toLowerCase();
  const ids = await sql<{ id: string }>`
    select p.id from project p left join project_code c on c.project_id = p.id and c.current
    where p.id = any(string_to_array(${joined(reach)}, E'\\n'))
      and (${query} = '' or position(${query} in lower(p.name || ' ' || coalesce(c.code, ''))) > 0)
    order by lower(p.name), p.id limit ${PAGE + 1} offset ${input.page * PAGE}
  `;
  const heads = await headsOf(
    sql,
    ids.slice(0, PAGE).map((row) => row.id),
  );
  const all = await measured(sql, heads, open, reach);
  const rows = all.map(({ head, of }) => rowOf(head, of.found));
  return { rows, more: ids.length > PAGE };
}

/** One project that goes, with its nearest milestones, as `projects.figures` answers it. */
export async function shownFigures(sql: Sql, projectId: string, orgs: Orgs): Promise<Figures> {
  const open = await openLevels(sql);
  const reach = await reachOf(sql, open, orgs);
  if (!reach.has(projectId)) throw notShown();
  const [one] = await measured(sql, await headsOf(sql, [projectId]), open, reach);
  if (!one) throw notShown();
  return { ...rowOf(one.head, one.of.found), nearest: nearestOf(one.head, one.of) };
}

// Showing ---------------------------------------------------------------------------------------

export type Shown = { titles: boolean; program: string; by: string; at: number };

const shownRow = async (sql: Sql, projectId: string): Promise<Shown | null> => {
  const [row] = await sql<{ titles: boolean; program: string; by: string; at: number }>`
    select titles, program, shown_by_name as by, shown_at as at from project_shown
    where project_id = ${projectId}
  `;
  return row ? { ...row, at: Number(row.at) } : null;
};

/** Whether the Hub may ask for them now, and for which organizations. */
export async function projectsGrant(
  sql: Sql,
): Promise<{ delegated: boolean; orgIds: string[] | null }> {
  const [grant] = await sql<{ org_ids: string[] | null }>`
    select org_ids from federation_delegation
    where capability = 'federation.projects.read' and (expires_at is null or expires_at > now())
  `;
  return { delegated: !!grant, orgIds: grant?.org_ids ?? null };
}

/** What the settings of a project say of it; null for whoever is not in it. */
export async function shownState(sql: Sql, actor: Actor, projectId: string) {
  const level = await levelIn(sql, actor.id, projectId);
  if (!level) throw missing();
  return {
    shown: await shownRow(sql, projectId),
    delegated: (await projectsGrant(sql)).delegated,
    may: level >= LEVEL.manage,
  };
}

/** Shown, or with other choices: by who runs the project. */
export async function showProject(
  sql: Sql,
  actor: Actor,
  projectId: string,
  choice: { titles: boolean; program: string },
): Promise<void> {
  const program = choice.program.trim();
  const changed = await sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const [project] = await tx<{ template: boolean }>`
      select template from project where id = ${projectId}
    `;
    if (project?.template) throw new ProjectError("Una plantilla no se muestra al Hub.");
    const before = await shownRow(tx, projectId);
    if (before && before.titles === choice.titles && before.program === program) return false;
    await tx`
      insert into project_shown (project_id, titles, program, shown_by, shown_by_name, shown_at)
      values (${projectId}, ${choice.titles}, ${program}, ${actor.id}, ${actor.name},
        ${Date.now()}::bigint)
      on conflict (project_id) do update set titles = excluded.titles, program = excluded.program,
        shown_by = excluded.shown_by, shown_by_name = excluded.shown_by_name,
        shown_at = excluded.shown_at
    `;
    await writeChange(tx, projectId, actor, "shown-to-hub");
    return true;
  });
  if (changed) await shownEvent(sql, actor.name, projectId, "shown");
}

/**
 * No longer shown. `manager`: who runs the project, whose level is asked; otherwise whoever
 * administers the federation of the node, who may stop any of them.
 */
export async function unshowProject(
  sql: Sql,
  actor: { id: string; name: string },
  projectId: string,
  manager: boolean,
): Promise<boolean> {
  const removed = await sql.transaction(async (tx) => {
    await holdProject(tx, projectId);
    if (manager) await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const gone = await tx`delete from project_shown where project_id = ${projectId} returning 1`;
    if (!gone.length) return false;
    await writeChange(tx, projectId, actor, "hidden-from-hub");
    return true;
  });
  if (removed) await shownEvent(sql, actor.name, projectId, "hidden");
  return removed;
}

const shownEvent = (sql: Sql, actor: string, projectId: string, reason: string) =>
  recordFederationEvent(sql, {
    actor,
    operation: "projects.shown",
    resource: projectId,
    outcome: "ok",
    reason,
  });

/** For whoever administers the node: every project shown, whoever showed it. */
export async function listShown(sql: Sql) {
  const rows = await sql<{
    id: string;
    code: string | null;
    name: string;
    program: string;
    titles: boolean;
    by: string;
    at: number;
  }>`
    select s.project_id as id, c.code, p.name, s.program, s.titles, s.shown_by_name as by,
      s.shown_at as at
    from project_shown s join project p on p.id = s.project_id
    left join project_code c on c.project_id = p.id and c.current
    order by lower(s.program), lower(p.name), p.id limit 500
  `;
  return rows.map((row) => ({ ...row, code: row.code ?? "", at: Number(row.at) }));
}
