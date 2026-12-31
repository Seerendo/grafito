import { foldText } from "../search-text.ts";
import type { GraphNode } from "./graph.ts";

type Link = { from: string; to: string };
type Folder = { id: string; name: string; parentId: string | null };
type Placed = { id: string; portfolioId: string | null };

/** A community of the graph, with a name somebody understands. */
export type GraphGroup = { community: number; name: string; ids: string[] };

/** The communities with a colour of their own: the twelve largest. */
export const NAMED_GROUPS = 12;
/** How much of a community a folder must hold to name it. */
const HOLDS = 0.6;

/**
 * Only what documents say of each other: without the folders, the links to them, and the
 * documents that have no other link. In a vault where every document is linked to its folder,
 * those links draw the folder tree again and hide the rest.
 */
export function relationsOnly<N extends { id: string; kind: string }, E extends Link>(
  nodes: readonly N[],
  edges: readonly E[],
): { nodes: N[]; edges: E[] } {
  const documents = new Set<string>();
  for (const node of nodes) if (node.kind !== "portfolio") documents.add(node.id);
  const kept = edges.filter(
    (edge) => edge.from !== edge.to && documents.has(edge.from) && documents.has(edge.to),
  );
  const linked = new Set<string>();
  for (const edge of kept) {
    linked.add(edge.from);
    linked.add(edge.to);
  }
  return { nodes: nodes.filter((node) => linked.has(node.id)), edges: kept };
}

/** Nodes whose title has every word asked for, ignoring accents; those that start with it first. */
export function findInGraph<N extends { title: string }>(
  nodes: readonly N[],
  query: string,
  most: number,
): N[] {
  const asked = foldText(query).trim();
  if (!asked) return [];
  const words = asked.split(/\s+/);
  const first: N[] = [];
  const rest: N[] = [];
  for (const node of nodes) {
    const title = foldText(node.title);
    if (!words.every((word) => title.includes(word))) continue;
    if (title.startsWith(asked)) first.push(node);
    else if (rest.length < most) rest.push(node);
    if (first.length >= most) break;
  }
  return [...first, ...rest].slice(0, most);
}

/**
 * The largest communities shown, each named after the deepest folder that holds most of its
 * documents or, when they are spread over many, after its most important document. A year, or a
 * name that several folders have, goes with its parent's, and with more of them while two read the
 * same. Two communities of one folder add the folder inside it that has most of each.
 */
export function graphGroups(
  nodes: readonly Pick<GraphNode, "id" | "title" | "kind">[],
  placed: readonly Placed[],
  folders: readonly Folder[],
  analysis: ReadonlyMap<string, { community: number; rank: number }>,
): GraphGroup[] {
  const folderOf = new Map(folders.map((folder) => [folder.id, folder]));
  const placeOf = new Map(placed.map((item) => [item.id, item.portfolioId]));
  const members = new Map<number, Pick<GraphNode, "id" | "title" | "kind">[]>();
  for (const node of nodes) {
    const community = analysis.get(node.id)?.community ?? -1;
    if (community < 0 || community >= NAMED_GROUPS) continue;
    const list = members.get(community);
    if (list) list.push(node);
    else members.set(community, [node]);
  }
  /** From a folder up to the top. Stops at a folder already seen, so a loop cannot hang it. */
  const upwards = (id: string | null | undefined): Folder[] => {
    const chain: Folder[] = [];
    let at = id ? folderOf.get(id) : undefined;
    while (at && !chain.includes(at)) {
      chain.push(at);
      at = at.parentId ? folderOf.get(at.parentId) : undefined;
    }
    return chain;
  };

  const found = [...members]
    .sort(([a], [b]) => a - b)
    .map(([community, list]) => {
      const held = new Map<Folder, { count: number; depth: number }>();
      let documents = 0;
      for (const node of list) {
        if (node.kind === "portfolio") continue;
        documents += 1;
        const chain = upwards(placeOf.get(node.id));
        chain.forEach((folder, index) => {
          const seen = held.get(folder);
          if (seen) seen.count += 1;
          else held.set(folder, { count: 1, depth: chain.length - index });
        });
      }
      let folder: Folder | null = null;
      let depth = 0;
      for (const [candidate, { count, depth: level }] of held) {
        if (count < documents * HOLDS || level <= depth) continue;
        folder = candidate;
        depth = level;
      }
      // The folder right inside it with most of them, to tell apart two that share a name.
      let inside: Folder | null = null;
      let most = 0;
      for (const [candidate, { count }] of held) {
        if (!folder || candidate.parentId !== folder.id || count <= most) continue;
        inside = candidate;
        most = count;
      }
      let top = list[0]!;
      for (const node of list)
        if ((analysis.get(node.id)?.rank ?? 0) > (analysis.get(top.id)?.rank ?? 0)) top = node;
      return { community, folder, inside, title: top.title, ids: list.map((node) => node.id) };
    });

  const times = new Map<string, number>();
  for (const folder of folders) times.set(folder.name, (times.get(folder.name) ?? 0) + 1);
  const named = found.map(({ community, folder, inside, title, ids }) => {
    const trail = upwards(folder?.id).map((step) => step.name);
    // A year, or a name that many folders have, says nothing without the folder it is in.
    const vague = folder && (!/\p{L}/u.test(folder.name) || times.get(folder.name)! > 1);
    return { community, folder, inside, trail, title, ids, steps: vague ? 2 : 1 };
  });
  type Named = (typeof named)[number];
  const nameOf = ({ trail, steps, title }: Named) =>
    trail.length > 0 ? trail.slice(0, steps).reverse().join(" / ") : title;
  // Those that still read the same say one folder more, as far as there are.
  for (;;) {
    const alike = named.filter(
      (one) =>
        one.steps < one.trail.length &&
        named.some(
          (other) => other !== one && other.folder !== one.folder && nameOf(other) === nameOf(one),
        ),
    );
    if (alike.length === 0) break;
    for (const one of alike) one.steps += 1;
  }
  return named.map((one) => {
    const shared = named.some((other) => other !== one && other.folder === one.folder);
    const name = nameOf(one);
    return {
      community: one.community,
      name: one.folder && one.inside && shared ? `${name} / ${one.inside.name}` : name,
      ids: one.ids,
    };
  });
}
