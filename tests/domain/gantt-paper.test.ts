import assert from "node:assert/strict";
import { test } from "node:test";
import { arrow } from "../../src/domain/projects/gantt.ts";
import {
  MOST_ACROSS,
  paperTime,
  pathSteps,
  withoutDone,
} from "../../src/domain/projects/gantt-paper.ts";
import { paperSchema } from "../../src/domain/projects/query.ts";

const row = (id: string, start: string | null, finish = start, more = {}) => ({
  id,
  parentId: null as string | null,
  start,
  finish,
  deadline: null,
  baseline: null,
  done: false,
  ...more,
});

test("across one sheet every date fits, whatever they are", () => {
  for (const [start, finish] of [
    ["2027-01-04", "2027-01-05"],
    ["2027-01-04", "2027-12-20"],
    ["2020-01-01", "2031-12-31"],
    ["0202-01-01", "2027-01-01"],
  ] as const) {
    const { scale, parts, fitted } = paperTime([row("a", start, finish)], "2027-02-01", "fit", 700);
    assert.equal(parts.length, 1);
    assert.equal(fitted, false);
    assert.ok(Math.abs(scale.day * scale.days - 700) < 0.001);
    assert.equal(parts[0]!.to - parts[0]!.from + 1, scale.days);
  }
});

test("the header is that of the room a day has", () => {
  const zoom = (finish: string) =>
    paperTime([row("a", "2027-01-01", finish)], "2027-01-01", "fit", 700).scale.zoom;
  assert.deepEqual(
    ["2027-01-20", "2027-04-10", "2028-06-01", "2031-01-01", "2060-01-01"].map(zoom),
    ["day", "week", "month", "quarter", "year"],
  );
});

test("at a scale it takes sheets side by side, with every day once", () => {
  const { parts, scale } = paperTime(
    [row("a", "2027-01-04", "2027-06-30")],
    "2027-01-04",
    "week",
    700,
  );
  assert.ok(parts.length > 1 && parts.length <= MOST_ACROSS);
  assert.equal(parts[0]!.from, scale.first);
  assert.equal(parts.at(-1)!.to, scale.first + scale.days - 1);
  for (let at = 1; at < parts.length; at += 1) assert.equal(parts[at]!.from, parts[at - 1]!.to + 1);
});

test("one that would take too many sheets goes across one, and it is said", () => {
  const { parts, fitted } = paperTime(
    [row("a", "2020-01-01", "2030-01-01")],
    "2027-01-01",
    "day",
    700,
  );
  assert.deepEqual([parts.length, fitted], [1, true]);
});

test("without any date it is around today", () => {
  const { scale } = paperTime([row("a", null)], "2027-02-01", "fit", 700);
  assert.ok(scale.days >= 7 && Number.isFinite(scale.day));
});

test("what is finished goes, unless it holds something that is not", () => {
  const rows = [
    row("phase", "2027-01-01", "2027-01-09", { done: true }),
    row("open", "2027-01-01", "2027-01-02", { parentId: "phase" }),
    row("closed", "2027-01-01", "2027-01-02", { parentId: "phase", done: true }),
    row("other", "2027-01-01", "2027-01-02", { done: true }),
  ];
  assert.deepEqual(
    withoutDone(rows).map((one) => one.id),
    ["phase", "open"],
  );
  // One inside itself does not go round for ever.
  assert.equal(withoutDone([row("a", null, null, { parentId: "a" })]).length, 1);
});

test("the arrows of the screen are read as lines", () => {
  const drawn = arrow("FS", { left: 10, width: 20, y: 11 }, { left: 60, width: 20, y: 33 }, 22);
  assert.deepEqual(pathSteps(drawn.line), [
    { to: "M", x: 30, y: 11 },
    { to: "L", x: 38, y: 11 },
    { to: "L", x: 38, y: 33 },
    { to: "L", x: 55, y: 33 },
  ]);
  assert.deepEqual(pathSteps(drawn.head).at(-1), { to: "Z" });
  assert.deepEqual(pathSteps("M-1.5 2e1V-3"), [
    { to: "M", x: -1.5, y: 20 },
    { to: "L", x: -1.5, y: -3 },
  ]);
});

test("a design says what it leaves unsaid, and does not repeat a part", () => {
  const made = paperSchema.parse({ blocks: [{ id: "a", kind: "gantt" }] });
  assert.deepEqual([made.size, made.landscape], ["a4", false]);
  assert.deepEqual(made.blocks[0], {
    id: "a",
    title: "",
    fresh: false,
    turn: "same",
    kind: "gantt",
    time: "fit",
    facts: ["start", "finish"],
    done: true,
    links: true,
    baseline: "",
  });
  const no = (paper: unknown) => assert.equal(paperSchema.safeParse(paper).success, false);
  no({ blocks: [] });
  no({
    blocks: [
      { id: "a", kind: "facts" },
      { id: "a", kind: "cover" },
    ],
  });
  no({ blocks: [{ id: "a", kind: "picture" }] });
  no({ blocks: Array.from({ length: 21 }, (_, at) => ({ id: String(at), kind: "cover" })) });
});
