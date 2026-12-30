/** What a module may hold, and what is counted of it. */
export const PARTS = [
  "functions",
  "routes",
  "tools",
  "jobs",
  "windows",
  "notices",
  "permissions",
  "tables",
] as const;
export type Part = (typeof PARTS)[number];

/**
 * A part of Grafito. What it holds is said by name; one that ends in `*` is any name that starts
 * like it.
 *
 * - `functions`: a file (`table` is src/server/table.functions.ts) or one function of it
 *   (`organize/recommendFolder`).
 * - `routes`: an address and everything below it.
 * - `jobs`: what the background work claims, the loops that start it, and each look of a loop.
 * - `windows`: the windows of the desktop, and `place:` for their icons.
 */
export type Module = {
  id: string;
  name: string;
  /** Not something an administrator turns on or off. */
  fixed?: boolean;
  /** It cannot be on without these. */
  needs?: readonly string[];
  /** The one of its family it is shown under; it needs it too. */
  within?: string;
  /**
   * The permission without which nothing of it can be used; of what makes documents, created nor
   * changed, for they are still read. While the module is off nobody has it, an administrator
   * either (server/profile.ts), and so it is gone wherever it is asked for.
   */
  opens?: string;
  /**
   * What it makes are documents, or is of a project: it goes by the organization of where that is,
   * and not by those of whoever looks at it.
   */
  placed?: boolean;
  /**
   * The permission that whoever is in no organization that has the module goes without; `opens`,
   * where there is one. With the module off for all each part says it by itself.
   */
  key?: string;
  /** Addresses that go through it, although what they give is of other modules. */
  over?: readonly string[];
  /**
   * What the door lets through with the module off, because it already answers what is due by
   * itself: nothing to show, how to close what was open, or a setting of the administration.
   */
  answers?: { functions?: readonly string[]; routes?: readonly string[] };
} & { [part in Part]?: readonly string[] };

/** How closely an entry names something: 0 if it does not. */
function closeness(part: Part, entry: string, name: string): number {
  // Naming it whole wins over naming what starts like it.
  if (entry === name) return name.length + 1;
  if (entry.endsWith("*"))
    return name.startsWith(entry.slice(0, -1)) ? Math.max(entry.length - 1, 1) : 0;
  const below = part === "routes" || part === "functions";
  return below && entry !== "/" && name.startsWith(`${entry}/`) ? entry.length : 0;
}

/**
 * The modules something belongs to: one, those that tie, or none. The closest name wins, so
 * `app_link` is of the applications although `app_*` is of the core.
 */
export function holders(modules: readonly Module[], part: Part, name: string): string[] {
  let best = 0;
  let found: string[] = [];
  for (const module of modules) {
    const near = Math.max(0, ...(module[part] ?? []).map((entry) => closeness(part, entry, name)));
    if (near === 0 || near < best) continue;
    if (near > best) found = [];
    best = near;
    found.push(module.id);
  }
  return found;
}
