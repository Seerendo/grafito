import { randomUUID } from "node:crypto";
import {
  CALLS_CALENDAR,
  MAX_PLAN_MS,
  MAX_PLAN_PACKAGES,
  MAX_PLAN_TEXT,
  planOpen,
  type PlanAnswer,
  type PlannedCall,
} from "../domain/call-plans.ts";
import { MAX_INVITED } from "../domain/calls.ts";
import type { NoticeKind } from "../domain/notices.ts";
import { formatRef } from "../domain/projects/refs.ts";
import type { Sql } from "@/lib/db";
import { allowedAmong, CallError, holdCalls, nameOf, roomForCall } from "./calls.ts";
import { preferences, setPreference } from "./calendar.ts";
import type { Actor } from "./chat.ts";
import { findable, isGuest } from "./guests.ts";
import { notice } from "./notices.ts";

/**
 * Video calls for a day and an hour. The plan says who, when and what about; the call itself is one
 * like any other (calls.ts), made when the first of them enters. Each one sees of its work only the
 * packages they may see.
 */

/** Whoever asks, and whether the projects are for them: without them nothing of a project is said. */
export type Asks = { id: string; projects: boolean };

const GONE = "Esa videollamada ya no está agendada, o no es para ti.";
/** Those to come that one person may have. */
const MAX_PLANS = 200;
const MOST = 300;
const list = (ids: readonly string[]) => ids.join("\n");

type Row = {
  id: string;
  name: string;
  description: string;
  start_at: number;
  end_at: number;
  alert_minutes: number | null;
  host_id: string;
  host: string;
  answer: PlanAnswer | null;
  project_id: string | null;
  project: string | null;
  call_id: string | null;
  inside: number;
  cancelled_at: number | null;
  version: number;
};

export type PlansAsked = {
  id?: string;
  projectId?: string;
  packageId?: string;
  /** Only what is, at least in part, between these moments. */
  from?: number;
  to?: number;
  /** The latest first. */
  last?: boolean;
};

/**
 * The planned calls that somebody sees: those they are in and, asking for a project, a package or
 * one of them, also those of the projects they are in.
 */
export async function readPlans(sql: Sql, asks: Asks, asked: PlansAsked): Promise<PlannedCall[]> {
  const wide = asks.projects && Boolean(asked.id || asked.projectId || asked.packageId);
  const order = asked.last ? "desc" : "asc";
  const rows = await sql.query<Row>(
    `select c.id, c.name, c.description, c.start_at, c.end_at, c.alert_minutes, c.host_id,
       h.name as host, me.answer, a.project_id, j.name as project, r.id as call_id,
       (select count(*)::int from call_person i where i.call_id = r.id and i.state = 'in') as inside,
       c.cancelled_at, c.version
     from call_plan c join "user" h on h.id = c.host_id
     left join call_plan_person me on me.plan_id = c.id and me.user_id = $1
     left join project_access($1) a on $2 and a.project_id = c.project_id
     left join project j on j.id = a.project_id
     left join call_room r on r.id = c.call_id and r.ended_at is null
     where (c.host_id = $1 or me.user_id is not null or ($3 and a.project_id is not null))
       and ($4::text is null or c.id = $4)
       and ($4::text is not null or c.cancelled_at is null)
       and ($5::text is null or a.project_id = $5)
       and ($6::text is null or exists (select 1 from call_plan_package k
         where k.plan_id = c.id and k.package_id = $6 and work_seen(k.package_id, $1)))
       and ($7::bigint is null or c.end_at > $7) and ($8::bigint is null or c.start_at < $8)
     order by c.start_at ${order}, c.id limit ${MOST}`,
    [
      asks.id,
      asks.projects,
      wide,
      asked.id ?? null,
      asked.projectId ?? null,
      asks.projects ? (asked.packageId ?? null) : null,
      asked.from ?? null,
      asked.to ?? null,
    ],
  );
  // Asked for a package or a project without the right to them: nothing, not everything.
  if (!rows.length || (!asks.projects && (asked.packageId || asked.projectId))) return [];
  const ids = list(rows.map((row) => row.id));
  const [people, packages] = await Promise.all([
    sql<{ plan_id: string; user_id: string; name: string; answer: PlanAnswer }>`
      select p.plan_id, p.user_id, u.name, p.answer from call_plan_person p
      join "user" u on u.id = p.user_id
      where p.plan_id = any(string_to_array(${ids}, E'\\n')) order by lower(u.name), u.id
    `,
    asks.projects
      ? sql<{ plan_id: string; id: string; code: string; number: number; title: string }>`
          select k.plan_id, w.id, c.code, w.number, w.title from call_plan_package k
          join work_package w on w.id = k.package_id and w.deleted_at is null
          join project_access(${asks.id}) a on a.project_id = w.project_id
          join project_code c on c.project_id = w.project_id and c.current
          where k.plan_id = any(string_to_array(${ids}, E'\\n')) and work_seen(w.id, ${asks.id})
          order by c.code, w.number
        `
      : [],
  ]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    start: Number(row.start_at),
    end: Number(row.end_at),
    alert: row.alert_minutes,
    host: { id: row.host_id, name: row.host?.trim() || "" },
    me: row.host_id === asks.id ? "host" : row.answer,
    project: row.project_id ? { id: row.project_id, name: row.project ?? "" } : null,
    people: people
      .filter((one) => one.plan_id === row.id)
      .map((one) => ({ id: one.user_id, name: one.name?.trim() || "", answer: one.answer })),
    packages: packages
      .filter((one) => one.plan_id === row.id)
      .map((one) => ({
        id: one.id,
        ref: formatRef(one.code, Number(one.number)),
        title: one.title,
      })),
    callId: row.call_id,
    inside: Number(row.inside),
    cancelled: row.cancelled_at !== null,
    version: row.version,
  }));
}

