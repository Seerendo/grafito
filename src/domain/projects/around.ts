/**
 * What is around a person, a package, a project or a team, and what can be told of it. All of it is
 * worked out on what whoever asks may see: what is left out is not in any figure.
 */

export const AROUND = ["person", "package", "project", "team"] as const;
export type AroundKind = (typeof AROUND)[number];
export type AroundNode = {
  /** `kind:id`. */
  key: string;
  kind: AroundKind | "org" | "version" | "repository" | "document";
  id: string;
  name: string;
  /** The reference of a package, or the code of a project. */
  ref?: string;
  projectId?: string;
  /** Of a package: its state, and how it goes. */
  state?: { name: string; color: string };
  milestone?: boolean;
  closed?: boolean;
  blocked?: boolean;
  assigned?: boolean;
};
export type AroundEdge = { from: string; to: string; label: string };
export type Around = { nodes: AroundNode[]; edges: AroundEdge[] };

/** «person:abc»; null if it is not one of what may be in the middle. */
export function parseCenter(text: string): { kind: AroundKind; id: string } | null {
  const at = text.indexOf(":");
  const kind = AROUND.find((one) => one === text.slice(0, at));
  const id = text.slice(at + 1);
  return kind && id && id.length <= 80 ? { kind, id } : null;
}

/** Two of them together: what was opened later is added to what there was. */
export function joined(a: Around, b: Around): Around {
  const nodes = new Map([...a.nodes, ...b.nodes].map((node) => [node.key, node]));
  const edges = new Map(
    [...a.edges, ...b.edges].map((edge) => [`${edge.from} ${edge.label} ${edge.to}`, edge]),
  );
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** With whom somebody is in a package: who has it to do, or has it in charge. */
const HOLDS = new Set(["assigned_to", "responsible"]);
/** One waits for the other. */
export const WAITS = new Set(["depends_on", "blocks", "requires"]);

export type Seen = {
  /** Open packages without anybody. */
  unassigned: string[];
  blocked: string[];
  /** People and how many of the open packages that are seen they have, those with most first. */
  loaded: { key: string; count: number }[];
  /** One team waits for another: through which packages. */
  teams: { from: string; to: string; packages: string[] }[];
  /** Projects tied by what is in them. */
  projects: { a: string; b: string; ties: number }[];
  /** What more than one project has in common: people, teams and packages. */
  meeting: { key: string; projects: string[] }[];
};

/**
 * What stands out. It is where the work meets, and says nothing of how anybody works: having many
 * packages is not doing well nor badly.
 */
export function standsOut({ nodes, edges }: Around): Seen {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const packages = nodes.filter((node) => node.kind === "package" && !node.closed);
  const open = new Set(packages.map((node) => node.key));
  const teamOf = new Map<string, string>();
  const has = new Map<string, Set<string>>();
  const places = new Map<string, Set<string>>();
  const ties = new Map<string, number>();
  const waits = new Map<string, Set<string>>();
  const projectOf = (key: string) => {
    const id = byKey.get(key)?.projectId;
    return id && byKey.has(`project:${id}`) ? `project:${id}` : null;
  };
  const put = (map: Map<string, Set<string>>, key: string, value: string) =>
    void (map.get(key)?.add(value) ?? map.set(key, new Set([value])));

  for (const { from, to, label } of edges)
    if (label === "for_team" && open.has(from)) teamOf.set(from, to);
  for (const { from, to, label } of edges) {
    if (HOLDS.has(label) && open.has(from)) put(has, to, from);
    const target = byKey.get(to)?.kind;
    if ((target === "person" || target === "team") && open.has(from)) {
      const project = projectOf(from);
      if (project) put(places, to, project);
    }
    if (label === "has_member" && byKey.get(from)?.kind === "project") put(places, to, from);
    if (!open.has(from) || !open.has(to)) continue;
    const [a, b] = [projectOf(from), projectOf(to)];
    if (a && b && a !== b) {
      const pair = [a, b].sort().join(" ");
      ties.set(pair, (ties.get(pair) ?? 0) + 1);
    }
    if (!WAITS.has(label)) continue;
    // «A blocks B»: B is who waits.
    const [waiter, first] = label === "blocks" ? [to, from] : [from, to];
    const [one, other] = [teamOf.get(waiter), teamOf.get(first)];
    if (one && other && one !== other) put(waits, `${one} ${other}`, waiter);
  }
  const name = (key: string) => byKey.get(key)?.name ?? "";
  return {
    unassigned: packages.filter((node) => !node.assigned).map((node) => node.key),
    blocked: packages.filter((node) => node.blocked).map((node) => node.key),
    loaded: [...has]
      .filter(([key]) => byKey.has(key))
      .map(([key, held]) => ({ key, count: held.size }))
      .sort((a, b) => b.count - a.count || name(a.key).localeCompare(name(b.key))),
    teams: [...waits]
      .map(([pair, held]) => {
        const [from, to] = pair.split(" ") as [string, string];
        return { from, to, packages: [...held] };
      })
      .filter((one) => byKey.has(one.from) && byKey.has(one.to)),
    projects: [...ties]
      .map(([pair, count]) => {
        const [a, b] = pair.split(" ") as [string, string];
        return { a, b, ties: count };
      })
      .sort((x, y) => y.ties - x.ties),
    meeting: [...places]
      .filter(([key, held]) => held.size > 1 && byKey.has(key))
      .map(([key, held]) => ({ key, projects: [...held] }))
      .sort((a, b) => b.projects.length - a.projects.length),
  };
}
