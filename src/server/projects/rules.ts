import { randomUUID } from "node:crypto";
import { addDays, dayNumber } from "@/domain/calendar/time";
import { PERMISSION } from "@/domain/permissions";
import { checkTransition } from "@/domain/projects/flow";
import { querySchema, type Condition } from "@/domain/projects/query";
import { formatRef } from "@/domain/projects/refs";
import {
  asksWhoReads,
  chainStops,
  EXPIRES_MS,
  firedBy,
  MOST_RULES,
  MOST_RUNS,
  MOST_TRIES,
  readRule,
  waitAfter,
  type Action,
  type Rule,
} from "@/domain/projects/rules";
import type { Sql } from "@/lib/db";
import { extensionActive } from "../extensions.ts";
import { notice } from "../notices.ts";
import { allows, readUserProfile } from "../profile.ts";
import {
  holdOpenProject,
  LEVEL,
  levelIn,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { daysOfProject } from "./calendars.ts";
import { cleanName } from "./catalog.ts";
import { stepped } from "./doing.ts";
import { tellPeople, tellWork } from "./package-news.ts";
import { addComment } from "./package-parts.ts";
import {
  applyChange,
  checkPatch,
  createPackage,
  factsFor,
  flowActor,
  flowOf,
  holdPackage,
  transition,
  type Moved,
  type PackagePatch,
} from "./packages.ts";
import { checkWhere, idsOf, type Reader } from "./query.ts";
import { sweepHooks, tellHook } from "./work-hooks.ts";
import { audienceOf } from "../chat.ts";
import { moduleOnFor } from "../switches.ts";
import { tell } from "../live-hub.ts";
import { noteInChat } from "./chat-link.ts";
import { sweepDeliveries } from "./code-hook.ts";
import { sweepFindings } from "./findings.ts";

/**
 * The rules of a project (docs/PROJECTS-ENGINE.md, 6.4). A rule does nothing a person could not:
 * it goes through the same functions, with the access of whoever answers for it, asked each time.
 * All it does with an event is one transaction, where `work_rule_run` says that it is done.
 */

export type RuleState = "off" | "on" | "paused";
export type RuleListed = {
  id: string;
  name: string;
  state: RuleState;
  reason: string;
  number: number;
  rule: Rule;
  /** Who answers for it, with whose access it acts. */
  runsAs: string;
  savedAt: number;
  /** In the last seven days. */
  done: number;
  wrong: number;
};

/** What was done, or why not: a text with its holes, translated where it is read. */
export type Said = { text: string; vars?: Record<string, string | number> };
export type RunListed = {
  id: number;
  at: number;
  state: "done" | "refused" | "failed" | "skipped" | "expired";
  number: number;
  package: { ref: string; title: string } | null;
  detail: Said[];
};

type Row = {
  id: string;
  project_id: string;
  name: string;
  state: RuleState;
  reason: string;
  runs_as: string | null;
  number: number;
  since: string | null;
  last_day: string | null;
  definition: unknown;
};
const RULE = `select r.id, r.project_id, r.name, r.state, r.reason, r.runs_as, r.number, r.since,
  r.last_day, v.definition from work_rule r
  join work_rule_version v on v.rule_id = r.id and v.number = r.number`;

const UNREADABLE = "La regla no se puede leer.";
const ruleOf = (row: Pick<Row, "definition">): Rule => {
  const rule = readRule(row.definition);
  if (!rule) throw new ProjectError(UNREADABLE);
  return rule;
};

// ── Keeping them ─────────────────────────────────────────────────────────────

export async function readRules(sql: Sql, actor: Actor, projectId: string): Promise<RuleListed[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  const week = Date.now() - 7 * 86_400_000;
  const rows = await sql.query<
    Row & { owner: string | null; saved_at: number; done: number; wrong: number }
  >(
    `select x.*, u.name as owner, v.at as saved_at,
       (select count(*)::int from work_rule_run o where o.rule_id = x.id and o.at > $2::bigint
         and o.state = 'done') as done,
       (select count(*)::int from work_rule_run o where o.rule_id = x.id and o.at > $2::bigint
         and o.state <> 'done') as wrong
     from (${RULE}) x join work_rule_version v on v.rule_id = x.id and v.number = x.number
     left join "user" u on u.id = x.runs_as where x.project_id = $1 order by lower(x.name), x.id`,
    [projectId, week],
  );
  return rows.flatMap((row) => {
    const rule = readRule(row.definition);
    if (!rule) return [];
    return [
      {
        id: row.id,
        name: row.name,
        state: row.state,
        reason: row.reason,
        number: Number(row.number),
        rule,
        runsAs: row.owner ?? "",
        savedAt: Number(row.saved_at),
        done: Number(row.done),
        wrong: Number(row.wrong),
      },
    ];
  });
}

/** The states of the flows of the project, and whether a rule may take a package to each one. */
export async function statesIn(
  sql: Sql,
  projectId: string,
): Promise<{ id: string; name: string; rules: boolean }[]> {
  return sql<{ id: string; name: string; rules: boolean }>`
    select c.id, c.name, bool_or(exists (
      select 1 from jsonb_array_elements(f.definition -> 'transitions') x
      where x ->> 'to' = c.id and x -> 'rules' = 'true'::jsonb)) as rules
    from project_type u
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    cross join jsonb_array_elements_text(f.definition -> 'statuses') s
    join work_choice c on c.id = s
    where u.project_id = ${projectId}
    group by c.id, c.name, c.position order by c.position, c.id
  `;
}

/** What it names has to be there: a rule that cannot work is not kept. */
async function requireSound(tx: Sql, projectId: string, rule: Rule): Promise<void> {
  if (rule.where.some(asksWhoReads))
    throw new ProjectError("Una regla no tiene un «yo»: elige a la persona.");
  const problems = await checkWhere(tx, rule.where);
  if (problems.length)
    throw new ProjectError("Las condiciones tienen algo que corregir.", "invalid", problems);
  const states = new Set((await statesIn(tx, projectId)).map((state) => state.id));
  const named = rule.trigger.on === "moved" ? [...rule.trigger.to] : [];
  for (const action of rule.actions) if (action.do === "move") named.push(action.to);
  if (named.some((state) => !states.has(state)))
    throw new ProjectError("Ese estado no está en ningún flujo del proyecto.");
  for (const action of rule.actions) {
    const patch = patchOf(action, "2000-01-01", []);
    if (patch) await checkPatch(tx, projectId, patch, new Set(Object.keys(patch)));
    if (action.do === "webhook") {
      const [hook] = await tx`select 1 from work_hook where id = ${action.hookId}`;
      if (!hook) throw new ProjectError("Ese webhook ya no existe o está apagado.");
    }
    if (action.do === "chat") {
      const [chat] = await tx`select 1 from project_chat where project_id = ${projectId}`;
      if (!chat) throw new ProjectError("El proyecto no tiene un chat enlazado.");
    }
    if (action.do === "create") {
      const [type] = await tx`
        select 1 from project_type where project_id = ${projectId} and type_id = ${action.typeId}
      `;
      if (!type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
    }
  }
}

export type RuleInput = {
  projectId: string;
  id?: string;
  /** The one that was read: another person may have saved it since. */
  number?: number;
  name: string;
  rule: Rule;
};

/** Saved is a new version; and one that is on goes on, with the access of who saves it. */
export function saveRule(sql: Sql, actor: Actor, input: RuleInput): Promise<string> {
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const all = await tx<{ id: string; name: string; number: number }>`
      select id, name, number from work_rule where project_id = ${input.projectId}
    `;
    if (all.some((one) => one.id !== input.id && one.name.toLowerCase() === name.toLowerCase()))
      throw new ProjectError("Ya hay una regla con ese nombre.");
    const was = all.find((one) => one.id === input.id);
    if (input.id && !was) throw new ProjectError("Esa regla ya no existe.", "missing");
    if (was && Number(was.number) !== input.number)
      throw new ProjectError(
        "Otra persona ha cambiado esta regla mientras la editabas. Vuelve a abrirla.",
        "conflict",
      );
    if (!was && all.length >= MOST_RULES)
      throw new ProjectError("Un proyecto tiene como mucho 50 reglas.");
    await requireSound(tx, input.projectId, input.rule);
    const id = was?.id ?? randomUUID();
    const number = Number(was?.number ?? 0) + 1;
    const now = Date.now();
    if (was)
      await tx`
        update work_rule set name = ${name}, number = ${number}, runs_as = ${actor.id},
          updated_at = ${now}::bigint where id = ${id}
      `;
    else
      await tx`
        insert into work_rule (id, project_id, name, runs_as, created_at, updated_at)
        values (${id}, ${input.projectId}, ${name}, ${actor.id}, ${now}::bigint, ${now}::bigint)
      `;
    await tx`
      insert into work_rule_version (rule_id, number, definition, author_id, author_name, at)
      values (${id}, ${number}, ${JSON.stringify(input.rule)}::jsonb, ${actor.id}, ${actor.name},
        ${now}::bigint)
    `;
    await writeChange(tx, input.projectId, actor, "rule-saved", [
      { field: "name", ...(was ? { from: was.name } : {}), to: name },
    ]);
    return id;
  });
}

