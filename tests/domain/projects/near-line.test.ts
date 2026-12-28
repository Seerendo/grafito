import assert from "node:assert/strict";
import { test } from "node:test";
import { nearLine } from "../../../src/domain/projects/near-line.ts";

test("each one takes its days of the whole, both ends counted", () => {
  const line = nearLine([
    { id: "a", start: "2027-03-01", finish: "2027-03-05" },
    { id: "b", start: "2027-03-06", finish: "2027-03-10" },
  ])!;
  assert.deepEqual([line.first, line.last], ["2027-03-01", "2027-03-10"]);
  assert.deepEqual(line.bars, [
    { id: "a", from: 0, wide: 50 },
    { id: "b", from: 50, wide: 50 },
  ]);
});

test("one day is enough, and those without any are left out", () => {
  const line = nearLine([
    { id: "a", start: null, finish: "2027-03-01" },
    { id: "b", start: null, finish: null },
  ])!;
  assert.deepEqual(line.bars, [{ id: "a", from: 0, wide: 100 }]);
  assert.equal(nearLine([{ id: "b", start: null, finish: null }]), null);
});
