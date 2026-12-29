import { LEVELS, type Level as ClassLevel } from "@/domain/classification";
import {
  isLink,
  linkedIds,
  type Field,
  type FieldValues,
  type FormField,
} from "@/domain/projects/fields";
import {
  checkQuery,
  dayOf,
  groups,
  kindOf,
  MOMENTS,
  MOST,
  PAGE,
  querySchema,
  valuesOf,
  type Condition,
  type WorkQuery,
} from "@/domain/projects/query";
import {
  checkReport,
  dayPart,
  MOST_CELLS,
  ofHours,
  type ReportCell,
} from "@/domain/projects/report";
import type { Report } from "@/domain/projects/report-shape";
import { parseRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { containing } from "../people.ts";
import { LEVEL, ProjectError, requireLevel, type Actor } from "./access.ts";
import { approvableBy } from "./approvals.ts";
import { namesOfLinks, readFields } from "./forms.ts";
import { assignableIn } from "./members.ts";
import {
  COLUMNS,
  FROM,
  listed,
  reachOf,
  SEEN,
  type ListedPackage,
  type PackageType,
  type Row,
  seenIn,
  notMadeBy,
} from "./packages.ts";
import { progressAmong } from "./progress.ts";

/**
 * The one place that turns a question about the work (domain/projects/query.ts) into SQL. Nothing
 * else reads many packages. What the reader reaches goes first, as part of the query, so a count
 * tells no more than its list. A field is looked up here and never written into the SQL; every
 * value is a parameter.
 */

export type Reader = {
  sql: Sql;
  actor: Pick<Actor, "id">;
  /** The day where they are: «late» and «today» are theirs. */
  today: string;
  /** Through a door that not every classification opens (an export, an assistant). */
  levels?: readonly ClassLevel[];
};

export type FoundPackage = ListedPackage & {
  projectName: string;
  responsibleId: string | null;
  responsibleName: string;
  teamId: string | null;
  teamName: string;
  targetVersion: { id: string; name: string } | null;
  sprint: { id: string; name: string } | null;
  storyPoints: number | null;
  resolution: string | null;
  createdAt: number;
  position: number;
  blocked: boolean;
  /** Whether the reader may change it, as far as their role goes. */
  works: boolean;
  scheduleMode: "manual" | "auto";
  durationDays: number | null;
  notBefore: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  estimatedMinutes: number | null;
  remainingMinutes: number | null;
  /** 0 to 100; of one with others inside, the mean of theirs, which nobody writes (`own`: false). */
  progress: { percent: number; own: boolean };
  fields: FieldValues;
};

const RANKS = `array['${LEVELS.join("','")}']`;
/** The stricter of its own and its project's. `greatest` skips a null. */
const levelOf = (row: string) => `(${RANKS})[greatest(array_position(${RANKS}, ${row}.level),
  array_position(${RANKS}, (select p.level from project p where p.id = ${row}.project_id)))]`;
const LEVEL_OF = levelOf("w");
const DUE = "coalesce(w.deadline, w.end_date)";
/** Only by what the reader may know of. */
const BLOCKED = `(w.closed_at is null and exists (select 1 from work_relation l
  join work_package b on b.id = l.from_id where l.to_id = w.id and l.kind = 'blocks'
    and b.closed_at is null and b.deleted_at is null and b.project_id in (select project_id from reach)
    and ${seenIn("b")}
    and ${levelOf("b")} in (select level from open_levels)))`;

const COLUMN: Record<string, string> = {
  projectId: "w.project_id",
  orgId: "(select p.org_id from project p where p.id = w.project_id)",
  typeId: "w.type_id",
  statusId: "w.status_id",
  category: "(select s.category from work_choice s where s.id = w.status_id)",
  priorityId: "w.priority_id",
  severityId: "w.severity_id",
  resolutionId: "w.resolution_id",
  parentId: "w.parent_id",
  classification: LEVEL_OF,
  foundVersionId: "w.found_version_id",
  targetVersionId: "w.target_version_id",
  sprintId: "w.sprint_id",
  assigneeId: "w.assignee_id",
  responsibleId: "w.responsible_id",
  authorId: "w.author_id",
  teamId: "w.team_id",
  title: "lower(w.title)",
  startDate: "w.start_date",
  endDate: "w.end_date",
  deadline: "w.deadline",
  due: DUE,
  scheduleMode: "w.schedule_mode",
  durationDays: "w.duration_days",
  notBefore: "w.not_before",
  actualStart: "w.actual_start",
  actualEnd: "w.actual_end",
  estimatedMinutes: "w.estimated_minutes",
  remainingMinutes: "w.remaining_minutes",
  storyPoints: "w.story_points",
};
/** A moment, not a day: compared by the day it was in universal time. */
const MOMENT: Record<string, string> = {
  createdAt: "w.created_at",
  updatedAt: "w.updated_at",
  closedAt: "w.closed_at",
};
const ROLE = new Set(["collaborator", "reviewer", "approver", "watcher"]);
const FLAG: Record<string, string> = {
  closed: "w.closed_at is not null",
  blocked: BLOCKED,
  issue: "w.type_id in (select id from work_type where issue)",
  milestone: "w.type_id in (select id from work_type where planning = 'milestone')",
  triage: "(w.closed_at is null and (w.assignee_id is null or w.priority_id is null))",
  reserved: "w.reserved",
};

type Order = { sql: string; type: string; down: boolean };
const place = (id: string) => `(select x.position from work_choice x where x.id = ${id})`;
const person = (id: string) => `(select lower(x.name) from "user" x where x.id = ${id})`;
const SORT: Record<string, [string, string]> = {
  position: ["w.position", "double precision"],
  ref: ["w.number", "bigint"],
  title: ["lower(w.title)", "text"],
  type: ["(select x.position from work_type x where x.id = w.type_id)", "integer"],
  project: ["(select lower(x.name) from project x where x.id = w.project_id)", "text"],
  status: [place("w.status_id"), "integer"],
  priority: [place("w.priority_id"), "integer"],
  severity: [place("w.severity_id"), "integer"],
  assignee: [person("w.assignee_id"), "text"],
  responsible: [person("w.responsible_id"), "text"],
  startDate: ["w.start_date", "date"],
  endDate: ["w.end_date", "date"],
  deadline: ["w.deadline", "date"],
  due: [DUE, "date"],
  durationDays: ["w.duration_days", "integer"],
  actualStart: ["w.actual_start", "date"],
  actualEnd: ["w.actual_end", "date"],
  estimatedMinutes: ["w.estimated_minutes", "integer"],
  remainingMinutes: ["w.remaining_minutes", "integer"],
  storyPoints: ["w.story_points", "integer"],
  createdAt: ["w.created_at", "bigint"],
  updatedAt: ["w.updated_at", "bigint"],
  closedAt: ["w.closed_at", "bigint"],
};
/** How the groups of each kind follow each other; the ones without it, last. */
const GROUP_ORDER: Record<string, [string, string]> = {
  statusId: SORT.status!,
  category: [
    `array_position(array['open','active','done','cancelled'], ${COLUMN.category})`,
    "integer",
  ],
  assigneeId: SORT.assignee!,
  responsibleId: SORT.responsible!,
  teamId: ["(select lower(x.name) from work_team x where x.id = w.team_id)", "text"],
  priorityId: SORT.priority!,
  severityId: SORT.severity!,
  typeId: SORT.type!,
  targetVersionId: [
    "(select x.created_at from project_version x where x.id = w.target_version_id)",
    "bigint",
  ],
  sprintId: ["(select x.created_at from project_sprint x where x.id = w.sprint_id)", "bigint"],
  projectId: SORT.project!,
};

/** A question ready to be asked: the pieces of its SQL and the values they name. */
type Ready = {
  values: unknown[];
  add: (value: unknown) => string;
  /** From `with` to the end of what the reader reaches. */
  reach: string;
  where: string;
  known: Map<string, Field>;
};

const list = (values: readonly string[]) => values.join("\n");
const LINES = "E'\\n'";

async function ready(reader: Reader, query: WorkQuery): Promise<Ready> {
  const { sql, actor, today } = reader;
  const known = new Map((await readFields(sql)).map((field) => [field.id, field]));
  const problems = checkQuery(query, known);
  if (problems.length)
    throw new ProjectError("La consulta tiene algo que corregir.", "invalid", problems);
  const values: unknown[] = [actor.id];
  const add = (value: unknown) => `$${values.push(value)}`;
  const any = (of: readonly string[]) => `any(string_to_array(${add(list(of))}, ${LINES}))`;

  const choice = (column: string, { op, value }: Condition): string => {
    if (op === "empty") return `${column} is null`;
    if (op === "filled") return `${column} is not null`;
    const wanted = valuesOf(value, actor.id);
    // Nothing chosen is one of the choices: the column of a board of what nobody has.
    const none = wanted.includes("");
    const some = wanted.filter(Boolean);
    const found = [
      ...(some.length ? [`${column} = ${any(some)}`] : []),
      ...(none ? [`${column} is null`] : []),
    ];
    const is = found.length ? `(${found.join(" or ")})` : "false";
    return op === "not" ? `(${is}) is not true` : is;
  };
  const range = (column: string, type: string, { op, value }: Condition): string => {
    if (op === "empty") return `${column} is null`;
    if (op === "filled") return `${column} is not null`;
    const sign = op === "from" ? ">=" : op === "to" ? "<=" : "=";
    const wanted = type === "numeric" ? value : dayOf(String(value), today);
    return `${column} ${sign} ${add(wanted)}::${type}`;
  };
  const custom = (id: string, condition: Condition): string => {
    const { op, value } = condition;
    if (op === "empty") return `not jsonb_exists(w.fields, ${add(id)})`;
    if (op === "filled") return `jsonb_exists(w.fields, ${add(id)})`;
    const kind = kindOf(`fields.${id}`, known);
    // By what is contained in the fields, which has an index.
    const holds = (one: unknown) => JSON.stringify({ [id]: one });
    if (kind === "flag") {
      const yes = `w.fields @> ${add(holds(true))}::jsonb`;
      return value === true ? yes : `not (${yes})`;
    }
    if (kind === "choice") {
      const wanted = valuesOf(value, actor.id);
      const some = wanted.filter(Boolean).flatMap((one) => [holds(one), holds([one])]);
      const found = [
        ...(some.length
          ? [`w.fields @> any(string_to_array(${add(list(some))}, ${LINES})::jsonb[])`]
          : []),
        ...(wanted.includes("") ? [`not jsonb_exists(w.fields, ${add(id)})`] : []),
      ];
      const is = found.length ? `(${found.join(" or ")})` : "false";
      return op === "not" ? `not (${is})` : is;
    }
    // A value nobody names has no type: it is asked for only where it is used.
    const at = add(id);
    if (kind === "number")
      return range(
        `(case when jsonb_typeof(w.fields -> ${at}) = 'number' then (w.fields ->> ${at})::numeric end)`,
        "numeric",
        condition,
      );
    if (kind === "date") {
      const sign = op === "from" ? ">=" : op === "to" ? "<=" : "=";
      return `left(w.fields ->> ${at}, 10) collate "C" ${sign} ${add(dayOf(String(value), today))}`;
    }
    return op === "is"
      ? `lower(w.fields ->> ${at}) = lower(${add(String(value))})`
      : `lower(w.fields ->> ${at}) like ${add(containing(String(value)))}`;
  };

  const sqlOf = async (condition: Condition): Promise<string> => {
    const { field, op, value } = condition;
    if (field.startsWith("fields.")) return custom(field.slice(7), condition);
    if (field === "toApprove") {
      const waiting = await approvableBy(sql, actor.id);
      return `(w.id = ${any(waiting)}) = ${add(value)}::boolean`;
    }
    if (field === "late")
      return `(w.closed_at is null and ${DUE} is not null and ${DUE} < ${add(today)}::date) = ${add(value)}::boolean`;
    if (FLAG[field]) return `(${FLAG[field]}) = ${add(value)}::boolean`;
    if (field === "labels") {
      if (op === "empty" || op === "filled") return `(w.labels = '{}') = ${op === "empty"}`;
      const has = `w.labels && string_to_array(${add(list(valuesOf(value, actor.id)))}, ${LINES})`;
      return op === "not" ? `not (${has})` : has;
    }
    if (ROLE.has(field)) {
      const role = `x.package_id = w.id and x.role = '${field}'`;
      if (op === "empty" || op === "filled")
        return `${op === "empty" ? "not " : ""}exists (select 1 from work_person x where ${role})`;
      return `${op === "not" ? "not " : ""}exists (select 1 from work_person x
        where ${role} and x.user_id = ${any(valuesOf(value, actor.id))})`;
    }
    if (field === "ofTeam") {
      if (op === "empty" || op === "filled") return choice("w.team_id", condition);
      const teams = any(valuesOf(value, actor.id));
      const is = `(w.team_id = ${teams} or w.assignee_id in (
        select x.user_id from work_team_member x where x.team_id = ${teams}))`;
      return op === "not" ? `(${is}) is not true` : is;
    }
    if (field === "under") {
      if (op === "empty" || op === "filled") return choice("w.parent_id", condition);
      const is = `w.id in (with recursive inside(id, project_id) as (
        select x.id, x.project_id from work_package q
          join work_package x on x.project_id = q.project_id and x.parent_id = q.id
          where q.id = ${any(valuesOf(value, actor.id))}
        union
        select x.id, x.project_id from inside i
          join work_package x on x.project_id = i.project_id and x.parent_id = i.id
      ) select id from inside)`;
      return op === "not" ? `not (${is})` : is;
    }
    if (MOMENT[field])
      return range(
        `(to_timestamp(${MOMENT[field]} / 1000.0) at time zone 'UTC')::date`,
        "date",
        condition,
      );
    const column = COLUMN[field]!;
    const kind = kindOf(field, known);
    if (kind === "date") return range(column, "date", condition);
    if (kind === "number") return range(column, "numeric", condition);
    if (kind === "text") {
      if (op === "empty" || op === "filled") return `(${column} = '') = ${op === "empty"}`;
      return op === "is"
        ? `${column} = lower(${add(String(value))})`
        : `${column} like ${add(containing(String(value)))}`;
    }
    return choice(column, condition);
  };

  let access = `select a.project_id, a.level from project_access($1) a
    join project p on p.id = a.project_id where p.archived_at is null and not p.template`;
  const where = ["w.deleted_at is null", SEEN];
  if (query.projects.length) {
    const wanted = any(query.projects);
    // Said again of the package: only so does the planner know how few they are, and use their index.
    if (!query.inside) where.push(`w.project_id = ${wanted}`);
    access = `select a.project_id, a.level from project_access($1) a where a.project_id ${
      query.inside
        ? `in (with recursive inside(id) as (
            select p.id from project p where p.id = ${wanted}
            union select p.id from project p join inside on p.parent_id = inside.id
          ) select id from inside)`
        : `= ${wanted}`
    }`;
  }

  const levels = add(list(reader.levels ?? LEVELS));
  if (reader.levels) where.push(`${LEVEL_OF} in (select level from open_levels)`);
  const text = query.text.trim();
  if (text) {
    const ref = parseRef(text) ?? { number: /^\d{1,15}$/.exec(text)?.[0], code: null };
    where.push(
      `(lower(w.title) like ${add(containing(text))}${
        ref.number
          ? ` or (w.number = ${add(String(ref.number))}::bigint${
              ref.code
                ? ` and exists (select 1 from project_code o where o.project_id = w.project_id and o.code = ${add(ref.code)})`
                : ""
            })`
          : ""
      })`,
    );
  }
  for (const condition of query.where) where.push(await sqlOf(condition));
  return {
    values,
    add,
    reach: `${reachOf(access)}, open_levels as materialized (select x as level from unnest(string_to_array(${levels}, ${LINES})) x)`,
    where: where.join("\n and "),
    known,
  };
}

function ordersOf(query: WorkQuery, group: string | null, asked: Ready): Order[] {
  const orders: Order[] = [];
  const put = ([sql, type]: [string, string], down = false) => orders.push({ sql, type, down });
  const customs = (name: string): [string, string] => {
    const id = name.slice(7);
    const at = asked.add(id);
    return kindOf(name, asked.known) === "number"
      ? [
          `(case when jsonb_typeof(w.fields -> ${at}) = 'number' then (w.fields ->> ${at})::numeric end)`,
          "numeric",
        ]
      : [`lower(w.fields ->> ${at})`, "text"];
  };
  if (group) {
    if (GROUP_ORDER[group]) put(GROUP_ORDER[group]);
    // Two of the same name are still two groups.
    put([groupSql(group, asked), "text"]);
  }
  for (const { field, down } of query.sort)
    put(field.startsWith("fields.") ? customs(field) : SORT[field]!, down);
  if (!query.sort.length)
    if (query.projects.length === 1 && !query.inside) put(SORT.position!);
    else put(SORT.updatedAt!, true);
  put(["w.id", "text"]);
  return orders;
}
const orderBy = (orders: Order[]) =>
  orders.map(({ sql, down }) => `${sql}${down ? " desc" : ""} nulls last`).join(", ");

function groupSql(group: string, asked: Ready): string {
  if (!groups(group, asked.known)) throw new ProjectError("No se puede agrupar por ese campo.");
  return group.startsWith("fields.")
    ? `(w.fields ->> ${asked.add(group.slice(7))})`
    : COLUMN[group]!;
}

// ── Pages ────────────────────────────────────────────────────────────────────

/** Where a page ended: the values its last one was ordered by. */
const pack = (keys: (string | null)[]) => Buffer.from(JSON.stringify(keys)).toString("base64url");
function unpack(text: string, orders: Order[]): (string | null)[] {
  const bad = () => new ProjectError("Esa página no es de esta consulta: empieza otra vez.");
  let keys: unknown;
  try {
    keys = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw bad();
  }
  if (!Array.isArray(keys) || keys.length !== orders.length) throw bad();
  keys.forEach((key, index) => {
    const type = orders[index]!.type;
    if (key === null) return;
    if (typeof key !== "string" || key.length > 2000) throw bad();
    if (
      type === "date"
        ? !/^\d{4}-\d\d-\d\d$/.test(key)
        : type !== "text" && !/^-?[\d.e+-]{1,40}$/i.test(key)
    )
      throw bad();
  });
  return keys as (string | null)[];
}
/** Those after it: past it in the first key, or equal there and past it in the next one… */
function past(orders: Order[], keys: (string | null)[], add: Ready["add"]): string {
  const ways: string[] = [];
  let same = "";
  orders.forEach(({ sql, type, down }, index) => {
    const key = keys[index]!;
    if (key === null) {
      // Without it they are the last: after it there is only the next key.
      same += `${sql} is null and `;
      return;
    }
    const value = `${add(key)}::${type}`;
    ways.push(`(${same}(${sql} ${down ? "<" : ">"} ${value} or ${sql} is null))`);
    same += `${sql} = ${value} and `;
  });
  return `(${ways.join(" or ") || "false"})`;
}

const MORE = `, p.name as project_name, w.responsible_id, res.name as responsible_name, w.team_id,
  team.name as team_name, w.target_version_id, ver.name as version_name, w.sprint_id, spr.name as sprint_name, w.story_points, rx.name as resolution,
  w.created_at, w.position, w.fields, w.schedule_mode, w.duration_days, w.not_before, w.actual_start,
  w.actual_end, w.estimated_minutes, w.remaining_minutes, ${BLOCKED} as blocked,
  (a.level >= 2 and p.archived_at is null) as works`;
const MORE_FROM = `left join "user" res on res.id = w.responsible_id left join work_team team on team.id = w.team_id
  left join project_version ver on ver.id = w.target_version_id
  left join project_sprint spr on spr.id = w.sprint_id
  left join work_choice rx on rx.id = w.resolution_id`;
type MoreRow = Row & {
  project_name: string;
  responsible_id: string | null;
  responsible_name: string | null;
  team_id: string | null;
  team_name: string | null;
  target_version_id: string | null;
  version_name: string | null;
  sprint_id: string | null;
  sprint_name: string | null;
  story_points: number | null;
  resolution: string | null;
  created_at: number;
  position: number;
  fields: FieldValues;
  blocked: boolean;
  works: boolean;
  schedule_mode: "manual" | "auto";
  duration_days: number | null;
  not_before: string | null;
  actual_start: string | null;
  actual_end: string | null;
  estimated_minutes: number | null;
  remaining_minutes: number | null;
};
const found = (
  row: MoreRow,
  fields: ReadonlySet<string>,
  progress: Awaited<ReturnType<typeof progressAmong>>,
): FoundPackage => ({
  ...listed(row),
  progress: progress.get(row.id) ?? { percent: 0, own: true },
  projectName: row.project_name,
  responsibleId: row.responsible_id,
  responsibleName: row.responsible_name ?? "",
  teamId: row.team_id,
  teamName: row.team_name ?? "",
  targetVersion: row.target_version_id
    ? { id: row.target_version_id, name: row.version_name ?? "" }
    : null,
  sprint: row.sprint_id ? { id: row.sprint_id, name: row.sprint_name ?? "" } : null,
  storyPoints: row.story_points,
  resolution: row.resolution,
  createdAt: Number(row.created_at),
  position: Number(row.position),
  blocked: row.blocked,
  works: row.works,
  scheduleMode: row.schedule_mode,
  durationDays: row.duration_days,
  notBefore: row.not_before,
  actualStart: row.actual_start,
  actualEnd: row.actual_end,
  estimatedMinutes: row.estimated_minutes,
  remainingMinutes: row.remaining_minutes,
  fields: Object.fromEntries(Object.entries(row.fields).filter(([id]) => fields.has(id))),
});

/** What the values that name something else are called, only what the reader may know. */
async function namesIn(reader: Reader, packages: FoundPackage[], known: Map<string, Field>) {
  const form = [...known.values()]
    .filter((field) => isLink(field.type))
    .map((field) => ({ field }) as FormField);
  const links = packages.flatMap((item) => linkedIds(form, item.fields));
  return Object.fromEntries(await namesOfLinks(reader.sql, reader.actor.id, links));
}

export type Page = {
  packages: FoundPackage[];
  names: Record<string, string>;
  /** To ask for the next one; null in the last. */
  next: string | null;
};
export async function findWork(
  reader: Reader,
  query: WorkQuery,
  ask: {
    after?: string | null;
    limit?: number;
    group?: string | null;
    fields?: readonly string[];
  } = {},
): Promise<Page> {
  const asked = await ready(reader, query);
  const orders = ordersOf(query, ask.group ?? null, asked);
  const limit = Math.min(MOST, Math.max(1, ask.limit ?? PAGE));
  const after = ask.after ? `and ${past(orders, unpack(ask.after, orders), asked.add)}` : "";
  const rows = await reader.sql.query<MoreRow & { keys: (string | null)[] }>(
    `${asked.reach}, picked as (
       select w.id, row_number() over (order by ${orderBy(orders)}) as place,
         jsonb_build_array(${orders.map(({ sql }) => `(${sql})::text`).join(", ")}) as keys
       from work_package w join reach r on r.project_id = w.project_id
       where ${asked.where} ${after}
       order by ${orderBy(orders)} limit ${limit + 1})
     select ${COLUMNS}${MORE}, picked.keys ${FROM} join picked on picked.id = w.id ${MORE_FROM}
     where w.id = any(array(select id from picked)) order by picked.place`,
    asked.values,
  );
  const shown = rows.slice(0, limit);
  const progress = await progressAmong(
    reader.sql,
    shown.map((row) => row.id),
  );
  const packages = shown.map((row) => found(row, new Set(ask.fields), progress));
  return {
    packages,
    names: ask.fields?.length ? await namesIn(reader, packages, asked.known) : {},
    next: rows.length > limit ? pack(shown.at(-1)!.keys) : null,
  };
}

/** Those of a project that something open keeps waiting, as far as the reader may know. */
export async function blockedAmong(
  sql: Sql,
  actor: Pick<Actor, "id">,
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await sql.query<{ id: string }>(
    `${reachOf("select project_id, level from project_access($1)")},
     open_levels(level) as (values ${LEVELS.map((level) => `('${level}')`).join(", ")})
     select w.id from work_package w where w.id = any(string_to_array($2, E'\\n')) and ${BLOCKED}`,
    [actor.id, ids.join("\n")],
  );
  return new Set(rows.map((row) => row.id));
}

/** The same, of a whole project. */
export async function blockedIn(reader: Reader, projectId: string): Promise<Set<string>> {
  const query = querySchema.parse({ projects: [projectId], where: MOMENTS.blocked });
  const asked = await ready(reader, query);
  const rows = await reader.sql.query<{ id: string }>(
    `${asked.reach} select w.id from work_package w
     join reach r on r.project_id = w.project_id where ${asked.where}`,
    asked.values,
  );
  return new Set(rows.map((row) => row.id));
}

/** The ids that answer a question, the oldest first: for what goes over them one by one. */
export async function idsOf(
  reader: Reader,
  query: WorkQuery,
  ask: { id?: string; most?: number } = {},
): Promise<string[]> {
  const asked = await ready(reader, query);
  const only = ask.id ? `and w.id = ${asked.add(ask.id)}` : "";
  const rows = await reader.sql.query<{ id: string }>(
    `${asked.reach} select w.id from work_package w join reach r on r.project_id = w.project_id
     where ${asked.where} ${only} order by w.number, w.id limit ${ask.most ?? MOST}`,
    asked.values,
  );
  return rows.map((row) => row.id);
}

/** What is wrong with some conditions, before they are kept to be asked later. */
export const checkWhere = async (sql: Sql, where: Condition[]) =>
  checkQuery(
    querySchema.parse({ where }),
    new Map((await readFields(sql)).map((field) => [field.id, field])),
  );

/** Of these packages, those that the reader reaches and whose classification is one of its levels. */
export async function mayLeave(reader: Reader, ids: readonly string[]): Promise<string[]> {
  const rows = await reader.sql.query<{ id: string }>(
    `${reachOf("select a.project_id, a.level from project_access($1) a")}
     select w.id from work_package w join reach r on r.project_id = w.project_id
     where w.id = any(string_to_array($2, ${LINES})) and w.deleted_at is null and ${SEEN}
       and ${LEVEL_OF} = any(string_to_array($3, ${LINES}))`,
    [reader.actor.id, list(ids), list(reader.levels ?? LEVELS)],
  );
  return rows.map((row) => row.id);
}

/** Whether what is said of a project itself is of one of those levels. */
export async function mayProject(
  sql: Sql,
  actor: Actor,
  projectId: string,
  levels: readonly ClassLevel[],
): Promise<boolean> {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [row] = await sql<{ level: ClassLevel }>`select level from project where id = ${projectId}`;
  return row !== undefined && levels.includes(row.level);
}

export type GroupCount = { key: string; count: number };
/** How many there are of each group, in the order of the groups. */
export async function countGroups(
  reader: Reader,
  query: WorkQuery,
  group: string,
): Promise<GroupCount[]> {
  const asked = await ready(reader, query);
  const key = groupSql(group, asked);
  const order = GROUP_ORDER[group]?.[0] ?? key;
  const rows = await reader.sql.query<{ key: string | null; count: number }>(
    `${asked.reach}, all_of as (
       select ${key} as key, ${order} as place
       from work_package w join reach r on r.project_id = w.project_id where ${asked.where})
     select key, count(*)::int as count from all_of group by key
     order by min(place) nulls last, key nulls last limit 500`,
    asked.values,
  );
  return rows.map((row) => ({ key: row.key ?? "", count: Number(row.count) }));
}

export async function countWork(reader: Reader, query: WorkQuery): Promise<number> {
  const asked = await ready(reader, query);
  const [row] = await reader.sql.query<{ count: number }>(
    `${asked.reach} select count(*)::int as count from work_package w
     join reach r on r.project_id = w.project_id where ${asked.where}`,
    asked.values,
  );
  return Number(row!.count);
}

/** As many columns as a board has. */
const LANES = 100;
export type Column = { key: string; count: number; packages: FoundPackage[] };
/** The first ones of each column and how many there are in it, in one go. */
export async function boardOf(
  reader: Reader,
  query: WorkQuery,
  ask: { group: string; each?: number; fields?: readonly string[] },
): Promise<{ columns: Column[]; more: boolean; names: Record<string, string> }> {
  const asked = await ready(reader, query);
  const key = groupSql(ask.group, asked);
  const sorted = query.sort.length
    ? query
    : { ...query, sort: [{ field: "position", down: false }] };
  const orders = ordersOf(sorted, null, asked);
  const each = Math.min(MOST, Math.max(1, ask.each ?? PAGE));
  const lane = GROUP_ORDER[ask.group]?.[0] ?? key;
  const rows = await reader.sql.query<MoreRow & { key: string; count: number }>(
    // Counted and put in order apart: over all of them at once it is sorted twice, and on disk.
    `${asked.reach}, all_of as materialized (
       select w.id, coalesce(${key}, '') as key, ${lane} as lane,
         ${orders.map(({ sql }, index) => `${sql} as o${index}`).join(", ")}
       from work_package w join reach r on r.project_id = w.project_id where ${asked.where}),
     lanes as (
       select key, min(lane) as lane, count(*) as count from all_of group by key
       order by key = '', min(lane) nulls last, key limit ${LANES + 1}),
     placed as (
       select a.id, a.key, row_number() over (partition by a.key order by ${orders
         .map(({ down }, index) => `o${index}${down ? " desc" : ""} nulls last`)
         .join(", ")}) as place
       from all_of a where a.key in (select key from lanes)),
     picked as (
       select x.id, x.place, l.key, l.lane, l.count from placed x join lanes l on l.key = x.key
       where x.place <= ${each})
     select ${COLUMNS}${MORE}, picked.key, picked.count ${FROM} join picked on picked.id = w.id ${MORE_FROM}
     where w.id = any(array(select id from picked))
     order by picked.key = '', picked.lane nulls last, picked.key, picked.place`,
    asked.values,
  );
  const fields = new Set(ask.fields);
  const columns = new Map<string, Column>();
  const progress = await progressAmong(
    reader.sql,
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    const { key: id } = row;
    const column = columns.get(id) ?? { key: id, count: Number(row.count), packages: [] };
    column.packages.push(found(row, fields, progress));
    columns.set(id, column);
  }
  const all = [...columns.values()].slice(0, LANES);
  return {
    columns: all,
    more: columns.size > LANES,
    names: fields.size
      ? await namesIn(
          reader,
          all.flatMap((column) => column.packages),
          asked.known,
        )
      : {},
  };
}

const NUMBER_OF: Record<string, string> = {
  estimatedMinutes: "w.estimated_minutes",
  remainingMinutes: "w.remaining_minutes",
  storyPoints: "w.story_points",
};
export type ReportAnswer = {
  cells: ReportCell[];
  /** The keys of each thing it is divided by, in their order. */
  order: Record<string, string[]>;
  names: Record<string, string>;
  /** Some hours are of others, who only those who manage their project see: they are not in it. */
  onlyMine: boolean;
};

/**
 * What a report adds up, each level by itself. Hours are personal data (time.ts): with who logged
 * them or when, each one gets theirs and whoever manages a project gets all of it; without, the
 * total of each package, which everybody who sees it may know.
 */
export async function reportOf(
  reader: Reader,
  query: WorkQuery,
  report: Report,
): Promise<ReportAnswer> {
  const asked = await ready(reader, query);
  /** Those of the question alone. */
  const plain = [...asked.values];
  const problems = checkReport(report, asked.known);
  if (problems.length)
    throw new ProjectError("El informe tiene algo que corregir.", "invalid", problems);
  const by = [...report.rows, ...report.columns];
  const hours = by.some(ofHours);
  const personal = hours || !!report.from || !!report.to;
  const time = [
    "e.package_id = w.id and e.state <> 'rejected'",
    ...(report.from ? [`e.spent_on >= ${asked.add(report.from)}::date`] : []),
    ...(report.to ? [`e.spent_on <= ${asked.add(report.to)}::date`] : []),
  ].join(" and ");
  const theirs = personal ? "(e.user_id = $1 or r.level >= 3)" : "true";
  const keyOf = (name: string): string => {
    if (name === "person") return "coalesce(e.user_id, '~' || e.user_name)";
    if (name === "activity") return "e.kind";
    const part = dayPart(name);
    if (!part) return groupSql(name, asked);
    const day =
      part.field === "spentOn"
        ? "e.spent_on"
        : MOMENT[part.field]
          ? `to_timestamp(${MOMENT[part.field]} / 1000.0) at time zone 'UTC'`
          : COLUMN[part.field]!;
    return `to_char(date_trunc('${part.period}', (${day})::timestamp), 'YYYY-MM-DD')`;
  };
  const valueOf = (name: string): string => {
    if (name === "count") return "null::numeric";
    if (name === "loggedMinutes")
      return hours
        ? "e.minutes::numeric"
        : `(select sum(e.minutes) from work_time_entry e where ${time} and ${theirs})::numeric`;
    if (NUMBER_OF[name]) return `${NUMBER_OF[name]}::numeric`;
    const at = asked.add(name.slice(7));
    return `(case when jsonb_typeof(w.fields -> ${at}) = 'number' then (w.fields ->> ${at})::numeric end)`;
  };
  // Those of each level of the rows with those of each level of the columns.
  const levels = (count: number, first: number) =>
    Array.from({ length: count + 1 }, (_, level) =>
      Array.from({ length: level }, (_, at) => `k${first + at}`),
    );
  const sets = levels(report.rows.length, 0).flatMap((row) =>
    levels(report.columns.length, report.rows.length).map(
      (column) => `(${[...row, ...column].join(", ")})`,
    ),
  );
  const keys = by.map((_, at) => `k${at}`);
  const from = `from work_package w join reach r on r.project_id = w.project_id${
    hours ? ` join work_time_entry e on ${time} and ${theirs}` : ""
  } where ${asked.where}`;
  const base = `${asked.reach}, base as materialized (select w.id, w.project_id, r.level as reach_level${by
    .map((name, at) => `, coalesce(${keyOf(name)}, '') as k${at}`)
    .join(
      "",
    )}${report.measures.map((name, at) => `, ${valueOf(name)} as v${at}`).join("")} ${from})`;
  const rows = await reader.sql.query<Record<string, unknown>>(
    `${base} select ${keys
      .map((key) => `${key}, grouping(${key}) as g${key.slice(1)}, `)
      .join("")}${report.measures
      .map((name, at) =>
        name === "count" ? `count(distinct id) as v${at}` : `sum(v${at}) as v${at}`,
      )
      .join(", ")}
     from base group by grouping sets (${sets.join(", ")}) limit ${MOST_CELLS + 1}`,
    asked.values,
  );
  if (rows.length > MOST_CELLS)
    throw new ProjectError("Salen demasiadas cifras: quita un nivel, o filtra más.");
  const cells = rows.map((row): ReportCell => {
    const path = (first: number, count: number) =>
      Array.from({ length: count }, (_, at) => first + at)
        .filter((at) => Number(row[`g${at}`]) === 0)
        .map((at) => String(row[`k${at}`]));
    return {
      row: path(0, report.rows.length),
      column: path(report.rows.length, report.columns.length),
      values: report.measures.map((_, at) =>
        row[`v${at}`] === null ? null : Number(row[`v${at}`]),
      ),
    };
  });
  const found = by.map((_, at) => [
    ...new Set(
      rows.filter((row) => Number(row[`g${at}`]) === 0).map((row) => String(row[`k${at}`])),
    ),
  ]);
  const { names, places } = await namesOfKeys(reader.sql, found.flat());
  const order = Object.fromEntries(
    by.map((name, at) => [
      name,
      found[at]!.sort((a, b) => {
        // Without a value, the last.
        if (!a || !b) return a ? -1 : b ? 1 : 0;
        if (dayPart(name)) return a < b ? -1 : 1;
        if (name === "category") return CATEGORIES.indexOf(a) - CATEGORIES.indexOf(b);
        const [one, two] = [places.get(a), places.get(b)];
        if (one !== undefined && two !== undefined && one !== two) return one - two;
        return (names[a] ?? a).localeCompare(names[b] ?? b, "es") || (a < b ? -1 : 1);
      }),
    ]),
  );
  let onlyMine = false;
  if (personal && report.measures.length) {
    const [more] = await reader.sql.query<{ yes: boolean }>(
      `${asked.reach} select exists (select 1 from work_package w join reach r on r.project_id = w.project_id
         where ${asked.where} and r.level < 3) as yes`,
      plain,
    );
    onlyMine = more!.yes;
  }
  return { cells, order, names, onlyMine };
}
const CATEGORIES = ["open", "active", "done", "cancelled"];

/** What the keys of a report are called, and which goes first where somebody ordered them. */
async function namesOfKeys(sql: Sql, keys: readonly string[]) {
  const ids = keys.join("\n");
  const rows = await sql<{ id: string; name: string; place: number | null }>`
    with asked as (select unnest(string_to_array(${ids}, E'\\n')) as id)
    select id, name, null::bigint as place from "user" where id in (select id from asked)
    union all select id, name, null from work_team where id in (select id from asked)
    union all select id, name, null from project where id in (select id from asked)
    union all select id, name, created_at from project_version where id in (select id from asked)
    union all select id, name, created_at from project_sprint where id in (select id from asked)
    union all select id, name, position from work_choice where id in (select id from asked)
    union all select id, name, position from work_type where id in (select id from asked)
  `;
  const names = Object.fromEntries(rows.map((row) => [row.id, row.name]));
  for (const key of keys) if (key.startsWith("~")) names[key] = key.slice(1);
  return {
    names,
    places: new Map(
      rows.flatMap((row) => (row.place === null ? [] : [[row.id, Number(row.place)] as const])),
    ),
  };
}

/** What can be chosen in the filters: of one project, or of all those the reader reaches. */
export async function optionsFor(sql: Sql, actor: Actor, projectId: string | null) {
  if (projectId) await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const reach = projectId
    ? sql<{ id: string; name: string; code: string }>`
        select p.id, p.name, c.code from project p join project_code c on c.project_id = p.id and c.current
        where p.id = ${projectId}`
    : sql<{ id: string; name: string; code: string }>`
        select p.id, p.name, c.code from project_access(${actor.id}) a
        join project p on p.id = a.project_id and p.archived_at is null and not p.template
        join project_code c on c.project_id = p.id and c.current
        order by lower(p.name), p.id limit 500`;
  const projects = await reach;
  const ids = projects.map((project) => project.id).join("\n");
  const [types, choices, teams, versions, sprints, people, fields] = await Promise.all([
    sql<PackageType>`
      select t.id, t.name, t.icon, t.color, t.planning, t.issue from work_type t
      where t.id in (select type_id from project_type
        where project_id = any(string_to_array(${ids}, E'\\n')))
      order by t.position, t.id`,
    sql<{ id: string; kind: string; name: string; color: string; category: string | null }>`
      select id, kind, name, color, category from work_choice
      where kind in ('status', 'priority', 'severity', 'resolution') and not archived
      order by position, id`,
    sql<{ id: string; name: string }>`
      select t.id, t.name from work_team t where t.archived_at is null and t.id in (
        select team_id from project_member where project_id = any(string_to_array(${ids}, E'\\n')))
      order by lower(t.name), t.id limit 500`,
    sql<{ id: string; name: string; projectId: string }>`
      select id, name, project_id as "projectId" from project_version
      where project_id = any(string_to_array(${ids}, E'\\n'))
      order by created_at desc, id limit 500`,
    sql<{ id: string; name: string; projectId: string; done: boolean }>`
      select id, name, project_id as "projectId", state = 'done' as done from project_sprint
      where project_id = any(string_to_array(${ids}, E'\\n'))
      order by state = 'done', state = 'planned', start_date nulls last, created_at, id limit 500`,
    // Of one project, whoever takes part; of all, those who already have something there.
    projectId
      ? assignableIn(sql, actor, projectId)
      : sql<{ id: string; name: string }>`
          select u.id, u.name from "user" u where u.id = ${actor.id} or u.id in (
            select w.assignee_id from work_package w where w.deleted_at is null and w.closed_at is null
              and not w.reserved and w.project_id = any(string_to_array(${ids}, E'\\n')))
          order by lower(u.name), u.id limit 500`,
    readFields(sql),
  ]);
  /** The types they do not make in this project. */
  const notMade = projectId ? [...(await notMadeBy(sql, actor.id, projectId))] : [];
  return {
    projects,
    types,
    notMade,
    choices,
    teams,
    versions,
    sprints,
    people,
    fields,
    me: actor.id,
  };
}
export type WorkOptions = Awaited<ReturnType<typeof optionsFor>>;
