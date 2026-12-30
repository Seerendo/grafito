/**
 * Motion of the graph, without any drawing. What is shown follows what was computed: each frame
 * closes a part of the distance that depends only on the time passed, so it looks the same at
 * 30, 60 or 144 frames per second, however often the layout sends new positions.
 */

/** Part of the remaining distance to close after `elapsed` ms; `pace` ms close 63 % of it. */
export function closing(elapsed: number, pace: number): number {
  return pace <= 0 ? 1 : 1 - Math.exp(-Math.max(0, elapsed) / pace);
}

/**
 * Move every value of `shown` towards `target` in place. Returns whether any is still further
 * than `near`; once none is, they all land exactly on the target.
 */
export function approach(
  shown: Float32Array,
  target: Float32Array,
  part: number,
  near: number,
): boolean {
  let moving = false;
  for (let at = 0; at < shown.length; at += 1) {
    const left = target[at]! - shown[at]!;
    if (left === 0) continue;
    const step = left * part;
    shown[at] = shown[at]! + step;
    if (Math.abs(left - step) > near) moving = true;
  }
  if (!moving) shown.set(target);
  return moving;
}

/**
 * How long the drawing takes to follow the layout: about the time between two updates of it, so
 * a large graph with few updates glides between them, within limits that never feel late.
 */
export function followPace(interval: number): number {
  return Math.min(260, Math.max(110, interval * 1.2));
}

/** Time the last documents of a new graph wait before they appear, in ms. */
export const APPEAR_SPREAD = 320;

/** When each document appears, in ms: the most important first. `ranks` go from 0 to 1. */
export function appearDelays(ranks: readonly number[]): Float32Array {
  return Float32Array.from(ranks, (rank) => {
    const kept = Math.min(1, Math.max(0, rank));
    return (1 - Math.sqrt(kept)) * APPEAR_SPREAD;
  });
}

/**
 * Place documents without a position next to the ones they are linked to, so a new note grows
 * out of its neighbours instead of flying in from anywhere. `positions` holds `axes` numbers per
 * document, NaN where unknown, and is filled in place; `links` are pairs of indexes. Documents
 * linked to no placed one stay NaN.
 */
export function placeNearNeighbours(
  positions: Float32Array,
  links: ArrayLike<number>,
  axes: 2 | 3,
  distance: number,
  random: () => number = Math.random,
): void {
  const count = positions.length / axes;
  const sums = new Float64Array(positions.length);
  const found = new Uint32Array(count);
  const known = (index: number) => Number.isFinite(positions[index * axes]!);
  const add = (index: number, other: number) => {
    if (known(index) || !known(other)) return;
    for (let axis = 0; axis < axes; axis += 1)
      sums[index * axes + axis]! += positions[other * axes + axis]!;
    found[index]! += 1;
  };
  for (let at = 0; at + 1 < links.length; at += 2) {
    add(links[at]!, links[at + 1]!);
    add(links[at + 1]!, links[at]!);
  }
  for (let index = 0; index < count; index += 1) {
    if (!found[index]) continue;
    for (let axis = 0; axis < axes; axis += 1)
      positions[index * axes + axis] =
        sums[index * axes + axis]! / found[index]! + (random() * 2 - 1) * distance;
  }
}

/**
 * Which links carry a pulse of light, as positions in `links` (pairs of indexes): those of the
 * route when there is one, else those of the active document, else some spread over the graph.
 */
export function pulseLinks(
  links: ArrayLike<number>,
  limit: number,
  active: number | undefined,
  route: readonly number[] | null,
): number[] {
  const count = Math.floor(links.length / 2);
  const wanted: number[] = [];
  if (route || active !== undefined) {
    const steps = new Set<string>();
    for (let at = 0; route && at + 1 < route.length; at += 1) {
      steps.add(`${route[at]}:${route[at + 1]}`);
      steps.add(`${route[at + 1]}:${route[at]}`);
    }
    for (let link = 0; link < count && wanted.length < limit; link += 1) {
      const from = links[link * 2]!;
      const to = links[link * 2 + 1]!;
      if (route ? steps.has(`${from}:${to}`) : from === active || to === active) wanted.push(link);
    }
    return wanted;
  }
  const every = Math.max(1, count / limit);
  for (let at = 0; at < count && wanted.length < limit; at += every) wanted.push(Math.floor(at));
  return wanted;
}
