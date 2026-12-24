import type { Sql } from "@/lib/db";
import type { Capability } from "../../domain/federation/capabilities.ts";
import {
  type CommandName,
  type CommandResult,
  ended,
  follows,
  INPUT_BYTES,
  type InputOf,
  operation,
  OPERATION_VERSION,
  type OperationName,
  type OperationState,
  type OutputOf,
  type QueryName,
  RESULT_BYTES,
} from "../../domain/federation/operations.ts";
import {
  type NodeAnswer,
  type RemoteActor,
  WORK_AT_ONCE,
  type Work,
} from "../../domain/federation/trust-messages.ts";
import type { TrustState } from "../../domain/federation/trust.ts";
import { recordFederationEvent } from "./events.ts";
import type { Outcome } from "./hub.ts";
import { answered, askNow, hold, takeQueries, wake } from "./switchboard.ts";

/**
 * What the Hub asks of its nodes (operations.ts of the domain). A command waits in a table until
 * the node calls; a query, in memory, for whoever has it on screen. The node decides on both from
 * its own tables: what is checked here only saves asking for what it would refuse.
 */

export const QUERY_MS = 30_000;
/** How long a command may wait, for the node to call and for somebody there to approve it. */
const COMMAND_DAYS = 7;
const MOST_WAITING = 200;
const KEPT_DAYS = 90;
/** Without word of it, it is said again. */
const AGAIN = "60 seconds";
const HOLD_MS = 25_000;
/** Without Redis, another replica cannot wake this one. */
const LOOK_MS = 5_000;

const OPEN_NODE = "Esa instancia no está activa.";

// Who may ask -----------------------------------------------------------------------------------

/** Who asks. An administrator of the Hub needs no assignment. */
export type Asker = RemoteActor & { everything: boolean };

export async function mayAsk(
  sql: Sql,
  who: Pick<Asker, "id" | "everything">,
  nodeId: string,
  capability: Capability,
): Promise<boolean> {
  if (who.everything) return true;
  const rows = await sql`
    select 1 from federation_operator
    where user_id = ${who.id} and node_id = ${nodeId} and capability = ${capability}
  `;
  return rows.length > 0;
}

export type Operator = { userId: string; name: string; nodeId: string; capabilities: string[] };

export async function listOperators(sql: Sql, userId: string | null = null): Promise<Operator[]> {
  const rows = await sql<{ user_id: string; name: string; node_id: string; capability: string }>`
    select o.user_id, u.name, o.node_id, o.capability from federation_operator o
    join "user" u on u.id = o.user_id
    where ${userId}::text is null or o.user_id = ${userId}
    order by lower(u.name), o.user_id, o.node_id, o.capability
  `;
  const found = new Map<string, Operator>();
  for (const row of rows) {
    const key = `${row.user_id}\n${row.node_id}`;
    const item = found.get(key) ?? {
      userId: row.user_id,
      name: row.name,
      nodeId: row.node_id,
      capabilities: [],
    };
    item.capabilities.push(row.capability);
    found.set(key, item);
  }
  return [...found.values()];
}

/** What a person may ask one node for, all of it at once. Nothing takes them out. */
export async function setOperator(
  sql: Sql,
  actor: { name: string },
  input: { userId: string; nodeId: string; capabilities: Capability[] },
): Promise<Outcome> {
  const { userId, nodeId } = input;
  const wanted = [...new Set(input.capabilities)];
  const known = await sql.transaction(async (tx) => {
    const [found] = await tx<{ ok: boolean }>`
      select exists(select 1 from "user" where id = ${userId})
        and exists(select 1 from federation_node where id = ${nodeId}) as ok
    `;
    if (!found?.ok) return false;
    await tx`delete from federation_operator where user_id = ${userId} and node_id = ${nodeId}`;
    for (const capability of wanted)
      await tx`
        insert into federation_operator (user_id, node_id, capability, granted_by)
        values (${userId}, ${nodeId}, ${capability}, ${actor.name})
      `;
    // What they asked for and did not leave yet goes with it.
    await tx`
      update federation_operation set state = 'cancelled', ended_at = now(), input = null
      where asked_by = ${userId} and node_id = ${nodeId} and state = 'pending'
        and capability <> all(string_to_array(${wanted.join("\n")}, E'\\n'))
    `;
    return true;
  });
  if (!known) return { ok: false, error: "Esa persona o esa instancia ya no está." };
  await recordFederationEvent(sql, {
    targetId: nodeId,
    actor: actor.name,
    operation: "operator.set",
    resource: userId,
    reason: wanted.map((item) => item.replace("federation.", "")).join(" "),
    outcome: "ok",
  });
  return { ok: true };
}

