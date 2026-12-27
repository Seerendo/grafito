import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf, dayNumber } from "../../../src/domain/calendar/time.ts";
import {
  arrow,
  boxOf,
  dayAt,
  diamondOf,
  dragged,
  inView,
  linkIndex,
  linksBetween,
  linkType,
  ticks,
  timeScale,
  treeRows,
  xOf,
  ZOOMS,
} from "../../../src/domain/projects/gantt.ts";

const day = dayNumber;

test("the scale holds every date with room at both sides, at each zoom", () => {
  for (const zoom of ZOOMS) {
    const scale = timeScale(["2027-03-10", "2026-12-01"], zoom, 900);
    assert.ok(xOf(scale, day("2026-12-01")) >= 240);
    assert.ok(scale.width - xOf(scale, day("2027-03-11")) >= 240 - scale.day);
    assert.ok(scale.width >= 900);
  }
});

test("without dates, or with an absurd one, the drawing still has a size to scroll", () => {
  assert.ok(timeScale([], "day", 900).width >= 900);
  assert.ok(timeScale(["1900-01-01", "2199-12-31"], "day", 900).width <= 32 * 40_000);
});

test("a day and its pixels go both ways, across a change of clocks and of year", () => {
  const scale = timeScale(["2026-10-20", "2027-04-05"], "week", 900);
  for (const date of ["2026-10-25", "2026-12-31", "2027-01-01", "2027-03-28"]) {
    assert.equal(dateOf(dayAt(scale, xOf(scale, day(date)))), date);
    assert.equal(dateOf(dayAt(scale, xOf(scale, day(date)) + scale.day - 0.1)), date);
  }
});

test("a finish is inside its bar: one day is one day wide", () => {
  const scale = timeScale(["2027-03-01"], "day", 900);
  assert.equal(boxOf(scale, { start: "2027-03-01", finish: "2027-03-01" }).width, 32);
  assert.equal(boxOf(scale, { start: "2027-03-01", finish: "2027-03-05" }).width, 160);
  const far = timeScale(["2027-03-01"], "year", 900);
  assert.equal(boxOf(far, { start: "2027-03-01", finish: "2027-03-01" }).width, 4);
});

test("a milestone is in the middle of its day", () => {
  const scale = timeScale(["2027-03-01"], "day", 900);
  const box = diamondOf(scale, "2027-03-01");
  assert.equal(box.left + box.width / 2, xOf(scale, day("2027-03-01")) + 16);
});

test("the header has no holes nor overlaps, and begins where each unit does", () => {
  for (const zoom of ZOOMS) {
    const from = day("2027-01-20");
    const to = day("2029-03-02");
    const { top, low } = ticks(zoom, from, to);
    for (const line of [top, low]) {
      assert.ok(line[0]!.day <= from);
      const last = line.at(-1)!;
      assert.ok(last.day <= to && last.day + last.days > to);
      for (let at = 1; at < line.length; at++)
        assert.equal(line[at]!.day, line[at - 1]!.day + line[at - 1]!.days);
    }
  }
  const weeks = ticks("week", day("2027-01-01"), day("2027-01-15")).low;
  assert.deepEqual(
    weeks.map((tick) => dateOf(tick.day)),
    ["2026-12-28", "2027-01-04", "2027-01-11"],
  );
  const leap = ticks("month", day("2028-02-10"), day("2028-02-11")).low;
  assert.deepEqual(leap, [{ day: day("2028-02-01"), days: 29, unit: "month" }]);
  const quarters = ticks("year", day("2027-02-10"), day("2027-07-01")).low;
  assert.deepEqual(
    quarters.map((tick) => dateOf(tick.day)),
    ["2027-01-01", "2027-04-01", "2027-07-01"],
  );
});

test("what is drawn covers what is seen, does not grow with the total, and moves in steps", () => {
  for (const total of [1_000, 10_000])
    for (const at of [0, 37, 500, total - 20]) {
      const { first, last } = inView(at, 20, total, 8, 8);
      assert.ok(first <= at && last >= Math.min(total, at + 20));
      assert.ok(last - first <= 20 + 2 * 16);
    }
  assert.deepEqual(inView(101, 20, 1_000, 8, 8), inView(102, 20, 1_000, 8, 8));
  assert.deepEqual(inView(0, 20, 5, 8, 8), { first: 0, last: 5 });
  // The list got shorter below the scroll.
  assert.deepEqual(inView(900, 20, 5, 8, 8), { first: 5, last: 5 });
});

const node = (id: string, parentId: string | null = null, hasChildren?: boolean) => ({
  id,
  parentId,
  hasChildren,
});

