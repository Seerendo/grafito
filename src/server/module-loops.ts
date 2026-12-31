import { getSql } from "@/lib/db";
import { moduleOn } from "./switches";

/**
 * The background work of the modules. Its code is not even read until one of them is on, so what
 * a module costs while it is off is nothing, however many there are: one look here for all those
 * that wait, which goes away with the last of them. Turned off later, a loop goes on ticking and
 * does nothing (the switch is in memory) until the process starts again.
 */
export type ModuleLoop = {
  of: string;
  start: () => Promise<unknown>;
  /** What was left half done and has to be ended with the module off too. */
  left?: () => Promise<boolean>;
};

const LOOK_MS = 5_000;
const globalRef = globalThis as typeof globalThis & {
  __grafitoModules__?: ReturnType<typeof setInterval>;
};

/** Starts those whose module is on, and gives back the ones that go on waiting. */
export async function begin(waiting: readonly ModuleLoop[]): Promise<ModuleLoop[]> {
  const sql = await getSql();
  const rest: ModuleLoop[] = [];
  for (const loop of waiting) {
    if ((await moduleOn(sql, loop.of)) || (await loop.left?.())) await loop.start();
    else rest.push(loop);
  }
  return rest;
}

/** Once in each process. */
export async function tendModules(loops: readonly ModuleLoop[]): Promise<void> {
  if (globalRef.__grafitoModules__) return;
  let waiting = [...loops];
  let busy = false;
  const look = async () => {
    if (busy) return;
    busy = true;
    try {
      // What was half done is only asked about at the start.
      waiting = (await begin(waiting)).map((loop) => ({ ...loop, left: undefined }));
      if (!waiting.length) clearInterval(globalRef.__grafitoModules__);
    } catch (error) {
      console.error("[modules]", error instanceof Error ? error.message : "error");
    } finally {
      busy = false;
    }
  };
  globalRef.__grafitoModules__ = setInterval(() => void look(), LOOK_MS);
  globalRef.__grafitoModules__.unref?.();
  await look();
}
