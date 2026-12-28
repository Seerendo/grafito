import { subtreeIds } from "./hierarchy.ts";

/** Hierarchical organizations; null parentId denotes a root. */
export type Org = { id: string; name: string; parentId: string | null };

/** The organization and all descendants. */
export function orgSubtree(orgs: readonly Org[], id: string): Set<string> {
  return subtreeIds(orgs, id);
}

/** Example breadcrumb: Company › Sales › North. */
function breadcrumb(byId: ReadonlyMap<string, Org>, id: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return names.join(" › ");
}

/** Every organization with its breadcrumb, in one go: a list of them may be thousands long. */
export function withPaths<T extends Org>(orgs: readonly T[]): (T & { path: string })[] {
  const byId = new Map<string, Org>(orgs.map((org) => [org.id, org]));
  return orgs.map((org) => ({ ...org, path: breadcrumb(byId, org.id) }));
}

/**
 * Every organization with its breadcrumb, each one followed by those inside it, siblings by
 * name.
 */
export function orgTree<T extends Org>(orgs: readonly T[]): (T & { path: string })[] {
  const order = new Intl.Collator("es");
  const inside = new Map<string | null, T[]>();
  for (const org of orgs) {
    const list = inside.get(org.parentId);
    if (list) list.push(org);
    else inside.set(org.parentId, [org]);
  }
  // Last in, first out: the first by name goes in last.
  const below = (parentId: string | null, path: string) =>
    (inside.get(parentId) ?? [])
      .sort((a, b) => order.compare(b.name, a.name))
      .map((org) => ({ ...org, path: path ? `${path} › ${org.name}` : org.name }));
  const out: (T & { path: string })[] = [];
  const pending = below(null, "");
  for (let org = pending.pop(); org; org = pending.pop()) {
    out.push(org);
    pending.push(...below(org.id, org.path));
  }
  return out;
}

/**
 * How to draw some rows of a tree in its order: indented under their parent when it is among
 * them, and with their whole path when it is not (the rest of a page, or a search).
 */
export function treeRows<T extends Org & { path: string }>(
  rows: readonly T[],
): { row: T; depth: number; label: string }[] {
  const depths = new Map<string, number>();
  return rows.map((row) => {
    const above = row.parentId === null ? -1 : depths.get(row.parentId);
    const depth = (above ?? -1) + 1;
    depths.set(row.id, depth);
    return { row, depth, label: above === undefined ? row.path : row.name };
  });
}

/** Whether moving id beneath parentId would create a cycle. */
export function wouldCycle(orgs: readonly Org[], id: string, parentId: string | null): boolean {
  return parentId !== null && orgSubtree(orgs, id).has(parentId);
}

/** Those inside one that is not among them hang from nothing: they are roots here. */
export function rooted(orgs: readonly Org[]): Org[] {
  const here = new Set(orgs.map((org) => org.id));
  return orgs.map((org) =>
    org.parentId && !here.has(org.parentId) ? { ...org, parentId: null } : org,
  );
}
