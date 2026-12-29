import { subscribe } from "node:diagnostics_channel";
import type { Server } from "node:http";

/**
 * Ending the process on SIGTERM or SIGINT. On the signal the web server (srvx) stops accepting
 * requests, finishes the ones in course and, after SERVER_SHUTDOWN_TIMEOUT seconds (5), cuts the
 * rest; but it leaves the process running, and the background loops and the Postgres and Redis
 * connections kept it alive until Docker or systemd killed it. Once that server is closed there is
 * nothing left to wait for: pending work is in Postgres, and another start picks it up.
 */

/** Room for srvx to cut what is left after its own wait. */
const MARGIN_MS = 3_000;
const IDLE_MS = 200;
/** For the last words to the database, which may be away. */
const LAST_MS = 1_500;

let installed = false;
const letGo = new Set<() => void>();
const last = new Set<() => Promise<unknown>>();

/** Run when asked to stop: answers that never end by themselves would hold the server. */
export function onStop(run: () => void): void {
  letGo.add(run);
}

/** Run once nothing is being answered, right before the process ends. */
export function onExit(run: () => Promise<unknown>): void {
  last.add(run);
}

export function exitWhenStopped(
  end: () => void = () => process.exit(0),
  seconds = Number.parseInt(process.env.SERVER_SHUTDOWN_TIMEOUT ?? "", 10) || 5,
): void {
  if (installed) return;
  installed = true;
  let server: Server | undefined;
  subscribe("http.server.request.start", (message) => {
    server ??= (message as { server?: Server }).server;
  });
  let ending = false;
  const exit = () => {
    if (ending) return;
    ending = true;
    setTimeout(end, LAST_MS);
    void Promise.allSettled([...last].map((run) => run())).then(end);
  };
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    for (const run of letGo) run();
    // Also when no request was seen, or a connection never lets the server close.
    setTimeout(exit, seconds * 1000 + MARGIN_MS);
    if (!server) return;
    const closing = server;
    closing.once("close", exit);
    // A browser or the gateway keeps its connection after the answer: cut each one once it is
    // idle, instead of waiting for srvx to cut them all.
    setInterval(() => closing.closeIdleConnections(), IDLE_MS);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
