import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FIT_ZOOM, cappedFit } from "../../../src/domain/vault/graph.ts";

const view = { width: 1000, height: 800, unit: 1, padding: 0.1 };

test("a lone node is centred at the capped zoom instead of filling the screen", () => {
  assert.deepEqual(cappedFit([4100, 4090], null, view), { x: 4100, y: 4090, zoom: MAX_FIT_ZOOM });
});

test("nodes almost on top of each other are capped too", () => {
  assert.deepEqual(cappedFit([0, 0, 10, 20], null, view), { x: 5, y: 10, zoom: MAX_FIT_ZOOM });
});

test("a spread layout fits as usual", () => {
  assert.equal(cappedFit([0, 0, 900, 700], null, view), null);
});

test("only the chosen indices count, and unplaced points are skipped", () => {
  const positions = [0, 0, 900, 700, Number.NaN, Number.NaN];
  assert.deepEqual(cappedFit(positions, [1, 2], view), { x: 900, y: 700, zoom: MAX_FIT_ZOOM });
  assert.equal(cappedFit(positions, [2], view), null);
  assert.equal(cappedFit([], null, view), null);
});

test("the screen scale decides: the same layout fits once each unit is drawn larger", () => {
  assert.notEqual(cappedFit([0, 0, 200, 0], null, view), null);
  assert.equal(cappedFit([0, 0, 200, 0], null, { ...view, unit: 10 }), null);
});
