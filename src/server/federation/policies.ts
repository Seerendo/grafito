import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  type Assigned,
  DOCUMENT_BYTES,
  documentSchema,
  type Exception,
  type Held,
  POLICIES_PER_NODE,
  type PolicyDocument,
  readRule,
  type RuleName,
  type Values,
} from "../../domain/federation/policies.ts";
import { recordFederationEvent } from "./events.ts";
import { type Actor, type Outcome, type Ready, ready } from "./hub.ts";
import { signPolicy } from "./signing.ts";

/**
 * The policies a Hub writes. Each version is kept as the text that is signed and never changes:
 * correcting one is publishing the next. A node hears of its policies in the answer to its
 * heartbeat, compares them by itself and says how each rule stands; what it says is not proved.
 */

const MAX_POLICIES = 200;
const MAX_EXCEPTION_DAYS = 366;
const DAY = 86_400_000;
/** What a node says it holds counts up to here: it cannot use up the versions there are. */
const BELIEVED = 900_000;

export const digestOf = (document: string) => createHash("sha256").update(document).digest("hex");
const lockNode = (tx: Sql, nodeId: string) =>
  tx`select 1 from federation_node where id = ${nodeId} for update`;

/** A new policy, or the next version of one. */
export async function publishPolicy(
  sql: Sql,
  actor: Actor,
  input: {
    id: string | null;
    name: string;
    startsAt: number | null;
    rules: Record<string, unknown>;
  },
  dir?: string,
): Promise<Outcome<{ id: string }>> {
  const hub = await ready(sql, dir);
  if (!hub) return { ok: false, error: "Falta la clave de esta instancia." };
  const rules: Values = {};
  for (const [name, value] of Object.entries(input.rules)) {
    const read = readRule(name, value);
    if (read === null) return { ok: false, error: "Hay datos que no son válidos." };
    rules[name as RuleName] = read;
  }
  if (!Object.keys(rules).length) return { ok: false, error: "Elige al menos una regla." };
  const id = input.id ?? crypto.randomUUID();
  const now = Date.now();
  const version = await sql.transaction(async (tx) => {
    if (input.id) {
      const known = await tx`
        update federation_policy set name = ${input.name} where id = ${id} returning 1 as done
      `;
      if (!known.length) return "gone" as const;
    } else {
      const [{ n } = { n: 0 }] = await tx<{ n: number }>`
        select count(*)::int as n from federation_policy
      `;
      if (Number(n) >= MAX_POLICIES) return "many" as const;
      await tx`
        insert into federation_policy (id, name, created_by) values (${id}, ${input.name}, ${actor.name})
      `;
    }
    const [last] = await tx<{ version: number }>`
      select version from federation_policy_version where policy_id = ${id}
      order by version desc limit 1
    `;
    // A node may hold a later one, from before this Hub was restored from a copy.
    const [held] = await tx<{ version: number | null }>`
      select max(held_version) as version from federation_policy_assignment
      where policy_id = ${id} and held_version < ${BELIEVED}
    `;
    const next = Math.max(Number(last?.version ?? 0), Number(held?.version ?? 0)) + 1;
    const startsAt = new Date(input.startsAt ?? now).toISOString();
    const text = JSON.stringify(
      documentSchema.parse({
        policyId: id,
        version: next,
        issuer: hub.instanceId,
        name: input.name,
        issuedAt: new Date(now).toISOString(),
        startsAt,
        rules,
      } satisfies PolicyDocument),
    );
    if (Buffer.byteLength(text) > DOCUMENT_BYTES) throw new Error("policy too large");
    await tx`
      insert into federation_policy_version (policy_id, version, document, digest, starts_at,
        published_by)
      values (${id}, ${next}, ${text}, ${digestOf(text)}, ${startsAt}, ${actor.name})
    `;
    return next;
  });
  if (version === "gone") return { ok: false, error: "Esa política ya no está." };
  if (version === "many") return { ok: false, error: "Hay demasiadas políticas." };
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: "policy.publish",
    resource: `${id} v${version}`,
    outcome: "ok",
  });
  return { ok: true, id };
}