async function holdRule(tx: Sql, actor: Actor, id: string): Promise<Row> {
  const [at] = await tx<{ project_id: string }>`select project_id from work_rule where id = ${id}`;
  if (!at) throw new ProjectError("Esa regla ya no existe.", "missing");
  await holdOpenProject(tx, at.project_id);
  await requireLevel(tx, actor.id, at.project_id, LEVEL.manage);
  const [row] = await tx.query<Row>(`${RULE} where r.id = $1`, [id]);
  if (!row) throw new ProjectError("Esa regla ya no existe.", "missing");
  return row;
}

/** Whoever turns it on answers for it from then on. What happened before is not looked at. */
export function switchRule(
  sql: Sql,
  actor: Actor,
  id: string,
  on: boolean,
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdRule(tx, actor, id);
    const { today } = await daysOfProject(tx, row.project_id);
    if (on) {
      await requireSound(tx, row.project_id, ruleOf(row));
      await tx`
        update work_rule set state = 'on', reason = '', runs_as = ${actor.id},
          since = ${today}::date, last_day = ${addDays(today, -1)}::date,
          updated_at = ${Date.now()}::bigint where id = ${id}
      `;
    } else
      await tx`
        update work_rule set state = 'off', reason = '', updated_at = ${Date.now()}::bigint
        where id = ${id}
      `;
    await writeChange(tx, row.project_id, actor, on ? "rule-on" : "rule-off", [
      { field: "name", to: row.name },
    ]);
    return { projectId: row.project_id };
  });
}

