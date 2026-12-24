import type { Sql } from "@/lib/db";
import { OPERATIONS } from "../../domain/federation/operations.ts";
import {
  type HubAnswer,
  type NodeAnswer,
  WORK_AT_ONCE,
} from "../../domain/federation/trust-messages.ts";
import type { Action } from "./hub.ts";
import { callHub } from "./hub-client.ts";
import { readIdentity } from "./identity.ts";
import {
  answerQuery,
  cancelReceived,
  type Effects,
  markTold,
  receive,
  runWaiting,
  tellAgain,
  untold,
} from "./inbox.ts";
import { addressOf, ask, hubKeyOf, type LinkRow, type Options, trustHubKey } from "./node.ts";

/**
 * The request a node keeps at its Hub to hear at once what it is asked, and what it answers. The
 * Hub never calls: this is the only way in, and only while something with operations is delegated.
 */

/** The Hub holds it 25 s. */
const POLL_MS = 35_000;
/** Longer than a request that waits and one that answers. */
const LEASE = "60 seconds";
const ASKABLE = [...new Set(Object.values(OPERATIONS).map((item) => item.capability))].join("\n");

async function talk(
  sql: Sql,
  link: LinkRow,
  action: Action,
  payload: Record<string, unknown>,
  options: Options & { signal?: AbortSignal },
): Promise<HubAnswer> {
  const identity = await readIdentity(sql, options.dir);
  if (identity?.state !== "ready") throw new Error("no key");
  const publicKey = await hubKeyOf(sql, link.hub_id);
  const { answer, hubKey } = await ask(
    sql,
    identity,
    { ...addressOf(link), id: link.hub_id, publicKey },
    action,
    payload,
    options.transport ?? callHub,
    action === "poll" ? { timeoutMs: POLL_MS, signal: options.signal } : undefined,
  );
  if (hubKey !== publicKey) await trustHubKey(sql, link.hub_id, hubKey);
  return answer;
}

/** Tells the Hub what it does not know: until it says it has it, it is told again. */
export async function tellHub(
  sql: Sql,
  options: Options = {},
  others: readonly NodeAnswer[] = [],
): Promise<void> {
  const [link] = await sql<LinkRow>`
    select * from federation_link where state in ('active', 'suspended')
  `;
  if (!link) return;
  // One by one: the answer to a query may be as large as a message.
  for (const answer of others) await talk(sql, link, "answers", { answers: [answer] }, options);
  for (;;) {
    const answers = await untold(sql, link.hub_id, WORK_AT_ONCE);
    if (!answers.length) return;
    const { taken } = await talk(sql, link, "answers", { answers }, options);
    await markTold(sql, answers, taken);
    // It does not take them: the trust ended there, and the heartbeat will say so.
    if (!taken.length) return;
  }
}

const globalRef = globalThis as typeof globalThis & { __grafitoInbox__?: Promise<unknown> };

/**
 * Does what may be done and says how it went, apart from the request that waits: something long
 * does not keep the Hub from asking. One at a time in this process; another replica may do others.
 */
export function workNow(sql: Sql, effects: Effects, options: Options = {}): Promise<unknown> {
  const turn = (globalRef.__grafitoInbox__ ?? Promise.resolve())
    .then(async () => {
      await tellHub(sql, options);
      if (await runWaiting(sql, effects)) await tellHub(sql, options);
    })
    // What was not told is told in the next one.
    .catch((error: unknown) =>
      console.error("[federation]", error instanceof Error ? error.name : "error"),
    );
  globalRef.__grafitoInbox__ = turn;
  return turn;
}

/** One request to the Hub, held until there is something. Of several replicas, one has it. */
export async function poll(
  sql: Sql,
  effects: Effects,
  options: Options & { signal?: AbortSignal } = {},
): Promise<"idle" | "again" | "failed"> {
  const owner = crypto.randomUUID();
  const [link] = await sql<LinkRow>`
    update federation_link set poll_owner = ${owner}, poll_until = now() + ${LEASE}::interval
    where state = 'active' and not paused and (poll_until is null or poll_until < now())
      and (exists (select 1 from federation_delegation
          where capability = any(string_to_array(${ASKABLE}, E'\\n'))
            and (expires_at is null or expires_at > now()))
        or exists (select 1 from federation_inbox where told <> state or state = 'acknowledged'))
    returning *
  `;
  if (!link) return "idle";
  try {
    void workNow(sql, effects, options);
    const since = Date.now();
    const turn = await talk(sql, link, "poll", {}, options);
    if (turn.trust !== "active") {
      // The heartbeat takes note of it.
      await sql`update federation_link set next_at = now()`;
      return "idle";
    }
    const answers = [
      ...(await cancelReceived(sql, turn.cancel)),
      ...(await tellAgain(sql, turn.check, "expired")),
    ];
    for (const work of turn.work) {
      const isQuery =
        Object.hasOwn(OPERATIONS, work.operation) &&
        OPERATIONS[work.operation as keyof typeof OPERATIONS].kind === "query";
      const answer = await (isQuery ? answerQuery : receive)(sql, work, effects);
      if (answer) answers.push(answer);
    }
    if (answers.length) await tellHub(sql, options, answers);
    void workNow(sql, effects, options);
    // A Hub that lets go at once with nothing is not asked again at once.
    const something = turn.work.length + turn.cancel.length + turn.check.length;
    return something || Date.now() - since > 1000 ? "again" : "idle";
  } catch (error) {
    if (!options.signal?.aborted)
      console.error("[federation] poll", error instanceof Error ? error.message : "error");
    return "failed";
  } finally {
    await sql`
      update federation_link set poll_owner = null, poll_until = null where poll_owner = ${owner}
    `;
  }
}
