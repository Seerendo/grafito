import { randomUUID } from "node:crypto";
import { type NodeAnswer, type Work } from "../../domain/federation/trust-messages.ts";
import { redisConfigured, redisListen, redisPublish } from "../redis.ts";
import { onStop } from "../shutdown.ts";

/**
 * In the memory of the Hub: the requests of the nodes that wait for something to do, and the
 * queries, which are nowhere else. A query reaches the replica that holds the request of its node,
 * and its answer the one where the browser waits, through Redis when there are several. Nothing
 * is kept: messages between replicas are only passed on (Pub/Sub).
 */

const CHANNEL = "grafito:federation";
/** Requests held at once by this process. */
const MOST_HELD = 500;

type Wire = { from: string } & (
  | { say: "wake"; node: string }
  | { say: "ask"; node: string; work: Work }
  | { say: "took"; node: string; id: string }
  | { say: "answer"; node: string; answer: NodeAnswer }
);
type Said = Wire extends infer W ? (W extends Wire ? Omit<W, "from"> : never) : never;

type Held = { wake: (over: boolean) => void };
type Board = {
  id: string;
  held: Map<string, Held>;
  /** Queries not yet taken by their node. */
  queue: Map<string, Map<string, Work>>;
  asking: Map<string, { node: string; done: (answer: NodeAnswer) => void }>;
  listening?: Promise<void>;
};

const globalRef = globalThis as typeof globalThis & { __grafitoSwitchboard__?: Board };
function board(): Board {
  if (globalRef.__grafitoSwitchboard__) return globalRef.__grafitoSwitchboard__;
  const made: Board = {
    id: randomUUID(),
    held: new Map(),
    queue: new Map(),
    asking: new Map(),
  };
  onStop(() => {
    for (const held of made.held.values()) held.wake(true);
  });
  return (globalRef.__grafitoSwitchboard__ = made);
}

function drop(node: string, id: string): void {
  const { queue } = board();
  const waiting = queue.get(node);
  if (waiting?.delete(id) && !waiting.size) queue.delete(node);
}

function heed(said: Said): void {
  const { held, queue, asking } = board();
  if (said.say === "ask") {
    const waiting = queue.get(said.node) ?? new Map<string, Work>();
    queue.set(said.node, waiting.set(said.work.id, said.work));
    const life = Date.parse(said.work.expiresAt) - Date.now();
    setTimeout(() => drop(said.node, said.work.id), Math.max(0, life)).unref?.();
  }
  if (said.say === "ask" || said.say === "wake") held.get(said.node)?.wake(false);
  if (said.say === "took") drop(said.node, said.id);
  if (said.say === "answer") {
    // Only the node that was asked may answer.
    const waits = asking.get(said.answer.id);
    if (waits?.node === said.node) waits.done(said.answer);
  }
}

async function say(said: Said): Promise<void> {
  heed(said);
  if (!redisConfigured()) return;
  await listen();
  await redisPublish(CHANNEL, JSON.stringify({ from: board().id, ...said }));
}

/** Hears the other replicas. While Redis is not there, this one works by itself. */
function listen(): Promise<void> {
  const own = board();
  return (own.listening ??= redisListen(
    CHANNEL,
    (text) => {
      const wire = JSON.parse(text) as Wire;
      if (wire.from !== own.id) heed(wire);
    },
    () => undefined,
  ).catch(() => {
    own.listening = undefined;
  }));
}

/** There is something for this node, or its trust changed. */
export const wake = (node: string) => say({ say: "wake", node });

/**
 * Keeps the request of a node. One for each: a second one ends the first, which may be of a
 * connection that is no longer there. Null when there are too many.
 */
export function hold(node: string, signal?: AbortSignal) {
  void listen();
  const { held } = board();
  const before = held.get(node);
  if (!before && held.size >= MOST_HELD) return null;
  let over = !!signal?.aborted;
  let woken = false;
  let resume = () => {};
  const mine: Held = {
    wake: (end) => {
      over ||= end;
      woken = true;
      resume();
    },
  };
  held.set(node, mine);
  before?.wake(true);
  const gone = () => mine.wake(true);
  signal?.addEventListener("abort", gone);
  return {
    over: () => over,
    /** Until something happens, or some time. */
    async next(ms: number): Promise<void> {
      if (!woken)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          resume = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      woken = false;
    },
    end() {
      signal?.removeEventListener("abort", gone);
      if (held.get(node) === mine) held.delete(node);
    },
  };
}

export const holding = () => board().held.size;

/** The queries that wait for this node, which from here on are in its hands. */
export function takeQueries(node: string, most: number): Work[] {
  const now = Date.now();
  const works = [...(board().queue.get(node)?.values() ?? [])]
    .filter((work) => Date.parse(work.expiresAt) > now)
    .slice(0, most);
  for (const { id } of works) void say({ say: "took", node, id });
  return works;
}

/** Asks a node and waits for what it says. Null: it did not in time, and it is not asked again. */
export async function askNow(node: string, work: Work): Promise<NodeAnswer | null> {
  const { asking } = board();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<NodeAnswer | null>((resolve) => {
      asking.set(work.id, { node, done: resolve });
      timer = setTimeout(() => resolve(null), Math.max(0, Date.parse(work.expiresAt) - Date.now()));
      void say({ say: "ask", node, work });
    });
  } finally {
    clearTimeout(timer);
    asking.delete(work.id);
    drop(node, work.id);
  }
}

/** What a node answered to a query, for whoever waits for it in this replica or in another. */
export const answered = (node: string, answer: NodeAnswer) => say({ say: "answer", node, answer });