export function removeRule(sql: Sql, actor: Actor, id: string): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdRule(tx, actor, id);
    await tx`delete from work_rule where id = ${id}`;
    await writeChange(tx, row.project_id, actor, "rule-removed", [
      { field: "name", from: row.name, to: null },
    ]);
    return { projectId: row.project_id };
  });
}

/** The last things it did. Who manages a project sees all its packages, the reserved ones too. */
export async function readRuns(sql: Sql, actor: Actor, id: string): Promise<RunListed[]> {
  const [at] = await sql<{ project_id: string }>`select project_id from work_rule where id = ${id}`;
  if (!at) throw new ProjectError("Esa regla ya no existe.", "missing");
  await requireLevel(sql, actor.id, at.project_id, LEVEL.manage);
  const rows = await sql<{
    id: number;
    at: number;
    state: RunListed["state"];
    number: number;
    detail: Said[];
    code: string | null;
    package_number: number | null;
    title: string | null;
  }>`
    select o.id, o.at, o.state, o.number, o.detail, c.code, w.number as package_number, w.title
    from work_rule_run o
    left join work_package w on w.id = o.package_id and w.project_id = ${at.project_id}
      and w.deleted_at is null
    left join project_code c on c.project_id = w.project_id and c.current
    where o.rule_id = ${id} order by o.id desc limit 50
  `;
  return rows.map((row) => ({
    id: Number(row.id),
    at: Number(row.at),
    state: row.state,
    number: Number(row.number),
    package: row.code
      ? { ref: formatRef(row.code, Number(row.package_number)), title: row.title! }
      : null,
    detail: row.detail,
  }));
}

// ── Doing it ─────────────────────────────────────────────────────────────────

/** What an action writes in the package, when it is only that. */
function patchOf(action: Action, today: string, labels: readonly string[]): PackagePatch | null {
  switch (action.do) {
    case "assign":
      return { assigneeId: action.userId };
    case "team":
      return { teamId: action.teamId };
    case "priority":
      return { priorityId: action.priorityId };
    case "label":
      return { labels: [...new Set([...labels, action.label])] };
    case "deadline":
      return { deadline: addDays(today, action.days) };
    default:
      return null;
  }
}