// Asking ----------------------------------------------------------------------------------------

type Prepared = { capability: Capability; input: unknown };

async function prepare(
  sql: Sql,
  who: Asker,
  nodeId: string,
  name: OperationName,
  input: unknown,
): Promise<{ ok: false; error: string } | ({ ok: true } & Prepared)> {
  const wanted = operation(name)!;
  const parsed = wanted.input.safeParse(input);
  if (!parsed.success || JSON.stringify(parsed.data).length > INPUT_BYTES)
    return { ok: false, error: "Hay datos que no son válidos." };
  if (!(await mayAsk(sql, who, nodeId, wanted.capability)))
    return { ok: false, error: "No tienes asignado ese permiso en esa instancia." };
  const [node] = await sql<{ trust: TrustState; delegated: boolean }>`
    select trust, exists(
      select 1 from jsonb_array_elements(delegation) d
      where d->>'capability' = ${wanted.capability}
    ) as delegated
    from federation_node where id = ${nodeId}
  `;
  if (node?.trust !== "active") return { ok: false, error: OPEN_NODE };
  if (!node.delegated) return { ok: false, error: explainRefusal("capability_not_delegated") };
  return { ok: true, capability: wanted.capability, input: parsed.data };
}

const personOf = ({ id, name, secondFactor }: Asker): RemoteActor => ({ id, name, secondFactor });

/** Asks and waits. What comes back goes to the screen and is not written anywhere. */
export async function askQuery<N extends QueryName>(
  sql: Sql,
  who: Asker,
  nodeId: string,
  name: N,
  input: InputOf<N>,
  waitMs = QUERY_MS,
): Promise<Outcome<{ data: OutputOf<N>; at: number }>> {
  const ready = await prepare(sql, who, nodeId, name, input);
  if (!ready.ok) return ready;
  const work: Work = {
    id: crypto.randomUUID(),
    correlationId: crypto.randomUUID(),
    operation: name,
    version: OPERATION_VERSION,
    expiresAt: new Date(Date.now() + waitMs).toISOString(),
    actor: personOf(who),
    input: ready.input as Record<string, unknown>,
  };
  const answer = await askNow(nodeId, work);
  const read =
    answer?.state === "succeeded" ? operation(name)!.output.safeParse(answer.result) : null;
  const rows = (read?.data as { rows?: unknown[] } | undefined)?.rows?.length ?? 0;
  await recordFederationEvent(sql, {
    correlationId: work.correlationId,
    targetId: nodeId,
    actor: who.name,
    operation: name,
    capability: ready.capability,
    outcome: read?.success ? "ok" : answer?.state === "rejected" ? "denied" : "error",
    reason: read?.success ? `${rows} rows` : (answer?.code ?? "timeout"),
  });
  if (!answer) return { ok: false, error: "La instancia no respondió. Vuelve a intentarlo." };
  if (!read) return { ok: false, error: answer.message || explainRefusal(answer.code) };
  if (!read.success)
    return { ok: false, error: "La instancia dio una respuesta que no se entiende." };
  return { ok: true, data: read.data as OutputOf<N>, at: Date.now() };
}

