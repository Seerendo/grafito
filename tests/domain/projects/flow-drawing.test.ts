import assert from "node:assert/strict";
import { test } from "node:test";
import {
  crossings,
  flowPairs,
  flowPlacer,
  pathThrough,
} from "../../../src/domain/projects/flow-drawing.ts";
import { flowSchema, type Flow } from "../../../src/domain/projects/flow.ts";
import { isSeen, kept, opening, wholeOf, zoomed } from "../../../src/domain/projects/view-box.ts";

const flowOf = (statuses: string[], ways: [string, string[], string][]): Flow =>
  flowSchema.parse({
    start: statuses[0],
    statuses,
    transitions: ways.map(([id, from, to]) => ({ id, name: `Pasa ${id}`, from, to })),
  });
const simple = flowOf(
  ["new", "doing", "review", "done", "off"],
  [
    ["a", ["new"], "doing"],
    ["b", ["doing"], "review"],
    ["c", ["review"], "done"],
    ["d", ["review"], "doing"],
    ["e", ["new", "doing", "review"], "off"],
    ["f", ["done", "off"], "new"],
    ["g", ["new"], "doing"],
  ],
);

test("the drawing has the same transitions as the matrix, no more and no less", async () => {
  const cells = simple.statuses.flatMap((from) =>
    simple.statuses.flatMap((to) =>
      from === to
        ? []
        : simple.transitions
            .filter((item) => item.from.includes(from) && item.to === to)
            .map((item) => `${from} ${to} ${item.id}`),
    ),
  );
  const said = (pairs: ReturnType<typeof flowPairs>) =>
    pairs.flatMap(({ from, to, items }) => items.map((item) => `${from} ${to} ${item.id}`)).sort();
  assert.deepEqual(said(flowPairs(simple)), cells.sort());
  const cross = [
    [
      { x: 0, y: 0 },
      { x: 2, y: 2 },
    ],
    [
      { x: 0, y: 2 },
      { x: 2, y: 0 },
    ],
    [
      { x: 5, y: 0 },
      { x: 5, y: 9 },
    ],
  ];
  assert.equal(crossings(cross), 1);
  const place = await flowPlacer();
  for (const across of [true, false]) {
    const drawn = place(simple, (id) => id, across);
    assert.deepEqual(said(drawn.pairs), cells);
    assert.deepEqual(
      place(simple, (id) => id, across),
      drawn,
      "the same every time",
    );
    assert.ok(crossings(drawn.pairs.map((pair) => pair.points)) <= 3);
    assert.deepEqual(drawn.states.map((state) => state.id).sort(), [...simple.statuses].sort());
    // No state over another, and everything inside.
    for (const [index, one] of drawn.states.entries()) {
      assert.ok(one.x - one.width / 2 >= 0 && one.x + one.width / 2 <= drawn.width);
      for (const other of drawn.states.slice(index + 1))
        assert.ok(
          Math.abs(one.x - other.x) >= (one.width + other.width) / 2 ||
            Math.abs(one.y - other.y) >= (one.height + other.height) / 2,
          `${one.id} over ${other.id}`,
        );
    }
    assert.ok(drawn.pairs.every((pair) => pathThrough(pair.points).startsWith("M")));
    const first = drawn.states.find((state) => state.id === "new")!;
    assert.ok(
      drawn.states.every((state) => (across ? state.x >= first.x : state.y >= first.y)),
      "it starts at the start",
    );
  }
});

test("what is not in the flow, or goes nowhere, is not drawn", async () => {
  const odd = { ...simple, statuses: ["new", "doing"] };
  assert.deepEqual(
    flowPairs(odd).map(({ from, to }) => `${from} ${to}`),
    ["new doing"],
  );
  const place = await flowPlacer();
  assert.equal(place(flowOf(["one"], []), (id) => id, true).states.length, 1);
});

test("the zoom keeps what one looks at in sight, and never shows an empty place", () => {
  const limits = { left: 0, right: 1000, top: 0, bottom: 400 };
  const size = { width: 340, height: 280 };
  const points = [
    { x: 60, y: 200 },
    { x: 500, y: 200 },
    { x: 940, y: 200 },
  ];
  const whole = wholeOf(limits, size);
  assert.ok(whole.scale * 1000 <= 340 + 1e-9);
  const open = opening(limits, size, points[0]!, 0.75);
  assert.equal(open.scale, 0.75);
  assert.ok(isSeen(points[0]!, open, size));
  for (const focus of points) {
    let seen = whole;
    for (let turn = 0; turn < 12; turn += 1) {
      seen = zoomed(seen, 1.3, limits, size, focus, points);
      assert.ok(isSeen(focus, seen, size), `still there at ${seen.scale}`);
      if (seen.scale < 1.5)
        assert.ok(isSeen(focus, seen, size, 40 * seen.scale), `whole at ${seen.scale}`);
    }
    assert.equal(seen.scale, 4);
  }
  // With what is chosen out of sight, the nearest one.
  const far = kept({ x: 900, y: 200, scale: 1 }, limits, size);
  assert.ok(isSeen(points[2]!, zoomed(far, 1.3, limits, size, points[0]!, points), size));
  assert.deepEqual(kept({ x: -900, y: 900, scale: 1 }, limits, size), { x: 170, y: 260, scale: 1 });
  // What is small is not blown up, and is in the middle.
  assert.deepEqual(wholeOf({ left: -50, right: 50, top: 0, bottom: 20 }, size), {
    x: 0,
    y: 10,
    scale: 1.4,
  });
});
