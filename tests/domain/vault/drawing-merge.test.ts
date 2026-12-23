import assert from "node:assert/strict";
import test from "node:test";
import { mergeDrawing } from "../../../src/domain/vault/drawing-merge.ts";

const piece = (id: string, version = 1, index = id) => ({ id, version, index });
const said = (all: { id: string; version: number }[]) =>
  all.map((one) => `${one.id}${one.version}`).join(" ");

test("what each one drew stays, and of what both touched, the last", () => {
  const before = [piece("a"), piece("b")];
  assert.equal(
    said(
      mergeDrawing(
        before,
        [piece("a", 2), piece("b"), piece("c")],
        [piece("a"), piece("b", 5), piece("d")],
      ),
    ),
    "a2 b5 c1 d1",
  );
});

test("what one erased goes, unless the other changed it", () => {
  const before = [piece("a"), piece("b"), piece("c")];
  assert.equal(
    said(mergeDrawing(before, [piece("b"), piece("c", 2)], [piece("a"), piece("b")])),
    "b1 c2",
  );
  assert.equal(said(mergeDrawing(before, [], [piece("a", 3), piece("b"), piece("c")])), "a3");
});

test("they keep their depth", () => {
  assert.equal(
    said(mergeDrawing([], [piece("x", 1, "a2")], [piece("y", 1, "a1"), piece("z", 1, "a3")])),
    "y1 x1 z1",
  );
});