/** `subject`: what it is about, as whoever asks saw it, for the list. */
export async function askCommand<N extends CommandName>(
  sql: Sql,
  who: Asker,
  nodeId: string,
  name: N,
  input: InputOf<N>,
  subject = "",
): Promise<Outcome<{ id: string }>> {
  const ready = await prepare(sql, who, nodeId, name, input);
  if (!ready.ok) return ready;
  const id = crypto.randomUUID();
  const correlationId = crypto.randomUUID();
  const [saved] = await sql`
    insert into federation_operation (id, correlation_id, node_id, operation, version, capability,
      input, subject, asked_by, actor_id, actor_name, second_factor, expires_at)
    select ${id}, ${correlationId}, ${nodeId}, ${name}, ${OPERATION_VERSION}, ${ready.capability},
      ${JSON.stringify(ready.input)}::jsonb, ${subject.slice(0, 120)}, ${who.id}, ${who.id},
      ${who.name}, ${who.secondFactor}, now() + ${`${COMMAND_DAYS} days`}::interval
    where (select count(*) from federation_operation
      where node_id = ${nodeId} and ended_at is null) < ${MOST_WAITING}
    returning id
  `;
  if (!saved) return { ok: false, error: "Esa instancia ya tiene demasiadas órdenes en espera." };
  await recordFederationEvent(sql, {
    correlationId,
    targetId: nodeId,
    actor: who.name,
    operation: name,
    capability: ready.capability,
    resource: resourceOf(ready.input),
    outcome: "ok",
    reason: "asked",
  });
  await wake(nodeId);
  return { ok: true, id };
}

/** The ids an operation is about, and nothing that was written in it. */
export function resourceOf(input: unknown): string {
  return Object.entries(input as Record<string, unknown>)
    .filter(([key, value]) => key.endsWith("Id") && typeof value === "string")
    .map(([, value]) => value)
    .join(" ");
}

/** Out at once if it did not leave; if it did, the node says whether it was in time. */
export async function cancelCommand(sql: Sql, who: Asker, id: string): Promise<Outcome> {
  const [row] = await sql<{ node_id: string; state: OperationState; correlation_id: string }>`
    update federation_operation set
      state = case when state = 'pending' then 'cancelled' else state end,
      ended_at = case when state = 'pending' then now() end,
      input = case when state = 'pending' then null else input end,
      cancelling = state <> 'pending', sent_at = case when state = 'pending' then sent_at end
    where id = ${id} and (asked_by = ${who.id} or ${who.everything})
      and state in ('pending', 'dispatched', 'acknowledged', 'awaiting_approval')
    returning node_id, state, correlation_id
  `;
  if (!row) return { ok: false, error: "Esa orden ya no se puede cancelar." };
  await recordFederationEvent(sql, {
    correlationId: row.correlation_id,
    targetId: row.node_id,
    actor: who.name,
    operation: "operation.cancel",
    resource: id,
    outcome: "ok",
  });
  if (row.state !== "cancelled") await wake(row.node_id);
  return { ok: true };
}

// The node calls --------------------------------------------------------------------------------

type Turn = { trust: TrustState; work: Work[]; cancel: string[]; check: string[] };

