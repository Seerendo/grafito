import assert from "node:assert/strict";
import { test } from "node:test";
import { asRead, cleanDesign } from "../../src/domain/vault/app.ts";
import { cleanSpot, freeSpot, inLines, within } from "../../src/domain/vault/app-canvas.ts";
import { blocksFromText, cleanBlocks, textFromBlocks } from "../../src/domain/vault/app-text.ts";

test("text with signs becomes text with format, and goes back", () => {
  const text = "# Resumen\nCon **todo** el *año*\n- uno\n- __dos__\n1. a\n2. ~~b~~\n> cita";
  const blocks = blocksFromText(text);
  assert.deepEqual(
    blocks.map((block) => block.style),
    ["h1", "p", "ul", "ul", "ol", "ol", "quote"],
  );
  assert.deepEqual(blocks[1]!.runs, [
    { text: "Con " },
    { text: "todo", bold: true },
    { text: " el " },
    { text: "año", italic: true },
  ]);
  assert.equal(textFromBlocks(blocks), text);
});

test("signs someone typed in the editor are only signs", () => {
  for (const typed of ["2 * 3 * 4", "*no*", "# no", "- no", "1. no", "a_b_c", "C:\\*.txt", "**"]) {
    const block = { style: "p" as const, runs: [{ text: typed }] };
    assert.deepEqual(blocksFromText(textFromBlocks([block])), [block], typed);
    const next = {
      style: "p" as const,
      runs: [{ text: typed }, { text: " x", bold: true as const }],
    };
    const back = blocksFromText(textFromBlocks([next]));
    assert.equal(back[0]!.runs.map((run) => run.text).join(""), `${typed} x`, typed);
  }
});

test("blocks are cleaned: what is not known, empty ends, and pieces that look the same", () => {
  assert.deepEqual(
    cleanBlocks([
      { style: "p", runs: [] },
      {
        style: "script",
        align: "center",
        runs: [
          { text: "a", bold: true, color: 99 },
          { text: "b", bold: true, onclick: "x" },
          { text: "c\nd", color: 3 },
          4,
        ],
      },
      { style: "h1", runs: [{ text: " " }] },
    ]),
    [
      {
        style: "p",
        align: "center",
        runs: [
          { text: "ab", bold: true },
          { text: "c d", color: 3 },
        ],
      },
    ],
  );
  assert.equal(
    cleanBlocks([{ runs: [{ text: "x".repeat(9000) }] }])[0]!.runs[0]!.text.length,
    4000,
  );
});

test("places on the canvas", () => {
  assert.deepEqual(within({ x: 40, y: -3, w: 20, h: 1 }), { x: 28, y: 0, w: 20, h: 3 });
  assert.equal(cleanSpot({ x: 1, y: 2, w: "3", h: 4 }), null);
  assert.deepEqual(
    inLines([
      { w: 24, h: 10 },
      { w: 24, h: 4 },
      { w: 12, h: 5 },
    ]),
    [
      { x: 0, y: 0, w: 24, h: 10 },
      { x: 24, y: 0, w: 24, h: 4 },
      { x: 0, y: 10, w: 12, h: 5 },
    ],
  );
  const taken = [
    { x: 0, y: 0, w: 24, h: 10 },
    { x: 24, y: 0, w: 24, h: 4 },
  ];
  assert.deepEqual(freeSpot(taken, { w: 24, h: 8 }), { x: 24, y: 4, w: 24, h: 8 });
  assert.deepEqual(freeSpot(taken, { w: 48, h: 8 }), { x: 0, y: 10, w: 48, h: 8 });
});

test("a page with a canvas gives a place to everything, and one without changes nothing", () => {
  const items = [
    { id: "a", type: "text", text: "Hola", spot: { x: 0, y: 30, w: 10, h: 5 } },
    { id: "b", type: "list", tableId: "t", fieldIds: ["x"] },
  ];
  const page = { id: "p", name: "P", items };
  const [free] = cleanDesign({
    pages: [{ ...page, canvas: { color: "blue", pattern: "?" } }],
  }).pages;
  assert.deepEqual(free!.canvas, { color: "blue", pattern: "none" });
  assert.deepEqual(free!.items[1]!.spot, { x: 0, y: 0, w: 24, h: 22 });
  assert.deepEqual(
    asRead(free!.items).map((item) => item.id),
    ["b", "a"],
  );
  const before = cleanDesign({ pages: [page] });
  assert.equal(before.pages[0]!.canvas, null);
  assert.equal(before.pages[0]!.items[1]!.spot, undefined);
  assert.deepEqual(before.tables, [{ tableId: "t" }]);
});

test("the tables chosen are kept, with those in use first and up to twelve", () => {
  const tables = Array.from({ length: 20 }, (_, index) => ({ tableId: `t${index}` }));
  const items = [{ id: "b", type: "list", tableId: "used", fieldIds: [] }];
  const design = cleanDesign({ pages: [{ id: "p", items }], tables: [null, ...tables] });
  assert.equal(design.tables.length, 12);
  assert.equal(design.tables[0]!.tableId, "used");
});
