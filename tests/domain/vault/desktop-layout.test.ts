import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrange,
  CELL_HEIGHT,
  CELL_WIDTH,
  cellAt,
  columnsFor,
  parseLayout,
  parseWallpaper,
  placeAt,
  readingOrder,
  spatialStep,
  wallpaperValue,
} from "../../../src/domain/vault/desktop-layout.ts";

const plain = (cells: Map<string, { col: number; row: number }>) =>
  Object.fromEntries([...cells].map(([key, cell]) => [key, `${cell.col},${cell.row}`]));

test("without a layout the icons fill the grid row by row", () => {
  assert.deepEqual(plain(arrange(["a", "b", "c", "d", "e"], null, 2)), {
    a: "0,0",
    b: "1,0",
    c: "0,1",
    d: "1,1",
    e: "0,2",
  });
  assert.equal(columnsFor(CELL_WIDTH * 3 + 5), 3);
  assert.equal(columnsFor(10), 1);
});

test("saved cells stay; new icons, clashes and cells past the width take the first free", () => {
  const saved = {
    a: { col: 3, row: 2 },
    b: { col: 0, row: 0 },
    c: { col: 0, row: 0 },
    d: { col: 9, row: 0 },
  };
  assert.deepEqual(plain(arrange(["a", "b", "c", "d", "new"], saved, 4)), {
    a: "3,2",
    b: "0,0",
    c: "1,0",
    d: "2,0",
    new: "3,0",
  });
  assert.deepEqual(readingOrder(arrange(["a", "b", "c"], saved, 4)), ["b", "c", "a"]);
});

test("a dragged icon lands on the cell under the pointer, a group keeps its shape", () => {
  const cells = arrange(["a", "b", "c", "d"], null, 4);
  assert.deepEqual(placeAt(cells, ["a"], "a", { col: 2, row: 3 }, 4), {
    b: { col: 1, row: 0 },
    c: { col: 2, row: 0 },
    d: { col: 3, row: 0 },
    a: { col: 2, row: 3 },
  });
  const group = placeAt(cells, ["a", "b"], "b", { col: 3, row: 2 }, 4);
  assert.deepEqual(group.b, { col: 3, row: 2 });
  assert.deepEqual(group.a, { col: 2, row: 2 });
  // Onto another icon: the next free cell instead, nothing is covered.
  const onto = placeAt(cells, ["a"], "a", { col: 3, row: 0 }, 4);
  assert.deepEqual(onto.a, { col: 0, row: 1 });
  assert.deepEqual(onto.d, { col: 3, row: 0 });
  // Past the right edge it stays inside the grid.
  const edge = placeAt(cells, ["c", "d"], "c", { col: 3, row: 1 }, 4);
  assert.deepEqual(edge.c, { col: 3, row: 1 });
  assert.deepEqual(edge.d, { col: 0, row: 2 });
});

test("the cell under a point", () => {
  assert.deepEqual(cellAt(CELL_WIDTH * 2 + 1, CELL_HEIGHT * 3 - 1, 5), { col: 2, row: 2 });
  assert.deepEqual(cellAt(-40, -3, 5), { col: 0, row: 0 });
  assert.deepEqual(cellAt(CELL_WIDTH * 30, 0, 5), { col: 4, row: 0 });
});

test("arrows go to the nearest icon that way, on the same line first", () => {
  const cells = new Map([
    ["a", { col: 0, row: 0 }],
    ["b", { col: 4, row: 0 }],
    ["c", { col: 1, row: 3 }],
    ["d", { col: 5, row: 4 }],
  ]);
  assert.equal(spatialStep(cells, "a", "ArrowRight"), "b");
  assert.equal(spatialStep(cells, "a", "ArrowDown"), "c");
  assert.equal(spatialStep(cells, "c", "ArrowUp"), "a");
  assert.equal(spatialStep(cells, "b", "ArrowRight"), "c");
  assert.equal(spatialStep(cells, "c", "ArrowLeft"), "b");
  assert.equal(spatialStep(cells, "d", "ArrowDown"), "d");
  assert.equal(spatialStep(cells, null, "ArrowDown"), "a");
  assert.equal(spatialStep(cells, "c", "Home"), "a");
  assert.equal(spatialStep(cells, "a", "End"), "d");
});

test("layouts and backgrounds read back keep only what is well formed", () => {
  assert.deepEqual(
    parseLayout({
      "doc:a": { col: 1, row: 2 },
      "doc:b": { col: -1, row: 0 },
      "doc:c": { col: 1.5, row: 0 },
      "doc:d": "x",
      "doc:e": { col: 5000, row: 0 },
    }),
    { "doc:a": { col: 1, row: 2 } },
  );
  assert.equal(parseLayout([]), null);
  assert.equal(parseLayout(null), null);

  assert.deepEqual(parseWallpaper("preset:bosque"), { kind: "preset", id: "bosque" });
  assert.deepEqual(parseWallpaper("preset:toString"), { kind: "none" });
  assert.deepEqual(parseWallpaper("doc:abc-1"), { kind: "image", docId: "abc-1" });
  assert.deepEqual(parseWallpaper("doc:<script>"), { kind: "none" });
  assert.deepEqual(parseWallpaper(null), { kind: "none" });
  assert.equal(wallpaperValue({ kind: "preset", id: "ocaso" }), "preset:ocaso");
  assert.equal(wallpaperValue({ kind: "none" }), "");
});