/** What there is for a node now. The queries come out of memory last, once nothing can fail. */
async function collect(sql: Sql, nodeId: string): Promise<Turn> {
  const turn = await sql.transaction(async (tx): Promise<Turn> => {
    const [node] = await tx<{ trust: TrustState }>`
      select trust from federation_node where id = ${nodeId} for share
    `;
    const none: Turn = { trust: node?.trust ?? "revoked", work: [], cancel: [], check: [] };
    if (none.trust !== "active") return none;
    const due = `node_id = $1 and (sent_at is null or sent_at < now() - interval '${AGAIN}')`;
    const cancel = await tx.query<{ id: string }>(
      `update federation_operation set sent_at = now()
       where ${due} and cancelling and ended_at is null returning id`,
      [nodeId],
    );
    const check = await tx.query<{ id: string }>(
      `update federation_operation set sent_at = now()
       where id in (select id from federation_operation where ${due} and not cancelling
         and (state in ('acknowledged', 'running') or (state = 'unknown' and code = '')
           or (state = 'awaiting_approval' and expires_at < now()))
         and created_at > now() - interval '${KEPT_DAYS} days' limit 100)
       returning id`,
      [nodeId],
    );
    const rows = await tx.query<{
      id: string;
      correlation_id: string;
      operation: string;
      version: number;
      expires_at: Date | string;
      actor_id: string;
      actor_name: string;
      second_factor: boolean;
      input: Record<string, unknown>;
    }>(
      `update federation_operation set state = 'dispatched', sent_at = now(), attempts = attempts + 1
       where id in (select id from federation_operation where ${due} and not cancelling
         and state in ('pending', 'dispatched') and ended_at is null and expires_at > now()
         and asked_by is not null
         order by created_at limit ${WORK_AT_ONCE} for update skip locked)
       returning *`,
      [nodeId],
    );
    return {
      trust: none.trust,
      cancel: cancel.map((row) => row.id),
      check: check.map((row) => row.id),
      work: rows.map((row) => ({
        id: row.id,
        correlationId: row.correlation_id,
        operation: row.operation,
        version: Number(row.version),
        expiresAt: new Date(row.expires_at).toISOString(),
        actor: { id: row.actor_id, name: row.actor_name, secondFactor: row.second_factor },
        input: row.input,
      })),
    };
  });
  if (turn.trust === "active")
    turn.work.push(...takeQueries(nodeId, WORK_AT_ONCE - turn.work.length));
  return turn;
}

/** Holds the request of a node until there is something for it. Null: too many are held. */
export async function waitForWork(
  sql: Sql,
  nodeId: string,
  { holdMs = HOLD_MS, signal }: { holdMs?: number; signal?: AbortSignal } = {},
): Promise<Turn | null> {
  const until = Date.now() + holdMs;
  // Before looking: what arrives in between wakes it.
  const held = hold(nodeId, signal);
  if (!held) return null;
  try {
    for (;;) {
      if (held.over()) return { trust: "active", work: [], cancel: [], check: [] };
      const turn = await collect(sql, nodeId);
      const left = until - Date.now();
      const found = turn.work.length + turn.cancel.length + turn.check.length;
      if (found || turn.trust !== "active" || left <= 0) return turn;
      await held.next(Math.min(left, LOOK_MS));
    }
  } finally {
    held.end();
  }
}

/** What a node says of its operations. Returns those the Hub has now, for it to stop telling. */
export async function takeAnswers(
  sql: Sql,
  nodeId: string,
  answers: readonly NodeAnswer[],
): Promise<string[]> {
  for (const answer of answers) {
    const known = await saveAnswer(sql, nodeId, answer);
    if (!known) await answered(nodeId, answer);
  }
  return answers.map((answer) => answer.id);
}

async function saveAnswer(sql: Sql, nodeId: string, answer: NodeAnswer): Promise<boolean> {
  const saved = await sql.transaction(async (tx) => {
    const [row] = await tx<{
      state: OperationState;
      operation: string;
      capability: string;
      correlation_id: string;
      actor_name: string;
    }>`
      select state, operation, capability, correlation_id, actor_name from federation_operation
      where id = ${answer.id} and node_id = ${nodeId} for update
    `;
    if (!row) return null;
    // Cut there too: with its word for it, it is not asked again.
    const cut = row.state === "unknown" && answer.state === "unknown";
    if (!cut && !follows(row.state, answer.state)) return { row, moved: false };
    const over = ended(answer.state);
    const closed = over || answer.state === "unknown";
    await tx`
      update federation_operation set state = ${answer.state}, code = ${answer.code},
        message = ${answer.message}, result = ${resultOf(row.operation, answer)}::jsonb,
        input = case when ${over} then null else input end,
        cancelling = cancelling and not ${over}, sent_at = now(),
        ended_at = case when ${closed} then now() end
      where id = ${answer.id}
    `;
    return { row, moved: closed };
  });
  if (saved?.moved)
    await recordFederationEvent(sql, {
      correlationId: saved.row.correlation_id,
      sourceId: nodeId,
      actor: saved.row.actor_name,
      operation: saved.row.operation,
      capability: saved.row.capability,
      resource: answer.id,
      outcome:
        answer.state === "succeeded" ? "ok" : answer.state === "rejected" ? "denied" : "error",
      reason: answer.code || answer.state,
    });
  return !!saved;
}

