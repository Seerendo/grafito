import type { Flow, Transition } from "./flow.ts";

/** Where each state and each transition of a workflow is drawn. */

export type Point = { x: number; y: number };
export type FlowPair = { from: string; to: string; items: Transition[] };
export type DrawnState = { id: string; x: number; y: number; width: number; height: number };
export type DrawnPair = FlowPair & { points: Point[]; label: Point; width: number; height: number };
export type FlowPlaces = {
  states: DrawnState[];
  pairs: DrawnPair[];
  width: number;
  height: number;
};

export const STATE_HEIGHT = 52;
/** A line of the names of a pair: as high as a finger needs at the very least. */
export const LINE_HEIGHT = 24;
const MOST_LETTERS = 28;
export const shortName = (name: string) =>
  name.length > MOST_LETTERS ? `${name.slice(0, MOST_LETTERS - 1)}…` : name;

/** The cells of the matrix that have something: one line of the drawing for each. */
export function flowPairs(flow: Flow): FlowPair[] {
  const known = new Set(flow.statuses);
  const pairs = new Map<string, FlowPair>();
  for (const item of flow.transitions)
    for (const from of new Set(item.from)) {
      if (from === item.to || !known.has(from) || !known.has(item.to)) continue;
      const key = `${from} ${item.to}`;
      const pair = pairs.get(key) ?? { from, to: item.to, items: [] };
      pair.items.push(item);
      pairs.set(key, pair);
    }
  return [...pairs.values()];
}

/** Letters are as wide as they usually are: nothing is measured, so that it is the same everywhere. */
const widthOf = (text: string, letter: number) => Math.ceil(shortName(text).length * letter);

/** How many times a line goes over another. */
export function crossings(lines: readonly (readonly Point[])[]): number {
  const parts = lines.flatMap((points, line) =>
    points.slice(1).map((to, index) => ({ from: points[index]!, to, line })),
  );
  const side = (a: Point, b: Point, c: Point) =>
    Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  let count = 0;
  for (const [index, one] of parts.entries())
    for (const other of parts.slice(index + 1))
      if (
        one.line !== other.line &&
        side(one.from, one.to, other.from) * side(one.from, one.to, other.to) < 0 &&
        side(other.from, other.to, one.from) * side(other.from, other.to, one.to) < 0
      )
        count += 1;
  return count;
}

/** Another order of the same, always the same one for the same number. */
function shuffled<T>(list: readonly T[], seed: number): T[] {
  let state = Math.imul(seed, 2_654_435_761) >>> 0;
  return list
    .map((item) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return { item, at: state };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ item }) => item);
}

/** The library ends in one drawing or another by the order it is told things: the best is kept. */
const TRIES = 40;
/** With more than these, one try has to do. */
const MOST_PAIRS = 40;

/** Reads the library only when something is drawn. It comes with Mermaid. */
export async function flowPlacer() {
  const [{ layout }, { Graph }] = await Promise.all([
    import("dagre-d3-es/src/dagre/index.js"),
    import("dagre-d3-es/src/graphlib/index.js"),
  ]);
  const place = (
    order: readonly string[],
    pairs: readonly FlowPair[],
    nameOf: (status: string) => string,
    across: boolean,
  ): FlowPlaces => {
    const graph = new Graph();
    graph.setGraph({
      rankdir: across ? "LR" : "TB",
      nodesep: 20,
      edgesep: 10,
      ranksep: 16,
      marginx: 12,
      marginy: 12,
    });
    graph.setDefaultEdgeLabel(() => ({}));
    for (const id of order)
      graph.setNode(id, {
        width: Math.max(112, widthOf(nameOf(id), 8) + 48),
        height: STATE_HEIGHT,
      });
    for (const { from, to, items } of pairs)
      graph.setEdge(from, to, {
        width: Math.max(...items.map((item) => widthOf(item.name, 6.8))) + 16,
        height: items.length * LINE_HEIGHT,
        labelpos: "c",
      });
    layout(graph, {});
    const { width, height } = graph.graph() as { width: number; height: number };
    return {
      width,
      height,
      states: order.map((id) => ({ id, ...(graph.node(id) as Omit<DrawnState, "id">) })),
      pairs: pairs.map((pair) => {
        const { points, x, y, ...size } = graph.edge(pair.from, pair.to) as Point & {
          points: Point[];
          width: number;
          height: number;
        };
        return { ...pair, points, label: { x, y }, width: size.width, height: size.height };
      }),
    };
  };
  /** In layers from where it starts, with as few crossings as it finds. */
  return (flow: Flow, nameOf: (status: string) => string, across: boolean): FlowPlaces => {
    const rest = flow.statuses.filter((id) => id !== flow.start);
    const start = flow.statuses.filter((id) => id === flow.start);
    const pairs = flowPairs(flow);
    let best = { drawn: place([...start, ...rest], pairs, nameOf, across), cost: Infinity };
    if (pairs.length > MOST_PAIRS) return best.drawn;
    for (let turn = 0; turn < TRIES && best.cost > 0; turn += 1) {
      const drawn = turn
        ? place([...start, ...shuffled(rest, turn)], shuffled(pairs, turn), nameOf, across)
        : best.drawn;
      const first = drawn.states[0]!;
      const late = drawn.states.some((one) => (across ? one.x < first.x : one.y < first.y));
      // Where it starts goes first, whatever it costs.
      const cost = crossings(drawn.pairs.map((pair) => pair.points)) + (late ? 1000 : 0);
      if (cost < best.cost) best = { drawn, cost };
    }
    return best.drawn;
  };
}

/** All that is drawn: a line that goes around may leave the room its states take. */
export function boundsOf({ states, pairs }: FlowPlaces) {
  const boxes = [...states, ...pairs.map((pair) => ({ ...pair, ...pair.label }))];
  const points = pairs.flatMap((pair) => pair.points);
  const xs = [
    ...boxes.flatMap((box) => [box.x - box.width / 2, box.x + box.width / 2]),
    ...points.map((point) => point.x),
  ];
  const ys = [
    ...boxes.flatMap((box) => [box.y - box.height / 2, box.y + box.height / 2]),
    ...points.map((point) => point.y),
  ];
  return {
    left: Math.min(...xs) - EDGE,
    right: Math.max(...xs) + EDGE,
    top: Math.min(...ys) - EDGE,
    bottom: Math.max(...ys) + EDGE,
  };
}
const EDGE = 10;

/** A soft line through the points: it bends in the middle of each two. */
export function pathThrough(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  const last = rest.at(-1) ?? first;
  let path = `M${first.x} ${first.y}`;
  for (let index = 0; index < rest.length - 1; index += 1) {
    const [here, next] = [rest[index]!, rest[index + 1]!];
    path += `Q${here.x} ${here.y} ${(here.x + next.x) / 2} ${(here.y + next.y) / 2}`;
  }
  return `${path}L${last.x} ${last.y}`;
}
