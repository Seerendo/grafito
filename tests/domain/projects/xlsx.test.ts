import assert from "node:assert/strict";
import { test } from "node:test";
import { XMLValidator } from "fast-xml-parser";
import { readXlsx } from "../../../src/domain/imports/sheet.ts";
import { toXlsx } from "../../../src/domain/projects/xlsx.ts";
import { openZip } from "../../../src/server/imports/zip.ts";

/** The workbook of a list: inline strings that are never formulas, numbers and days as such. */

const partsOf = (bytes: Uint8Array) => {
  const zip = openZip(bytes);
  const text = (name: string) => new TextDecoder().decode(zip.read(name)!);
  return { zip, text };
};

test("texts, numbers and days come back as they went", () => {
  const rows = [
    ["Referencia", "Puntos", "Fin", "Nota"],
    ["P-1", 3, { day: "2026-06-17" }, 'Año & <más> "citas"'],
    ["P-2", 2.5, null, "  con espacios  "],
    ["P-3", null, { day: "1899-01-01" }, ""],
  ];
  const { zip } = partsOf(toXlsx(rows, "Lista"));
  assert.deepEqual(readXlsx(zip), {
    sheets: ["Lista"],
    name: "Lista",
    rows: [
      ["Referencia", "Puntos", "Fin", "Nota"],
      ["P-1", 3, "2026-06-17", 'Año & <más> "citas"'],
      ["P-2", 2.5, null, "  con espacios  "],
      // Before 1 March 1900 Excel has no day to count with: it goes as text.
      ["P-3", null, "1899-01-01"],
    ],
  });
});

test("a heading stays in sight, columns are as wide as they need, and groups are told apart", () => {
  const long = "Un título bastante largo que antes se cortaba en la hoja";
  const { zip, text } = partsOf(
    toXlsx(
      [["Informe"], ["Título", "Horas"], ["En revisión (1)", 2.5], [long, 2.5], ["Total (1)", 2.5]],
      "Informe",
      new Map([
        [0, "title"],
        [1, "head"],
        [2, "group"],
        [4, "total"],
      ]),
    ),
  );
  const sheet = text("xl/worksheets/sheet1.xml");
  assert.match(sheet, /<pane ySplit="2" topLeftCell="A3"/);
  assert.match(sheet, new RegExp(`<col min="1" max="1" width="${long.length + 2}"`));
  assert.ok(!sheet.includes("<autoFilter"), "a filter would take the groups apart");
  assert.deepEqual(
    [...sheet.matchAll(/<c r="A(\d)" s="(\d)"/g)].map((one) => [one[1], one[2]]),
    [
      ["1", "2"],
      ["2", "3"],
      ["3", "4"],
      ["5", "5"],
    ],
  );
  for (const name of zip.names) assert.equal(XMLValidator.validate(text(name)), true, name);
  assert.deepEqual(readXlsx(zip).rows[2], ["En revisión (1)", 2.5]);
  const plain = partsOf(
    toXlsx(
      [
        ["A", "B"],
        ["1", 2],
      ],
      "Datos",
      new Map([[0, "head"]]),
    ),
  );
  assert.match(plain.text("xl/worksheets/sheet1.xml"), /<autoFilter ref="A1:B2"\/>/);
});

test("a cell that looks like a formula goes as an inline string, never as one", () => {
  const dangerous = ['=HYPERLINK("http://x","y")', "\n=1+1", "＝1+1", "@SUM(A1)", "+1+1"];
  const { zip, text } = partsOf(toXlsx([dangerous], "Hoja"));
  const sheet = text("xl/worksheets/sheet1.xml");
  assert.ok(!/<f[\s>]/.test(sheet));
  assert.equal(sheet.match(/t="inlineStr"/g)?.length, dangerous.length);
  assert.deepEqual(readXlsx(zip).rows, [dangerous]);
});

test("characters XML forbids are taken out, and every part is well formed", () => {
  const { zip, text } = partsOf(
    toXlsx([["a\u0000b\u0001c\u000bd￾e￿", "lone \ud800 half", "ok 🎉\ttab"]], "Mal[o]: */?\\"),
  );
  for (const name of zip.names) assert.equal(XMLValidator.validate(text(name)), true, name);
  const read = readXlsx(zip);
  assert.deepEqual(read.rows, [["abcde", "lone  half", "ok 🎉\ttab"]]);
  assert.equal(read.name, "Mal o");
});
