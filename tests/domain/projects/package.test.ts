import assert from "node:assert/strict";
import { test } from "node:test";
import { clashes, roleIn, treeOf } from "../../../src/domain/projects/package.ts";

test("what somebody is in a package, and watching is nothing", () => {
  const item = {
    authorId: "ana",
    assigneeId: "blas",
    responsibleId: "ana",
    people: [
      { userId: "ana", role: "watcher" as const },
      { userId: "carla", role: "reviewer" as const },
      { userId: "dani", role: "watcher" as const },
    ],
  };
  assert.deepEqual(roleIn(item, "ana"), ["author", "responsible"]);
  assert.deepEqual(roleIn(item, "carla"), ["reviewer"]);
  assert.deepEqual(roleIn(item, "dani"), []);
});

test("two at once clash only in the same field, and it says who was the last", () => {
  const since = [
    { version: 2, actorName: "Ana", changes: [{ field: "title" }, { field: "labels" }] },
    { version: 3, actorName: "Blas", changes: [{ field: "title" }] },
  ];
  assert.deepEqual(clashes(["description"], since), []);
  assert.deepEqual(clashes(["description", "title"], since), [{ field: "title", by: "Blas" }]);
});

test("a tree in the order given, without losing those whose parent is not there", () => {
  const rows = [
    { id: "b", parentId: "a" },
    { id: "a", parentId: null },
    { id: "x", parentId: "gone" },
    { id: "c", parentId: "b" },
    { id: "d", parentId: "a" },
  ];
  assert.deepEqual(
    treeOf(rows).map(({ item, depth }) => `${depth}${item.id}`),
    ["0a", "1b", "2c", "1d", "0x"],
  );
  const chain = Array.from({ length: 20_000 }, (_, n) => ({
    id: `${n}`,
    parentId: n ? `${n - 1}` : null,
  }));
  assert.equal(treeOf(chain).at(-1)!.depth, 19_999);
});
