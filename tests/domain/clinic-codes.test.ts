import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { codesIn } from "../../src/domain/clinic-codes-file.ts";

/** The official files of the lists, as they come. The codes and their names here are invented. */

/** A zip with these files, packed or as they are. */
function zip(files: Record<string, string | Uint8Array>, packs = true): Uint8Array<ArrayBuffer> {
  const bodies: Buffer[] = [];
  const heads: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const plain = Buffer.from(content as string);
    const data = packs ? deflateRawSync(plain) : plain;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(packs ? 8 : 0, 10);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(plain.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(at, 42);
    bodies.push(local, Buffer.from(name), data);
    heads.push(head, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...bodies, ...heads, end]));
}
const bytes = (text: string) => new Uint8Array(Buffer.from(text));

test("the diagnoses of a workbook inside a zip, among other sheets", async () => {
  const sheet = (rows: string) => `<worksheet><sheetData>${rows}</sheetData></worksheet>`;
  const book = zip({
    "xl/sharedStrings.xml": `<sst><si><t>Q00</t></si><si><r><t>Q00 Cosa </t></r><r><t xml:space="preserve">una &amp; otra</t></r></si><si/></sst>`,
    "xl/worksheets/sheet1.xml": sheet(
      `<row><c r="A1" t="inlineStr"><is><t>Q01</t></is></c><c r="B1" t="str"><v>Solo una</v></c></row>`,
    ),
    "xl/worksheets/sheet2.xml": sheet(
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Código</t></is></c></row>
       <row r="2"><c r="A2" s="4"/><c r="C2" t="s"><v>0</v></c><c r="D2" t="s"><v>1</v></c></row>
       <row r="3"><c r="C3" t="str"><v>Q00.1</v></c><c r="D3" t="str"><v>Otra &#225;</v></c></row>`,
    ),
  });
  const file = { name: "Diccionario.zip", data: zip({ "a/libro.xlsx": book, "leeme.pdf": "x" }) };
  assert.deepEqual(await codesIn("icd10", file), [
    { code: "Q00", name: "Cosa una & otra" },
    { code: "Q001", name: "Otra á" },
  ]);
});

test("the diagnoses of a table, in the letters of Windows too", async () => {
  const data = new Uint8Array(Buffer.from("codigo;nombre\nQ10;Cosa peque\xf1a\n", "latin1"));
  assert.deepEqual(await codesIn("icd10", { name: "lista.csv", data }), [
    { code: "Q10", name: "Cosa pequeña" },
  ]);
});

test("the tests of LOINC, with their Spanish names where there are, and without the old ones", async () => {
  const table = `"LOINC_NUM","COMPONENT","STATUS","LONG_COMMON_NAME"
"1-8","Uno","ACTIVE","One, invented"
"2-6","Dos","DEPRECATED","Two, invented"
"3-4","Tres","ACTIVE","Three, invented"`;
  const spanish = `"LOINC_NUM","COMPONENT","PROPERTY","SYSTEM","LONG_COMMON_NAME"
"1-8","Uno inventado","Masa","Suero",""`;
  for (const packs of [true, false]) {
    const data = zip(
      {
        "LoincTable/Loinc.csv": table,
        "AccessoryFiles/LinguisticVariants/esMX28LinguisticVariant.csv": spanish,
        "AccessoryFiles/LinguisticVariants/frFR18LinguisticVariant.csv": "nada",
      },
      packs,
    );
    assert.deepEqual(await codesIn("loinc", { name: "Loinc_9.zip", data }), [
      { code: "1-8", name: "Uno inventado · Masa · Suero" },
      { code: "3-4", name: "Three, invented" },
    ]);
  }
  const alone = await codesIn("loinc", { name: "Loinc.csv", data: bytes(table) });
  assert.equal(alone.length, 2);
});

test("another file is not taken for a list, nor one that is broken", async () => {
  const read = (system: "icd10" | "loinc", name: string, data: Uint8Array<ArrayBuffer>) =>
    codesIn(system, { name, data });
  await assert.rejects(read("icd10", "a.csv", bytes("uno,dos\n1,2")), /no es de esa lista/);
  await assert.rejects(read("loinc", "a.zip", zip({ "a.csv": "x" })), /no es de esa lista/);
  await assert.rejects(read("icd10", "a.zip", bytes("nada de esto es un zip")), /No se pudo leer/);
  await assert.rejects(read("icd10", "a.pdf", bytes("x")), /Elige un archivo/);
});

test("a table out of a database: each code once, in its best letters, without what is no longer in use", async () => {
  const table = `ID;VERSION;CODIGO;NOMBRE;ESTADO
1;CIE10;Q20;COSA PEQUEÑA;1
2;CIE10;Q21;COSA GRANDE;1
3;CIE10;Q20;Cosa pequeña;1
4;CIE10;Q21;Cosa grande;0
5;CIE10;Q22;Mal de MÃ¶bel;1
6;CIE10;Q22;MAL DE MOBEL;1
7;CIE10;Q23;Prueba;0`;
  assert.deepEqual(await codesIn("icd10", { name: "lista.csv", data: bytes(table) }), [
    { code: "Q20", name: "Cosa pequeña" },
    { code: "Q21", name: "COSA GRANDE" },
    { code: "Q22", name: "Mal de Möbel" },
  ]);
});
