import assert from "node:assert/strict";
import { test } from "node:test";
import { compileCalendar } from "../../../src/domain/projects/calendar.ts";
import {
  planChanges,
  planFingerprint,
  planRange,
  reachedBy,
  schedule,
  simulate,
  type Plan,
  type PlanInput,
} from "../../../src/domain/projects/schedule.ts";
import { FULL, HALF, INSTANCE, item, plan, RANGE, type Case, type Options } from "./plan-help.ts";

/**
 * The worked cases of docs/PROJECTS-SCHEDULING.md, section 4, by their number. What is expected
 * was calculated by hand: «4 6 0 0» is from 4 to 6 January 2027, total float 0 and free float 0.
 */

function made(input: PlanInput): Plan {
  const result = schedule(input);
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

const day = (date: string) => (date.startsWith("2027-01-") ? String(Number(date.slice(8))) : date);

function same(result: Plan, wanted: Record<string, string>) {
  const got = Object.fromEntries(
    Object.entries(wanted).map(([id, text]) => {
      const row = result.items.get(id);
      const all = row ? [day(row.start), day(row.finish), row.totalFloat, row.freeFloat] : [];
      return [id, all.slice(0, text ? text.split(" ").length : 0).join(" ")];
    }),
  );
  assert.deepEqual(got, wanted);
}

const codes = (result: Plan) => result.warnings.map(({ code, id }) => `${code} ${id}`);

function works(
  name: string,
  items: Case[],
  links: string[],
  wanted: Record<string, string>,
  options: Options & { warnings?: string[]; finish?: string } = {},
) {
  test(name, () => {
    const result = made(plan(items, links, options));
    same(result, wanted);
    assert.deepEqual(codes(result), options.warnings ?? []);
    if (options.finish) assert.equal(day(result.finish!), options.finish);
  });
}

const A = (days: number, more: Partial<Case> = {}): Case => ({ id: "A", days, ...more });
const B = (days: number, more: Partial<Case> = {}): Case => ({ id: "B", days, ...more });
const C = (days: number, more: Partial<Case> = {}): Case => ({ id: "C", days, ...more });
const holiday = { week: null, exceptions: [{ from: "2027-01-06", to: "2027-01-06", minutes: 0 }] };
const only = (date: string, minutes: number) => ({
  week: null,
  exceptions: [{ from: date, to: date, minutes }],
});
const ana = (week: number[], exceptions: { from: string; to: string; minutes: number }[] = []) => ({
  people: { ana: [{ week, exceptions }] },
});
const effort: Case = { id: "A", effort: 960, calendar: "ana" };

works("T01 FS", [A(3), B(2)], ["A>B"], { A: "4 6 0 0", B: "7 8 0 0" });
works("T02 FS over a weekend", [A(5), B(2)], ["A>B"], { A: "4 8", B: "11 12" });
works("T03 FS+2", [A(3), B(2)], ["A>B FS+2"], { A: "4 6 0 0", B: "11 12 0 0" });
works("T04 FS-1", [A(5), B(2)], ["A>B FS-1"], { A: "4 8 0 0", B: "8 11 0 0" });
works("T05 FS+2 calendar days", [A(5), B(1)], ["A>B FS+2c"], { B: "11 11" });
works("T05b FS+2 working days", [A(5), B(1)], ["A>B FS+2"], { B: "13 13" });
works("T06 SS+2", [A(5), B(4)], ["A>B SS+2"], { A: "4 8 0 0", B: "6 11 0 0" });
works("T07 FF", [A(5), B(2)], ["A>B FF"], { A: "4 8 0 0", B: "7 8 0 0" });
works("T08 FF+1", [A(5), B(2)], ["A>B FF+1"], { B: "8 11" });
works("T09 SF", [A(3, { notBefore: "2027-01-13" }), B(3)], ["A>B SF"], {
  A: "13 15 0",
  B: "8 12 3",
});
works(
  "T10 holiday",
  [A(3), B(2)],
  ["A>B"],
  { A: "4 7", B: "8 11" },
  { levels: [holiday, INSTANCE] },
);
works(
  "T11 the project works that holiday",
  [A(3)],
  [],
  { A: "4 6" },
  {
    levels: [only("2027-01-06", 480), holiday, INSTANCE],
  },
);
works(
  "T12 a Saturday worked",
  [A(6), B(1)],
  ["A>B"],
  { A: "4 9", B: "11 11" },
  {
    levels: [only("2027-01-09", 240), INSTANCE],
  },
);
works("T13 16 h, whole days", [effort], [], { A: "4 5" }, ana(FULL));
works("T14 16 h, half days", [effort], [], { A: "4 7" }, ana(HALF));
works("T15 16 h, three days a week", [effort], [], { A: "4 8" }, ana([360, 0, 360, 0, 360, 0, 0]));
works(
  "T16 16 h, half days and two away",
  [effort],
  [],
  { A: "4 11" },
  ana(HALF, [{ from: "2027-01-05", to: "2027-01-06", minutes: 0 }]),
);
works("T17 milestone", [A(5), { id: "M", milestone: true }, B(1)], ["A>M", "M>B"], {
  A: "4 8 0 0",
  M: "8 8 0 0",
  B: "11 11 0 0",
});
works(
  "T18 milestone +1, and one to begin with",
  [A(5), { id: "M", milestone: true }, { id: "K", milestone: true }, C(1)],
  ["A>M FS+1", "K>C"],
  { M: "11 11", K: "4 4", C: "5 5" },
);
works("T19 not before a Saturday", [A(2, { notBefore: "2027-01-09" })], [], { A: "11 12" });
works(
  "T20 deadline",
  [A(5, { deadline: "2027-01-07" })],
  [],
  { A: "4 8 -1 0" },
  {
    warnings: ["deadline A"],
  },
);
test("T21 two critical paths", () => {
  const input = plan(
    [A(2), B(3), C(3), { id: "E" }, { id: "D" }],
    ["A>B", "A>C", "A>E", "B>D", "C>D", "E>D"],
  );
  const result = made(input);
  same(result, { A: "4 5 0 0", B: "6 8 0 0", C: "6 8 0 0", E: "6 6 2 2", D: "11 11 0 0" });
  assert.deepEqual(result.criticalDependencies, ["A>B", "A>C", "B>D", "C>D"]);
});

const net = plan(
  [A(2), B(5), C(2), { id: "C2" }, { id: "D" }],
  ["A>B", "A>C", "C>C2", "B>D", "C2>D"],
);
test("T22 floats, T23 simulating three days more", () => {
  const stored = structuredClone(net.items);
  same(made(net), {
    A: "4 5 0 0",
    B: "6 12 0 0",
    C: "6 7 2 0",
    C2: "8 8 2 2",
    D: "13 13 0 0",
  });
  const told = simulate(net, new Map([["C", { amount: { kind: "days", days: 5 } }]]));
  assert.ok("after" in told);
  same(told.after, { B: "6 12 1 1", C: "6 12 0 0", C2: "13 13 0 0", D: "14 14 0 0" });
  assert.deepEqual(
    told.changes.map(({ id, after }) => `${id} ${day(after.start!)} ${day(after.finish!)}`),
    ["C 6 12", "C2 13 13", "D 14 14"],
  );
  assert.deepEqual([told.becomeCritical, told.noLongerCritical], [["C", "C2"], ["B"]]);
  assert.deepEqual([told.before.finish, told.after.finish], ["2027-01-13", "2027-01-14"]);
  assert.deepEqual(net.items, stored, "a simulation changes nothing");
});

test("T24 a cycle comes with its path, whatever the order", () => {
  const items = [{ id: "X" }, C(1), B(1), A(1), { id: "W" }];
  const links = ["C>X", "C>A", "W>B", "B>C", "A>B"];
  for (const input of [plan(items, links), plan([...items].reverse(), [...links].reverse())])
    assert.deepEqual(schedule(input), { ok: false, code: "cycle", path: ["A", "B", "C"] });
});
test("T25 what parents do not take", () => {
  const items = [{ id: "P" }, A(1, { parentId: "P" }), { id: "X" }];
  const fails = (...links: string[]) => schedule(plan(items, links));
  assert.deepEqual(fails("P>A"), { ok: false, code: "own_ancestor", path: ["P", "A"] });
  assert.deepEqual(fails("A>A"), { ok: false, code: "own_ancestor", path: ["A", "A"] });
  for (const [text, path] of [
    ["X>P FF", ["X", "P"]],
    ["X>P SF", ["X", "P"]],
    ["P>X SS", ["P", "X"]],
    ["P>X SF", ["P", "X"]],
  ] as const)
    assert.deepEqual(fails(text), { ok: false, code: "parent_dependency", path });
  assert.deepEqual(fails("P>X", "X>A"), { ok: false, code: "cycle", path: ["A", "P", "X"] });
});
test("T26 a parent between two", () => {
  const input = plan(
    [
      { id: "Y" },
      { id: "P", days: 9 },
      A(2, { parentId: "P" }),
      B(3, { parentId: "P" }),
      { id: "X" },
    ],
    ["Y>P", "A>B", "P>X"],
  );
  const result = made(input);
  same(result, { Y: "4 4 0 0", A: "5 6 0 0", B: "7 11 0 0", P: "5 11", X: "12 12 0 0" });
  assert.deepEqual(result.criticalDependencies, ["A>B", "P>X", "Y>P"]);
});
works(
  "T27 replan, not begun",
  [A(3), B(2)],
  ["A>B"],
  { A: "11 13", B: "14 15" },
  {
    status: "2027-01-11",
  },
);
works(
  "T28 replan, begun and late",
  [A(3, { actualStart: "2027-01-04" }), B(2)],
  ["A>B"],
  { A: "4 11 0 0", B: "12 13" },
  { status: "2027-01-11" },
);
works(
  "T29 finished late",
  [A(3, { actualStart: "2027-01-04", actualFinish: "2027-01-12" }), B(2)],
  ["A>B"],
  { A: "4 12  ", B: "13 14" },
);
const manual = (start: string, finish: string): Partial<Case> => ({
  mode: "manual",
  start,
  finish,
});
works(
  "T30 a manual one stays, in conflict",
  [A(5), B(2, manual("2027-01-07", "2027-01-08")), C(1)],
  ["A>B", "B>C"],
  { A: "4 8 -2", B: "7 8 0 0", C: "11 11 0 0" },
  { warnings: ["conflict B"] },
);
test("T31 with two calendars, what sets a date may still have float", () => {
  const input = plan([A(5, { calendar: "all" }), B(1)], ["A>B"]);
  const all = compileCalendar([{ week: Array(7).fill(480), exceptions: [] }], RANGE)!;
  same(made({ ...input, calendars: new Map([...input.calendars, ["all", all]]) }), {
    A: "4 8 2 2",
    B: "11 11 0 0",
  });
});
works(
  "T32 the clocks change on the 14th",
  [A(2), B(1)],
  ["A>B"],
  { A: "2027-03-12 2027-03-15", B: "2027-03-16 2027-03-16" },
  { start: "2027-03-12" },
);
works(
  "T34 neither an incident without dates nor what was cancelled hold anybody",
  [{ id: "I", mode: "manual" }, { id: "X", days: 9, cancelled: true }, A(1)],
  ["I>A", "X>A"],
  { A: "4 4", I: "", X: "" },
  { warnings: ["ignored_dependency I>A", "ignored_dependency X>A", "undated I"] },
);

works("an incident nobody depends on is not a warning", [{ id: "I", mode: "manual" }, A(1)], [], {
  I: "",
  A: "4 4",
});
works(
  "a phase keeps its own dates until something under it is planned",
  [
    { id: "P", days: 3 },
    { id: "I", mode: "manual", parentId: "P" },
    { id: "Q", days: 9 },
    { id: "R", parentId: "Q", cancelled: true },
    A(2, { parentId: "R" }),
  ],
  ["P>Q"],
  { P: "4 6 0 0", Q: "7 8", A: "7 8 0 0", R: "" },
);
works(
  "the limits of a parent are those of all under it",
  [
    { id: "P", notBefore: "2027-01-06", deadline: "2027-01-07" },
    { id: "Q", parentId: "P" },
    A(3, { parentId: "Q" }),
    B(1, { parentId: "P" }),
  ],
  [],
  { P: "6 8", Q: "6 8", A: "6 8 -1 0", B: "6 6 1 1" },
  { warnings: ["deadline P"] },
);
works(
  "another project holds dates, without being part of this one",
  [
    { id: "E", external: true, start: "2027-01-04", finish: "2027-01-12" },
    { id: "F", external: true, start: "2027-01-04", finish: "2027-06-30" },
    A(1),
    B(2),
  ],
  ["E>A"],
  { A: "13 13 0 0", B: "4 5 6 6", E: "" },
  { finish: "13" },
);
works(
  "begun before it could, on a Sunday",
  [A(3), B(2, { actualStart: "2027-01-03" })],
  ["A>B"],
  { A: "4 6 0 0", B: "3 5 1 1" },
  { warnings: ["out_of_sequence B"] },
);
works(
  "a manual one on days off is said, not moved",
  [A(1, manual("2027-01-09", "2027-01-10")), B(1)],
  ["A>B"],
  { A: "9 10", B: "11 11" },
  { warnings: ["non_working A"] },
);
test("without hours or estimate a package keeps the dates it has", () => {
  const stored = { calendar: "ana", start: "2027-01-05", finish: "2027-01-06" };
  const none = plan([{ id: "A", effort: 60, ...stored }, B(1)], ["A>B"], ana(Array(7).fill(0)));
  same(made(none), { A: "5 6", B: "7 7" });
  assert.deepEqual(codes(made(none)), ["no_capacity A"]);
  const unknown = plan([{ id: "A", effort: 0, ...stored }, B(1)], ["A>B"], ana(FULL));
  same(made(unknown), { A: "5 6 0 0", B: "7 7" });
  assert.deepEqual(codes(made(unknown)), ["no_effort A"]);
});
test("past the last day of the calendars it is refused, not invented", () => {
  assert.deepEqual(schedule(plan([A(9999)])), { ok: false, code: "horizon", path: ["A"] });
});
test("an empty project, and a deadline long before the calendars", () => {
  assert.deepEqual(made(plan([])).finish, null);
  assert.ok(made(plan([A(1, { deadline: "2001-01-01" })])).items.get("A")!.critical);
});

test("only what moves is written; a manual one never, its parent yes", () => {
  const input = plan(
    [
      { id: "P", mode: "manual" },
      A(3, { parentId: "P", start: "2027-01-04", finish: "2027-01-06" }),
      B(2, { start: "2027-01-06", finish: "2027-01-07" }),
      C(1, {
        ...manual("2027-01-05", "2027-01-05"),
        actualStart: "2027-01-05",
        actualFinish: "2027-01-06",
      }),
    ],
    ["A>B"],
  );
  const result = made(input);
  const changes = planChanges(input.items, result);
  assert.deepEqual(
    changes.map(({ id, after }) => `${id} ${day(after.start!)} ${day(after.finish!)}`),
    ["P 4 6", "B 7 8"],
  );
  const seen = planFingerprint(changes, result.finish);
  assert.equal(planFingerprint([...changes].reverse(), result.finish), seen);
  assert.notEqual(planFingerprint(changes, "2027-01-11"), seen);
  assert.notEqual(planFingerprint(changes.slice(1), result.finish), seen);
});

test("who a change reaches, through parents too", () => {
  const items = [
    A(1),
    { id: "P" },
    B(1, { parentId: "P" }),
    { id: "X" },
    { id: "G" },
    { id: "Y", parentId: "G" },
    { id: "Z" },
  ];
  const input = plan(items, ["A>P", "P>X", "X>Y"]);
  assert.deepEqual([...reachedBy(input, "A")].sort(), ["A", "B", "G", "P", "X", "Y"]);
  assert.deepEqual([...reachedBy(input, "Z")], ["Z"]);
  assert.equal(reachedBy(plan([A(1), B(1)], ["A>B", "B>A"]), "A").size, 0);
});

test("the days to compile leave room on both sides", () => {
  const items = [A(1, { actualStart: "2025-06-01" }), B(1, { notBefore: "2028-01-01" })].map(item);
  const range = planRange({ projectStart: "2027-01-04", statusDate: null, items });
  assert.ok(range.from < "2024-06-02" && range.from > "2024-05-01", range.from);
  assert.ok(range.to > "2047-12-31" && range.to < "2048-12-31", range.to);
});
