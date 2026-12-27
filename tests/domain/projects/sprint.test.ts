import assert from "node:assert/strict";
import { test } from "node:test";
import {
  burnOf,
  doneOf,
  leftOf,
  velocityOf,
  type Figures,
} from "../../../src/domain/projects/sprint.ts";

const figures = (points: number, done: number, more: Partial<Figures> = {}): Figures => ({
  packages: 4,
  packagesDone: 1,
  points,
  pointsDone: done,
  minutes: 600,
  minutesLeft: 450,
  ...more,
});

test("what is left and what is done, in each unit", () => {
  const now = figures(20, 8);
  assert.deepEqual([leftOf(now, "points"), doneOf(now, "points")], [12, 8]);
  assert.deepEqual([leftOf(now, "packages"), doneOf(now, "packages")], [3, 1]);
  assert.deepEqual([leftOf(now, "minutes"), doneOf(now, "minutes")], [450, 150]);
  // More left than was estimated: nothing is done, and not less than nothing.
  assert.equal(doneOf(figures(0, 0, { minutesLeft: 900 }), "minutes"), 0);
});

test("a day nobody wrote down is a gap, and one to come is not", () => {
  const range = { from: "2026-03-02", to: "2026-03-08" };
  // Monday to Friday are worked.
  const worked = [true, true, true, true, true, false, false];
  const days = burnOf(
    range,
    [
      { day: "2026-03-02", ...figures(20, 0) },
      { day: "2026-03-04", ...figures(24, 8) },
    ],
    "points",
    { today: "2026-03-05", worked },
  );
  assert.deepEqual(
    days.map((day) => day.left),
    [20, null, 16, null, null, null, null],
  );
  assert.deepEqual(
    days.map((day) => day.gap),
    [false, true, false, false, false, false, false],
  );
  assert.equal(days[2]!.scope, 24, "what came in is in the scope");
  // An even pace from the first scope, that stops on the days nobody works.
  assert.deepEqual(
    days.map((day) => Math.round(day.ideal!)),
    [16, 12, 8, 4, 0, 0, 0],
  );
});

test("without a calendar all the days count, and with no figures there is no pace", () => {
  const range = { from: "2026-03-02", to: "2026-03-03" };
  const now = { today: "2026-03-02", worked: [] };
  const [first] = burnOf(range, [{ day: "2026-03-02", ...figures(10, 0) }], "points", now);
  assert.equal(first!.ideal, 5);
  assert.equal(burnOf(range, [], "points", now)[0]!.ideal, null);
  const none = burnOf(range, [{ day: "2026-03-02", ...figures(10, 0) }], "points", {
    today: "2026-03-02",
    worked: [false, false],
  });
  assert.deepEqual([none[0]!.ideal, none[1]!.ideal], [5, 0]);
});

test("the speed of a team is the mean of its last three sprints", () => {
  assert.equal(velocityOf([]), null);
  const ended = [10, 20, 31, 400].map((done) => figures(400, done));
  assert.deepEqual(velocityOf(ended), { sprints: 3, points: 20.3, packages: 1 });
});
