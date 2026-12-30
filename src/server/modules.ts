import { MODULES } from "@/domain/modules/catalog";
import { holders, type Module, type Part } from "@/domain/modules/module";
import { MODULE_OFF, moduleOn } from "@/server/switches";

export { MODULE_OFF, moduleOn } from "@/server/switches";

/**
 * The one door of the modules (docs/MODULES-DESIGN.md): what is of one that is off is refused
 * here, before it runs, and not one by one. What is said by an administrator counts, not whether
 * a service answers: with it away each part says what it can still do.
 */

const byId = new Map(MODULES.map((module) => [module.id, module]));
const found = new Map<string, Module | null>();

/** The module something is of; the same names are asked for again and again. */
export function moduleOf(part: Part, name: string): Module | null {
  const key = `${part} ${name}`;
  let module = found.get(key);
  if (module === undefined) {
    module = byId.get(holders(MODULES, part, name)[0] ?? "") ?? null;
    // The addresses come from outside: they do not fill the memory.
    if (found.size > 5_000) found.clear();
    found.set(key, module);
  }
  return module;
}

/** The modules an address goes through, besides the one it is of. */
const passes = MODULES.filter((module) => module.over).map((module): Module => ({
  id: module.id,
  name: "",
  routes: module.over!,
}));

async function closed(part: "functions" | "routes", name: string): Promise<boolean> {
  if (part === "routes")
    for (const id of holders(passes, part, name)) {
      const { getSql } = await import("@/lib/db");
      if (!(await moduleOn(await getSql(), id))) return true;
    }
  const module = moduleOf(part, name);
  if (!module || module.fixed) return false;
  const itself: Module = { id: module.id, name: "", [part]: module.answers?.[part] };
  if (holders([itself], part, name).length) return false;
  const { getSql } = await import("@/lib/db");
  return !(await moduleOn(await getSql(), module.id));
}

/** What a server function answers instead of running: as the ones that say no by themselves. */
export async function functionRefusal(filename: string, name: string) {
  const file = /([^/\\]+)\.functions\.ts$/.exec(filename)?.[1];
  if (!file || !(await closed("functions", `${file}/${name}`))) return null;
  return {
    ok: false as const,
    off: true as const,
    error: MODULE_OFF,
    code: "forbidden",
    fields: [],
  };
}

/**
 * The same for the addresses programs call. The pages are not refused: they open Grafito, or say
 * by themselves that what they show is not there.
 */
const FOR_PROGRAMS = new Set(["api", "dav", "wopi"]);

export async function pathRefusal(pathname: string): Promise<Response | null> {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Not an address of anything: whoever answers says so.
  }
  const parts = path.split("/").filter(Boolean);
  if (!FOR_PROGRAMS.has(parts[0] ?? "") || !(await closed("routes", `/${parts.join("/")}`)))
    return null;
  return Response.json(
    { error: MODULE_OFF, code: "module_off" },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}
