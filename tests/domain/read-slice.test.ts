import assert from "node:assert/strict";
import { test } from "node:test";
import { READ_SLICE, readSlice } from "../../src/domain/read-slice.ts";

/** The assistant receives a window of a document, not the whole file. */

test("el primer tramo cabe en el límite y avisa si queda texto", () => {
  const text = "a".repeat(READ_SLICE + 25);
  const slice = readSlice(text, 0);
  assert.equal(slice.content.length, READ_SLICE);
  assert.equal(slice.offset, 0);
  assert.equal(slice.length, text.length);
  assert.equal(slice.truncated, true);
});

test("offset continúa donde terminó el tramo anterior", () => {
  const text = "abcdefghijklmnopqrstuvwxyz";
  const slice = readSlice(text, 4, 3);
  assert.deepEqual(slice, { content: "efg", offset: 4, length: 26, truncated: true });
  const rest = readSlice(text, 4 + 3, 30);
  assert.equal(rest.content, "hijklmnopqrstuvwxyz");
  assert.equal(rest.truncated, false);
});

test("un offset pasado del final no inventa texto", () => {
  const slice = readSlice("hola", 99);
  assert.equal(slice.content, "");
  assert.equal(slice.offset, 4);
  assert.equal(slice.truncated, false);
});

test("un símbolo entre dos tramos se entrega entero en el siguiente", () => {
  const text = "a".repeat(READ_SLICE - 1) + "🔬 informe";
  const first = readSlice(text, 0);
  const next = readSlice(text, first.offset + first.content.length);
  assert.equal(first.content.length, READ_SLICE - 1);
  assert.equal(first.truncated, true);
  assert.equal(next.content, "🔬 informe");
  assert.equal(next.truncated, false);
  assert.equal(first.content + next.content, text);
});

test("si el inicio cae dentro de un símbolo se incluye desde el principio", () => {
  const part = readSlice("a𝑋b", 2, 2);
  assert.equal(part.offset, 1);
  assert.equal(part.content, "𝑋");
  assert.equal(readSlice("a𝑋b", part.offset + part.content.length).content, "b");
});

test("un tramo mínimo avanza y las letras con tilde no cambian el límite", () => {
  assert.equal(readSlice("🔬z", 0, 1).content, "🔬");
  assert.equal(readSlice("áéí", 0, 2).content, "áé");
});
