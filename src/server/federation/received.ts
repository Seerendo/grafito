import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import { takesPolicies } from "../../domain/federation/capabilities.ts";
import {
  asksNoMore,
  type Assigned,
  documentSchema,
  type Exception,
  type Facts,
  figure,
  type Floor,
  floorOf,
  type Held,
  holds,
  inForce,
  inOrder,
  isRule,
  readRule,
  RULES,
  type RuleName,
  type RuleState,
  type RuleValue,
  type Values,
} from "../../domain/federation/policies.ts";
import { peopleWhoDelegate } from "./access.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { notice } from "../notices.ts";
import { policyFloor, writeFloor } from "../policy-floor.ts";
import { openPolicy } from "./signing.ts";

/**
 * What a node does with the policies of its Hub. It checks who signed them, compares each rule with
 * what it has and, once accepted, puts on top of the local settings what is stricter
 * (policy-floor.ts). The local settings stay as they were, so refusing or losing a policy is
 * enough to go back to them. Accepting is for the local administrator, unless they delegated
 * applying policies without asking.
 */

export type PolicyEffects = {
  /** What this node has: `own`, what was set here; `now`, with the policies on top. */
  facts(sql: Sql, rules: ReadonlySet<RuleName>, floor: Floor): Promise<{ own: Facts; now: Facts }>;
  /** Whether the antivirus answers: without it, turning it on would refuse every file. */
  antivirusAnswers(sql: Sql): Promise<boolean>;
  /** After the floor changed: sessions, searches and what else follows a setting. */
  changed(sql: Sql, before: Floor, after: Floor): Promise<void>;
  /** The link ended: what held stays, as local settings. */
  keep(sql: Sql, floor: Floor): Promise<void>;
};

type Row = {
  id: string;
  hub_id: string;
  name: string;
  version: number;
  digest: string;
  starts_at: Date | string;
  rules: Record<string, unknown>;
  accepted: Values;
  declined: Values;
  exceptions: Exception[];
};
type Delegated = { capability: string; approval: boolean };

const LOCK = "grafito:federation-policies";
const lock = (tx: Sql) => tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
const rowsOf = (sql: Sql) => sql<Row>`
  select id, hub_id, name, version, digest, starts_at, rules, accepted, declined, exceptions
  from federation_policy_received order by lower(name), id
`;
const MANAGE = "federation.policies.manage";

const delegated = (sql: Sql) => sql<Delegated>`
  select capability, approval from federation_delegation
  where expires_at is null or expires_at > now()
`;
const started = (row: Row) => +new Date(row.starts_at) <= Date.now();
const excepted = (row: Row, rule: string) =>
  row.exceptions.some((item) => item.rule === rule && inForce(item));
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The rules this version understands. */
function known(row: Row): [RuleName, RuleValue][] {
  return Object.entries(row.rules).flatMap(([name, value]) => {
    const read = readRule(name, value);
    return read === null ? [] : [[name as RuleName, read] as [RuleName, RuleValue]];
  });
}

/** One policy as the Hub gave it. False when it is not taken: another one's, or an older one. */
async function take(
  tx: Sql,
  hubId: string,
  hubKey: string,
  given: Assigned,
  before: Row | undefined,
): Promise<string | null> {
  if (!given.document || given.digest === before?.digest) return null;
  let document;
  try {
    const text = await openPolicy(given.document, hubKey);
    if (createHash("sha256").update(text).digest("hex") !== given.digest) return "bad_signature";
    document = documentSchema.parse(JSON.parse(text));
  } catch {
    return "bad_signature";
  }
  if (
    document.issuer !== hubId ||
    document.policyId !== given.id ||
    document.version !== given.version
  )
    return "invalid_message";
  // An older one, or the same one with something else in it, is not what the Hub published last.
  if (before && document.version <= before.version) return "stale";
  await tx`
    insert into federation_policy_received (id, hub_id, name, version, digest, starts_at, rules, signed)
    values (${given.id}, ${hubId}, ${document.name}, ${document.version}, ${given.digest},
      ${document.startsAt}, ${JSON.stringify(document.rules)}::jsonb, ${given.document})
    on conflict (id) do update set name = excluded.name, version = excluded.version,
      digest = excluded.digest, starts_at = excluded.starts_at, rules = excluded.rules,
      signed = excluded.signed, received_at = now()
  `;
  return "taken";
}