/** Only what the registry says a command may answer, and not more than fits. */
function resultOf(name: string, answer: NodeAnswer): string | null {
  const read = operation(name)?.output.safeParse(answer.result ?? {});
  const text = read?.success ? JSON.stringify(read.data) : "";
  return text && text.length <= RESULT_BYTES ? text : null;
}

/** The trust ended: nothing leaves any more, and of what did nobody will say how it went. */
export async function closeOperations(sql: Sql, nodeId: string): Promise<void> {
  await sql`
    update federation_operation set
      state = case when state = 'pending' then 'cancelled' else 'unknown' end,
      ended_at = now(), input = null, cancelling = false
    where node_id = ${nodeId} and ended_at is null
  `;
  await sql`delete from federation_operator where node_id = ${nodeId}`;
}

/** Time passes: what never left expires, and of what left the node will have to tell. */
export async function sweepOperations(sql: Sql): Promise<void> {
  await sql`
    update federation_operation set state = 'expired', ended_at = now(), input = null
    where state = 'pending' and expires_at < now()
  `;
  await sql`
    update federation_operation set state = 'cancelled', ended_at = now(), input = null
    where state = 'pending' and asked_by is null
  `;
  await sql`
    update federation_operation set state = 'unknown', ended_at = now(), input = null
    where ended_at is null and state <> 'pending'
      and expires_at < now() - interval '1 hour'
  `;
  await sql`
    delete from federation_operation where ended_at < now() - ${`${KEPT_DAYS} days`}::interval
  `;
}

// What the screens show -------------------------------------------------------------------------

export type ShownOperation = {
  id: string;
  nodeId: string;
  operation: string;
  subject: string;
  actor: string;
  state: OperationState;
  code: string;
  message: string;
  result: CommandResult | null;
  cancelling: boolean;
  at: number;
  expiresAt: number;
  endedAt: number | null;
};

const SHOWN = 100;

/** The latest, all of them or those somebody asked for. */
export async function listOperations(
  sql: Sql,
  userId: string | null = null,
): Promise<ShownOperation[]> {
  const rows = await sql<{
    id: string;
    node_id: string;
    operation: string;
    subject: string;
    actor_name: string;
    state: OperationState;
    code: string;
    message: string;
    result: CommandResult | null;
    cancelling: boolean;
    created_at: Date;
    expires_at: Date;
    ended_at: Date | null;
  }>`
    select * from federation_operation where ${userId}::text is null or asked_by = ${userId}
    order by created_at desc limit ${SHOWN}
  `;
  return rows.map((row) => ({
    id: row.id,
    nodeId: row.node_id,
    operation: row.operation,
    subject: row.subject,
    actor: row.actor_name,
    state: row.state,
    code: row.code,
    message: row.message || (row.code ? explainRefusal(row.code) : ""),
    result: row.result,
    cancelling: row.cancelling,
    at: +new Date(row.created_at),
    expiresAt: +new Date(row.expires_at),
    endedAt: row.ended_at ? +new Date(row.ended_at) : null,
  }));
}

/** Why a node did not do it, when it did not say it with words of its own. */
export function explainRefusal(code: string): string {
  return (
    {
      capability_not_delegated: "Esa instancia no delega ese permiso.",
      out_of_scope: "Está fuera de las organizaciones que esa instancia delega.",
      above_ceiling:
        "Ninguna orden de otra instancia puede tocar a administradores ni sus permisos.",
      unsupported_operation: "Esa instancia tiene una versión que no conoce esta orden.",
      declined: "El administrador de la instancia no lo aprobó.",
      precondition_failed: "Cambió desde que se pidió. Míralo otra vez y repite.",
      too_large: "La respuesta es demasiado grande. Busca algo más concreto.",
      suspended: "La instancia suspendió al Hub.",
    }[code] ?? "La instancia no pudo hacerlo."
  );
}
