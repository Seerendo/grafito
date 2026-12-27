import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { preferences, setPreference } from "../calendar.ts";
import { ProjectError, type Actor } from "./access.ts";
import { reachOf, SEEN } from "./packages.ts";

/**
 * The dates of the work in the calendar (docs/PROJECTS-ENGINE.md, 6.9). They are read each time and
 * no event is made of them: the package is where they are changed.
 */

export type WorkCalendar = {
  id: string;
  kind: "me" | "project" | "team" | "org";
  name: string;
  shown: boolean;
};
export type WorkDate = {
  key: string;
  kind: "package" | "milestone" | "deadline" | "sprint" | "version";
  calendarId: string;
  /** What opens: the reference of a package, or the code of a project. */
  ref: string;
  title: string;
  project: string;
  state: string;
  /** Days, both included. */
  start: string;
  end: string;
  done: boolean;
};

const ME = "work:me";
const MOST = 300;
export const MOST_DATES = 1500;
/** Sprints and versions. */
const MOST_MARKS = 500;
/** Without what is only seen for administering the system: it would be every project. */
const MINE = "select project_id, level from project_access($1, false)";

/** The person's own work, and what they may turn on. */
export async function workCalendars(sql: Sql, actor: Pick<Actor, "id">): Promise<WorkCalendar[]> {
  const [rows, chosen] = await Promise.all([
    sql.query<{ kind: WorkCalendar["kind"]; id: string; name: string }>(
      `with recursive reach as materialized (${MINE}),
         -- Whoever left the organization of a team is no longer of the team.
         mine(id) as (select m.org_id from app_org_member m where m.user_id = $1
           union select o.parent_id from app_org o join mine on mine.id = o.id
             where o.parent_id is not null),
         seen as (select p.id, p.name, p.org_id from project p join reach r on r.project_id = p.id
           where p.archived_at is null and not p.template)
       select * from (
         select 'project' as kind, id, name from seen
         union all
         select 'team', g.id, g.name from work_team g
           join work_team_member t on t.team_id = g.id and t.user_id = $1
           join mine on mine.id = g.org_id where g.archived_at is null
         union all
         select 'org', o.id, o.name from app_org o where o.id in (select org_id from seen)
       ) every order by kind, lower(name), id limit $2`,
      [actor.id, MOST],
    ),
    preferences(sql, actor.id),
  ]);
  return [
    { id: ME, kind: "me", name: "Mis tareas", shown: chosen.get(ME)?.shown ?? true },
    ...rows.map((row) => {
      const id = `work:${row.kind}:${row.id}`;
      return { id, kind: row.kind, name: row.name, shown: chosen.get(id)?.shown ?? false };
    }),
  ];
}

export async function showWorkCalendar(
  sql: Sql,
  actor: Pick<Actor, "id">,
  id: string,
  shown: boolean,
): Promise<void> {
  if (!(await workCalendars(sql, actor)).some((one) => one.id === id))
    throw new ProjectError("Ese calendario no existe o ya no tienes acceso.", "missing");
  await setPreference(sql, actor.id, id, { shown });
}

type Row = {
  id: string;
  code: string;
  number: number;
  title: string;
  project: string;
  state: string;
  start: string | null;
  end: string | null;
  deadline: string | null;
  planning: string;
  closed: boolean;
  calendar: string;
};

