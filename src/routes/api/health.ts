import { createFileRoute } from "@tanstack/react-router";
import { json } from "@/server/api";

/** How long one database check answers for: anonymous callers share it. */
const FRESH_MS = 5_000;
/** A check that takes longer than this counts as down. */
const CHECK_MS = 3_000;

let last: { at: number; ok: boolean } | null = null;
let running: Promise<boolean> | null = null;

async function databaseUp(): Promise<boolean> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health check timed out")), CHECK_MS);
  });
  try {
    await Promise.race([sql`select 1`, late]);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/** At most one database check every FRESH_MS, however many requests arrive. */
function healthy(): Promise<boolean> {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.ok);
  running ??= databaseUp()
    .catch(() => false)
    .then((ok) => {
      last = { at: Date.now(), ok };
      running = null;
      return ok;
    });
  return running;
}

/**
 * GET /api/health answers 200 while the server runs and reaches its database, 503 otherwise.
 * Container health checks call it (docker-compose.yml), so it needs no session, says nothing
 * about the installation, and shares one database check among all callers for a few seconds,
 * so anonymous requests through the gateway cannot load the connection pool.
 */
export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () =>
        (await healthy()) ? json({ status: "ok" }) : json({ status: "unavailable" }, 503),
    },
  },
});
