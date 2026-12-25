import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_POLICY,
  type Level,
  LEVELS,
  levelOf,
  parsePolicy,
} from "../../src/domain/classification.ts";

const parents = new Map<string, string | null>([
  ["top", null],
  ["middle", "top"],
  ["inside", "middle"],
]);
const marks = (entries: Record<string, Level>) => new Map(Object.entries(entries));

test("a folder takes the strictest level of itself and the ones above", () => {
  assert.equal(levelOf(parents, marks({}), "inside"), "internal");
  assert.equal(levelOf(parents, marks({}), null), "internal");
  assert.equal(levelOf(parents, marks({ top: "confidential" }), "inside"), "confidential");
  assert.equal(
    levelOf(parents, marks({ top: "restricted", inside: "public" }), "inside"),
    "restricted",
  );
  assert.equal(
    levelOf(parents, marks({ top: "public", inside: "restricted" }), "inside"),
    "restricted",
  );
  assert.equal(levelOf(parents, marks({ top: "public" }), "inside"), "public");
  assert.equal(levelOf(parents, marks({ inside: "restricted" }), "middle"), "internal");
});

test("folders in a circle, or already gone, do not hang nor lose their level", () => {
  const circle = new Map([
    ["a", "b"],
    ["b", "a"],
  ]);
  assert.equal(levelOf(circle, marks({ b: "restricted" }), "a"), "restricted");
  assert.equal(levelOf(new Map(), marks({ gone: "restricted" }), "gone"), "restricted");
});

test("what is not classified allows everything, as before there were levels", () => {
  assert.deepEqual(Object.values(DEFAULT_POLICY.internal), [true, true, true, true, true]);
});

test("a saved policy is taken whole or not at all", () => {
  assert.deepEqual(parsePolicy(JSON.parse(JSON.stringify(DEFAULT_POLICY))), DEFAULT_POLICY);
  for (const level of LEVELS) {
    const damaged = JSON.parse(JSON.stringify(DEFAULT_POLICY));
    delete damaged[level].mcp;
    assert.equal(parsePolicy(damaged), null);
  }
  assert.equal(parsePolicy(null), null);
  assert.equal(parsePolicy("todo"), null);
});
