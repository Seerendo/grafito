import assert from "node:assert/strict";
import { test } from "node:test";
import { coveredBy, givableAccess, memberLevel, withoutExcluded } from "../../src/domain/share.ts";

/** A public folder link without what its owner took out, and what an org admin may give. */

const portfolios = [
  { id: "raiz", parentId: null },
  { id: "a", parentId: "raiz" },
  { id: "b", parentId: "a" },
  { id: "x", parentId: "raiz" },
];
const documents = [
  { id: "d-raiz", portfolioId: "raiz" },
  { id: "d-a", portfolioId: "a" },
  { id: "d-b", portfolioId: "b" },
  { id: "d-x", portfolioId: "x" },
];

test("sin exclusiones, el enlace de la carpeta lo muestra todo", () => {
  const covered = coveredBy({ kind: "portfolio", targetId: "raiz" }, portfolios, documents);
  const left = withoutExcluded(covered, [], portfolios, documents);
  assert.deepEqual([...left.documentIds].sort(), ["d-a", "d-b", "d-raiz", "d-x"]);
});

test("un documento quitado deja de verse; el resto sigue", () => {
  const covered = coveredBy({ kind: "portfolio", targetId: "raiz" }, portfolios, documents);
  const left = withoutExcluded(
    covered,
    [{ kind: "document", targetId: "d-x" }],
    portfolios,
    documents,
  );
  assert.deepEqual([...left.documentIds].sort(), ["d-a", "d-b", "d-raiz"]);
  assert.ok(left.portfolioIds.has("x"));
});

test("una carpeta quitada se lleva todo lo que tiene dentro", () => {
  const covered = coveredBy({ kind: "portfolio", targetId: "raiz" }, portfolios, documents);
  const left = withoutExcluded(
    covered,
    [{ kind: "portfolio", targetId: "a" }],
    portfolios,
    documents,
  );
  assert.deepEqual([...left.documentIds].sort(), ["d-raiz", "d-x"]);
  assert.deepEqual([...left.portfolioIds].sort(), ["raiz", "x"]);
});

test("el admin de la organización nunca da más de lo recibido", () => {
  assert.deepEqual(givableAccess("read"), ["none", "read"]);
  assert.deepEqual(givableAccess("edit"), ["none", "read", "edit"]);
  assert.deepEqual(givableAccess("admin"), ["none", "read", "edit", "admin"]);
  // Lo suyo manda; si no, lo de la organización; si no, lo recibido; siempre con tope.
  assert.equal(memberLevel("edit", null, null), "edit");
  assert.equal(memberLevel("edit", "read", null), "read");
  assert.equal(memberLevel("edit", "none", "edit"), "edit");
  assert.equal(memberLevel("read", null, "edit"), "read");
  assert.equal(memberLevel("read", "admin", null), "read");
});
