import assert from "node:assert/strict";
import test from "node:test";
import { XMLValidator } from "fast-xml-parser";
import {
  OFFICE_KINDS,
  blankOfficeFile,
  blankOfficeParts,
  storedZip,
  type OfficeKind,
} from "../../../src/domain/vault/office-blank.ts";
import { officeText } from "../../../src/server/office-text.ts";

/** Blank Office files for "New document / spreadsheet / presentation". */

const KINDS: OfficeKind[] = ["document", "spreadsheet", "presentation"];

/** Entry names and contents read back from the central directory. */
function unzip(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.byteLength - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    const localName = view.getUint16(local + 26, true);
    const start = local + 30 + localName + view.getUint16(local + 28, true);
    out.set(name, decoder.decode(zip.subarray(start, start + size)));
    at += 46 + nameLength;
  }
  return out;
}

for (const kind of KINDS) {
  test(`${kind}: un paquete OOXML completo y bien formado`, () => {
    const parts = unzip(blankOfficeFile(kind, "es"));
    assert.equal([...parts.keys()][0], "[Content_Types].xml");
    for (const [name, xml] of parts) assert.equal(XMLValidator.validate(xml), true, name);
    const types = parts.get("[Content_Types].xml")!;
    for (const name of parts.keys()) {
      if (name.endsWith(".rels") || name === "[Content_Types].xml") continue;
      assert.ok(types.includes(`PartName="/${name}"`), `${name} has no content type`);
    }
    // Every relationship target exists in the package.
    for (const [name, xml] of parts) {
      if (!name.endsWith(".rels")) continue;
      const folder = name.replace(/_rels\/[^/]+$/, "");
      for (const [, target] of xml.matchAll(/Target="([^"]+)"/g)) {
        const pieces = `${folder}${target}`.split("/");
        const resolved: string[] = [];
        for (const piece of pieces) {
          if (piece === "..") resolved.pop();
          else resolved.push(piece);
        }
        assert.ok(parts.has(resolved.join("/")), `${name} → ${target}`);
      }
    }
  });
}

test("los bytes son siempre los mismos y el nombre lleva la extensión", () => {
  for (const kind of KINDS) {
    assert.deepEqual(blankOfficeFile(kind, "en"), blankOfficeFile(kind, "en"));
    assert.ok(OFFICE_KINDS[kind].extension.startsWith("."));
  }
});

test("el idioma decide la página, la hoja y el idioma del texto", () => {
  const es = new Map(blankOfficeParts("document", "es"));
  const en = new Map(blankOfficeParts("document", "en"));
  assert.ok(es.get("word/document.xml")!.includes('w:w="11906"'), "A4");
  assert.ok(en.get("word/document.xml")!.includes('w:w="12240"'), "Letter");
  assert.ok(es.get("word/styles.xml")!.includes('w:val="es-ES"'));
  assert.ok(
    new Map(blankOfficeParts("spreadsheet", "es")).get("xl/workbook.xml")!.includes("Hoja1"),
  );
  assert.ok(
    new Map(blankOfficeParts("spreadsheet", "en")).get("xl/workbook.xml")!.includes("Sheet1"),
  );
});

test("el extractor de texto de Office los lee como vacíos", () => {
  for (const kind of KINDS) {
    const text = officeText(`x${OFFICE_KINDS[kind].extension}`, blankOfficeFile(kind, "es"));
    assert.notEqual(text, null, kind);
    // Spreadsheets get a heading per sheet; nothing else is written.
    assert.equal(text!.replace(/^— .* —$/gm, "").trim(), "", kind);
  }
});

test("storedZip guarda nombres UTF-8 y contenido sin comprimir", () => {
  const zip = storedZip([["ñandú/año.txt", new TextEncoder().encode("hola")]]);
  assert.deepEqual([...unzip(zip)], [["ñandú/año.txt", "hola"]]);
});