const refusedOnce = new Set<string>();

/** All the policies of this node, as the answer to a heartbeat brings them. True if any changed. */
export async function receivePolicies(
  sql: Sql,
  hub: { id: string; name: string; publicKey: string },
  given: readonly Assigned[],
): Promise<boolean> {
  const events: { operation: string; id: string; version: number; reason: string }[] = [];
  let changed = false;
  await sql.transaction(async (tx) => {
    await lock(tx);
    const rows = await rowsOf(tx);
    for (const row of rows)
      if (row.hub_id !== hub.id || !given.some((item) => item.id === row.id)) {
        await tx`delete from federation_policy_received where id = ${row.id}`;
        events.push({ operation: "policy.gone", id: row.id, version: row.version, reason: "" });
      }
    for (const item of given) {
      const before = rows.find((row) => row.id === item.id && row.hub_id === hub.id);
      const how = await take(tx, hub.id, hub.publicKey, item, before);
      if (how) {
        // The Hub sends it again in each heartbeat: once is enough for the record.
        const mark = `${item.id} ${item.digest} ${how}`;
        if (how === "taken" || !refusedOnce.has(mark))
          events.push({
            operation: "policy.receive",
            id: item.id,
            version: item.version,
            reason: how === "taken" ? "" : how,
          });
        if (how !== "taken" && refusedOnce.size < 1000) refusedOnce.add(mark);
      }
      if (!before) continue;
      const exceptions = before.exceptions.map((one) => {
        const said = item.exceptions.find((two) => two.rule === one.rule && two.at === one.at);
        return said ? { ...one, state: said.state, until: said.until, by: said.by } : one;
      });
      if (equal(exceptions, before.exceptions)) continue;
      changed = true;
      await tx`
        update federation_policy_received set exceptions = ${JSON.stringify(exceptions)}::jsonb
        where id = ${item.id}
      `;
    }
  });
  for (const { operation, id, version, reason } of events)
    await recordFederationEvent(sql, {
      sourceId: hub.id,
      operation,
      resource: `${id} v${version}`,
      outcome: reason ? "denied" : "ok",
      reason,
    });
  return changed || events.some((event) => !event.reason);
}

/** What holds now of each policy: what was accepted, what asks for no more, and what needs nobody. */
function acceptedNow(row: Row, alone: boolean): Values {
  // Until it starts, what the version before asked for.
  if (!started(row)) return row.accepted;
  const accepted: Values = {};
  for (const [name, value] of known(row)) {
    if (!RULES[name].apply) continue;
    const had = row.accepted[name];
    if (row.declined[name] !== undefined && equal(row.declined[name], value)) continue;
    if (alone || (had !== undefined && asksNoMore(name, value, had))) accepted[name] = value;
    // The stricter one waits for somebody; what was accepted goes on meanwhile.
    else if (had !== undefined) accepted[name] = had;
  }
  return accepted;
}

const withoutExcepted = (row: Row): Values =>
  Object.fromEntries(Object.entries(row.accepted).filter(([name]) => !excepted(row, name)));

/**
 * Makes the settings follow what is accepted. Called after anything that may change it, and now
 * and then, since policies start and exceptions end by themselves. True if something changed.
 */
