import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkQuery,
  dayOf,
  groups,
  isDay,
  MOMENTS,
  MY_LISTS,
  querySchema,
  sorts,
  valuesOf,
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

test("the lists that are always there can be asked, alone and narrowed", () => {
  for (const where of Object.values(MY_LISTS))
    for (const moment of [[], ...Object.values(MOMENTS)])
      assert.deepEqual(
        checkQuery(querySchema.parse({ where: [...where, ...moment] }), new Map()),
        [],
      );
  assert.deepEqual(valuesOf(["me", "blas"], "ana"), ["ana", "blas"]);
});
