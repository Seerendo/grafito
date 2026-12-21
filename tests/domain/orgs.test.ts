import assert from "node:assert/strict";
import { test } from "node:test";
import { orgPath, withPaths } from "../../src/domain/orgs.ts";

test("each organization comes with its whole path, also when its parents make a circle", () => {
  const orgs = [
    { id: "n", name: "Norte", parentId: "v" },
    { id: "v", name: "Ventas", parentId: "e" },
    { id: "e", name: "Empresa", parentId: null },
    { id: "a", name: "A", parentId: "b" },
    { id: "b", name: "B", parentId: "a" },
  ];
  const paths = Object.fromEntries(withPaths(orgs).map((org) => [org.id, org.path]));
  assert.equal(paths.n, "Empresa › Ventas › Norte");
  assert.equal(paths.a, "B › A");
  for (const org of orgs) assert.equal(paths[org.id], orgPath(orgs, org.id));
});

test("twenty thousand organizations get their paths at once", () => {
  const orgs = Array.from({ length: 20_000 }, (_, i) => ({
    id: `o${i}`,
    name: `Organización ${i}`,
    parentId: i % 10 ? `o${i - 1}` : null,
  }));
  const start = performance.now();
  assert.equal(withPaths(orgs).length, 20_000);
  assert.ok(performance.now() - start < 1000);
});
