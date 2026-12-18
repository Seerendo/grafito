import assert from "node:assert/strict";
import { test } from "node:test";
import { folderPictures, stepPicture } from "../../../src/domain/vault/gallery.ts";

const file = (id: string, name: string, portfolioId: string | null, mime = "", updatedAt = 1) => ({
  id,
  title: name.replace(/\.[^.]+$/, ""),
  kind: "file" as const,
  portfolioId,
  file: { name, mime },
  updatedAt,
});

const docs = [
  file("b", "foto 10.png", "viaje", "image/png", 3),
  file("a", "foto 2.JPG", "viaje", "", 9),
  file("pdf", "billetes.pdf", "viaje", "application/pdf"),
  file("c", "sin extensión", "viaje", "image/webp", 1),
  file("x", "otra.png", "casa", "image/png"),
  { id: "n", title: "Nota", kind: "markdown" as const, portfolioId: "viaje", file: null },
];

test("solo las imágenes de la misma carpeta, en el orden en que se ven", () => {
  assert.deepEqual(folderPictures(docs, "a", { by: "name", desc: false }), ["a", "b", "c"]);
  assert.deepEqual(folderPictures(docs, "a", { by: "updated", desc: true }), ["a", "b", "c"]);
  assert.deepEqual(folderPictures(docs, "a", { by: "updated", desc: false }), ["c", "b", "a"]);
  assert.deepEqual(folderPictures(docs, "x", { by: "name", desc: false }), ["x"]);
  assert.deepEqual(folderPictures(docs, "nadie", { by: "name", desc: false }), []);
});

test("después de la última viene la primera, y al revés", () => {
  assert.equal(stepPicture(["a", "b", "c"], "c", 1), "a");
  assert.equal(stepPicture(["a", "b", "c"], "a", -1), "c");
  assert.equal(stepPicture(["a", "b", "c"], "a", 1), "b");
  assert.equal(stepPicture(["a"], "a", 1), null, "nowhere to go");
  assert.equal(stepPicture(["a", "b"], "z", 1), null);
});
