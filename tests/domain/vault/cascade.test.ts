import assert from "node:assert/strict";
import { test } from "node:test";
import { cascadeDeletes, liveDocuments } from "../../../src/domain/vault/portfolios.ts";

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
