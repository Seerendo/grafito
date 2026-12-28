import assert from "node:assert/strict";
import { test } from "node:test";
import { progressInside, type ProgressNode } from "../../../src/domain/projects/progress.ts";
import { moveTo, stepOf } from "../../../src/domain/projects/tree-move.ts";

/** A tree of packages: where one goes when it is dropped, and how far its parents are. */

const rows = [
  { id: "a", parentId: null },
  { id: "a1", parentId: "a" },
  { id: "a2", parentId: "a" },
  { id: "a21", parentId: "a2" },
  { id: "b", parentId: null },
  { id: "c", parentId: null },
];

test("dropped over, under and inside another", () => {
  assert.deepEqual(moveTo(rows, "c", "b", "before"), { parentId: null, after: "a", before: "b" });
  assert.deepEqual(moveTo(rows, "a", "b", "after"), { parentId: null, after: "b", before: "c" });
  assert.deepEqual(moveTo(rows, "b", "a", "inside"), { parentId: "a", after: "a2", before: null });
  assert.deepEqual(moveTo(rows, "b", "a1", "after"), { parentId: "a", after: "a1", before: "a2" });
});

test("never inside itself, nor inside what it has inside", () => {
  assert.equal(moveTo(rows, "a", "a21", "inside"), null);
  assert.equal(moveTo(rows, "a", "a", "inside"), null);
  assert.equal(moveTo(rows, "a2", "a21", "before"), null);
});

test("a step from the menu is the same as dragging it", () => {
  assert.deepEqual(stepOf(rows, "b", "up"), { parentId: null, after: null, before: "a" });
  assert.deepEqual(stepOf(rows, "b", "in"), { parentId: "a", after: "a2", before: null });
  assert.deepEqual(stepOf(rows, "a21", "out"), { parentId: "a", after: "a2", before: null });
  assert.equal(stepOf(rows, "a", "up"), null);
  assert.equal(stepOf(rows, "a1", "in"), null);
  assert.equal(stepOf(rows, "c", "down"), null);
});

const node = (id: string, parentId: string | null, more: Partial<ProgressNode> = {}) => ({
  id,
  parentId,
  state: "open" as const,
  progress: 0,
  weight: 1,
  ...more,
});

test("a parent is the mean of its children, level by level", () => {
  const said = progressInside([
    node("a", null, { progress: 90 }),
    node("a1", "a", { progress: 50 }),
    node("a2", "a"),
    node("a21", "a2", { state: "done" }),
    node("a22", "a2", { progress: 20 }),
    node("a23", "a2", { state: "cancelled", progress: 0 }),
  ]);
  assert.deepEqual(said.get("a2"), { percent: 60, own: false });
  // (50 + 60) / 2, and not what is written in it.
  assert.deepEqual(said.get("a"), { percent: 55, own: false });
  assert.deepEqual(said.get("a1"), { percent: 50, own: true });
});

test("weights count, 100 is only when all is done, and a deep chain is no trouble", () => {
  const heavy = progressInside([
    node("p", null),
    node("x", "p", { state: "done", weight: 3 }),
    node("y", "p", { weight: 1 }),
  ]);
  assert.equal(heavy.get("p")!.percent, 75);
  const almost = progressInside([
    node("p", null),
    node("x", "p", { state: "done", weight: 9999 }),
    node("y", "p", { progress: 99 }),
  ]);
  assert.equal(almost.get("p")!.percent, 99);
  const chain = Array.from({ length: 20_000 }, (_, at) =>
    node(`n${at}`, at ? `n${at - 1}` : null, { progress: at === 19_999 ? 40 : 0 }),
  );
  assert.equal(progressInside(chain).get("n0")!.percent, 40);
});
