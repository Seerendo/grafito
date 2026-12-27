import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkQuery,
  dayOf,
  daysOf,
  groups,
  isDay,
  layoutSchema,
  MOMENTS,
  MY_LISTS,
  querySchema,
  sorts,
  timelineOf,
  UNDATED,
  valuesOf,
  VIEW_KINDS,
  viewSchema,
  type Known,
} from "../../../src/domain/projects/query.ts";

const KNOWN: Known = new Map([
  ["cost", { type: "money", multiple: false }],
  ["area", { type: "select", multiple: false }],
  ["areas", { type: "select", multiple: true }],
  ["done", { type: "boolean", multiple: false }],
  ["when", { type: "date", multiple: false }],
  ["notes", { type: "long", multiple: false }],
]);
const wrong = (field: string, op: string, value?: unknown) =>
  checkQuery(querySchema.parse({ where: [{ field, op, value }] }), KNOWN).length > 0;

test("the days of a view are those of who reads it", () => {
  const wednesday = "2026-06-17";
  for (const [value, day] of [
    ["2026-02-28", "2026-02-28"],
    ["today", wednesday],
    ["today-17", "2026-05-31"],
    ["today+14", "2026-07-01"],
    ["week", "2026-06-15"],
    ["week+6", "2026-06-21"],
    ["month", "2026-06-01"],
    ["month-1", "2026-05-31"],
  ] as const)
    assert.equal(dayOf(value, wednesday), day, value);
  assert.equal(dayOf("week", "2026-06-21"), "2026-06-15", "a Sunday ends its week");
  assert.equal(dayOf("today+1", "2028-02-28"), "2028-02-29");
  for (const value of ["", "tomorrow", "today+", "2026-02-30", "2026-6-1", "today+99999"])
    assert.equal(dayOf(value, wednesday), null, value);
  assert.ok(!isDay("2026-13-01"));
});

test("each field takes only what can be asked of it", () => {
  for (const [field, op, value] of [
    ["statusId", "is", ["a", "b"]],
    ["assigneeId", "empty", undefined],
    ["due", "to", "week+6"],
    ["title", "has", "red"],
    ["late", "is", true],
    ["fields.cost", "from", 10],
    ["fields.area", "not", "x"],
    ["fields.done", "is", false],
    ["fields.when", "from", "today"],
  ] as const)
    assert.ok(!wrong(field, op, value), field);
  for (const [field, op, value] of [
    ["nothing", "is", "a"],
    ["constructor", "is", "a"],
    ["fields.gone", "is", "a"],
    ["statusId", "from", "a"],
    ["statusId", "is", true],
    ["due", "to", "tomorrow"],
    ["title", "has", "  "],
    ["late", "is", "true"],
    ["late", "empty", undefined],
    ["fields.cost", "from", "10"],
  ] as const)
    assert.ok(wrong(field, op, value), `${field} ${op}`);
});

test("only what has an order is sorted by, and only what is one of a few is grouped by", () => {
  assert.ok(sorts("due", KNOWN) && sorts("fields.cost", KNOWN) && sorts("fields.when", KNOWN));
  assert.ok(!sorts("labels", KNOWN) && !sorts("fields.area", KNOWN) && !sorts("fields.x", KNOWN));
  assert.ok(groups("statusId", KNOWN) && groups("fields.area", KNOWN));
  assert.ok(
    !groups("title", KNOWN) && !groups("fields.areas", KNOWN) && !groups("fields.cost", KNOWN),
  );
});

test("a timeline: its groups in the order they come, and those without dates only counted", () => {
  const item = (key: string, startDate: string | null, endDate: string | null) => ({
    key,
    startDate,
    endDate,
  });
  const { groups, undated } = timelineOf(
    [
      item("ana", "2026-06-01", "2026-06-05"),
      item("ana", null, "2026-06-20"),
      item("", null, null),
      item("blas", "2026-07-10", "2026-07-01"),
      item("ana", "2026-05-20", null),
      item("blas", null, null),
    ],
    (one) => one.key,
  );
  assert.equal(undated, 2);
  assert.deepEqual(
    groups.map((group) => [group.key, group.items.length, group.span]),
    [
      ["ana", 3, { start: "2026-05-20", finish: "2026-06-20" }],
      // Written the other way round, it is drawn the right way.
      ["blas", 1, { start: "2026-07-01", finish: "2026-07-10" }],
    ],
  );
  assert.deepEqual(daysOf({ startDate: null, endDate: "2026-06-20" }), {
    start: "2026-06-20",
    finish: "2026-06-20",
  });
  assert.equal(daysOf({ startDate: null, endDate: null }), null);
  assert.deepEqual(checkQuery(querySchema.parse({ where: UNDATED }), new Map()), []);
});

test("a timeline is a view that keeps its scale; a view saved before has one", () => {
  assert.ok(VIEW_KINDS.includes("timeline"));
  assert.equal(layoutSchema.parse({}).zoom, "week");
  assert.equal(layoutSchema.parse({ zoom: "month", group: "assigneeId" }).zoom, "month");
  assert.ok(!layoutSchema.safeParse({ zoom: "century" }).success);
  assert.ok(
    viewSchema.safeParse({ name: "Plan", kind: "timeline", query: {}, layout: { zoom: "day" } })
      .success,
  );
  assert.ok(!viewSchema.safeParse({ name: "x", kind: "gantt", query: {}, layout: {} }).success);
});

test("the lists that are always there can be asked, alone and narrowed", () => {
  for (const where of Object.values(MY_LISTS))
    for (const moment of [[], ...Object.values(MOMENTS)])
      assert.deepEqual(
        checkQuery(querySchema.parse({ where: [...where, ...moment] }), new Map()),
        [],
      );
  assert.deepEqual(valuesOf(["me", "blas"], "ana"), ["ana", "blas"]);
});
