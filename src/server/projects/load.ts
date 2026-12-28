import { addDays, dateOf, dayNumber, weekday } from "@/domain/calendar/time";
import { capacityOf, loadOf, spread, type LoadItem } from "@/domain/projects/load";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { LEVEL, ProjectError, requireLevel, type Actor } from "./access.ts";
import { daysOfEach, daysOfProject, instanceToday, peopleRun } from "./calendars.ts";
import { peopleIn } from "./members.ts";
import { reachOf, SEEN } from "./packages.ts";

/**
 * How much work falls on each person (docs/PROJECTS-SCHEDULING.md, section 6). It is personal data:
 * each one sees theirs; whoever manages a project, that of its people in it and what they have
 * free; and with the key `resources.view`, that of the organizations one runs, where the work the
 * reader does not reach is one figure without a name. Nothing here is written.
 */

/** People in a page. */
const PAGE = 50;
/** Nobody loads further than this: a wrong year does not make a calendar of centuries. */
const FAR = 20 * 366;

export type LoadScope =
  { kind: "me" } | { kind: "project"; projectId: string } | { kind: "people"; query: string };
export type LoadUnit = "day" | "week" | "month";
/** What if somebody else did it: only of what the reader sees. */
export type LoadMove = { packageId: string; to: string };

export type LoadCell = {
  /** Minutes there are, from today on; for who runs one project, those that other work leaves free. */
  capacity: number;
  /** Work of the project, or that the reader sees. */
  here: number;
  other: number;
  /** Logged in the days before today. */
  logged: number;
  /** Days that the installation or the project works and the person does not. */
  away: number;
};
export type PersonLoad = {
  id: string;
  name: string;
  /** Nobody said which days they work: there is no capacity to compare with. */
  noCalendar: boolean;
  cells: LoadCell[];
  overdue: number;
  unplaced: number;
  undated: number;
  unestimated: number;
  projects: { id: string; name: string; open: number; minutes: number }[];
};
export type Load = {
  today: string;
  periods: { from: string; to: string }[];
  people: PersonLoad[];
  more: boolean;
  /** Given to a team or to nobody: on no one's days. */
  unassigned: { name: string | null; open: number; minutes: number }[];
  may: { calendars: boolean };
};

const TEXT_LIST = "E'\\n'";
const list = (ids: readonly string[]) => ids.join("\n");

/** The periods from the one of `from`: days, weeks from Monday or months. */
export function periodsOf(from: string, unit: LoadUnit, count: number) {
  const out: { from: string; to: string }[] = [];
  let start =
    unit === "month"
      ? `${from.slice(0, 8)}01`
      : unit === "week"
        ? addDays(from, -weekday(dayNumber(from)))
        : from;
  for (let index = 0; index < count; index += 1) {
    // The 28th and four days more is always in the next month.
    const next =
      unit === "month"
        ? `${addDays(`${start.slice(0, 8)}28`, 4).slice(0, 8)}01`
        : addDays(start, unit === "week" ? 7 : 1);
    out.push({ from: start, to: addDays(next, -1) });
    start = next;
  }
  return out;
}

type Item = LoadItem & {
  person: string;
  projectId: string;
  projectName: string;
  ref: string;
  title: string;
  version: number;
  seen: boolean;
  /** Without dates of its own: it is spread over those of its sprint. */
  bySprint: boolean;
};