export async function enforce(sql: Sql, effects: PolicyEffects): Promise<boolean> {
  const before = await policyFloor(sql);
  const [held] = await sql<{ n: number; antivirus: boolean | null }>`
    select count(*)::int as n, bool_or(jsonb_exists(rules, 'antivirus.on')) as antivirus
    from federation_policy_received
  `;
  if (!Number(held!.n) && !Object.keys(before).length) return false;
  const answers =
    before.antivirus ||
    (held!.antivirus === true && (await effects.antivirusAnswers(sql).catch(() => false)));
  const result = await sql.transaction(async (tx) => {
    await lock(tx);
    const was = await policyFloor(tx);
    const [link] = await tx<{ hub_id: string }>`
      select hub_id from federation_link where state not in ('revoked', 'disconnected')
    `;
    const given = await delegated(tx);
    if (!link || !takesPolicies(given)) {
      // Ended, or no longer delegated: safety does not go down because of it.
      await writeFloor(tx, {});
      await tx`delete from federation_policy_received`;
      return { was, floor: {} as Floor, kept: true };
    }
    const alone = given.some((item) => item.capability === MANAGE && !item.approval);
    const rows = (await rowsOf(tx)).filter((row) => row.hub_id === link.hub_id);
    for (const row of rows) {
      const accepted = acceptedNow(row, alone);
      if (equal(accepted, row.accepted)) continue;
      row.accepted = accepted;
      await tx`
        update federation_policy_received set accepted = ${JSON.stringify(accepted)}::jsonb
        where id = ${row.id}
      `;
    }
    const floor = floorOf(rows.map(withoutExcepted));
    if (floor.antivirus && !answers) delete floor.antivirus;
    if (!equal(was, floor)) await writeFloor(tx, floor);
    return { was, floor, kept: false };
  });
  const { was, floor, kept } = result;
  if (kept) {
    if (Object.keys(was).length) await effects.keep(sql, was);
  } else if (equal(was, floor)) return false;
  else await effects.changed(sql, was, floor);
  await recordFederationEvent(sql, {
    operation: kept ? "policy.keep" : "policy.apply",
    resource: Object.entries(kept ? was : floor)
      .map(([name, value]) => `${name}=${String(value)}`)
      .join(" "),
    outcome: "ok",
  });
  return true;
}

export type ShownRule = {
  rule: string;
  /** Null: this version does not know it. */
  value: RuleValue | null;
  state: RuleState;
  applied: boolean;
  declined: boolean;
  /** Whether Grafito can make it hold. */
  applies: boolean;
  now: number | null;
};

async function judge(
  sql: Sql,
  effects: PolicyEffects,
): Promise<{ row: Row; rules: ShownRule[] }[]> {
  const rows = await rowsOf(sql);
  if (!rows.length) return [];
  const names = new Set(rows.flatMap((row) => known(row).map(([name]) => name)));
  const [floor, given] = await Promise.all([policyFloor(sql), delegated(sql)]);
  const { own, now } = await effects.facts(sql, names, floor);
  const manage = given.some((item) => item.capability === MANAGE);
  return rows.map((row) => ({
    row,
    rules: inOrder(Object.keys(row.rules)).map((rule): ShownRule => {
      const value = readRule(rule, row.rules[rule]);
      const shown = { rule, value, applied: false, declined: false, applies: false, now: null };
      if (value === null || !isRule(rule)) return { ...shown, state: "not_supported" };
      const applies = RULES[rule].apply;
      const about = { ...shown, applies, now: figure(rule, now) };
      if (excepted(row, rule)) return { ...about, state: "excepted" };
      if (!started(row)) return { ...about, state: "pending" };
      const itself = holds(rule, value, own);
      if (itself === "none") return { ...about, state: "not_supported" };
      if (itself === null) return { ...about, state: "unknown" };
      if (itself) return { ...about, state: "compliant" };
      if (!applies) return { ...about, state: "non_compliant" };
      if (holds(rule, value, now) === true) return { ...about, state: "compliant", applied: true };
      const declined = equal(row.declined[rule], value);
      const waits = manage && !declined && row.accepted[rule] === undefined;
      const stricter = row.accepted[rule] !== undefined && !equal(row.accepted[rule], value);
      return { ...about, declined, state: waits || stricter ? "pending" : "non_compliant" };
    }),
  }));
}

/** For the heartbeat. Undefined when policies are not delegated: then the Hub hears nothing. */
export async function policiesToTell(
  sql: Sql,
  effects: PolicyEffects,
): Promise<Held[] | undefined> {
  if (!takesPolicies(await delegated(sql))) return undefined;
  return (await judge(sql, effects)).map(({ row, rules }) => ({
    id: row.id,
    version: row.version,
    digest: row.digest,
    rules: rules.map(({ rule, state, applied, declined, now }) => ({
      rule,
      state,
      applied,
      declined,
      now,
    })),
    exceptions: row.exceptions,
  }));
}

