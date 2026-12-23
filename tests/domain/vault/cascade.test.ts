import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cascadeDeletes,
  liveDocuments,
  withoutCircles,
} from "../../../src/domain/vault/portfolios.ts";

/** A portfolio deleted elsewhere takes its portfolios and documents along, here too. */

const portfolios = [
  { id: "a", parentId: null },
  { id: "b", parentId: "a" },
  { id: "c", parentId: "b" },
  { id: "x", parentId: null },
];
const documents = [
  { id: "1", portfolioId: "a" },
  { id: "2", portfolioId: "c" },
  { id: "3", portfolioId: "x" },
  { id: "4", portfolioId: null },
];

test("deleting a portfolio removes its subtree and the documents in it", () => {
  const kept = cascadeDeletes(portfolios, documents, { portfolios: ["b"], documents: ["4"] });
  assert.deepEqual(
    kept.portfolios.map((item) => item.id),
    ["a", "x"],
  );
  assert.deepEqual(
    kept.documents.map((item) => item.id),
    ["1", "3"],
  );
});

test("lists show only documents whose portfolio still exists", () => {
  const live = liveDocuments(documents, [{ id: "a" }, { id: "x" }]);
  assert.deepEqual(
    live.map((item) => item.id),
    ["1", "3", "4"],
  );
});

test("two portfolios moved into each other: the one that arrives last stays where it was", () => {
  const stored = [
    { id: "a", parentId: "b" },
    { id: "b", parentId: "x" },
    { id: "x", parentId: null },
  ];
  assert.deepEqual(withoutCircles(stored, [{ id: "b", parentId: "a" }]), [
    { id: "b", parentId: "x" },
  ]);
  // Into itself, and one that was not there.
  assert.deepEqual(withoutCircles([], [{ id: "n", parentId: "n" }]), [{ id: "n", parentId: null }]);
});

test("a swap that arrives together is not a circle", () => {
  const stored = [
    { id: "a", parentId: null },
    { id: "b", parentId: "a" },
  ];
  const swap = [
    { id: "a", parentId: "b" },
    { id: "b", parentId: null },
  ];
  assert.deepEqual(withoutCircles(stored, swap), swap);
});

test("what was written here and not sent stays, in the first portfolio that does", () => {
  const kept = cascadeDeletes(
    [...portfolios, { id: "new", parentId: "c" }],
    [...documents, { id: "5", portfolioId: "c" }, { id: "6", portfolioId: "new" }],
    { portfolios: ["b"] },
    { portfolios: new Set(["new"]), documents: new Set(["5", "6"]) },
  );
  assert.deepEqual(kept.portfolios, [
    { id: "a", parentId: null },
    { id: "x", parentId: null },
    { id: "new", parentId: "a" },
  ]);
  assert.deepEqual(
    kept.documents.map((item) => [item.id, item.portfolioId]),
    [
      ["1", "a"],
      ["3", "x"],
      ["4", null],
      ["5", "a"],
      ["6", "new"],
    ],
  );
});
