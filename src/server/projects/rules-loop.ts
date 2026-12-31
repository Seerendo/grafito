import { getSql, type Sql } from "@/lib/db";
import { moduleOn } from "../switches.ts";

/** The clock of the rules, apart from the minute of the notices: whoever moves a card sees what comes of it. */
const EVERY_MS = 5_000;
const globalRef = globalThis as typeof globalThis & {
  __grafitoRules__?: ReturnType<typeof setInterval>;
};

type Look = (sql: Sql) => Promise<void>;
/** One look at a time in each process, whose code is read once its module is on. */
function alone(name: string, module: string, load: () => Promise<Look>): () => void {
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    void (async () => {
      const sql = await getSql();
      if (await moduleOn(sql, module)) await (await load())(sql);
    })()
      .catch((error: unknown) => console.error(`[${name}]`, error))
      .finally(() => (busy = false));
  };
}

/** Once in each process. What is sent outside goes apart: a slow answer does not hold the rules. */
export function startRules(): void {
  if (globalRef.__grafitoRules__) return;
  const looks = [
    alone("rules", "proyectos", async () => (await import("./rules.ts")).tendRules),
    alone("webhooks", "proyectos", async () => (await import("./work-hooks.ts")).tendHooks),
    alone("desk", "mesa", async () => (await import("../desk/loop.ts")).tendDesk),
    alone("imports", "proyectos", async () => (await import("../imports/engine.ts")).tendImports),
  ];
  globalRef.__grafitoRules__ = setInterval(() => looks.forEach((look) => look()), EVERY_MS);
  globalRef.__grafitoRules__.unref?.();
}
