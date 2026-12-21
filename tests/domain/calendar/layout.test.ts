import assert from "node:assert/strict";
import { test } from "node:test";
import { placeBars, placeDay } from "../../../src/domain/calendar/layout.ts";

test("los eventos que coinciden se reparten el ancho, sin taparse", () => {
  let state = 3;
  const random = (size: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * size);
  };
  for (let round = 0; round < 400; round += 1) {
    const items = Array.from({ length: random(14) }, (_, item) => {
      const from = random(1300);
      return { item, from, to: from + random(240) };
    });
    const placed = placeDay(items);
    assert.equal(placed.length, items.length);
    for (const a of placed) {
      assert.ok(a.column + a.span <= a.columns);
      for (const b of placed)
        if (a !== b && a.from < b.to && b.from < a.to) {
          assert.equal(a.columns, b.columns);
          assert.ok(
            a.column + a.span <= b.column || b.column + b.span <= a.column,
            "two at once share no width",
          );
        }
    }
  }
});

test("uno solo ocupa todo el ancho; el que tiene sitio a la derecha lo toma", () => {
  assert.deepEqual(
    placeDay([{ item: "a", from: 60, to: 120 }]).map((one) => [one.column, one.columns, one.span]),
    [[0, 1, 1]],
  );
  const placed = placeDay([
    { item: "largo", from: 0, to: 200 },
    { item: "b", from: 0, to: 50 },
    { item: "c", from: 0, to: 50 },
    { item: "d", from: 100, to: 150 },
  ]);
  assert.equal(placed.find((one) => one.item === "d")!.span, 2);
});

test("los de varios días guardan su fila y dicen si siguen fuera", () => {
  const bars = placeBars(
    [
      { item: "viaje", first: -2, last: 3 },
      { item: "lunes", first: 0, last: 0 },
      { item: "fin", first: 5, last: 9 },
      { item: "fuera", first: 8, last: 9 },
      { item: "jueves", first: 4, last: 4 },
    ],
    7,
  );
  assert.deepEqual(
    bars.map((bar) => [bar.item, bar.from, bar.to, bar.row, bar.before, bar.after]),
    [
      ["viaje", 0, 3, 0, true, false],
      ["lunes", 0, 0, 1, false, false],
      ["jueves", 4, 4, 0, false, false],
      ["fin", 5, 6, 0, false, true],
    ],
  );
});
