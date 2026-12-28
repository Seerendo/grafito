import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readDelimited,
  readXlsx,
  SHEET_LIMITS,
  SheetError,
} from "../../../src/domain/imports/sheet.ts";

/** Uploaded tables: values and never formulas, dates by their style, and limits that say where. */

const encoder = new TextEncoder();
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

/** The parts of a workbook, as an opened ZIP gives them. */
function book(sheet: string, more: Record<string, string> = {}) {
  const parts: Record<string, string> = {
    "xl/workbook.xml": `<workbook ${MAIN} xmlns:r="r"><sheets><sheet name="Datos" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/hoja.xml"/></Relationships>',
    "xl/worksheets/hoja.xml": `<worksheet ${MAIN}><sheetData>${sheet}</sheetData></worksheet>`,
    ...more,
  };
  return { read: (name: string) => (name in parts ? encoder.encode(parts[name]) : null) };
}
const rows = (sheet: string, more?: Record<string, string>) => readXlsx(book(sheet, more)).rows;
const refused = (run: () => unknown, message: RegExp) =>
  assert.throws(
    run,
    (error: unknown) => error instanceof SheetError && message.test(error.message),
  );

const STYLES = `<styleSheet><numFmts count="3">
  <numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/>
  <numFmt numFmtId="165" formatCode="[h]:mm"/>
  <numFmt numFmtId="166" formatCode="&quot;día&quot;\\ 0.00"/>
</numFmts><cellXfs count="6"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/>
<xf numFmtId="20"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>`;

test("shared, inline and rich strings, booleans, errors and numbers, at their references", () => {
  const strings =
    '<sst><si><t>Título</t></si><si><r><t>Ri</t></r><r><t xml:space="preserve">co &amp; más</t></r></si>' +
    '<si><t>東京</t><rPh sb="0" eb="2"><t>とうきょう</t></rPh></si></sst>';
  const got = rows(
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
      '<row r="3"><c r="B3" t="inlineStr"><is><t>&lt;img onerror=x&gt;</t></is></c>' +
      '<c r="C3" t="b"><v>1</v></c><c r="D3" t="e"><v>#N/A</v></c><c r="E3"><v>1250.5</v></c>' +
      '<c r="F3" t="s"><v>2</v></c></row>',
    { "xl/sharedStrings.xml": strings },
  );
  assert.deepEqual(got, [
    ["Título", null, "Rico & más"],
    [],
    [null, "<img onerror=x>", true, "#N/A", 1250.5, "東京"],
  ]);
});

test("a formula gives the value Excel kept, never its text", () => {
  const got = rows(
    '<row r="1"><c r="A1"><f>SUM(B1:C1)</f><v>3</v></c>' +
      '<c r="B1" t="str"><f>HYPERLINK("http://x","y")</f><v>y</v></c>' +
      '<c r="C1"><f>NOW()</f></c></row>',
  );
  assert.deepEqual(got, [[3, "y", null]]);
});

test("dates by their style, in the 1900 and the 1904 systems", () => {
  const sheet = (serial: number, style: number) =>
    `<row><c s="${style}"><v>${serial}</v></c></row>`;
  const one = (serial: number, style: number, workbook?: string) =>
    rows(sheet(serial, style), {
      "xl/styles.xml": STYLES,
      ...(workbook ? { "xl/workbook.xml": workbook } : {}),
    })[0]![0];
  assert.equal(one(46190, 1), "2026-06-17");
  assert.equal(one(46190.75, 2), "2026-06-17T18:00:00");
  assert.equal(one(0.5208333333, 3), "12:30:00");
  // A span of hours, and a number with words around it, are numbers.
  assert.equal(one(1.5, 4), 1.5);
  assert.equal(one(2.25, 5), 2.25);
  assert.equal(one(46190, 0), 46190);
  // Lotus' 29 February 1900, and the days around it.
  assert.equal(one(59, 1), "1900-02-28");
  assert.equal(one(60, 1), 60);
  assert.equal(one(61, 1), "1900-03-01");
  assert.equal(one(1, 1), "1900-01-01");
  const in1904 = `<workbook><workbookPr date1904="1"/><sheets><sheet name="Datos" r:id="rId1"/></sheets></workbook>`;
  assert.equal(one(44728, 1, in1904), "2026-06-17");
  assert.equal(one(0, 1, in1904), "1904-01-01");
});

test("a DOCTYPE, or a billion laughs, is refused before anything is read", () => {
  const laughs =
    '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]>' +
    "<sst><si><t>&lol2;</t></si></sst>";
  refused(() => rows("", { "xl/sharedStrings.xml": laughs }), /DOCTYPE/);
  refused(
    () =>
      readXlsx(
        book("", {
          "xl/worksheets/hoja.xml": '<!DOCTYPE x SYSTEM "file:///etc/passwd"><worksheet/>',
        }),
      ),
    /DOCTYPE/,
  );
  // An entity that is not one of XML's own stays as written.
  assert.deepEqual(rows('<row><c t="inlineStr"><is><t>&lol;</t></is></c></row>'), [["&lol;"]]);
});

test("rows, columns and cells past the limits are reported with where", () => {
  refused(() => rows('<row r="50001"><c><v>1</v></c></row>'), /más de 50\.000 filas/);
  const many = Array.from({ length: 50_001 }, () => "<row><c><v>1</v></c></row>").join("");
  refused(() => rows(many), /«Datos» tiene más de 50\.000 filas/);
  assert.equal(rows(many.slice(0, -"<row><c><v>1</v></c></row>".length)).length, 50_000);
  refused(() => rows('<row><c r="GS1"><v>1</v></c></row>'), /más de 200 columnas/);
  const long = "x".repeat(60_000);
  refused(
    () => rows(`<row><c r="B7" t="inlineStr"><is><t>${long}</t></is></c></row>`),
    /celda B7 de la hoja «Datos» pasa de 50\.000 caracteres/,
  );
});

test("a sheet is chosen by its name, and a missing one is said", () => {
  const two = book("<row><c><v>1</v></c></row>", {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Uno" r:id="rId1"/><sheet name="Dos" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/hoja.xml"/><Relationship Id="rId2" Target="/xl/worksheets/dos.xml"/></Relationships>',
    "xl/worksheets/dos.xml":
      "<worksheet><sheetData><row><c><v>2</v></c></row></sheetData></worksheet>",
  });
  assert.deepEqual(readXlsx(two), { sheets: ["Uno", "Dos"], name: "Uno", rows: [[1]] });
  assert.deepEqual(readXlsx(two, { sheet: "Dos" }).rows, [[2]]);
  refused(() => readXlsx(two, { sheet: "Tres" }), /No hay una hoja «Tres»/);
  refused(() => readXlsx({ read: () => null }), /No es un XLSX/);
});

test("a sheet that is never closed, or repeats a text without end, is refused at once", () => {
  const started = Date.now();
  refused(() => rows("<row>".repeat(300_000)), /dañado/);
  refused(() => rows(`<row>${"<c>".repeat(300_000)}</row>`), /dañado/);
  refused(() => rows("", { "xl/sharedStrings.xml": "<si>".repeat(300_000) }), /dañado/);
  assert.deepEqual(rows("<row ".repeat(300_000)), []);
  assert.ok(Date.now() - started < 5000, "walked once");
  const many = `<row>${'<c t="s"><v>0</v></c>'.repeat(100)}</row>`.repeat(30);
  const shared = `<sst><si><t>${"a".repeat(40_000)}</t></si></sst>`;
  refused(() => rows(many, { "xl/sharedStrings.xml": shared }), /demasiado texto/);
});

// ── Text separated by commas, semicolons or tabs ─────────────────────────────

const utf16 = (text: string, big: boolean) => {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set(big ? [0xfe, 0xff] : [0xff, 0xfe]);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes.set(big ? [code >> 8, code & 0xff] : [code & 0xff, code >> 8], 2 + index * 2);
  }
  return bytes;
};

test("commas, semicolons and tabs, in UTF-8 with or without a mark, or UTF-16", () => {
  const want = [
    ["Título", "Importe"],
    ["Año, nuevo", '1,5 "x"'],
  ];
  assert.deepEqual(
    readDelimited(encoder.encode('Título,Importe\n"Año, nuevo","1,5 ""x"""\n')),
    want,
  );
  assert.deepEqual(readDelimited(encoder.encode('﻿Título;Importe\r\n"Año, nuevo";1,5 "x"')), [
    ["Título", "Importe"],
    ["Año, nuevo", '1,5 "x"'],
  ]);
  const tabbed = 'Título\tImporte\n"Año, nuevo"\t"1,5 ""x"""\n\n';
  assert.deepEqual(readDelimited(encoder.encode(tabbed)), want);
  assert.deepEqual(readDelimited(utf16(tabbed, false)), want);
  assert.deepEqual(readDelimited(utf16(tabbed, true)), want);
  assert.deepEqual(readDelimited(encoder.encode('a,"dos\nlíneas"\n')), [["a", "dos\nlíneas"]]);
});

test("text that is not UTF-8, an old .xls and an unclosed quote are refused", () => {
  refused(() => readDelimited(new Uint8Array([0x41, 0xe1, 0x42])), /UTF-8/);
  const xls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  refused(() => readDelimited(xls), /\.xls/);
  refused(() => readDelimited(encoder.encode('a,b\n"sin cerrar,c\n')), /fila 2 no se cierran/);
});

test("rows, columns and cells past the limits are reported, and nothing is cut", () => {
  const lines = (count: number) => encoder.encode("x\n".repeat(count));
  assert.equal(readDelimited(lines(50_000)).length, 50_000);
  refused(() => readDelimited(lines(50_001)), /más de 50\.000 filas/);
  refused(() => readDelimited(encoder.encode(`${",".repeat(200)}\n`)), /fila 1 tiene más de 200/);
  refused(
    () => readDelimited(encoder.encode(`a,b\nc,"${"x".repeat(60_000)}"\n`)),
    /fila 2, columna 2 pasa de 50\.000 caracteres/,
  );
  // The limits can be narrower; they are never wider without saying so.
  const narrow = { ...SHEET_LIMITS, cell: 3 };
  refused(() => readDelimited(encoder.encode("abcd"), narrow), /pasa de 3 caracteres/);
});