const WROTE: Partial<Record<Action["do"], string>> = {
  assign: "Cambió a quién está asignado.",
  team: "Cambió el equipo.",
  priority: "Cambió la prioridad.",
  label: "Puso la etiqueta.",
  deadline: "Puso la fecha límite.",
};

/** What is told once all is written, and not before. */
type After = (sql: Sql) => Promise<void>;
type Doing = {
  /** Null while it is tried: it is not kept yet. */
  ruleId: string | null;
  ruleName: string;
  tx: Sql;
  actor: Actor;
  projectId: string;
  packageId: string;
  today: string;
  after: After[];
};

async function act(doing: Doing, action: Action): Promise<Said> {
  const { tx, actor, projectId, packageId, after } = doing;
  if (action.do === "comment") {
    await addComment(tx, actor, packageId, { body: action.text, replyTo: null });
    after.push((sql) => tellPeople({ sql, actor: told(actor) }, packageId, "comment"));
    return { text: "Comentó." };
  }
  if (action.do === "tell") {
    after.push(async (sql) => {
      const people = await toTell(sql, projectId, packageId, action.who);
      if (people.length) await tellPeople({ sql, actor: told(actor) }, packageId, "rule", people);
    });
    return { text: "Avisó." };
  }
  if (action.do === "chat") {
    const [row] = await tx<{ code: string; number: number; reserved: boolean }>`
      select c.code, w.number, w.reserved from work_package w
      join project_code c on c.project_id = w.project_id and c.current where w.id = ${packageId}
    `;
    // That there is one, and what it matched, is already saying too much.
    if (row!.reserved) return { text: "No avisó en el chat: el paquete es reservado." };
    const ref = formatRef(row!.code, Number(row!.number));
    if (!(await moduleOnFor(tx, "chat", actor.id)))
      return { text: "No avisó en el chat: está desactivado." };
    const { conversation, message } = await noteInChat(
      tx,
      actor.id,
      projectId,
      doing.ruleName,
      ref,
    );
    after.push(async (sql) =>
      tell(await audienceOf(sql, conversation), {
        type: "message",
        message,
        name: conversation.name,
      }),
    );
    return { text: "Avisó en el chat." };
  }
  if (action.do === "webhook") {
    const name = await tellHook(tx, action.hookId, {
      ruleId: doing.ruleId,
      rule: doing.ruleName,
      packageId,
      note: action.note,
    });
    return { text: "Avisó a «{hook}».", vars: { hook: name } };
  }
  const row = await holdPackage(tx, actor, packageId, LEVEL.work, { tree: true });
  if (action.do === "create") {
    const made = await createPackage(tx, actor, {
      projectId,
      typeId: action.typeId,
      title: action.title,
      parentId: action.inside ? packageId : null,
      description: `${formatRef(row.code, row.number)} · ${actor.name}`,
      // What comes out of a reserved one says that it is there.
      reserved: row.reserved === true,
      classification: row.level,
      today: doing.today,
    });
    after.push(async () => tellWork(projectId, made.id, 1));
    return { text: "Creó {ref}.", vars: { ref: made.ref } };
  }
  if (action.do === "move") return move(doing, action.to);
  const patch = patchOf(action, doing.today, row.labels as string[])!;
  const done = await applyChange(tx, actor, row, row.version, patch);
  if (!done.changes.length) return { text: "Ya estaba así." };
  if (action.do === "assign")
    after.push((sql) =>
      tellPeople({ sql, actor: told(actor) }, packageId, "assigned", [action.userId]),
    );
  return { text: WROTE[action.do]! };
}

