import type { Document } from "./types.ts";

/** Graph node representing a document, linked portfolio or referenced shared target. */
export type GraphNode = Pick<Document, "id" | "title" | "content" | "links" | "pinned"> & {
  kind: "markdown" | "file" | "portfolio";
  shared?: boolean;
};

export function graphClickIntent(
  previous: { id: string; at: number } | null,
  id: string,
  at: number,
  moved: boolean,
  windowMs = 450,
): "drag" | "inspect" | "open" {
  if (moved) return "drag";
  if (previous && previous.id === id && at - previous.at <= windowMs && at >= previous.at)
    return "open";
  return "inspect";
}

type Link = { from: string; to: string };

/** Links as an undirected adjacency list: "related" ignores who links to whom. */
function adjacency(edges: readonly Link[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    const list = out.get(a);
    if (list) list.push(b);
    else out.set(a, [b]);
  };
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    add(edge.from, edge.to);
    add(edge.to, edge.from);
  }
  return out;
}

/** The node and everything within depth links of it, in either direction. */
export function neighbourhood(edges: readonly Link[], start: string, depth: number): Set<string> {
  const near = adjacency(edges);
  const seen = new Set([start]);
  let frontier = [start];
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const other of near.get(id) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return seen;
}

/**
 * The shortest chain of links from one node to another, in either direction, both ends
 * included; null when they are not connected. Breadth first, so every step counts the same.
 */
export function shortestPath(edges: readonly Link[], from: string, to: string): string[] | null {
  if (from === to) return [from];
  const near = adjacency(edges);
  const parent = new Map<string, string>([[from, from]]);
  let frontier = [from];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const other of near.get(id) ?? []) {
        if (parent.has(other)) continue;
        parent.set(other, id);
        if (other === to) {
          const path = [to];
          let at = to;
          while (at !== from) {
            at = parent.get(at)!;
            path.push(at);
          }
          return path.reverse();
        }
        next.push(other);
      }
    }
    frontier = next;
  }
  return null;
}

/** The most a fitted view zooms in: a lone node, or a few close ones, stay at a readable size. */
export const MAX_FIT_ZOOM = 3;

/**
 * The view that fits some points when fitting them would zoom past `max`: their centre at that
 * zoom. Null when they fit at `max` or less (fit them as usual) or when none is placed yet.
 * `unit` is screen pixels per layout unit at zoom 1; `padding` the share of the viewport left
 * on each side, as cosmos.gl takes it. One point, or points almost on top of each other, would
 * otherwise fit at hundreds of times the zoom, where the layout's slightest drift races across
 * the screen.
 */
export function cappedFit(
  positions: ArrayLike<number>,
  indices: readonly number[] | null,
  view: { width: number; height: number; unit: number; padding: number },
  max = MAX_FIT_ZOOM,
): { x: number; y: number; zoom: number } | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const count = indices ? indices.length : Math.floor(positions.length / 2);
  for (let at = 0; at < count; at += 1) {
    const index = indices ? indices[at]! : at;
    const x = positions[index * 2];
    const y = positions[index * 2 + 1];
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !(view.unit > 0)) return null;
  const room = 1 - view.padding * 2;
  const fitX = (view.width * room) / Math.max((maxX - minX) * view.unit, 1e-9);
  const fitY = (view.height * room) / Math.max((maxY - minY) * view.unit, 1e-9);
  if (Math.min(fitX, fitY) <= max) return null;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom: max };
}
