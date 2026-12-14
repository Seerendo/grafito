import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boxOf,
  folderEntries,
  gridStep,
  iconKind,
  inBox,
  rangeOf,
  trailTo,
} from "../../../src/domain/vault/desktop.ts";

/** The desktop view: icons, folder order, path, arrow keys, Shift ranges and the marquee. */

const file = (name: string) => iconKind({ kind: "file", file: { name } });

test("each document gets the icon of its type", () => {
  assert.equal(iconKind({ kind: "markdown" }), "note");
  assert.equal(file("Gastos.tabla"), "table");
  assert.equal(file("Plano.excalidraw"), "drawing");
  assert.equal(file("Tesis.tex"), "latex");
  assert.equal(file("Contrato.PDF"), "pdf");
  assert.equal(file("Informe.docx"), "word");
  assert.equal(file("Cuentas.xlsx"), "excel");
  assert.equal(file("Charla.pptx"), "powerpoint");
  assert.equal(file("foto.jpeg"), "image");
  assert.equal(file("audio.mp3"), "media");
  assert.equal(file("Hilo.eml"), "mail");
  assert.equal(file("copia.zip"), "archive");
  assert.equal(file("sin-extension"), "file");
  assert.equal(iconKind({ kind: "file", file: null }), "file");
});

const portfolios = [
  { id: "b", name: "Beta", parentId: null },
  { id: "a", name: "alfa", parentId: null },
  { id: "c", name: "Capítulo 10", parentId: "a" },
  { id: "d", name: "Capítulo 2", parentId: "a" },
];
const documents = [
  { id: "n2", title: "zeta", portfolioId: null, kind: "markdown" as const, file: null },
  { id: "n1", title: "Acta", portfolioId: null, kind: "markdown" as const, file: null },
  {
    id: "f1",
    title: "Libro",
    portfolioId: "a",
    kind: "file" as const,
    file: { name: "Libro.xlsx" },
  },
];

test("a folder shows its folders first, then its documents, each by name", () => {
  assert.deepEqual(
    folderEntries(portfolios, documents, null).map((entry) => entry.key),
    ["port:a", "port:b", "doc:n1", "doc:n2"],
  );
  const inside = folderEntries(portfolios, documents, "a");
  // Numbers sort as numbers: «Capítulo 2» before «Capítulo 10».
  assert.deepEqual(
    inside.map((entry) => entry.name),
    ["Capítulo 2", "Capítulo 10", "Libro"],
  );
  assert.equal(inside[2]!.kind, "excel");
  assert.deepEqual(folderEntries(portfolios, documents, "none"), []);
});

test("the path runs from the top folder down to the open one", () => {
  assert.deepEqual(
    trailTo(portfolios, "c").map((step) => step.name),
    ["alfa", "Capítulo 10"],
  );
  assert.deepEqual(trailTo(portfolios, null), []);
  // A broken loop in the data does not hang the path.
  const loop = [
    { id: "x", name: "X", parentId: "y" },
    { id: "y", name: "Y", parentId: "x" },
  ];
  assert.equal(trailTo(loop, "x").length, 2);
});

test("arrow keys move through a grid filled row by row", () => {
  // 7 icons in rows of 3: 0 1 2 / 3 4 5 / 6
  assert.equal(gridStep(-1, 7, 3, "ArrowRight"), 0);
  assert.equal(gridStep(-1, 7, 3, "End"), 6);
  assert.equal(gridStep(1, 7, 3, "ArrowRight"), 2);
  assert.equal(gridStep(2, 7, 3, "ArrowRight"), 3);
  assert.equal(gridStep(0, 7, 3, "ArrowLeft"), 0);
  assert.equal(gridStep(4, 7, 3, "ArrowUp"), 1);
  assert.equal(gridStep(1, 7, 3, "ArrowUp"), 1);
  assert.equal(gridStep(3, 7, 3, "ArrowDown"), 6);
  // Below the last row there is nothing: the icon stays.
  assert.equal(gridStep(4, 7, 3, "ArrowDown"), 4);
  assert.equal(gridStep(4, 7, 3, "Home"), 0);
  assert.equal(gridStep(4, 7, 3, "End"), 6);
  assert.equal(gridStep(0, 0, 3, "ArrowDown"), -1);
});

test("Shift selects from the anchor to the clicked icon, either way", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(rangeOf(order, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeOf(order, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeOf(order, null, "c"), ["c"]);
  assert.deepEqual(rangeOf(order, "gone", "c"), ["c"]);
  assert.deepEqual(rangeOf(order, "a", "gone"), []);
});

test("the marquee picks the icons it touches, dragged in any direction", () => {
  const icons = [
    { key: "a", box: { left: 0, top: 0, right: 100, bottom: 100 } },
    { key: "b", box: { left: 120, top: 0, right: 220, bottom: 100 } },
    { key: "c", box: { left: 0, top: 120, right: 100, bottom: 220 } },
  ];
  assert.deepEqual(inBox(icons, boxOf({ x: 150, y: 50 }, { x: 50, y: 10 })), ["a", "b"]);
  assert.deepEqual(inBox(icons, boxOf({ x: 105, y: 105 }, { x: 115, y: 115 })), []);
  assert.deepEqual(inBox(icons, boxOf({ x: 90, y: 90 }, { x: 130, y: 130 })), ["a", "b", "c"]);
});
