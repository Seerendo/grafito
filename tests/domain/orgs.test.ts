import assert from "node:assert/strict";
import { test } from "node:test";
import { orgTree, treeRows, withPaths } from "../../src/domain/orgs.ts";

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
  assert.equal(paths.b, "A › B");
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

test("the tree has each organization followed by those inside it, by name", () => {
  const orgs = [
    { id: "n", name: "Norte", parentId: "v" },
    { id: "z", name: "Zeta", parentId: null },
    { id: "v", name: "Ventas", parentId: "e" },
    { id: "a", name: "Álmacén", parentId: "e" },
    { id: "e", name: "Empresa", parentId: null },
    { id: "s", name: "Sur", parentId: "v" },
  ];
  const tree = orgTree(orgs);
  assert.deepEqual(
    tree.map((org) => org.path),
    [
      "Empresa",
      "Empresa › Álmacén",
      "Empresa › Ventas",
      "Empresa › Ventas › Norte",
      "Empresa › Ventas › Sur",
      "Zeta",
    ],
  );
  assert.deepEqual(
    treeRows(tree).map(({ depth, label }) => [depth, label]),
    [
      [0, "Empresa"],
      [1, "Álmacén"],
      [1, "Ventas"],
      [2, "Norte"],
      [2, "Sur"],
      [0, "Zeta"],
    ],
  );
  // A page that starts in the middle: whose parent is not in it says where it is.
  assert.deepEqual(
    treeRows(tree.slice(2)).map(({ depth, label }) => [depth, label]),
    [
      [0, "Empresa › Ventas"],
      [1, "Norte"],
      [1, "Sur"],
      [0, "Zeta"],
    ],
  );
});

test("a tree of twenty thousand, one inside another, is made at once", () => {
  const orgs = Array.from({ length: 20_000 }, (_, i) => ({
    id: `o${i}`,
    name: `Organización ${i}`,
    parentId: i % 10 ? `o${i - 1}` : null,
  }));
  const start = performance.now();
  assert.equal(orgTree(orgs).length, 20_000);
  assert.ok(performance.now() - start < 1000);
});
