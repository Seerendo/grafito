import assert from "node:assert/strict";
import { test } from "node:test";
import { blocksOf } from "../../../src/domain/projects/paper.ts";
import {
  askedBy,
  dayPart,
  daysOfPeriod,
  periodOf,
  tableOf,
} from "../../../src/domain/projects/report.ts";

/** What a report is, without a database: its order, its periods and what is behind a figure. */

test("groups go before what they hold, and subtotals of columns after", () => {
  const cell = (row: string[], column: string[], value: number) => ({
    row,
    column,
    values: [value],
  });
  const order: Record<string, string[]> = { a: ["y", "x"], b: ["1", "2"], c: ["p", "q", ""] };
  const table = tableOf(
    { rows: ["a", "b"], columns: ["c"] },
    [
      cell([], [], 6),
      cell([], ["q"], 5),
      cell([], ["p"], 1),
      cell(["x"], [], 5),
      cell(["x"], ["q"], 5),
      cell(["x", "2"], [], 3),
      cell(["x", "1"], [], 2),
      cell(["x", "1"], ["q"], 2),
      cell(["y"], [], 1),
      cell(["y", "1"], [], 1),
    ],
    (field, a, b) => order[field]!.indexOf(a) - order[field]!.indexOf(b),
  );
  assert.deepEqual(table.columns, [["p"], ["q"], []]);
  assert.deepEqual(
    table.lines.map((line) => line.path.join("/")),
    ["y", "y/1", "x", "x/1", "x/2"],
  );
  assert.deepEqual(table.lines[2], { path: ["x"], sums: true, values: [[], [5], [5]] });
  assert.deepEqual(table.total, [[1], [5], [6]]);
});

test("a period, from any of its days, and the days it has", () => {
  assert.equal(periodOf("2027-01-03", "week"), "2026-12-28", "a week begins on Monday");
  assert.equal(periodOf("2027-05-31", "quarter"), "2027-04-01");
  assert.deepEqual(daysOfPeriod("2028-02-01", "month"), { from: "2028-02-01", to: "2028-02-29" });
  assert.deepEqual(daysOfPeriod("2026-12-28", "week"), { from: "2026-12-28", to: "2027-01-03" });
  assert.equal(dayPart("due:fortnight"), null);
  assert.equal(dayPart("title:month"), null);
});

test("the packages behind a figure, or none when they alone cannot say it", () => {
  assert.deepEqual(askedBy(["statusId", "due:month"], ["s"], ["2027-02-01"], 1), [
    { field: "statusId", op: "is", value: "s" },
    { field: "due", op: "from", value: "2027-02-01" },
    { field: "due", op: "to", value: "2027-02-28" },
  ]);
  assert.deepEqual(askedBy(["assigneeId"], [""], [], 1), [
    { field: "assigneeId", op: "empty", value: "" },
  ]);
  assert.equal(askedBy(["person"], ["ana"], [], 1), null);
});

test("on paper no column is lost, and each page says what its rows are", () => {
  assert.deepEqual(blocksOf([50, 40, 40, 40], 1, 200), [[0, 1, 2, 3]]);
  assert.deepEqual(blocksOf([50, 40, 40, 40], 1, 130), [
    [0, 1, 2],
    [0, 3],
  ]);
  assert.deepEqual(blocksOf([50, 400], 1, 130), [[0, 1]], "one that is too wide goes alone");
});
