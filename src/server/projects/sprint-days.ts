import type { Sql } from "@/lib/db";
import type { DayFigures, Figures } from "@/domain/projects/sprint";
import { daysOfProject } from "./calendars.ts";

/** How a sprint is now, and how it was at the end of each day. The sweeps reach this: no session. */

/**
 * All that is in it, reserved packages too: they are of the project, and nothing points at them.
 * The points are added as they are; of the effort, that of one with others inside the sprint is
 * theirs, or it would count twice.
 */
const FIGURES = `
  select w.sprint_id, count(*)::int as packages,
    count(*) filter (where s.category = 'done')::int as "packagesDone",
    coalesce(sum(w.story_points), 0)::int as points,
    coalesce(sum(w.story_points) filter (where s.category = 'done'), 0)::int as "pointsDone",
    coalesce(sum(coalesce(w.estimated_minutes, w.remaining_minutes)) filter (where not i.inside), 0)::int
      as minutes,
    coalesce(sum(coalesce(w.remaining_minutes, w.estimated_minutes))
      filter (where not i.inside and s.category <> 'done'), 0)::int as "minutesLeft"
  from work_package w join work_choice s on s.id = w.status_id
  cross join lateral (select exists (select 1 from work_package c join work_choice x on x.id = c.status_id
    where c.project_id = w.project_id and c.parent_id = w.id and c.sprint_id = w.sprint_id and c.deleted_at is null
      and x.category <> 'cancelled') as inside) i
  where w.sprint_id = any(string_to_array($1, E'\\n')) and w.deleted_at is null
    and s.category <> 'cancelled'
  group by w.sprint_id`;

const NOTHING: Figures = {
  packages: 0,
  packagesDone: 0,
  points: 0,
  pointsDone: 0,
  minutes: 0,
  minutesLeft: 0,
};
const numbers = (row: Figures): Figures => ({
  packages: Number(row.packages),
  packagesDone: Number(row.packagesDone),
  points: Number(row.points),
  pointsDone: Number(row.pointsDone),
  minutes: Number(row.minutes),
  minutesLeft: Number(row.minutesLeft),
});

export async function figuresOf(sql: Sql, ids: readonly string[]): Promise<Map<string, Figures>> {
  const rows = await sql.query<Figures & { sprint_id: string }>(FIGURES, [ids.join("\n")]);
  const found = new Map(rows.map((row) => [row.sprint_id, numbers(row)]));
  return new Map(ids.map((id) => [id, found.get(id) ?? NOTHING]));
}

/** Write down how some sprints are, as the figures of that day; the last ones of a day stay. */
export async function keepDay(sql: Sql, ids: readonly string[], day: string): Promise<void> {
  for (const [id, now] of await figuresOf(sql, ids))
    await sql`
      insert into project_sprint_day (sprint_id, day, packages, packages_done, points, points_done,
        minutes, minutes_left, taken_at)
      values (${id}, ${day}::date, ${now.packages}, ${now.packagesDone}, ${now.points},
        ${now.pointsDone}, ${now.minutes}, ${now.minutesLeft}, ${Date.now()}::bigint)
      on conflict (sprint_id, day) do update set packages = excluded.packages,
        packages_done = excluded.packages_done, points = excluded.points,
        points_done = excluded.points_done, minutes = excluded.minutes,
        minutes_left = excluded.minutes_left, taken_at = excluded.taken_at
    `;
}

/**
 * The sprints under way, every few minutes: at the end of the day of each project, its last figures
 * are those of the day. If the server was off all day, there are none.
 */
export async function keepSprintDays(sql: Sql): Promise<void> {
  const rows = await sql<{ id: string; project_id: string }>`
    select s.id, s.project_id from project_sprint s join project p on p.id = s.project_id
    where s.state = 'active' and p.archived_at is null order by s.id
  `;
  for (const row of rows)
    await keepDay(sql, [row.id], (await daysOfProject(sql, row.project_id)).today);
}

export async function daysKept(sql: Sql, sprintId: string): Promise<DayFigures[]> {
  const rows = await sql<DayFigures>`
    select day::text as day, packages, packages_done as "packagesDone", points,
      points_done as "pointsDone", minutes, minutes_left as "minutesLeft"
    from project_sprint_day where sprint_id = ${sprintId} order by day limit 800
  `;
  return rows.map((row) => ({ day: row.day, ...numbers(row) }));
}

/** How those that ended were left, the most recent first. */
export async function lastEnded(sql: Sql, projectId: string, most: number): Promise<Figures[]> {
  const rows = await sql<Figures>`
    select d.packages, d.packages_done as "packagesDone", d.points, d.points_done as "pointsDone",
      d.minutes, d.minutes_left as "minutesLeft"
    from project_sprint s join lateral (
      select * from project_sprint_day x where x.sprint_id = s.id order by x.day desc limit 1
    ) d on true
    where s.project_id = ${projectId} and s.state = 'done' order by s.ended_at desc limit ${most}
  `;
  return rows.map(numbers);
}