export async function readPlan(sql: Sql, asks: Asks, id: string): Promise<PlannedCall> {
  const [plan] = await readPlans(sql, asks, { id });
  if (!plan) throw new CallError(GONE);
  return plan;
}

export type PlanInput = {
  name: string;
  description: string;
  start: number;
  end: number;
  alert: number | null;
  projectId: string | null;
  people: readonly string[];
  packages: readonly string[];
};

/** What is written, as it may be. */
function sane(input: PlanInput, now: number, was?: { start_at: number }) {
  const name = nameOf(input.name);
  if (!name) throw new CallError("Ponle un nombre a la videollamada.");
  if (input.end <= input.start || input.end - input.start > MAX_PLAN_MS)
    throw new CallError("Una videollamada dura un día como mucho, y termina después de empezar.");
  // What had begun already may still be corrected.
  if (input.start < now - 5 * 60_000 && Number(was?.start_at) !== input.start)
    throw new CallError("Esa hora ya pasó.");
  const description = input.description.replaceAll("\0", "").trim().slice(0, MAX_PLAN_TEXT);
  return { ...input, name, description };
}

/** Of these people, those who may be in it. */
const invited = async (tx: Sql, actor: Actor, ids: readonly string[]) =>
  allowedAmong(
    tx,
    await findable(
      tx,
      actor.id,
      [...new Set(ids)].filter((id) => id !== actor.id).slice(0, MAX_INVITED),
    ),
  );

/** The project it is of, when they work in it. */
async function requireProject(tx: Sql, asks: Asks, projectId: string): Promise<void> {
  const [found] = asks.projects
    ? await tx<{ level: number; archived_at: number | null }>`
        select a.level, p.archived_at from project_access(${asks.id}) a
        join project p on p.id = a.project_id where p.id = ${projectId}
      `
    : [];
  if (!found) throw new CallError("Ese proyecto no existe o no puedes verlo.");
  if (Number(found.level) < 2 || found.archived_at !== null)
    throw new CallError("En ese proyecto no puedes agendar videollamadas.");
}

/** Of these packages, those they may see. */
async function seenPackages(tx: Sql, asks: Asks, ids: readonly string[]): Promise<string[]> {
  if (!asks.projects || !ids.length) return [];
  const rows = await tx<{ id: string }>`
    select w.id from work_package w join project_access(${asks.id}) a on a.project_id = w.project_id
    where w.id = any(string_to_array(${list(ids.slice(0, MAX_PLAN_PACKAGES))}, E'\\n'))
      and w.deleted_at is null and work_seen(w.id, ${asks.id})
  `;
  return rows.map((row) => row.id);
}

const putPeople = (tx: Sql, id: string, people: readonly string[]) => tx<{ user_id: string }>`
  insert into call_plan_person (plan_id, user_id)
  select ${id}, u.id from "user" u where u.id = any(string_to_array(${list(people)}, E'\\n'))
  on conflict do nothing returning user_id
`;
const putPackages = (tx: Sql, id: string, packages: readonly string[]) => tx`
  insert into call_plan_package (plan_id, package_id)
  select ${id}, w.id from work_package w where w.id = any(string_to_array(${list(packages)}, E'\\n'))
  on conflict do nothing
`;

type Said = { id: string; name: string; start_at: number };
const say = (sql: Sql, kind: NoticeKind, plan: Said, by: Actor, people: readonly string[]) =>
  notice(sql, {
    kind,
    actorId: by.id,
    actor: by.name,
    title: plan.name,
    when: Number(plan.start_at),
    people,
    target: { view: { kind: "calls", plan: plan.id } },
  });