/** By the first transition to that state that rules may make and lacks nothing. */
async function move(doing: Doing, to: string): Promise<Said> {
  const { tx, actor, packageId, after } = doing;
  const row = await holdPackage(tx, actor, packageId, LEVEL.work, { tree: true });
  if (row.status_id === to) return { text: "Ya estaba en ese estado." };
  const flow = flowOf(row.flow);
  const ways = flow.transitions.filter(
    (step) => step.to === to && step.from.includes(row.status_id),
  );
  if (!ways.length) throw new ProjectError("El flujo no va de su estado a ese.");
  const open = ways.filter((step) => step.rules);
  if (!open.length)
    throw new ProjectError("El flujo no deja que una regla dé ese paso.", "forbidden");
  const [me, facts] = [await flowActor(tx, actor, row), await factsFor(tx, row, {}, "")];
  const way =
    open.find(
      (step) => checkTransition(flow, step.id, row.status_id, me, facts).kind === "ready",
    ) ??
    // None can be made: the first one says why.
    open[0]!;
  const done: Moved = await transition(tx, actor, packageId, {
    transition: way.id,
    version: row.version,
    comment: "",
    patch: {},
  });
  after.push((sql) => stepped({ sql, actor: told(actor) }, done));
  return done.waiting
    ? { text: "Pidió la aprobación de «{step}».", vars: { step: way.name } }
    : { text: "Dio el paso «{step}».", vars: { step: way.name } };
}

/** Whoever answers for a rule is told as anybody else: it was not them who did it. */
const told = (actor: Actor): Actor => ({ ...actor, id: "" });

async function toTell(
  sql: Sql,
  projectId: string,
  packageId: string,
  who: readonly string[],
): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    select u.id from "user" u, work_package w where w.id = ${packageId} and (
      (${who.includes("assignee")}::boolean and u.id = w.assignee_id)
      or (${who.includes("responsible")}::boolean and u.id = w.responsible_id)
      or (${who.includes("author")}::boolean and u.id = w.author_id)
      or (${who.includes("watchers")}::boolean and u.id in (
        select x.user_id from work_person x where x.package_id = w.id and x.role = 'watcher'))
      or (${who.includes("managers")}::boolean and exists (
        select 1 from project_access(u.id, false) a where a.project_id = ${projectId} and a.level >= 3))
      or (${who.includes("managers")}::boolean and u.id = (
        select p.lead_id from project p where p.id = ${projectId})))
    limit 500
  `;
  return rows.map((row) => row.id);
}

/** Everything a rule does with a package, in the transaction it is given. */
async function perform(
  tx: Sql,
  row: Row,
  rule: Rule,
  at: { packageId: string; today: string; chain: readonly string[] },
): Promise<{ detail: Said[]; after: After[] }> {
  const actor = actorOf(row);
  await tx`select set_config('grafito.rule_chain', ${[...at.chain, row.id].join(",")}, true)`;
  // One that makes packages needs the row of the project, and before anything else.
  if (rule.actions.some((action) => action.do === "create"))
    await tx`select 1 from project where id = ${row.project_id} for no key update`;
  const after: After[] = [];
  const detail: Said[] = [];
  for (const action of rule.actions)
    detail.push(
      await act(
        {
          tx,
          actor,
          ruleId: row.number === 0 ? null : row.id,
          ruleName: row.name,
          projectId: row.project_id,
          packageId: at.packageId,
          today: at.today,
          after,
        },
        action,
      ),
    );
  after.push(async () => tellWork(row.project_id, at.packageId));
  return { detail, after };
}

/** With the access of who answers for it and no more: none of what their role adds. */
const actorOf = (row: Pick<Row, "name" | "runs_as">): Actor => ({
  id: row.runs_as!,
  name: `Regla: ${row.name}`,
  loginName: `Regla: ${row.name}`,
  passes: false,
  creates: false,
  configures: false,
  seesLoad: false,
  keepsCalendars: false,
  via: "rule",
});

const readerOf = (sql: Sql, row: Pick<Row, "runs_as">, today: string): Reader => ({
  sql,
  actor: { id: row.runs_as! },
  today,
});
const queryOf = (projectId: string, where: Condition[]) =>
  querySchema.parse({ projects: [projectId], where });

/** Why it cannot go on with who answers for it; empty: it can. */
async function strayed(sql: Sql, row: Row): Promise<string> {
  if (!row.runs_as) return "Quien respondía de ella ya no tiene cuenta.";
  if ((await levelIn(sql, row.runs_as, row.project_id)) < LEVEL.manage)
    return "Quien respondía de ella ya no dirige el proyecto.";
  if (!allows(await readUserProfile(sql, row.runs_as), PERMISSION.projectsUse))
    return "Quien respondía de ella ya no puede usar los proyectos.";
  return "";
}

async function pause(sql: Sql, row: Row, reason: string): Promise<void> {
  const [paused] = await sql`
    update work_rule set state = 'paused', reason = ${reason}, updated_at = ${Date.now()}::bigint
    where id = ${row.id} and state = 'on' returning id
  `;
  if (!paused) return;
  await writeChange(sql, row.project_id, { id: null, name: "Grafito" }, "rule-paused", [
    { field: "name", to: row.name },
  ]);
  const managers = await sql<{ id: string }>`
    select u.id from "user" u where u.id = ${row.runs_as ?? ""} or exists (
      select 1 from project_access(u.id, false) a
      where a.project_id = ${row.project_id} and a.level >= 3) limit 200
  `;
  const [project] = await sql<{ code: string }>`
    select code from project_code where project_id = ${row.project_id} and current
  `;
  await notice(sql, {
    kind: "work-rule-paused",
    actorId: "",
    actor: "Grafito",
    title: row.name,
    people: managers.map((one) => one.id),
    target: { view: { kind: "projects", project: project!.code } },
  });
}

type Event = {
  id: number;
  project_id: string;
  package_id: string;
  kind: string;
  fields: string[];
  chain: string[];
  rule_id: string | null;
  key: string;
  at: number;
  attempts: number;
};

const writeRun = (
  sql: Sql,
  row: Row,
  event: Pick<Event, "key" | "package_id">,
  state: RunListed["state"],
  detail: Said[],
) => sql<{ id: number }>`
  insert into work_rule_run (rule_id, number, key, package_id, at, state, detail)
  values (${row.id}, ${Number(row.number)}, ${event.key}, ${event.package_id},
    ${Date.now()}::bigint, ${state}, ${JSON.stringify(detail)}::jsonb)
  on conflict (rule_id, key) do nothing returning id
