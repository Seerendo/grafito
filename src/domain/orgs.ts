import { subtreeIds } from "./hierarchy.ts";

/** Hierarchical organizations; null parentId denotes a root. */
export type Org = { id: string; name: string; parentId: string | null };

/** Direct children sorted by name. */
export function childOrgs<T extends Org>(orgs: readonly T[], parentId: string | null): T[] {
  return orgs
    .filter((org) => org.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** The organization and all descendants. */
export function orgSubtree(orgs: readonly Org[], id: string): Set<string> {
  return subtreeIds(orgs, id);
}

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

/** Example breadcrumb: Company › Sales › North. */
export function orgPath(orgs: readonly Org[], id: string): string {
  return breadcrumb(new Map(orgs.map((org) => [org.id, org])), id);
}

/** Every organization with its breadcrumb, in one go: a list of them may be thousands long. */
export function withPaths<T extends Org>(orgs: readonly T[]): (T & { path: string })[] {
  const byId = new Map<string, Org>(orgs.map((org) => [org.id, org]));
  return orgs.map((org) => ({ ...org, path: breadcrumb(byId, org.id) }));
}

/** Whether moving id beneath parentId would create a cycle. */
export function wouldCycle(orgs: readonly Org[], id: string, parentId: string | null): boolean {
  return parentId !== null && orgSubtree(orgs, id).has(parentId);
}
