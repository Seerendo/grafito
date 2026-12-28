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
