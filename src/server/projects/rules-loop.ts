import { getSql, type Sql } from "@/lib/db";
import { tendDesk } from "../desk/loop.ts";
import { tendImports } from "../imports/engine.ts";
import { tendRules } from "./rules.ts";
import { tendHooks } from "./work-hooks.ts";

/** The clock of the rules, apart from the minute of the notices: whoever moves a card sees what comes of it. */
const EVERY_MS = 5_000;
const globalRef = globalThis as typeof globalThis & {
  __grafitoRules__?: ReturnType<typeof setInterval>;
};

/** One look at a time in each process. */
function alone(name: string, look: (sql: Sql) => Promise<void>): () => void {
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    void (async () => look(await getSql()))()
      .catch((error: unknown) => console.error(`[${name}]`, error))
      .finally(() => (busy = false));
  };
}

/** Once in each process. What is sent outside goes apart: a slow answer does not hold the rules. */
export function startRules(): void {
  if (globalRef.__grafitoRules__) return;
  const looks = [
    alone("rules", tendRules),
    alone("webhooks", tendHooks),
    alone("desk", tendDesk),
    alone("imports", tendImports),
  ];
  globalRef.__grafitoRules__ = setInterval(() => looks.forEach((look) => look()), EVERY_MS);
  globalRef.__grafitoRules__.unref?.();
}