/** Whose load it is, for whoever may ask for it. */
async function peopleOf(sql: Sql, actor: Actor, scope: LoadScope, page: number) {
  if (scope.kind === "me") return { people: [{ id: actor.id, name: actor.name }], more: false };
  if (scope.kind === "project") {
    await requireLevel(sql, actor.id, scope.projectId, LEVEL.manage);
    const inside = await peopleIn(sql, actor, scope.projectId);
    // Who left the project and still has work of it is there too.
    const late = await sql<{ id: string; name: string }>`
      select u.id, u.name from "user" u where u.id in (
        select w.assignee_id from work_package w where w.project_id = ${scope.projectId}
          and w.deleted_at is null and w.closed_at is null)
        and u.id <> all(string_to_array(${list(inside.map((one) => one.id))}, E'\\n'))
      order by lower(u.name), u.id limit 500
    `;
    const all = [...inside, ...late];
    return {
      people: all.slice(page * PAGE, (page + 1) * PAGE),
      more: all.length > (page + 1) * PAGE,
    };
  }
  if (!actor.seesLoad) throw new ProjectError("No tienes permiso para ver la carga.", "forbidden");
  const ids = await peopleRun(sql, actor);
  const like = `%${scope.query.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await sql<{ id: string; name: string }>`
    select id, name from "user" where id = any(string_to_array(${list(ids)}, E'\\n'))
      and lower(name) like ${like} order by lower(name), id limit ${PAGE + 1} offset ${page * PAGE}
  `;
  return { people: rows.slice(0, PAGE), more: rows.length > PAGE };
}

const OPEN = `w.deleted_at is null and w.closed_at is null and p.archived_at is null and not p.template
  -- Of one with others inside, they count: with its own it would count twice.
  and not exists (select 1 from work_package c join work_choice x on x.id = c.status_id
    where c.project_id = w.project_id and c.parent_id = w.id and c.deleted_at is null
      and x.category <> 'cancelled')`;

/** The open work of some people, everywhere: what the reader does not reach comes without a name. */
async function itemsOf(
  sql: Sql,
  actor: Actor,
  people: readonly string[],
  moves: readonly LoadMove[],
): Promise<Item[]> {
  const rows = await sql.query<{
    id: string;
    person: string | null;
    project_id: string;
    project_name: string;
    code: string;
    number: number;
    title: string;
    version: number;
    start_date: string | null;
    end_date: string | null;
    left: number | null;
    seen: boolean;
    sprint_from: string | null;
    sprint_to: string | null;
  }>(
    `${reachOf("select project_id, level from project_access($1)")}
     select w.id, w.assignee_id as person, w.project_id, p.name as project_name, c.code, w.number,
       w.title, w.version, w.start_date, w.end_date,
       coalesce(w.remaining_minutes, w.estimated_minutes) as left,
       (w.project_id in (select project_id from reach) and ${SEEN}) as seen,
       s.start_date as sprint_from, s.end_date as sprint_to
     from work_package w join project p on p.id = w.project_id
     join project_code c on c.project_id = p.id and c.current
     left join project_sprint s on s.id = w.sprint_id and s.state <> 'done'
       and w.start_date is null and w.end_date is null
     where ${OPEN} and (w.assignee_id = any(string_to_array($2, ${TEXT_LIST}))
       or w.id = any(string_to_array($3, ${TEXT_LIST})))
     order by coalesce(w.end_date, s.end_date) nulls last, w.project_id, w.number`,
    [actor.id, list(people), list(moves.map((move) => move.packageId))],
  );
  const to = new Map(moves.map((move) => [move.packageId, move.to]));
  return rows.flatMap((row) => {
    // One that is not seen is not moved: that would tell that it is there.
    const person = (row.seen ? to.get(row.id) : null) ?? row.person;
    if (!person) return [];
    const [start, end] = [row.start_date ?? row.sprint_from, row.end_date ?? row.sprint_to];
    return {
      id: row.id,
      person,
      projectId: row.project_id,
      projectName: row.project_name,
      ref: formatRef(row.code, Number(row.number)),
      title: row.title,
      version: Number(row.version),
      start: start ? dayNumber(start) : null,
      finish: end ? dayNumber(end) : null,
      bySprint: row.sprint_to !== null,
      remaining: row.left === null ? null : Number(row.left),
      seen: row.seen,
    };
  });
}

/** The day it is, what each one has from it on, and which days are worked where they are looked at. */
async function daysFor(
  sql: Sql,
  scope: LoadScope,
  people: readonly string[],
  items: Item[],
  window: { from: string; to: string },
) {
  const common = await daysOfProject(sql, scope.kind === "project" ? scope.projectId : "");
  const today = scope.kind === "project" ? common.today : await instanceToday(sql);
  const now = dayNumber(today);
  let last = Math.max(now, dayNumber(window.to));
  for (const item of items) {
    if (item.finish === null) continue;
    item.finish = Math.min(item.finish, now + FAR);
    last = Math.max(last, item.finish);
  }
  const range = { from: window.from < today ? window.from : today, to: dateOf(last) };
  const base = dayNumber(range.from);
  const each = await daysOfEach(sql, people, range);
  const capacity = (id: string): number[] => {
    const own = each.get(id);
    return Array.from({ length: last - base + 1 }, (_, index) =>
      own ? capacityOf(own.days.minutes[index]!, own.reserved) : 0,
    );
  };
  return { today, now, base, each, capacity, worked: common.compile(range) };
}

const isHere = (scope: LoadScope, item: Item) =>
  item.seen && (scope.kind !== "project" || item.projectId === scope.projectId);

export async function readLoad(
  sql: Sql,
  actor: Actor,
  ask: {
    scope: LoadScope;
    from: string | null;
    unit: LoadUnit;
    count: number;
    page: number;
    moves: LoadMove[];
  },
): Promise<Load> {
  const { scope } = ask;
  const { people, more } = await peopleOf(sql, actor, scope, ask.page);
  const ids = people.map((one) => one.id);
  const first = ask.from ?? (await instanceToday(sql));
  const periods = periodsOf(first, ask.unit, ask.count);
  const window = { from: periods[0]!.from, to: periods.at(-1)!.to };
  const items = await itemsOf(sql, actor, ids, ask.moves);
  const { today, now, base, each, capacity, worked } = await daysFor(
    sql,
    scope,
    ids,
    items,
    window,
  );
  const logged = await sql<{ id: string; day: string; minutes: number }>`
    select user_id as id, spent_on as day, sum(minutes)::int as minutes from work_time_entry
    where user_id = any(string_to_array(${list(ids)}, E'\\n')) and state <> 'rejected'
      and spent_on between ${window.from}::date and ${window.to}::date and spent_on < ${today}::date
      and (${scope.kind !== "project"}::boolean
        or project_id = ${scope.kind === "project" ? scope.projectId : ""})
    group by 1, 2
  `;
  const loads = people.map((person): PersonLoad => {
    const whole = capacity(person.id);
    const ahead = whole.slice(now - base);
    const mine = items.filter((item) => item.person === person.id);
    const own = mine.filter((item) => isHere(scope, item));
    const here = loadOf(own, now, ahead);
    const other = loadOf(
      mine.filter((item) => !isHere(scope, item)),
      now,
      ahead,
    );
    const days = each.get(person.id)?.days;
    const projects = new Map<string, PersonLoad["projects"][number]>();
    for (const item of own) {
      const at = projects.get(item.projectId) ?? {
        id: item.projectId,
        name: item.projectName,
        open: 0,
        minutes: 0,
      };
      at.open += 1;
      at.minutes += item.remaining ?? 0;
      projects.set(item.projectId, at);
    }
    return {
      ...person,
      noCalendar: !days,
      overdue: here.overdue,
      unplaced: here.unplaced,
      undated: here.undated,
      unestimated: here.unestimated,
      projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)),
      cells: periods.map((period) => {
        const cell: LoadCell = { capacity: 0, here: 0, other: 0, logged: 0, away: 0 };
        const past = dayNumber(period.to) < now;
        for (let day = dayNumber(period.from); day <= dayNumber(period.to); day += 1) {
          if (day >= now || past) cell.capacity += whole[day - base] ?? 0;
          cell.here += here.days[day - now] ?? 0;
          cell.other += other.days[day - now] ?? 0;
          if (days && worked && worked.minutes[day - base]! > 0 && !days.minutes[day - base])
            cell.away += 1;
        }
        if (scope.kind === "project") {
          // Who runs one project is told what is free, not that there is other work.
          cell.capacity = Math.max(0, cell.capacity - cell.other);
          cell.other = 0;
        }
        for (const entry of logged)
          if (entry.id === person.id && entry.day >= period.from && entry.day <= period.to)
            cell.logged += Number(entry.minutes);
        return cell;
      }),
    };
  });
  return {
    today,
    periods,
    people: loads,
    more,
    unassigned: scope.kind === "project" ? await unassignedOf(sql, actor, scope.projectId) : [],
    may: { calendars: scope.kind === "people" && actor.keepsCalendars },
  };
}

async function unassignedOf(sql: Sql, actor: Actor, projectId: string) {
  const rows = await sql.query<{ name: string | null; open: number; minutes: number }>(
    `${reachOf("select project_id, level from project_access($1)")}
     select t.name, count(*)::int as open,
       coalesce(sum(coalesce(w.remaining_minutes, w.estimated_minutes)), 0)::int as minutes
     from work_package w join project p on p.id = w.project_id
     left join work_team t on t.id = w.team_id
     where ${OPEN} and w.project_id = $2 and w.project_id in (select project_id from reach)
       and w.assignee_id is null and ${SEEN}
     group by t.id, t.name order by t.name nulls last`,
    [actor.id, projectId],
  );
  return rows.map((row) => ({ ...row, open: Number(row.open), minutes: Number(row.minutes) }));
}

export type LoadBehind = {
  items: {
    id: string;
    ref: string;
    title: string;
    version: number;
    projectName: string;
    start: string | null;
    finish: string | null;
    /** Of the period; without one, all that is left. Null: without an estimate. */
    minutes: number | null;
    late: boolean;
    bySprint: boolean;
  }[];
  other: number;
};

/** What there is behind a cell; without a period, all that the person has. */
export async function readBehind(
  sql: Sql,
  actor: Actor,
  ask: {
    scope: LoadScope;
    personId: string;
    period: { from: string; to: string } | null;
    moves: LoadMove[];
  },
): Promise<LoadBehind> {
  const { scope, personId } = ask;
  if (scope.kind === "me" && personId !== actor.id) throw missingPerson();
  if (scope.kind === "project") {
    await requireLevel(sql, actor.id, scope.projectId, LEVEL.manage);
    // Of the people of the project, or with work of it: not of anybody whose id is known.
    const [any] = await sql<{ yes: boolean }>`
      select exists (select 1 from work_package w where w.project_id = ${scope.projectId}
        and w.assignee_id = ${personId} and w.deleted_at is null and w.closed_at is null) as yes
    `;
    if (
      !any!.yes &&
      !(await peopleIn(sql, actor, scope.projectId)).some((one) => one.id === personId)
    )
      throw missingPerson();
  }
  if (
    scope.kind === "people" &&
    (!actor.seesLoad || !(await peopleRun(sql, actor, [personId])).length)
  )
    throw missingPerson();
  const items = (await itemsOf(sql, actor, [personId], ask.moves)).filter(
    (item) => item.person === personId,
  );
  const window = ask.period ?? { from: await instanceToday(sql), to: await instanceToday(sql) };
  const { now, base, capacity } = await daysFor(sql, scope, [personId], items, window);
  const whole = capacity(personId);
  const within = (item: Item): number | null => {
    if (!ask.period || item.remaining === null) return item.remaining;
    if (item.start === null || item.finish === null || item.finish < now) return 0;
    const from = Math.max(now, item.start);
    const { load } = spread(item.remaining, whole.slice(from - base, item.finish - base + 1));
    const [low, high] = [dayNumber(ask.period.from), dayNumber(ask.period.to)];
    return load.reduce(
      (sum, minutes, index) => (from + index >= low && from + index <= high ? sum + minutes : sum),
      0,
    );
  };
  const out: LoadBehind = { items: [], other: 0 };
  for (const item of items) {
    const minutes = within(item);
    if (!isHere(scope, item)) out.other += scope.kind === "project" ? 0 : (minutes ?? 0);
    else if (!ask.period || minutes)
      out.items.push({
        id: item.id,
        ref: item.ref,
        title: item.title,
        version: item.version,
        projectName: item.projectName,
        start: item.start === null ? null : dateOf(item.start),
        finish: item.finish === null ? null : dateOf(item.finish),
        minutes,
        late: item.finish !== null && item.finish < now,
        bySprint: item.bySprint,
      });
  }
  return out;
}

const missingPerson = () => new ProjectError("No llevas la carga de esa persona.", "missing");
