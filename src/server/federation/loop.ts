import { onStop } from "../shutdown.ts";

/** What a node and a Hub do by themselves. In standalone none of it is started. */

const NODE_LOOK_MS = 3_000;
const HUB_LOOK_MS = 10_000;
const SWEEP_MS = 10 * 60_000;

const globalRef = globalThis as typeof globalThis & {
  __grafitoFederation__?: ReturnType<typeof setInterval>;
};

/** One turn at a time; what fails is written down and tried again in the next one. */
function every(ms: number, turn: (sweep: boolean) => Promise<void>): void {
  if (globalRef.__grafitoFederation__) return;
  let busy = false;
  let swept = Date.now();
  globalRef.__grafitoFederation__ = setInterval(() => {
    if (busy) return;
    busy = true;
    const sweep = Date.now() - swept >= SWEEP_MS;
    if (sweep) swept = Date.now();
    void turn(sweep)
      .catch((error: unknown) =>
        console.error("[federation]", error instanceof Error ? error.message : "error"),
      )
      .finally(() => {
        busy = false;
      });
  }, ms);
  globalRef.__grafitoFederation__.unref?.();
  onStop(() => clearInterval(globalRef.__grafitoFederation__));
}

/**
 * The connection of a node: every few seconds each replica looks whether it is time to call the
 * Hub, and one of them does it (node.ts, tend). Without a Hub it only looks at an empty row.
 */
export function startNodeLoop(): void {
  every(NODE_LOOK_MS, async (sweep) => {
    const [{ getSql }, { tend }, { APP_VERSION }, { measureReport }] = await Promise.all([
      import("@/lib/db"),
      import("./node.ts"),
      import("@/server/version"),
      import("@/server/measure"),
    ]);
    const sql = await getSql();
    await tend(sql, { software: APP_VERSION, measure: measureReport });
    if (sweep) await (await import("./signing.ts")).sweepNonces(sql);
  });
}

/** The Hub looks at what its nodes said, and at who says nothing (status.ts). */
export function startHubLoop(): void {
  const upSince = Date.now();
  every(HUB_LOOK_MS, async (sweep) => {
    const [{ getSql }, { sweepStatus, watchNodes }] = await Promise.all([
      import("@/lib/db"),
      import("./status.ts"),
    ]);
    const sql = await getSql();
    await watchNodes(sql, { upSince });
    if (!sweep) return;
    await sweepStatus(sql);
    await (await import("./signing.ts")).sweepNonces(sql);
    await (await import("./hub.ts")).sweepInvites(sql);
  });
}
