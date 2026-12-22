import assert from "node:assert/strict";
import { test } from "node:test";
import {
  passageScore,
  phraseSpans,
  placeOfPassage,
  grafenoQuery,
  passagesFromFragments,
  exactPhraseFilter,
  findPassages,
  hitsBeyondTitle,
  INDEX_CAP,
  indexBody,
  markSpans,
  snippet,
} from "../../src/domain/search-text.ts";

test("el cuerpo indexado tiene tope y no guarda nulos", () => {
  const body = indexBody(["  hola\u0000 ", "", "x".repeat(INDEX_CAP)]);
  assert.equal(body.startsWith("hola\n"), true);
  assert.equal(body.length, INDEX_CAP);
  assert.equal(body.includes("\u0000"), false);
});

test("el fragmento rodea la coincidencia sin distinguir mayúsculas", () => {
  const body = `${"a".repeat(200)} INFORME secreto ${"b".repeat(200)}`;
  const found = snippet(body, "informe");
  assert.equal(found.includes("INFORME"), true);
  assert.equal(found.startsWith("…"), true);
  assert.equal(found.endsWith("…"), true);
  assert.ok(found.length < body.length);
});

test("sin la frase entera no hay fragmento", () => {
  assert.equal(snippet("Nota breve", "ausente"), "");
  assert.equal(snippet("", "algo"), "");
  assert.equal(
    findPassages("ESTRUCTURAS de FUNCIONALES", "ESTRUCTURAS FUNCIONALES").items.length,
    0,
  );
});

test("cada aparición de la frase trae su alrededor y conserva las mayúsculas", () => {
  const body = "Inicio ESTRUCTURAS FUNCIONALES medio.\nOtro ESTRUCTURAS FUNCIONALES final.";
  const found = findPassages(body, "estructuras funcionales");
  assert.equal(found.items.length, 2);
  assert.equal(found.more, 0);
  assert.equal(found.items[0]?.match, "ESTRUCTURAS FUNCIONALES");
  assert.equal(found.items[1]?.match, "ESTRUCTURAS FUNCIONALES");
  assert.equal(found.items[0]?.before.includes("Inicio"), true);
  assert.equal(found.items[1]?.after.includes("final"), true);
  const limited = findPassages(body, "estructuras funcionales", 36, 1);
  assert.equal(limited.items.length, 1);
  assert.equal(limited.more, 1);
});

test("un salto de línea entre las palabras sigue siendo la frase", () => {
  const found = findPassages("antes ESTRUCTURAS\nFUNCIONALES después", "ESTRUCTURAS FUNCIONALES");
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0]?.match, "ESTRUCTURAS FUNCIONALES");
});

test("la negrita marca todas las veces de la frase", () => {
  const spans = markSpans("aa FRASE bb FRASE", "frase");
  assert.deepEqual(
    spans.filter((span) => span.mark).map((span) => span.text),
    ["FRASE", "FRASE"],
  );
});

test("el filtro de la barra exige la frase, no un parecido", () => {
  assert.equal(exactPhraseFilter("Nota suelta", "estructuras funcionales"), 0);
  assert.equal(
    exactPhraseFilter("texto ESTRUCTURAS FUNCIONALES texto", "estructuras funcionales"),
    1,
  );
  assert.equal(exactPhraseFilter("crear nota", ""), 1);
});

test("los resultados por contenido no repiten un título que ya coincide", () => {
  const hits = [
    { id: "a", title: "Informe" },
    { id: "b", title: "Notas" },
    { id: "c", title: "Contrato" },
  ];
  const local = [
    { id: "a", title: "Informe" },
    { id: "b", title: "Notas", extra: "informe interno" },
    { id: "c", title: "Contrato" },
  ];
  const beyond = hitsBeyondTitle(hits, local, "informe");
  assert.deepEqual(
    beyond.map((hit) => hit.id),
    ["c"],
  );
  assert.deepEqual(hitsBeyondTitle(hits, local, "i"), []);
  assert.deepEqual(
    hitsBeyondTitle([{ id: "z", title: "Ajeno" }], local, "secreto").map((hit) => hit.id),
    ["z"],
  );
});

