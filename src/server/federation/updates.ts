import type { Sql } from "@/lib/db";
import {
  type Check,
  checksOf,
  compareVersions,
  FARTHEST_MS,
  type PlanState,
  planState,
  TELL_MS,
  toTell,
  type ToldPlan,
} from "../../domain/federation/updates.ts";
import { notice } from "../notices.ts";
import { peopleWhoDelegate } from "./access.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";

/**
 * The plan of an instance: which version, and when. It comes from a request of the Hub that was
 * approved here (inbox.ts), and from then on it belongs to the local administrator. Grafito only
 * reminds: the update is applied by a person, at the server.
 */

type Row = {
  version: string;
  before: Date;
  urgent: boolean;
  asked_by: string;
  approved_by: string;
  at: Date;
  state: "planned" | "done" | "dropped";
};

const readRow = async (sql: Sql) => (await sql<Row>`select * from federation_update`)[0];
/** The Hub hears it now, and not in a minute. */
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

export type ShownPlan = {
  version: string;
  before: number;
  urgent: boolean;
  askedBy: string;
  approvedBy: string;
  at: number;
  state: PlanState;
};

export async function readPlan(sql: Sql, now = Date.now()): Promise<ShownPlan | null> {
  const row = await readRow(sql);
  if (!row) return null;
  return {
    version: row.version,
    before: +new Date(row.before),
    urgent: row.urgent,
    askedBy: row.asked_by,
    approvedBy: row.approved_by,
    at: +new Date(row.at),
    state: planState(row.state, +new Date(row.at), now),
  };
}

/** Why a day cannot be, or null. */
export const wrongDay = (at: number, now = Date.now()): string | null =>
  at <= now
    ? "Esa hora ya pasó. Elige otra."
    : at > now + FARTHEST_MS
      ? "Elige un día de aquí a un año."
      : null;

/** Of a request that was approved. It takes the place of the plan there was. */
export async function writePlan(
  sql: Sql,
  plan: {
    version: string;
    before: number;
    urgent: boolean;
    at: number;
    askedBy: string;
    approvedBy: string;
  },
): Promise<void> {
  await sql`delete from federation_update`;
  await sql`
    insert into federation_update (version, before, urgent, asked_by, approved_by, at)
    values (${plan.version}, ${new Date(plan.before).toISOString()}, ${plan.urgent},
      ${plan.askedBy}, ${plan.approvedBy}, ${new Date(plan.at).toISOString()})
  `;
}

const GONE = "Ese plan ya no está pendiente.";

/** Another day, or none (`at` null). */
export async function changePlan(sql: Sql, actor: Actor, at: number | null): Promise<Outcome> {
  const wrong = at === null ? null : wrongDay(at);
  if (wrong) return { ok: false, error: wrong };
  const [row] =
    at === null
      ? await sql<Row>`
          update federation_update set state = 'dropped', changed_at = now()
          where state = 'planned' returning version
        `
      : await sql<Row>`
          update federation_update set at = ${new Date(at).toISOString()}, told_day_at = null,
            told_hour_at = null, changed_at = now()
          where state = 'planned' returning version
        `;
  if (!row) return { ok: false, error: GONE };
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: at === null ? "update.drop" : "update.move",
    resource: row.version,
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

/**
 * Now and then: whether it is done, whoever did it and however, and the bell of the administrators
 * the day before and at the hour. With several replicas, one of them tells.
 */
export async function tendPlan(sql: Sql, running: string, now = Date.now()): Promise<void> {
  const row = await readRow(sql);
  if (row?.state !== "planned") return;
  if (compareVersions(running, row.version) >= 0) {
    const done = await sql`
      update federation_update set state = 'done', changed_at = now()
      where state = 'planned' and version = ${row.version} returning id
    `;
    if (!done.length) return;
    await recordFederationEvent(sql, {
      operation: "update.done",
      resource: row.version,
      outcome: "ok",
    });
    await soon(sql);
    return;
  }
  const at = +new Date(row.at);
  if (now < at - TELL_MS) return;
  const told =
    now >= at
      ? // Whoever hears of the hour needs not hear of the day before.
        await sql`
          update federation_update set told_hour_at = now(), told_day_at = coalesce(told_day_at, now())
          where state = 'planned' and told_hour_at is null returning id
        `
      : await sql`
          update federation_update set told_day_at = now()
          where state = 'planned' and told_day_at is null returning id
        `;
  if (!told.length) return;
  await notice(sql, {
    kind: now >= at ? "update-now" : "update-soon",
    actorId: "",
    actor: "",
    title: row.version,
    people: await peopleWhoDelegate(sql),
    target: { view: { kind: "admin" } },
  });
  // From here on it is late.
  if (now >= at) await soon(sql);
}

/** For the heartbeat. Undefined when asking for updates is not delegated: the Hub hears nothing. */
export async function planToTell(sql: Sql): Promise<ToldPlan | undefined> {
  const [given] = await sql`
    select 1 as one from federation_delegation where capability = 'federation.updates.request'
      and (expires_at is null or expires_at > now())
  `;
  const plan = given && (await readPlan(sql));
  return plan ? { version: plan.version, at: plan.at, state: plan.state } : undefined;
}

let known: { read: number; at: number | null } | null = null;
const FRESH_MS = 30_000;

/** The hour to show to everybody, from the day before; asked by every open browser. */
export async function stoppingAt(sql: Sql, now = Date.now()): Promise<number | null> {
  if (!known || now - known.read > FRESH_MS) {
    const plan = await readPlan(sql, now);
    known = {
      read: now,
      at: plan && (plan.state === "planned" || plan.state === "late") ? plan.at : null,
    };
  }
  return known.at === null ? null : toTell(known.at, now);
}

/** What is missing before it, from what Grafito measures (`measure`) and the calls going on. */
export async function planChecks(
  sql: Sql,
  measure: () => Promise<Omit<Parameters<typeof checksOf>[0], "calls">>,
): Promise<Check[]> {
  const [found, calls] = await Promise.all([
    measure(),
    sql<{ n: number }>`
      select (select count(*) from call_room r where r.ended_at is null and exists (
          select 1 from call_person p where p.call_id = r.id and p.state = 'in'))::int
        + (select count(*) from call_recording where state not in ('saved', 'failed'))::int as n
    `.then(
      ([row]) => Number(row!.n),
      () => null,
    ),
  ]);
  return checksOf({ ...found, calls }, Date.now());
}
