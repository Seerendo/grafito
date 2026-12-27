import { getSql } from "@/lib/db";
import { tendRules } from "./rules.ts";

/** The clock of the rules, apart from the minute of the notices: whoever moves a card sees what comes of it. */
const EVERY_MS = 5_000;
const globalRef = globalThis as typeof globalThis & {
  __grafitoRules__?: ReturnType<typeof setInterval>;
};
let busy = false;

/** Once in each process, and one look at a time. */
export function startRules(): void {
  if (globalRef.__grafitoRules__) return;
  globalRef.__grafitoRules__ = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => tendRules(await getSql()))()
      .catch((error: unknown) => console.error("[rules]", error))
      .finally(() => (busy = false));
  }, EVERY_MS);
  globalRef.__grafitoRules__.unref?.();
}