/** Withdrawn from everybody: the nodes hear it in their next heartbeat. */
export async function deletePolicy(sql: Sql, actor: Actor, id: string): Promise<Outcome> {
  const gone = await sql`delete from federation_policy where id = ${id} returning 1 as done`;
  if (!gone.length) return { ok: false, error: "Esa política ya no está." };
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: "policy.delete",
    resource: id,
    outcome: "ok",
  });
  return { ok: true };
}

/** Gives a policy to a node, or takes it away. */
export async function assignPolicy(
  sql: Sql,
  actor: Actor,
  input: { id: string; nodeId: string; assigned: boolean },
): Promise<Outcome> {
  const { id, nodeId, assigned } = input;
  const result = await sql.transaction(async (tx) => {
    await lockNode(tx, nodeId);
    if (!assigned) {
      const rows = await tx`
        delete from federation_policy_assignment where policy_id = ${id} and node_id = ${nodeId}
        returning 1 as done
      `;
      return rows.length ? "done" : "same";
    }
    const [node] = await tx`
      select 1 from federation_node n join federation_policy p on p.id = ${id}
      where n.id = ${nodeId} and n.trust in ('active', 'suspended')
    `;
    if (!node) return "gone";
    const held = await tx<{ policy_id: string }>`
      select policy_id from federation_policy_assignment where node_id = ${nodeId}
    `;
    if (held.some((item) => item.policy_id === id)) return "same";
    if (held.length >= POLICIES_PER_NODE) return "many";
    await tx`
      insert into federation_policy_assignment (policy_id, node_id, assigned_by)
      values (${id}, ${nodeId}, ${actor.name})
    `;
    return "done";
  });
  if (result === "gone") return { ok: false, error: "Esa política o esa instancia ya no está." };
  if (result === "many")
    return { ok: false, error: "Una instancia puede tener hasta 10 políticas." };
  if (result === "done")
    await recordFederationEvent(sql, {
      targetId: nodeId,
      actor: actor.name,
      operation: assigned ? "policy.assign" : "policy.withdraw",
      resource: id,
      outcome: "ok",
    });
  return { ok: true };
}

/** Answers an exception a node asked for. One already given can be taken back. */
export async function decideException(
  sql: Sql,
  actor: Actor,
  input: { id: string; nodeId: string; rule: string; at: number; until: number | null },
): Promise<Outcome> {
  const now = Date.now();
  const { until } = input;
  if (until !== null && (until <= now || until > now + MAX_EXCEPTION_DAYS * DAY))
    return { ok: false, error: "La excepción tiene que terminar en el próximo año." };
  const found = await sql.transaction(async (tx) => {
    const [row] = await tx<{ exceptions: Exception[] }>`
      select exceptions from federation_policy_assignment
      where policy_id = ${input.id} and node_id = ${input.nodeId} for update
    `;
    const item = row?.exceptions.find((one) => one.rule === input.rule && one.at === input.at);
    if (!item) return false;
    Object.assign(item, {
      state: until === null ? "refused" : "approved",
      until,
      by: actor.name.slice(0, 120),
    });
    await tx`
      update federation_policy_assignment set exceptions = ${JSON.stringify(row!.exceptions)}::jsonb
      where policy_id = ${input.id} and node_id = ${input.nodeId}
    `;
    return true;
  });
  if (!found) return { ok: false, error: "Esa petición ya no está." };
  await recordFederationEvent(sql, {
    targetId: input.nodeId,
    actor: actor.name,
    operation: until === null ? "policy.refuse" : "policy.except",
    resource: `${input.id} ${input.rule}`,
    outcome: "ok",
  });
  return { ok: true };
}

/** The node is no longer there, or no longer takes policies. */
export const dropAssignments = (sql: Sql, nodeId: string) =>
  sql`delete from federation_policy_assignment where node_id = ${nodeId}`;

export const forgetResults = (sql: Sql, nodeId: string) => sql`
  update federation_policy_assignment
  set held_version = null, held_digest = null, results = null, results_at = null
  where node_id = ${nodeId} and results_at is not null
`;

type Row = {
  policy_id: string;
  version: number;
  digest: string;
  document: string;
  exceptions: Exception[];
};

