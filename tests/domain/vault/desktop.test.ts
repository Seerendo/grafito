import assert from "node:assert/strict";
import { test } from "node:test";
import {
  descendantsOf,
  extensionOfName,
  formatBytes,
  parseSort,
  sortEntries,
  sortValue,
  boxOf,
  folderEntries,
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

test("sorting keeps folders first and orders both groups by the chosen key", () => {
  const entries = folderEntries(
    [
      { id: "b", name: "Beta", parentId: null },
      { id: "a", name: "alfa", parentId: null },
    ],
    [
      {
        id: "n",
        title: "Nota",
        portfolioId: null,
        kind: "markdown",
        content: "ñ",
        createdAt: 30,
        updatedAt: 10,
      },
      {
        id: "p",
        title: "Plano",
        portfolioId: null,
        kind: "file",
        file: { name: "Plano.pdf", size: 900 },
        createdAt: 10,
        updatedAt: 50,
      },
      {
        id: "z",
        title: "Zeta",
        portfolioId: null,
        kind: "file",
        file: { name: "Zeta.png", size: 20 },
        createdAt: 20,
        updatedAt: "1970-01-01T00:00:00.030Z",
      },
      { id: "x", title: "Fuera", portfolioId: "a", kind: "markdown", content: "" },
    ],
    null,
  );
  const ids = (list: { id: string }[]) => list.map((entry) => entry.id);
  assert.deepEqual(ids(entries), ["a", "b", "n", "p", "z"]);
  assert.equal(entries.find((entry) => entry.id === "n")?.size, 2);
  assert.equal(entries.find((entry) => entry.id === "z")?.updatedAt, 30);
  assert.equal(entries.find((entry) => entry.id === "p")?.fileName, "Plano.pdf");
  assert.deepEqual(ids(sortEntries(entries, { by: "name", desc: true })), [
    "b",
    "a",
    "z",
    "p",
    "n",
  ]);
  assert.deepEqual(ids(sortEntries(entries, { by: "updated", desc: true })), [
    "a",
    "b",
    "p",
    "z",
    "n",
  ]);
  assert.deepEqual(ids(sortEntries(entries, { by: "created", desc: false })), [
    "a",
    "b",
    "p",
    "z",
    "n",
  ]);
  assert.deepEqual(ids(sortEntries(entries, { by: "size", desc: true })), [
    "a",
    "b",
    "p",
    "z",
    "n",
  ]);
  // By type: notes, then pdf, then images (the kind names), whatever the names.
  assert.deepEqual(ids(sortEntries(entries, { by: "type", desc: false })), [
    "a",
    "b",
    "z",
    "n",
    "p",
  ]);
});

test("a sort reads back from storage, anything unknown being by name", () => {
  assert.deepEqual(parseSort("updated:desc"), { by: "updated", desc: true });
  assert.deepEqual(parseSort("size:asc"), { by: "size", desc: false });
  assert.deepEqual(parseSort("toString:desc"), { by: "name", desc: false });
  assert.deepEqual(parseSort(null), { by: "name", desc: false });
  assert.equal(sortValue({ by: "created", desc: true }), "created:desc");
});

test("extensions, sizes and everything below a folder", () => {
  assert.equal(extensionOfName("Informe.Final.DOCX"), "docx");
  assert.equal(extensionOfName("sin-extension"), "");
  assert.equal(extensionOfName(undefined), "");
  assert.equal(formatBytes(0, "en"), "0 B");
  assert.equal(formatBytes(1536, "en"), "1.5 KB");
  assert.equal(formatBytes(20 * 1024 * 1024, "en"), "20 MB");
  const below = descendantsOf(
    [
      { id: "c", parentId: "b" },
      { id: "b", parentId: "a" },
      { id: "a", parentId: null },
      { id: "o", parentId: null },
    ],
    [
      { id: "1", portfolioId: "c" },
      { id: "2", portfolioId: "a" },
      { id: "3", portfolioId: "o" },
      { id: "4", portfolioId: null },
    ],
    "a",
  );
  assert.deepEqual(below.portfolios.map((item) => item.id).sort(), ["b", "c"]);
  assert.deepEqual(below.documents.map((item) => item.id).sort(), ["1", "2"]);
});