test("the tree is a list in order, with its levels and places", () => {
  const rows = [node("a"), node("b"), node("a1", "a"), node("a2", "a"), node("a1x", "a1")];
  assert.deepEqual(
    treeRows(rows, new Set()).map((item) => [
      item.row.id,
      item.level,
      item.place,
      item.siblings,
      item.branch,
    ]),
    [
      ["a", 1, 1, 2, true],
      ["a1", 2, 1, 2, true],
      ["a1x", 3, 1, 1, false],
      ["a2", 2, 2, 2, false],
      ["b", 1, 2, 2, false],
    ],
  );
  const shut = treeRows(rows, new Set(["a1"]));
  assert.deepEqual(
    shut.map((item) => item.row.id),
    ["a", "a1", "a2", "b"],
  );
  assert.equal(shut[1]!.open, false);
});

test("a branch still on the server can be opened; a lost parent and a circle break nothing", () => {
  assert.equal(treeRows([node("a", null, true)], new Set())[0]!.branch, true);
  const list = treeRows([node("x", "gone"), node("p", "q"), node("q", "p")], new Set());
  assert.deepEqual(
    list.map((item) => [item.row.id, item.level]),
    [["x", 1]],
  );
});

test("links in view: those with one end there, once each", () => {
  const rowOf = new Map(["a", "b", "c", "d", "e"].map((id, at) => [id, at]));
  const links = [
    { from: "a", to: "b" }, // 0: above
    { from: "a", to: "c" }, // 1: comes in
    { from: "d", to: "c" }, // 2: both inside, upwards
    { from: "d", to: "e" }, // 3: goes out
    { from: "a", to: "e" }, // 4: goes past
    { from: "c", to: "hidden" }, // 5
    { from: "c", to: "c" }, // 6
  ];
  const index = linkIndex(links, rowOf, 5);
  assert.deepEqual(linksBetween(index, 2, 4).sort(), [1, 2, 3]);
  assert.deepEqual(linksBetween(index, 0, 5).sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual(linksBetween(index, 0, 0), []);
});

test("links in view are the same as looking at all of them", () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const rowOf = new Map(Array.from({ length: 200 }, (_, at) => [`r${at}`, at]));
  const links = Array.from({ length: 300 }, () => ({
    from: `r${random(210)}`,
    to: `r${random(210)}`,
  }));
  const index = linkIndex(links, rowOf, 200);
  for (let round = 0; round < 50; round++) {
    const first = random(190);
    const last = first + random(200 - first);
    const inside = (id: string) => (rowOf.get(id) ?? -1) >= first && (rowOf.get(id) ?? -1) < last;
    const slow = links.flatMap((link, at) =>
      link.from !== link.to &&
      rowOf.has(link.from) &&
      rowOf.has(link.to) &&
      (inside(link.from) || inside(link.to))
        ? [at]
        : [],
    );
    assert.deepEqual(
      linksBetween(index, first, last).sort((a, b) => a - b),
      slow,
    );
  }
});

test("each kind of arrow leaves and arrives by its side", () => {
  const one = { left: 100, width: 50, y: 18 };
  const after = { left: 200, width: 50, y: 90 };
  assert.equal(arrow("FS", one, after, 36).line, "M150 18H158V90H195");
  assert.equal(arrow("FS", one, after, 36).head, "M200 90L195 86V94Z");
  assert.equal(arrow("SS", one, after, 36).line, "M100 18H92V90H195");
  assert.equal(arrow("FF", one, after, 36).line, "M150 18H258V90H255");
  assert.equal(arrow("SF", one, after, 36).line, "M100 18H92V36H258V90H255");
});

test("an arrow that goes back passes between two rows, also upwards", () => {
  const one = { left: 100, width: 50, y: 90 };
  const before = { left: 120, width: 50, y: 18 };
  assert.equal(arrow("FS", one, before, 36).line, "M150 90H158V72H112V18H115");
});

test("moving keeps the length; stretching never goes before the start", () => {
  const span = { start: "2027-02-26", finish: "2027-03-02" };
  assert.deepEqual(dragged(span, "move", 3), { start: "2027-03-01", finish: "2027-03-05" });
  assert.deepEqual(dragged(span, "move", -60), { start: "2026-12-28", finish: "2027-01-01" });
  assert.deepEqual(dragged(span, "stretch", 2), { start: "2027-02-26", finish: "2027-03-04" });
  assert.deepEqual(dragged(span, "stretch", -9), { start: "2027-02-26", finish: "2027-02-26" });
});

test("the ends joined say the kind of link", () => {
  assert.equal(linkType("finish", "start"), "FS");
  assert.equal(linkType("start", "start"), "SS");
  assert.equal(linkType("finish", "finish"), "FF");
  assert.equal(linkType("start", "finish"), "SF");
});
