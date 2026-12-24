import { onStop } from "../shutdown.ts";

/**
 * The connection of a node: every few seconds each replica looks whether it is time to call the
 * Hub, and one of them does it (node.ts, tend). Without a Hub it only looks at an empty row.
 */

const LOOK_MS = 3_000;
const SWEEP_MS = 10 * 60_000;

const globalRef = globalThis as typeof globalThis & {
  __grafitoFederation__?: ReturnType<typeof setInterval>;
};

export function startNodeLoop(): void {
  if (globalRef.__grafitoFederation__) return;
  let busy = false;
  let swept = Date.now();
  globalRef.__grafitoFederation__ = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      const [{ getSql }, { tend }, { APP_VERSION }] = await Promise.all([
        import("@/lib/db"),
        import("./node.ts"),
        import("@/server/version"),
      ]);
      const sql = await getSql();
      await tend(sql, { software: APP_VERSION });
      if (Date.now() - swept < SWEEP_MS) return;
      swept = Date.now();
      await (await import("./signing.ts")).sweepNonces(sql);
    })()
      .catch((error: unknown) =>
        console.error("[federation]", error instanceof Error ? error.message : "error"),
      )
      .finally(() => {
        busy = false;
      });
  }, LOOK_MS);
  globalRef.__grafitoFederation__.unref?.();
  onStop(() => clearInterval(globalRef.__grafitoFederation__));
}