export type ShownReceived = {
  id: string;
  name: string;
  version: number;
  startsAt: number;
  rules: ShownRule[];
  exceptions: Exception[];
};

export async function listPoliciesReceived(
  sql: Sql,
  effects: PolicyEffects,
): Promise<ShownReceived[]> {
  return (await judge(sql, effects)).map(({ row, rules }) => ({
    id: row.id,
    name: row.name,
    version: row.version,
    startsAt: +new Date(row.starts_at),
    rules,
    exceptions: row.exceptions,
  }));
}

/** Tells those who decide that something waits for them. */
export async function tellPending(sql: Sql, effects: PolicyEffects, hubName: string) {
  const waits = (await listPoliciesReceived(sql, effects)).some(
    (item) => item.startsAt <= Date.now() && item.rules.some((rule) => rule.state === "pending"),
  );
  if (waits)
    await notice(sql, {
      kind: "federation",
      actorId: "",
      actor: "",
      title: hubName || "Hub",
      people: await peopleWhoDelegate(sql),
      target: { view: { kind: "admin" } },
    });
}

const CHANGED = "Cambió desde que se pidió. Míralo otra vez y repite.";
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

/** Reads a policy as whoever decides saw it, changes it and writes it down. */
async function change(
  sql: Sql,
  actor: Actor,
  input: { id: string; version: number; rule: string },
  operation: string,
  edit: (row: Row) => boolean,
): Promise<Outcome> {
  const done = await sql.transaction(async (tx) => {
    await lock(tx);
    const row = (await rowsOf(tx)).find((item) => item.id === input.id);
    if (!row || row.version !== input.version || !Object.hasOwn(row.rules, input.rule)) return null;
    if (!edit(row)) return null;
    await tx`
      update federation_policy_received set accepted = ${JSON.stringify(row.accepted)}::jsonb,
        declined = ${JSON.stringify(row.declined)}::jsonb,
        exceptions = ${JSON.stringify(row.exceptions)}::jsonb
      where id = ${row.id}
    `;
    return row;
  });
  if (!done) return { ok: false, error: CHANGED };
  await recordFederationEvent(sql, {
    targetId: done.hub_id,
    actor: actor.name,
    operation,
    resource: `${input.id} v${input.version} ${input.rule}`,
    outcome: "ok",
  });
  await soon(sql);
  return { ok: true };
}

/** The local administrator takes a rule, or does not: then their own setting counts. */
export async function decideRule(
  sql: Sql,
  actor: Actor,
  input: { id: string; version: number; rule: string; accept: boolean },
  effects: PolicyEffects,
): Promise<Outcome> {
  if (input.accept && input.rule === "antivirus.on" && !(await effects.antivirusAnswers(sql)))
    return {
      ok: false,
      error: "El antivirus no responde: encenderlo ahora impediría subir archivos.",
    };
  const { accept } = input;
  const done = await change(
    sql,
    actor,
    input,
    accept ? "policy.accept" : "policy.decline",
    (row) => {
      const value = readRule(input.rule, row.rules[input.rule]);
      if (value === null || !isRule(input.rule) || !RULES[input.rule].apply) return false;
      delete row.accepted[input.rule];
      delete row.declined[input.rule];
      row[accept ? "accepted" : "declined"][input.rule] = value;
      return true;
    },
  );
  if (done.ok) await enforce(sql, effects);
  return done;
}

/** Asks the Hub not to count a rule here for a time, or stops asking (`reason` null). */
export async function askException(
  sql: Sql,
  actor: Actor,
  input: { id: string; version: number; rule: string; reason: string | null },
  effects: PolicyEffects,
): Promise<Outcome> {
  const { rule, reason } = input;
  const done = await change(
    sql,
    actor,
    input,
    reason === null ? "policy.unask" : "policy.ask",
    (row) => {
      row.exceptions = row.exceptions.filter((item) => item.rule !== rule);
      if (reason !== null)
        row.exceptions.push({ rule, at: Date.now(), reason, state: "asked", until: null, by: "" });
      return true;
    },
  );
  if (done.ok) await enforce(sql, effects);
  return done;
}