/**
 * In a heartbeat: writes down what the node says of its policies and answers with those it has to
 * have. The text goes only when the node holds another one, signed with the key of now.
 */
export async function exchange(
  sql: Sql,
  hub: Ready,
  nodeId: string,
  told: readonly Held[],
): Promise<Assigned[]> {
  const rows = await sql<Row>`
    select a.policy_id, a.exceptions, v.version, v.digest, v.document
    from federation_policy_assignment a
    join lateral (select * from federation_policy_version v where v.policy_id = a.policy_id
      order by v.version desc limit 1) v on true
    where a.node_id = ${nodeId} order by a.policy_id for update of a
  `;
  return Promise.all(
    rows.map(async (row): Promise<Assigned> => {
      const held = told.find((item) => item.id === row.policy_id);
      let { exceptions } = row;
      if (held) {
        // Which there are, the node says; what became of them, whoever decided here.
        exceptions = held.exceptions.map(({ rule, at, reason }) => {
          const known = row.exceptions.find((item) => item.rule === rule && item.at === at);
          return known ?? { rule, at, reason, state: "asked", until: null, by: "" };
        });
        await sql`
          update federation_policy_assignment set held_version = ${held.version},
            held_digest = ${held.digest}, results = ${JSON.stringify(held.rules)}::jsonb,
            results_at = now(), exceptions = ${JSON.stringify(exceptions)}::jsonb
          where policy_id = ${row.policy_id} and node_id = ${nodeId}
        `;
      }
      return {
        id: row.policy_id,
        version: Number(row.version),
        digest: row.digest,
        exceptions,
        ...(held?.digest === row.digest
          ? {}
          : { document: await signPolicy(hub.key, row.document) }),
      };
    }),
  );
}

// What the screens show -------------------------------------------------------------------------

export type ShownAssignment = {
  nodeId: string;
  /** Which version the node says it holds; null until it says. */
  held: number | null;
  /** Whether that is the last one, as it was written. */
  current: boolean;
  results: Held["rules"];
  at: number | null;
  exceptions: Exception[];
};
export type ShownPolicy = {
  id: string;
  name: string;
  version: number;
  startsAt: number;
  rules: Values;
  versions: { version: number; by: string; at: number }[];
  assignments: ShownAssignment[];
};

const HISTORY = 20;

export async function listPolicies(sql: Sql): Promise<ShownPolicy[]> {
  const [policies, versions, assignments] = await Promise.all([
    sql<{ id: string; name: string; version: number; document: string; digest: string }>`
      select p.id, p.name, v.version, v.document, v.digest from federation_policy p
      join lateral (select * from federation_policy_version v where v.policy_id = p.id
        order by v.version desc limit 1) v on true
      order by lower(p.name), p.id
    `,
    sql<{ policy_id: string; version: number; published_by: string; published_at: Date }>`
      select policy_id, version, published_by, published_at from (
        select *, row_number() over (partition by policy_id order by version desc) as place
        from federation_policy_version
      ) v where place <= ${HISTORY} order by version desc
    `,
    sql<{
      policy_id: string;
      node_id: string;
      held_version: number | null;
      held_digest: string | null;
      results: Held["rules"] | null;
      results_at: Date | null;
      exceptions: Exception[];
    }>`select * from federation_policy_assignment order by node_id`,
  ]);
  return policies.map((policy) => {
    const document = documentSchema.parse(JSON.parse(policy.document));
    return {
      id: policy.id,
      name: policy.name,
      version: Number(policy.version),
      startsAt: Date.parse(document.startsAt),
      rules: document.rules as Values,
      versions: versions
        .filter((item) => item.policy_id === policy.id)
        .map((item) => ({
          version: Number(item.version),
          by: item.published_by,
          at: +new Date(item.published_at),
        })),
      assignments: assignments
        .filter((item) => item.policy_id === policy.id)
        .map((item) => ({
          nodeId: item.node_id,
          held: item.held_version,
          current: item.held_digest === policy.digest,
          results: item.results ?? [],
          at: item.results_at && +new Date(item.results_at),
          exceptions: item.exceptions,
        })),
    };
  });
}
