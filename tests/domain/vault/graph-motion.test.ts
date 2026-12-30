import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPEAR_SPREAD,
  appearDelays,
  approach,
  closing,
  followPace,
  placeNearNeighbours,
  pulseLinks,
} from "../../../src/domain/vault/graph-motion.ts";

test("the same time closes the same distance at any frame rate", () => {
  const after = (frames: number) => {
    const shown = Float32Array.of(0);
    for (let at = 0; at < frames; at += 1)
      approach(shown, Float32Array.of(100), closing(300 / frames, 110), 0.001);
    return shown[0]!;
  };
  assert.ok(Math.abs(after(9) - after(43)) < 0.01);
});

test("values land exactly on the target and then stop", () => {
  const shown = Float32Array.of(0, 5);
  const target = Float32Array.of(10, 5);
  let frames = 0;
  while (approach(shown, target, closing(16, 110), 0.05)) frames += 1;
  assert.deepEqual([...shown], [10, 5]);
  assert.ok(frames > 10 && frames < 100);
  assert.equal(approach(shown, target, 0.1, 0.05), false);
});

test("without a pace the change is immediate", () => {
  const shown = Float32Array.of(1, 2);
  assert.equal(approach(shown, Float32Array.of(3, 4), closing(16, 0), 0.05), false);
  assert.deepEqual([...shown], [3, 4]);
});

test("the pace follows how often the layout answers, within limits", () => {
  assert.equal(followPace(0), 110);
  assert.equal(followPace(150), 180);
  assert.equal(followPace(5000), 260);
});

test("the most important documents appear first", () => {
  const [first, middle, last] = appearDelays([1, 0.25, 0]);
  assert.equal(first, 0);
  assert.equal(middle, APPEAR_SPREAD / 2);
  assert.equal(last, APPEAR_SPREAD);
  assert.deepEqual([...appearDelays([2, -1])], [0, APPEAR_SPREAD]);
});

test("a new document starts between the placed ones it is linked to", () => {
  const unknown = Number.NaN;
  const positions = Float32Array.of(0, 0, 10, 20, unknown, unknown, unknown, unknown);
  // 2 is linked to 0 and 1; 3 only to 2, which has no place yet.
  placeNearNeighbours(positions, [2, 0, 1, 2, 3, 2], 2, 4, () => 0.5);
  assert.deepEqual([...positions.slice(0, 6)], [0, 0, 10, 20, 5, 10]);
  assert.ok(Number.isNaN(positions[6]!));
});

test("pulses follow the route, else the active document, else spread over the graph", () => {
  const links = [0, 1, 1, 2, 2, 3, 3, 0, 1, 3];
  assert.deepEqual(pulseLinks(links, 10, 1, [3, 2, 1]), [1, 2]);
  assert.deepEqual(pulseLinks(links, 10, 1, null), [0, 1, 4]);
  assert.deepEqual(pulseLinks(links, 2, 1, null), [0, 1]);
  assert.deepEqual(pulseLinks(links, 10, undefined, null), [0, 1, 2, 3, 4]);
  assert.equal(pulseLinks(new Array(2000).fill(0), 100, undefined, null).length, 100);
  assert.deepEqual(pulseLinks([], 10, undefined, null), []);
});
