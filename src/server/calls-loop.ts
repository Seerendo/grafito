import { claimJob } from "@/server/jobs";
import { livekitUrl } from "@/server/livekit";

const EVERY_MS = 30_000;

const globalRef = globalThis as typeof globalThis & {
  __grafitoCalls__?: ReturnType<typeof setInterval>;
};

/** Every half a minute one replica looks after the calls going on (calls.ts) and their recordings. */
export function startCalls(): void {
  if (globalRef.__grafitoCalls__ || !livekitUrl()) return;
  globalRef.__grafitoCalls__ = setInterval(() => {
    void (async () => {
      try {
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        if (!(await claimJob(sql, "calls", EVERY_MS - 5_000))) return;
        const { tendCalls } = await import("@/server/calls");
        await tendCalls(sql).catch((error: unknown) => console.error("[calls]", error));
        const { extensionActive } = await import("@/server/extensions");
        const { tellSoon } = await import("@/server/call-plans");
        if (await extensionActive(sql, "videollamadas"))
          await tellSoon(sql).catch((error: unknown) => console.error("[calls]", error));
        const { tendRecordings } = await import("@/server/call-recordings");
        const { callVault } = await import("@/server/call-storage");
        await tendRecordings(sql, callVault);
      } catch (error) {
        console.error("[calls]", error);
      }
    })();
  }, EVERY_MS);
  globalRef.__grafitoCalls__.unref?.();
}
