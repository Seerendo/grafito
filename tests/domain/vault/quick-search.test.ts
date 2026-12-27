import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fileIndex,
  parseFileQuery,
  searchFiles,
  withExtension,
} from "../../../src/domain/vault/quick-search.ts";
import { passageFinder } from "../../../src/domain/search-text.ts";

function item(id: string, title: string, name = "", portfolioId: string | null = null) {
  return {
    id,
    title,
    portfolioId,
    kind: name ? ("file" as const) : ("markdown" as const),
    file: name ? { name, mime: "application/octet-stream" } : null,
  };
}

const folders = [
  { id: "a", parentId: null, name: "Salud pública" },
  { id: "b", parentId: "a", name: "Loja" },
];
const docs = [
  item("1", "Datos", "DENGUE-2026.PDF", "b"),
  item("2", "Datos", "dengue.csv"),
  item("3", "En Loja", "Mapa.pdf"),
  item("4", "Loja centro"),
  item("5", "Loja"),
];
const index = fileIndex(docs, folders, "Personal");
const find = (q: string, size = 40) => searchFiles(index, parseFileQuery(q), size);

test("título exacto, prefijo, coincidencia interna y ruta, en ese orden", () => {
  assert.deepEqual(find("loja").ids, ["5", "4", "3", "1"]);
  assert.deepEqual(find("datos").ids, ["1", "2"]);
  assert.deepEqual(
    find("personal").ids,
    docs.map((d) => d.id),
  );
  assert.equal(index.pathFor("b").label, "Personal › Salud pública › Loja");
});

test("nombre original, extensión y palabras en cualquier orden, sin distinguir tildes", () => {
  assert.deepEqual(find("2026 dengue publica").ids, ["1"]);
  assert.deepEqual(find("*.pDf").ids, ["1", "3"]);
  assert.deepEqual(find('ext:pdf in:"salud publica"').ids, ["1"]);
  assert.deepEqual(find("ext:md loja").ids, ["5", "4"]);
  assert.deepEqual(find("in:Loja ext:.pdf").ids, ["1"]);
  assert.deepEqual(find("dengue ext:xls").ids, []);
  assert.deepEqual(find("in:quito").ids, []);
  assert.equal(parseFileQuery("dengue 2026").metadataOnly, false);
  assert.equal(parseFileQuery("ext:pdf").metadataOnly, true);
});

test("la primera página se limita sin perder resultados o alterar el orden", () => {
  assert.deepEqual(find("", 2), { ids: ["1", "2"], more: true });
  assert.deepEqual(find("loja", 2), { ids: ["5", "4"], more: true });
  assert.deepEqual(find("loja", 4), { ids: ["5", "4", "3", "1"], more: false });
  assert.deepEqual(find("x", 2), { ids: [], more: false });
});

test("las carpetas huérfanas y los ciclos terminan, los cambios invalidan los nombres", () => {
  const next = fileIndex(
    [item("1", "Otro", "otro.zip", "b")],
    [{ ...folders[0]!, parentId: "b" }, folders[1]!],
    "Personal",
  );
  assert.equal(next.pathFor("b").label, "Personal › Salud pública › Loja");
  assert.equal(next.pathFor("no-existe").label, "Personal");
  assert.deepEqual(searchFiles(next, parseFileQuery("dengue"), 10).ids, []);
  assert.deepEqual(searchFiles(next, parseFileQuery("ext:zip"), 10).ids, ["1"]);
});

test("la misma frase compilada vuelve a buscar desde el principio de cada documento", () => {
  const findText = passageFinder("salud publica", 8, 1);
  assert.equal(findText("salud pública, Salud pública").more, 1);
  assert.equal(findText("salud local").items.length, 0);
  assert.equal(findText("SALUD-PÚBLICA").items[0]?.match, "SALUD-PÚBLICA");
});

test("varias extensiones son alternativas, un nombre con punto sigue siendo un nombre", () => {
  assert.deepEqual(find(".pdf").ids, ["1", "3"]);
  assert.deepEqual(find(".pdf .csv").ids, ["1", "2", "3"]);
  assert.deepEqual(find("ext:pdf,CSV,pdf dengue").ids, ["1", "2"]);
  assert.deepEqual(find("*.pdf *.csv in:Loja").ids, ["1"]);
  assert.deepEqual(find("Mapa.pdf").ids, ["3"]);
  assert.deepEqual(find(".pd").ids, []);
  assert.deepEqual(index.formats, ["csv", "md", "pdf"]);
  assert.equal(
    withExtension('Revisión in:"Salud Pública" .pdf', "docx"),
    'Revisión in:"Salud Pública" ext:docx',
  );
  assert.equal(withExtension("Mapa.pdf ext:pdf,csv", ""), "Mapa.pdf");
  assert.equal(withExtension("dengue *.pdf .csv", "md"), "dengue ext:md");
});
