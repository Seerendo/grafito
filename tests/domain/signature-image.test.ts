import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearPaper,
  fitInBox,
  hasTransparency,
  inkBounds,
  isBlank,
  paperColor,
} from "../../src/domain/signature-image.ts";

/** An opaque image of paper colour with a dark stroke from (x0, y) to (x1, y). */
function scan(
  width: number,
  height: number,
  paper: number[],
  stroke: { x0: number; x1: number; y: number },
) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < rgba.length; at += 4) rgba.set([...paper, 255], at);
  for (let x = stroke.x0; x <= stroke.x1; x += 1)
    rgba.set([20, 30, 90, 255], (stroke.y * width + x) * 4);
  return rgba;
}

test("una firma ancha cabe en su recuadro sin deformarse y queda centrada", () => {
  const fit = fitInBox(1000, 200, { x: 10, y: 20, width: 100, height: 50 });
  assert.deepEqual(fit, { x: 10, y: 35, width: 100, height: 20 });
});

test("una firma alta cabe en su recuadro sin deformarse y queda centrada", () => {
  const fit = fitInBox(100, 400, { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual(fit, { x: 87.5, y: 0, width: 25, height: 100 });
});

test("una firma pequeña crece hasta llenar el recuadro sin salirse", () => {
  const box = { x: 5, y: 5, width: 300, height: 60 };
  const fit = fitInBox(30, 10, box);
  assert.ok(fit.width <= box.width + 1e-9 && fit.height <= box.height + 1e-9);
  assert.ok(Math.abs(fit.width / fit.height - 3) < 1e-9);
  assert.equal(fit.height, 60);
});

test("el papel amarillento de una foto queda transparente y el trazo conserva su color", () => {
  const rgba = scan(20, 10, [240, 228, 190], { x0: 4, x1: 15, y: 5 });
  assert.deepEqual(paperColor(rgba, 20, 10), [240, 228, 190]);
  clearPaper(rgba, 20, 10);
  assert.equal(rgba[3], 0, "el papel es transparente");
  const ink = (5 * 20 + 8) * 4;
  assert.deepEqual([...rgba.subarray(ink, ink + 4)], [20, 30, 90, 255]);
});

test("una sombra leve del papel no se vuelve una mancha", () => {
  const rgba = scan(10, 10, [250, 248, 240], { x0: 2, x1: 7, y: 4 });
  rgba.set([236, 232, 222, 255], (8 * 10 + 5) * 4);
  clearPaper(rgba, 10, 10);
  assert.equal(rgba[(8 * 10 + 5) * 4 + 3], 0);
});

test("un PNG que ya es transparente se deja como está", () => {
  const rgba = new Uint8ClampedArray(4 * 4 * 4);
  rgba.set([10, 10, 10, 255], 0);
  assert.equal(hasTransparency(rgba), true);
  const before = [...rgba];
  clearPaper(rgba, 4, 4);
  assert.deepEqual([...rgba], before);
});

test("un dibujo sobre fondo oscuro no es papel: se deja como está", () => {
  const rgba = scan(20, 10, [15, 15, 15], { x0: 4, x1: 15, y: 5 });
  const before = [...rgba];
  clearPaper(rgba, 20, 10);
  assert.deepEqual([...rgba], before);
  // The mark of one dark pixel, whose border is all of it.
  const dot = new Uint8ClampedArray([0, 0, 0, 255]);
  clearPaper(dot, 1, 1);
  assert.deepEqual([...dot], [0, 0, 0, 255]);
});

test("un trazo demasiado tenue se queda con su papel, no desaparece", () => {
  const rgba = scan(20, 10, [250, 250, 250], { x0: 4, x1: 15, y: 5 });
  for (let x = 4; x <= 15; x += 1) rgba.set([230, 230, 230, 255], (5 * 20 + x) * 4);
  const before = [...rgba];
  clearPaper(rgba, 20, 10);
  assert.deepEqual([...rgba], before);
  assert.equal(isBlank(rgba), false);
});

test("una imagen vacía o toda blanca está en blanco", () => {
  assert.equal(isBlank(new Uint8ClampedArray(16)), true);
  assert.equal(isBlank(new Uint8ClampedArray(16).fill(255)), true);
  assert.equal(isBlank(new Uint8ClampedArray([15, 15, 15, 255])), false);
});

test("los márgenes vacíos se recortan alrededor del trazo", () => {
  const rgba = scan(40, 20, [255, 255, 255], { x0: 10, x1: 29, y: 12 });
  clearPaper(rgba, 40, 20);
  assert.deepEqual(inkBounds(rgba, 40, 20, 2), { x: 8, y: 10, width: 24, height: 5 });
  assert.equal(inkBounds(new Uint8ClampedArray(16), 2, 2), null);
});
