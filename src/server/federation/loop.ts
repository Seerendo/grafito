import { onStop } from "../shutdown.ts";
import { waitAfter } from "./node.ts";

/** What a node and a Hub do by themselves. In standalone none of it is started. */

const NODE_LOOK_MS = 3_000;
const HUB_LOOK_MS = 10_000;
const SWEEP_MS = 10 * 60_000;
/** Policies start and exceptions end by themselves: looked at every so many turns. */
const POLICY_TURNS = 10;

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
  let turns = 0;
  every(NODE_LOOK_MS, async (sweep) => {
    const [
      { getSql },
      { tend },
      { APP_VERSION, dataVersion },
      { measureReport },
      { policyEffects },
      { enforce },
      { endVisits, sweepPeople },
      { peopleEffects },
      { tendPlan },
    ] = await Promise.all([
      import("@/lib/db"),
      import("./node.ts"),
      import("@/server/version"),
      import("@/server/measure"),
      import("@/server/policy"),
      import("./received.ts"),
      import("./peers.ts"),
      import("@/server/visits"),
      import("./updates.ts"),
    ]);
    const sql = await getSql();
    if (turns++ % POLICY_TURNS === 0) {
      await enforce(sql, policyEffects);
      await endVisits(sql, peopleEffects);
      await tendPlan(sql, APP_VERSION);
    }
    await tend(sql, {
      software: APP_VERSION,
      data: await dataVersion(sql),
      measure: measureReport,
      policies: policyEffects,
      people: peopleEffects,
    });
    if (!sweep) return;
    await sweepPeople(sql);
    await (await import("./signing.ts")).sweepNonces(sql);
    await (await import("./inbox.ts")).sweepInbox(sql);
  });
}

/** Between one request and the next. It keeps no process alive. */
const rest = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * The request of a node that waits at its Hub for something to do (poll.ts). As soon as one ends
 * there is another, in the replica that gets it; the rest look now and then.
 */
export function startPolling(): void {
  const stop = new AbortController();
  onStop(() => stop.abort());
  void (async () => {
    let failures = 0;
    while (!stop.signal.aborted) {
      let wait = NODE_LOOK_MS;
      try {
        const [{ getSql }, { poll }, { remoteEffects }] = await Promise.all([
          import("@/lib/db"),
          import("./poll.ts"),
          import("@/server/remote"),
        ]);
        const polled = await poll(await getSql(), remoteEffects, { signal: stop.signal });
        failures = polled === "failed" ? failures + 1 : 0;
        if (polled === "again") wait = 0;
        if (failures) wait = Math.max(wait, waitAfter(failures) * 1000);
      } catch (error) {
        console.error("[federation]", error instanceof Error ? error.message : "error");
      }
      await rest(wait, stop.signal);
    }
  })();
}

/** The Hub looks at what its nodes said, and at who says nothing (status.ts). */
export function startHubLoop(): void {
  const upSince = Date.now();
  every(HUB_LOOK_MS, async (sweep) => {
    const [
      { getSql },
      { sweepStatus, watchNodes },
      { sweepPeople, tendOwnPeople },
      { peopleEffects },
    ] = await Promise.all([
      import("@/lib/db"),
      import("./status.ts"),
      import("./peers.ts"),
      import("@/server/visits"),
    ]);
    const sql = await getSql();
    await watchNodes(sql, { upSince });
    await tendOwnPeople(sql, peopleEffects);
    if (!sweep) return;
    await (
      await import("./releases.ts")
    ).lookForReleases(sql, (await import("@/server/version")).APP_VERSION);
    await sweepPeople(sql);
    await (await import("./introductions.ts")).sweepPost(sql);
    await sweepStatus(sql);
    await (await import("./signing.ts")).sweepNonces(sql);
    await (await import("./hub.ts")).sweepInvites(sql);
    await (await import("./asking.ts")).sweepOperations(sql);
  });
}