/** Plan one. Those who may not be in it are said, and the others are told. */
export async function createPlan(
  sql: Sql,
  actor: Actor,
  asks: Asks,
  given: PlanInput,
): Promise<{ id: string; left: string[] }> {
  if (await isGuest(sql, actor.id))
    throw new CallError(
      "Las personas de otras instancias llaman desde una conversación en la que estén.",
    );
  const now = Date.now();
  const input = sane(given, now);
  const id = randomUUID();
  const people = await sql.transaction(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`plans:${actor.id}`}, 0))`;
    if (input.projectId) await requireProject(tx, asks, input.projectId);
    const [count] = await tx<{ n: number }>`
      select count(*)::int as n from call_plan
      where host_id = ${actor.id} and end_at > ${now} and cancelled_at is null
    `;
    if (Number(count?.n) >= MAX_PLANS)
      throw new CallError("Tienes demasiadas videollamadas agendadas: cancela alguna.");
    await tx`
      insert into call_plan (id, name, description, start_at, end_at, host_id, project_id,
        alert_minutes, created_at, updated_at)
      values (${id}, ${input.name}, ${input.description}, ${input.start}, ${input.end}, ${actor.id},
        ${input.projectId}, ${input.alert}, ${now}, ${now})
    `;
    const people = await invited(tx, actor, input.people);
    await putPeople(tx, id, people);
    await putPackages(tx, id, await seenPackages(tx, asks, input.packages));
    return people;
  });
  await say(sql, "call-planned", { id, name: input.name, start_at: input.start }, actor, people);
  return { id, left: leftOut(input.people, people, actor.id) };
}

const leftOut = (asked: readonly string[], people: readonly string[], me: string) =>
  [...new Set(asked)].filter((id) => id !== me && !people.includes(id));

type Held = Said & {
  end_at: number;
  host_id: string;
  project_id: string | null;
  call_id: string | null;
  version: number;
};
/** One that is still on, held while it changes. */
async function hold(tx: Sql, id: string, hostId?: string): Promise<Held> {
  const [plan] = await tx<Held>`
    select id, name, start_at, end_at, host_id, project_id, call_id, version from call_plan
    where id = ${id} and cancelled_at is null for update
  `;
  if (!plan) throw new CallError(GONE);
  if (hostId && plan.host_id !== hostId)
    throw new CallError("Solo quien agendó la videollamada puede cambiarla.");
  return plan;
}

/** Change it. Who comes in or goes out is told, and all of them when its hour is another. */
export async function changePlan(
  sql: Sql,
  actor: Actor,
  asks: Asks,
  id: string,
  version: number,
  given: PlanInput,
): Promise<{ left: string[] }> {
  const now = Date.now();
  const done = await sql.transaction(async (tx) => {
    // Seen first: of one that is not theirs, not even that it is there.
    await readPlan(tx, asks, id);
    const was = await hold(tx, id, actor.id);
    if (was.version !== version)
      throw new CallError("La videollamada cambió mientras la editabas. Vuelve a abrirla.");
    const input = sane(given, now, was);
    if (input.projectId && input.projectId !== was.project_id)
      await requireProject(tx, asks, input.projectId);
    const moved = input.start !== Number(was.start_at) || input.end !== Number(was.end_at);
    await tx`
      update call_plan set name = ${input.name}, description = ${input.description},
        start_at = ${input.start}, end_at = ${input.end}, project_id = ${input.projectId},
        alert_minutes = ${input.alert}, version = version + 1, updated_at = ${now},
        told_at = case when start_at = ${input.start}::bigint
          and alert_minutes is not distinct from ${input.alert}::integer then told_at end
      where id = ${id}
    `;
    const before = (
      await tx<{ user_id: string }>`select user_id from call_plan_person where plan_id = ${id}`
    ).map((row) => row.user_id);
    // Those who were in it already stay, though they could not be added now.
    const people = [
      ...new Set([
        ...before.filter((one) => input.people.includes(one)),
        ...(await invited(tx, actor, input.people)),
      ]),
    ];
    const out = before.filter((one) => !people.includes(one));
    await tx`
      delete from call_plan_person where plan_id = ${id}
        and user_id = any(string_to_array(${list(out)}, E'\\n'))
    `;
    if (moved) await tx`update call_plan_person set answer = 'none' where plan_id = ${id}`;
    await putPeople(tx, id, people);
    // One that they no longer see is not theirs to take out.
    const packages = await seenPackages(tx, asks, input.packages);
    await tx`
      delete from call_plan_package k where k.plan_id = ${id}
        and k.package_id <> all(string_to_array(${list(packages)}, E'\\n'))
        and ${asks.projects}::boolean and work_seen(k.package_id, ${asks.id})
    `;
    await putPackages(tx, id, packages);
    return {
      was,
      plan: { id, name: input.name, start_at: input.start },
      come: people.filter((one) => !before.includes(one)),
      stay: moved ? people.filter((one) => before.includes(one)) : [],
      out,
      left: leftOut(input.people, people, actor.id),
    };
  });
  await say(sql, "call-planned", done.plan, actor, done.come);
  await say(sql, "call-moved", done.plan, actor, done.stay);
  await say(sql, "call-out", done.was, actor, done.out);
  return { left: done.left };
}

export async function cancelPlan(sql: Sql, actor: Actor, asks: Asks, id: string): Promise<void> {
  const { plan, people } = await sql.transaction(async (tx) => {
    await readPlan(tx, asks, id);
    const plan = await hold(tx, id, actor.id);
    await tx`
      update call_plan set cancelled_at = ${Date.now()}, version = version + 1 where id = ${id}
    `;
    const people = await tx<{ user_id: string }>`
      select user_id from call_plan_person where plan_id = ${id}
    `;
    return { plan, people: people.map((row) => row.user_id) };
  });
  // One that is over is only taken out of the lists.
  if (Number(plan.end_at) > Date.now()) await say(sql, "call-off", plan, actor, people);
}

export async function answerPlan(
  sql: Sql,
  userId: string,
  id: string,
  answer: "yes" | "no",
): Promise<void> {
  const rows = await sql`
    update call_plan_person p set answer = ${answer} from call_plan c
    where p.plan_id = ${id} and p.user_id = ${userId} and c.id = p.plan_id
      and c.cancelled_at is null returning p.user_id
  `;
  if (!rows.length) throw new CallError(GONE);
}

/** The call of a planned one, made if it is not going on. They all may enter without asking. */
export async function openPlan(sql: Sql, actor: Actor, id: string): Promise<{ callId: string }> {
  return sql.transaction(async (tx) => {
    // In this order everywhere: the calls, and then the plan.
    await holdCalls(tx);
    const plan = await hold(tx, id);
    const people = (
      await tx<{ user_id: string }>`select user_id from call_plan_person where plan_id = ${id}`
    ).map((row) => row.user_id);
    if (plan.host_id !== actor.id && !people.includes(actor.id)) throw new CallError(GONE);
    if (!planOpen({ start: Number(plan.start_at), end: Number(plan.end_at) }, Date.now()))
      throw new CallError(
        "Se puede entrar desde quince minutos antes de la hora, y hasta dos horas después del final.",
      );
    const [going] = await tx<{ id: string }>`
      select id from call_room where id = ${plan.call_id} and ended_at is null
    `;
    const callId = going?.id ?? (await roomForCall(tx, plan.name, plan.host_id));
    if (!going) await tx`update call_plan set call_id = ${callId} where id = ${id}`;
    // Without ringing: they were told already. Whoever was put out has to ask.
    await tx`
      insert into call_person (call_id, user_id, state, state_at)
      select ${callId}, u.id, 'invited', 0 from "user" u
      where u.id = any(string_to_array(${list(people)}, E'\\n'))
      on conflict (call_id, user_id) do nothing
    `;
    return { callId };
  });
}

/** Tell those of the calls that are about to begin, once. */
export async function tellSoon(sql: Sql, now = Date.now()): Promise<void> {
  const plans = await sql<Said & { host_id: string }>`
    update call_plan set told_at = ${now}
    where told_at is null and cancelled_at is null and alert_minutes is not null
      and start_at - alert_minutes * 60000::bigint <= ${now}::bigint
      and start_at > ${now - 10 * 60_000}::bigint
    returning id, name, start_at, host_id
  `;
  for (const plan of plans) {
    const people = await sql<{ user_id: string }>`
      select user_id from call_plan_person where plan_id = ${plan.id} and answer <> 'no'
    `;
    const all = await allowedAmong(sql, [plan.host_id, ...people.map((row) => row.user_id)]);
    await say(sql, "call-soon", plan, { id: "", name: "" }, all);
  }
}

/** Those of one person for the calendar, and whether they want them there. */
export async function plansInCalendar(
  sql: Sql,
  asks: Asks,
  from: number,
  to: number,
): Promise<{ shown: boolean; calls: PlannedCall[] }> {
  const shown = (await preferences(sql, asks.id)).get(CALLS_CALENDAR)?.shown ?? true;
  return { shown, calls: shown ? await readPlans(sql, asks, { from, to }) : [] };
}

export const showPlans = (sql: Sql, userId: string, shown: boolean): Promise<void> =>
  setPreference(sql, userId, CALLS_CALENDAR, { shown });