test("frase para Grafeno: palabras en orden, la última como prefijo mientras se escribe", () => {
  assert.equal(grafenoQuery("reunión de coord"), '+"reunión de" +coord*');
  assert.equal(grafenoQuery("Reunión de coordinación."), '+"reunión de coordinación"');
  assert.equal(grafenoQuery("acta"), "+acta*");
  assert.equal(grafenoQuery("acta."), "+acta");
  assert.equal(grafenoQuery("acta fin"), "+acta +fin*");
  assert.equal(grafenoQuery('foo_bar(1); "x" OR -y*'), '+"foo bar 1 x or y"');
  assert.equal(grafenoQuery("C++"), "+c");
  assert.equal(grafenoQuery("--"), null);
  assert.equal(grafenoQuery("Nota escala 77", [], true), '+"nota escala 77"');
  assert.equal(grafenoQuery("juan", ["sender"]), "+sender:juan*");
  assert.equal(
    grafenoQuery("de juan", ["area", "message"]),
    "+(area:de message:de) +(area:juan* message:juan*)",
  );
  assert.equal(grafenoQuery("a b c.", ["message"]), '+message:"a b c"');
});

test("pasajes desde los fragmentos de Grafeno: palabras seguidas son una frase", () => {
  const text = "El acta de la reunión de coordinación está lista. Otra reunión mañana.";
  const at = (word: string, from = 0): [number, number] => {
    const start = text.indexOf(word, from);
    return [start, start + word.length];
  };
  const fragments = [
    { field: "title", text: "Actas", matches: [[0, 5]] as [number, number][] },
    {
      field: "body",
      text,
      matches: [at("reunión"), at("de", 20), at("coordinación"), at("reunión", 50)],
    },
  ];
  const { items, more } = passagesFromFragments(fragments, "body", 10);
  assert.equal(more, 0);
  assert.deepEqual(
    items.map((item) => item.match),
    ["reunión de coordinación", "reunión"],
  );
  assert.equal(items[0]!.before, "…cta de la ");
  assert.equal(passagesFromFragments(fragments, "body", 10, 1).more, 1);
});

test("accents do not matter, in the query or in the text", () => {
  const text = "El Murciélago, el murcie\u0301lago y el MURCIELAGO de Ñu";
  for (const query of ["murcielago", "murciélago", "MURCIÈLAGO"])
    assert.equal(findPassages(text, query).items.length, 3, query);
  assert.deepEqual(markSpans("Año (nuevo)", "ano (n"), [
    { text: "Año (n", mark: true },
    { text: "uevo)", mark: false },
  ]);
  assert.equal(exactPhraseFilter("Cañón", "canon"), 1);
  assert.equal(exactPhraseFilter("Canon", "cañón"), 1);
  assert.equal(findPassages("a.b axb", "a.b").items.length, 1);
});

test("la frase se sitúa en el texto de una página sin sus saltos, con acentos o puntuación", () => {
  const page = "La Reunión de\ncoordinación, el lunes. La reunionde coordinacion";
  const found = phraseSpans(page, "reunion de coordinación").map(({ start, end }) =>
    page.slice(start, end),
  );
  assert.deepEqual(found, ["Reunión de\ncoordinación", "reunionde coordinacion"]);
  assert.deepEqual(phraseSpans("un 10% y un 10 %", "10%"), [{ start: 3, end: 6 }]);
  assert.deepEqual(phraseSpans("nada", "  "), []);
});

test("de varias veces de una palabra se elige la que dice el fragmento", () => {
  const text = "El contrato de enero vence hoy.\nEl contrato  de marzo vence mañana.";
  const spans = phraseSpans(text, "contrato");
  assert.equal(spans.length, 2);
  const passage = { before: "…vence hoy. El ", match: "contrato", after: " de marzo ven…" };
  assert.deepEqual(placeOfPassage(text, spans, passage), spans[1]);
  assert.equal(passageScore(text, spans[1]!.start, passage).whole, true);
  assert.equal(passageScore(text, spans[0]!.start, passage).whole, false);
  assert.deepEqual(placeOfPassage(text, spans, null), spans[0]);
  assert.equal(placeOfPassage(text, [], passage), null);
});