/** What there is between two days, both included, in the calendars that are shown. */
export async function workDates(
  sql: Sql,
  actor: Pick<Actor, "id">,
  from: string,
  to: string,
): Promise<{ calendars: WorkCalendar[]; dates: WorkDate[]; more: boolean }> {
  const calendars = await workCalendars(sql, actor);
  const on = calendars.filter((one) => one.shown);
  const idsOf = (kind: WorkCalendar["kind"]) =>
    on.filter((one) => one.kind === kind).map((one) => one.id.slice(`work:${kind}:`.length));
  if (!on.length) return { calendars, dates: [], more: false };
  const me = on.some((one) => one.kind === "me");
  const projects = idsOf("project");
  const orgs = idsOf("org");
  const [rows, marks] = await Promise.all([
    // One that is in several calendars comes once, in the first of them.
    sql.query<Row>(
      `${reachOf(MINE)}, found as (
         select w.id, c.code, w.number, w.title, p.name as project, s.name as state,
           coalesce(w.start_date, w.end_date) as first, coalesce(w.end_date, w.start_date) as last,
           w.deadline, t.planning, w.closed_at is not null as closed,
           case
             when $4 and ($1 in (w.assignee_id, w.responsible_id) or exists (select 1
               from work_person x where x.package_id = w.id and x.user_id = $1
                 and x.role <> 'watcher')) then 'work:me'
             when w.project_id = any($5::text[]) then 'work:project:' || w.project_id
             when w.team_id = any($6::text[]) then 'work:team:' || w.team_id
             when p.org_id = any($7::text[]) then 'work:org:' || p.org_id
           end as calendar
         from work_package w join reach r on r.project_id = w.project_id
         join project p on p.id = w.project_id and p.archived_at is null and not p.template
         join project_code c on c.project_id = p.id and c.current
         join work_type t on t.id = w.type_id join work_choice s on s.id = w.status_id
         where w.deleted_at is null and ${SEEN})
       select id, code, number, title, project, state, first::text as start, last::text as end,
         deadline::text, planning, closed, calendar
       from found where calendar is not null
         and ((first <= $3::date and last >= $2::date) or deadline between $2::date and $3::date)
       order by coalesce(first, deadline), code, number limit $8`,
      [actor.id, from, to, me, projects, idsOf("team"), orgs, MOST_DATES + 1],
    ),
    projects.length || orgs.length
      ? sql.query<Omit<Row, "number" | "deadline" | "planning"> & { kind: "sprint" | "version" }>(
          `with reach as materialized (${MINE}),
             seen as (select p.id, p.name, c.code,
                 case when p.id = any($4::text[]) then 'work:project:' || p.id
                   else 'work:org:' || p.org_id end as calendar
               from project p join reach r on r.project_id = p.id
               join project_code c on c.project_id = p.id and c.current
               where p.archived_at is null and not p.template
                 and (p.id = any($4::text[]) or p.org_id = any($5::text[])))
           select 'sprint' as kind, s.id, n.code, s.name as title, n.name as project,
             s.start_date::text as start, s.end_date::text as end, s.state, s.state = 'done' as closed,
             n.calendar
           from project_sprint s join seen n on n.id = s.project_id
             where s.start_date <= $3::date and s.end_date >= $2::date
           union all
           select 'version', v.id, n.code, v.name, n.name, v.due_date::text, v.due_date::text, v.state,
             v.state <> 'open', n.calendar
           from project_version v join seen n on n.id = v.project_id
             where v.due_date between $2::date and $3::date
           order by start, id limit $6`,
          [actor.id, from, to, projects, orgs, MOST_MARKS + 1],
        )
      : [],
  ]);
  const within = (start: string, end: string) => start <= to && end >= from;
  const dates = rows.slice(0, MOST_DATES).flatMap((row): WorkDate[] => {
    const one = {
      calendarId: row.calendar,
      ref: formatRef(row.code, Number(row.number)),
      title: row.title,
      project: row.project,
      state: row.state,
      done: row.closed,
    };
    const made: WorkDate[] = [];
    if (row.start && row.end && within(row.start, row.end))
      made.push({
        ...one,
        key: `package:${row.id}`,
        kind: row.planning === "milestone" ? "milestone" : "package",
        start: row.start,
        end: row.end,
      });
    // When it ends that day, its bar says it already.
    if (row.deadline && row.deadline !== row.end && within(row.deadline, row.deadline))
      made.push({
        ...one,
        key: `deadline:${row.id}`,
        kind: "deadline",
        start: row.deadline,
        end: row.deadline,
      });
    return made;
  });
  for (const row of marks.slice(0, MOST_MARKS))
    dates.push({
      key: `${row.kind}:${row.id}`,
      kind: row.kind,
      calendarId: row.calendar,
      ref: row.code,
      title: row.title,
      project: row.project,
      state: "",
      start: row.start!,
      end: row.end!,
      done: row.closed,
    });
  return { calendars, dates, more: rows.length > MOST_DATES || marks.length > MOST_MARKS };
}
