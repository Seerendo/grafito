import assert from "node:assert/strict";
import { test } from "node:test";
import { placePopover } from "../../src/domain/popover.ts";

const screen = { width: 1000, height: 600 };

test("debajo de la celda cuando cabe", () => {
  const place = placePopover(
    { top: 100, bottom: 136, left: 50 },
    { width: 320, height: 200 },
    screen,
  );
  assert.deepEqual([place.top, place.left], [140, 50]);
});

test("en la última fila se abre hacia arriba, entero y pegado a la celda", () => {
  const place = placePopover(
    { top: 550, bottom: 586, left: 50 },
    { width: 320, height: 200 },
    screen,
  );
  assert.equal(place.top + 200, 546);
});

test("junto al borde derecho no se sale", () => {
  const place = placePopover(
    { top: 10, bottom: 46, left: 900 },
    { width: 320, height: 100 },
    screen,
  );
  assert.equal(place.left + 320, 992);
});

test("si no cabe en ningún lado, va al que tiene más sitio, con ese alto como tope", () => {
  const place = placePopover(
    { top: 350, bottom: 386, left: 0 },
    { width: 100, height: 900 },
    screen,
  );
  assert.deepEqual([place.top, place.maxHeight, place.left], [8, 338, 8]);
});