`;

const faultOf = (error: ProjectError): Said[] => [
  { text: error.message },
  ...error.fields.map(({ message, vars }) => ({ text: message, ...(vars ? { vars } : {}) })),
];

/** One rule before one event. True: it has to be tried again later. */
async function runOne(sql: Sql, row: Row, event: Event): Promise<boolean> {
  const rule = readRule(row.definition);
  if (!rule) {
    await pause(sql, row, UNREADABLE);
    return false;
  }
  const [now] = await sql<{ status_id: string }>`
    select status_id from work_package where id = ${event.package_id} and deleted_at is null
      and project_id = ${row.project_id}
  `;
  if (!now) return false;
  if (event.rule_id === null && !firedBy(rule.trigger, { ...event, statusId: now.status_id }))
    return false;
  const stops = chainStops(row.id, event.chain);
  // Its own echo is the usual thing and is not worth a line.
  if (stops === "loop") return false;
  const lost = await strayed(sql, row);
  if (lost) {
    await pause(sql, row, lost);
    return false;
  }
  const { today } = await daysOfProject(sql, row.project_id);
  const meets = await idsOf(readerOf(sql, row, today), queryOf(row.project_id, rule.where), {
    id: event.package_id,
  });
  if (!meets.length) return false;
  if (stops === "long") {
    await writeRun(sql, row, event, "skipped", [
      { text: "Otras reglas llevaron hasta aquí, y la cadena ya es larga." },
    ]);
    return false;
  }
  if (Date.now() - Number(event.at) > EXPIRES_MS) {
    await writeRun(sql, row, event, "expired", [
      { text: "Pasó hace demasiado para hacerlo ahora." },
    ]);
    return false;
  }
  const [hour] = await sql<{ n: number }>`
    select count(*)::int as n from work_rule_run
    where rule_id = ${row.id} and state = 'done' and at > ${Date.now() - 3_600_000}::bigint
  `;
  if (Number(hour!.n) >= MOST_RUNS) {
    await pause(sql, row, "Actuó más de 200 veces en una hora.");
    return false;
  }
  try {
    const after = await sql.transaction(async (tx) => {
      const [mine] = await writeRun(tx, row, event, "done", []);
      if (!mine) return [];
      const done = await perform(tx, row, rule, {
        packageId: event.package_id,
        today,
        chain: event.chain,
      });
      await tx`
        update work_rule_run set detail = ${JSON.stringify(done.detail)}::jsonb where id = ${mine.id}
      `;
      return done.after;
    });
    for (const tell of after)
      await tell(sql).catch((error: unknown) => console.error("[rules]", error));
    return false;
  } catch (error) {
    // Somebody was at the same package: that passes. What is not allowed does not.
    const passing = !(error instanceof ProjectError) || error.code === "conflict";
    if (!(error instanceof ProjectError)) console.error("[rules]", error);
    if (passing && event.attempts + 1 < MOST_TRIES) return true;
    await writeRun(
      sql,
      row,
      event,
      error instanceof ProjectError ? "refused" : "failed",
      error instanceof ProjectError ? faultOf(error) : [{ text: "No se pudo completar." }],
    );
    return false;
  }
}

const LEASE_MS = 2 * 60_000;

/** Those that wait, a few at a time. Several servers share them without doing one twice. */
export async function runEvents(sql: Sql, most = 200): Promise<number> {
  let seen = 0;
  while (seen < most) {
    const now = Date.now();
    const events = await sql<Event>`
      update work_event set lease_until = ${now + LEASE_MS}::bigint
      where id in (select id from work_event where run_after <= ${now}::bigint
        and lease_until < ${now}::bigint order by id limit 20 for update skip locked)
      returning id, project_id, package_id, kind, fields, chain, rule_id, key, at, attempts
    `;
    if (!events.length) break;
    events.sort((a, b) => Number(a.id) - Number(b.id));
    for (const event of events) {
      seen += 1;
      const rules = await sql.query<Row>(
        `${RULE} join project p on p.id = r.project_id and p.archived_at is null
         where r.project_id = $1 and r.state = 'on' and ($2::text is null or r.id = $2)
         order by r.created_at, r.id`,
        [event.project_id, event.rule_id],
      );
      let again = false;
      for (const row of rules) again = (await runOne(sql, row, event)) || again;
      if (again)
        await sql`
          update work_event set attempts = attempts + 1, lease_until = 0,
            run_after = ${Date.now() + waitAfter(event.attempts + 1)}::bigint where id = ${event.id}
        `;
      else await sql`delete from work_event where id = ${event.id}`;
    }
  }
  return seen;
}

/** Days it looks back when the server was off. */
const BACK = 3;
const WEEKLY_MOST = 200;

/** The dates that came and the days of the week, for the rules that go by them. */
export async function putDates(sql: Sql): Promise<void> {
  const rows = await sql.query<Row>(
    `${RULE} join project p on p.id = r.project_id and p.archived_at is null
     where r.state = 'on' and v.definition -> 'trigger' ->> 'on' in ('due', 'weekly')`,
    [],
  );
  for (const row of rows) {
    const rule = readRule(row.definition);
    if (!rule || !row.runs_as) continue;
    const { today } = await daysOfProject(sql, row.project_id);
    const put = async (id: string, kind: string, key: string) => {
      await sql`
        insert into work_event (project_id, package_id, kind, rule_id, key, at, run_after)
        select ${row.project_id}, ${id}, ${kind}, ${row.id}, ${key}, ${Date.now()}::bigint, 0
        where not exists (select 1 from work_rule_run where rule_id = ${row.id} and key = ${key})
        on conflict do nothing
      `;
    };
    const ask = (more: Condition[], most?: number) =>
      idsOf(
        readerOf(sql, row, today),
        queryOf(row.project_id, [...rule.where, ...more]),
        most ? { most } : {},
      );
    if (rule.trigger.on === "due") {
      const { days } = rule.trigger;
      const from = Math.max(dayNumber(row.since ?? today), dayNumber(today) - BACK);
      for (let back = dayNumber(today) - from; back >= 0; back -= 1) {
        const date = addDays(today, -back - days);
        for (const id of await ask(
          [
            { field: "due", op: "is", value: date },
            { field: "closed", op: "is", value: false },
          ],
          WEEKLY_MOST,
        ))
          await put(id, "due", `due:${id}:${date}`);
      }
    } else if (rule.trigger.on === "weekly") {
      const day = new Date(`${today}T00:00:00Z`).getUTCDay();
      if (!rule.trigger.days.includes(day)) continue;
      const [mine] = await sql`
        update work_rule set last_day = ${today}::date
        where id = ${row.id} and (last_day is null or last_day < ${today}::date) returning id
      `;
      if (!mine) continue;
      for (const id of await ask([], WEEKLY_MOST)) await put(id, "weekly", `day:${id}:${today}`);
    }
  }
}

/** What the server does every few seconds. Off, nothing: what waited too long is told as such. */
export async function tendRules(sql: Sql): Promise<void> {
  if (!(await extensionActive(sql, "proyectos"))) return;
  const { claimJob } = await import("../jobs.ts");
  if (await claimJob(sql, "work-rules-dates", 10 * 60_000)) {
    await putDates(sql);
    await sweepHooks(sql);
    await sweepDeliveries(sql);
    await sweepFindings(sql);
    await sql`delete from work_rule_run where at < ${Date.now() - 90 * 86_400_000}::bigint`;
  }
  await runEvents(sql);
}

// ── Trying it ────────────────────────────────────────────────────────────────

const TRIED = 20;
class Undo extends Error {}

export type Trial = {
  package: { ref: string; title: string };
  at: number;
  ok: boolean;
  detail: Said[];
};

/**
 * What it would do with the last things that happened, or with what will come: it is really done,
 * each one in a transaction that is undone. The package is as it is now, not as it was then.
 */
export async function tryRule(
  sql: Sql,
  actor: Actor,
  ask: { projectId: string; name: string; rule: Rule },
): Promise<{ trials: Trial[]; looked: number }> {
  const { projectId, rule } = ask;
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  await requireSound(sql, projectId, rule);
  const row: Row = {
    id: "trial",
    project_id: projectId,
    name: ask.name.trim() || "—",
    state: "off",
    reason: "",
    runs_as: actor.id,
    number: 0,
    since: null,
    last_day: null,
    definition: rule,
  };
  const { today } = await daysOfProject(sql, projectId);
  const reader = readerOf(sql, row, today);
  const found: { id: string; at: number }[] = [];
  let looked = 0;
  if (rule.trigger.on === "due") {
    const { days } = rule.trigger;
    const where: Condition[] = [
      ...rule.where,
      { field: "due", op: "from", value: addDays(today, -days) },
      { field: "due", op: "to", value: addDays(today, 14 - days) },
      { field: "closed", op: "is", value: false },
    ];
    for (const id of await idsOf(reader, queryOf(projectId, where), { most: TRIED }))
      found.push({ id, at: 0 });
    looked = found.length;
  } else if (rule.trigger.on === "weekly") {
    for (const id of await idsOf(reader, queryOf(projectId, rule.where), { most: TRIED }))
      found.push({ id, at: 0 });
    looked = found.length;
  } else {
    const past = await sql<{
      package_id: string;
      kind: string;
      fields: string[];
      at: number;
      status_id: string;
    }>`
      select * from (
        select e.package_id, e.kind, e.at, w.status_id,
          array(select c ->> 'field' from jsonb_array_elements(e.changes) c
            where c ->> 'field' is not null) as fields
        from work_change e join work_package w on w.id = e.package_id and w.deleted_at is null
        where w.project_id = ${projectId} and e.kind in ('created', 'updated', 'moved-state', 'planned')
        union all
        select m.package_id, 'commented', m.created_at, w.status_id, '{}'::text[]
        from work_comment m join work_package w on w.id = m.package_id and w.deleted_at is null
        where w.project_id = ${projectId}
      ) x order by at desc limit 50
    `;
    looked = past.length;
    for (const one of past) {
      if (found.length >= TRIED) break;
      if (!firedBy(rule.trigger, { ...one, statusId: one.status_id })) continue;
      if (found.some((before) => before.id === one.package_id)) continue;
      const meets = await idsOf(reader, queryOf(projectId, rule.where), { id: one.package_id });
      if (meets.length) found.push({ id: one.package_id, at: Number(one.at) });
    }
  }
  const trials: Trial[] = [];
  for (const { id, at } of found) {
    const [item] = await sql<{ code: string; number: number; title: string }>`
      select c.code, w.number, w.title from work_package w
      join project_code c on c.project_id = w.project_id and c.current where w.id = ${id}
    `;
    if (!item) continue;
    let detail: Said[] = [];
    let ok = true;
    try {
      await sql.transaction(async (tx) => {
        detail = (await perform(tx, row, rule, { packageId: id, today, chain: [] })).detail;
        throw new Undo();
      });
    } catch (error) {
      if (error instanceof ProjectError) {
        ok = false;
        detail = faultOf(error);
      } else if (!(error instanceof Undo)) throw error;
    }
    trials.push({
      package: { ref: formatRef(item.code, Number(item.number)), title: item.title },
      at,
      ok,
      detail,
    });
  }
  return { trials, looked };
}
