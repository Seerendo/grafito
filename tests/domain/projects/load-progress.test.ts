import assert from "node:assert/strict";
import { test } from "node:test";
import { capacityOf, loadOf, spread } from "../../../src/domain/projects/load.ts";
import { progressOf, type ProgressItem } from "../../../src/domain/projects/progress.ts";

test("L1 to L4: effort over the days there are", () => {
  assert.deepEqual(spread(960, Array(5).fill(480)).load, Array(5).fill(192));
  assert.deepEqual(spread(720, [480, 480, 240, 0, 240]).load, [240, 240, 120, 0, 120]);
  assert.deepEqual(spread(100, [480, 480, 480]).load, [33, 33, 34]);
  assert.deepEqual(spread(60, [0, 0]), { load: [0, 0], unplaced: 60 });
  assert.equal(capacityOf(480, 25), 360);
});

test("nothing is lost between the days and what has none", () => {
  const items = [
    { id: "now", start: 98, finish: 101, remaining: 100 },
    { id: "late", start: 90, finish: 99, remaining: 30 },
    { id: "away", start: 102, finish: 102, remaining: 40 },
    { id: "someday", start: null, finish: null, remaining: 50 },
    { id: "unknown", start: 100, finish: 100, remaining: null },
  ];
  assert.deepEqual(loadOf(items, 100, [480, 480, 0]), {
    days: [50, 50, 0],
    overdue: 30,
    unplaced: 40,
    undated: 50,
    unestimated: 1,
  });
  assert.throws(() => loadOf(items, 100, [480]), /too short/);
});

const item = (change: Partial<ProgressItem>): ProgressItem => ({
  state: "open",
  parent: false,
  milestone: false,
  archived: false,
  deliverable: false,
  approved: false,
  progress: 0,
  weight: 1,
  estimated: null,
  remaining: null,
  ...change,
});

test("the example of the design: three methods, three figures", () => {
  const items = [
    item({ state: "done", estimated: 2400, remaining: 0 }),
    item({ progress: 50, estimated: 1200, remaining: 600 }),
    item({}),
    item({ state: "cancelled", estimated: 1800, remaining: 1800 }),
  ];
  const said = (method: Parameters<typeof progressOf>[1]) => progressOf(items, method);
  assert.deepEqual(said("packages"), {
    method: "packages",
    percent: 33,
    counted: 3,
    finished: 1,
    missing: 0,
  });
  assert.deepEqual(said("weighted"), {
    method: "weighted",
    percent: 50,
    counted: 3,
    finished: 1,
    missing: 0,
  });
  assert.deepEqual(said("effort"), {
    method: "effort",
    percent: 83,
    counted: 2,
    finished: 1,
    missing: 1,
  });
  assert.equal(said("deliverables").percent, null);
});

test("parents, milestones and archived ones do not count twice or by surprise", () => {
  const done = { state: "done", estimated: 60, remaining: 0 } as const;
  const items = [
    item({ parent: true, estimated: 6000 }),
    item(done),
    item({ ...done, archived: true }),
    item({ archived: true, estimated: 60 }),
    item({ milestone: true, weight: 0 }),
  ];
  assert.equal(progressOf(items, "packages").percent, 100);
  assert.equal(progressOf(items, "effort").percent, 100);
  assert.equal(progressOf(items, "weighted").percent, 100);
  const parent = item({ parent: true, deliverable: true, approved: true });
  assert.deepEqual(progressOf([parent, item({ deliverable: true })], "deliverables").percent, 50);
});

test("100% is only for what is finished, and never below 0", () => {
  const many = Array.from({ length: 999 }, () => item({ state: "done" }));
  assert.equal(progressOf([...many, item({})], "packages").percent, 99);
  assert.equal(progressOf([item({ estimated: 60, remaining: 90 })], "effort").percent, 0);
});
