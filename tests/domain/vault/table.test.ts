import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanCell,
  cleanDate,
  compareKeys,
  duplicateIdentifier,
  guessType,
  isPublicField,
  isTableName,
  plainCell,
  refKey,
  csvCell,
  parseCsv,
  pickerValue,
  tableColumnNames,
  toCsv,
} from "../../../src/domain/vault/table.ts";

/** Data tables: typed values, sorting and CSV. */

test("una tabla se reconoce por su extensión", () => {
  assert.ok(isTableName("Inventario.tabla"));
  assert.ok(!isTableName("Inventario.csv"));
});

test("las columnas nuevas salen de una lista separada por comas", () => {
  assert.deepEqual(tableColumnNames(" Estado, Importe, estado , Fecha "), [
    "Estado",
    "Importe",
    "Fecha",
  ]);
  assert.deepEqual(tableColumnNames("   "), []);
  assert.equal(tableColumnNames("A,B,C", 2).length, 2);
});

test("una fecha se guarda como día ISO", () => {
  assert.equal(cleanDate("2026-10-29"), "2026-10-29");
  assert.equal(cleanDate(" 2026-10-29T10:30:00Z "), "2026-10-29");
  assert.equal(cleanDate("2026-10-29 10:30"), "2026-10-29");
  assert.equal(cleanDate("2026-10-29T23:59:59.123+02:00"), "2026-10-29");
  assert.equal(cleanDate("2026-10-29T00:00-0300"), "2026-10-29");
  assert.equal(cleanDate("1/2/2026"), "2026-02-01");
  assert.equal(cleanDate("29/02/2028"), "2028-02-29");
  assert.equal(cleanDate("0002-12-07"), "0002-12-07");
});

test("una fecha que no existe no se guarda", () => {
  // Date.parse rolls these over to the next month; the date input would open blank.
  assert.equal(cleanDate("2026-02-31"), null);
  assert.equal(cleanDate("2026-04-31"), null);
  assert.equal(cleanDate("29/02/2026"), null);
  assert.equal(cleanDate("2026-13-01"), null);
  assert.equal(cleanDate("2026-00-10"), null);
  assert.equal(cleanDate("2026-10-29abc"), null);
  // A time part must be a real clock time.
  assert.equal(cleanDate("2026-10-29T25:99:99Z"), null);
  assert.equal(cleanDate("2026-10-29T10:60"), null);
  assert.equal(cleanDate("2026-10-29Tjunk"), null);
  assert.equal(cleanDate("2026-10-29T"), null);
  assert.equal(cleanDate(20261029), null);
  assert.equal(cleanCell("date", "31/04/2026"), null);
});

test("el editor de fecha no borra la fecha a medio escribir", () => {
  assert.equal(pickerValue("date", "2026-12-07", false), "2026-12-07");
  // Cleared with the picker's clear button or by emptying every part.
  assert.equal(pickerValue("date", "", false), null);
  // Partly typed: the input reports "" with validity.badInput.
  assert.equal(pickerValue("date", "", true), undefined);
  assert.equal(pickerValue("time", "09:30", false), "09:30");
  assert.equal(pickerValue("time", "", true), undefined);
});

test("cada tipo guarda solo lo que le corresponde", () => {
  assert.equal(cleanCell("number", "1,5"), 1.5);
  assert.equal(cleanCell("number", "abc"), null);
  assert.equal(cleanCell("date", "2026-10-29"), "2026-10-29");
  assert.equal(cleanCell("date", "29/10/2026"), "2026-10-29");
  assert.equal(cleanCell("date", "mañana"), null);
  assert.equal(cleanCell("checkbox", "sí"), true);
  assert.equal(cleanCell("checkbox", "no"), null);
  assert.equal(cleanCell("text", ""), null);
  assert.equal(cleanCell("text", 42), "42");
  assert.deepEqual(
    cleanCell("link", [
      { id: "a", kind: "document" },
      { id: "a", kind: "document" },
      { id: "b", kind: "otro" },
    ]),
    [{ id: "a", kind: "document" }],
  );
  assert.equal(cleanCell("link", "a"), null);
  assert.deepEqual(
    cleanCell("file", [
      { id: "f", kind: "document" },
      { id: "p", kind: "portfolio" },
    ]),
    [{ id: "f", kind: "document" }],
  );
  assert.deepEqual(
    cleanCell("relation", [
      { tableId: "t", rowId: "r" },
      { tableId: "t", rowId: "r" },
      { tableId: "", rowId: "x" },
    ]),
    [{ tableId: "t", rowId: "r" }],
  );
  assert.equal(cleanCell("relation", "fila"), null);
  assert.equal(cleanCell("identifier", "  Ana  "), "Ana");
  assert.equal(cleanCell("identifier", "   "), null);
  assert.equal(cleanCell("time", "14:30"), "14:30");
  assert.equal(cleanCell("time", "14:30:00"), "14:30");
  assert.equal(cleanCell("time", "2:05"), "02:05");
  assert.equal(cleanCell("time", "24:00"), null);
  assert.equal(cleanCell("time", "mañana"), null);
});

test("un identificador no se repite, salvo si está vacío", () => {
  assert.equal(duplicateIdentifier(["A@x.com", "a@x.com"]), "a@x.com");
  assert.equal(duplicateIdentifier(["", "  ", null]), null);
  assert.equal(duplicateIdentifier(["12345678", "12345678"]), "12345678");
  assert.equal(duplicateIdentifier(["Ana", "Luis"]), null);
  assert.ok(isPublicField("identifier"));
  assert.ok(isPublicField("time"));
});

test("al ordenar, las vacías van al final y los números como números", () => {
  const values = [10, "", 2].sort(compareKeys);
  assert.deepEqual(values, [2, 10, ""]);
  assert.ok(compareKeys("árbol", "Casa") < 0);
});

test("lee CSV con comillas, saltos de línea dentro y punto y coma", () => {
  assert.deepEqual(parseCsv('Nombre,Nota\n"Pérez, Ana","Dijo ""hola""\ny se fue"\n'), [
    ["Nombre", "Nota"],
    ["Pérez, Ana", 'Dijo "hola"\ny se fue'],
  ]);
  assert.deepEqual(parseCsv("a;b\n1;2\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
});

test("el separador de un CSV no se busca dentro de las comillas", () => {
  assert.deepEqual(parseCsv('"Apellidos, nombre";Edad\n"Pérez, Ana";30\n'), [
    ["Apellidos, nombre", "Edad"],
    ["Pérez, Ana", "30"],
  ]);
  assert.deepEqual(parseCsv('"Uno;\ndos;",Tres\n1,2\n'), [
    ["Uno;\ndos;", "Tres"],
    ["1", "2"],
  ]);
});

test("escribir y volver a leer un CSV deja lo mismo", () => {
  const rows = [
    ["Título", "Detalle"],
    ["Uno", 'con "comillas", comas\ny saltos'],
  ];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test("adivina el tipo de una columna importada", () => {
  assert.equal(guessType(["1", "2,5", ""]), "number");
  assert.equal(guessType(["2026-01-02", "31/12/2025"]), "date");
  assert.equal(guessType(["14:30", "2:05", "09:00:10"]), "time");
  assert.equal(guessType(["sí", "no"]), "checkbox");
  assert.equal(guessType(["Ana", "3"]), "text");
});

test("codes keep their zeros and their digits when a CSV is imported", () => {
  assert.equal(guessType(["08001", "28013"]), "text");
  assert.equal(guessType(["1234567890123456789"]), "text");
  assert.equal(guessType(["0", "0,5", "-12", "3.75"]), "number");
});

test("a cell that starts like a formula leaves as text and comes back the same", () => {
  const cells = ["=1+1", '=HYPERLINK("x")', "@SUM(A1)", "+cmd|x", "-1+2=a", "'cita'", "\tx"];
  const safe = ["+34 600 111 222", "-12.5", "- 3", "hola = 1", ""];
  const [marked, kept] = parseCsv(toCsv([cells, safe]));
  assert.deepEqual(kept.slice(0, safe.length), safe);
  for (const cell of marked) assert.match(cell, /^'/);
  assert.deepEqual(marked.map(csvCell), cells);
});

test("a line feed or a full-width sign before a formula is caught too (OWASP)", () => {
  const cells = ["\n=1+1", '\r\n=HYPERLINK("x")', "＝1+1", "＋1+1", "－1+1", "＠SUM(A1)"];
  const [marked] = parseCsv(toCsv([cells]));
  for (const cell of marked) assert.match(cell, /^'/);
  assert.deepEqual(marked.map(csvCell), cells);
  assert.deepEqual(parseCsv(toCsv([["+34 600 111 222", "-12,5"]])), [["+34 600 111 222", "-12,5"]]);
});

test("people and events are kept by their ids, once each", () => {
  const ana = { userId: "u1", name: "Ana", email: "ana@x.test" };
  assert.deepEqual(cleanCell("user", [ana, { userId: "u1" }, { userId: "" }, "Ana"]), [
    { userId: "u1" },
  ]);
  assert.equal(cleanCell("user", "Ana"), null);
  assert.deepEqual(
    cleanCell("event", [
      { eventId: "e1", occurrence: "2027-01-13", title: "x" },
      { eventId: "e1", occurrence: "2027-01-13" },
      { eventId: "e1", occurrence: "2027-02-31" },
    ]),
    [
      { eventId: "e1", occurrence: "2027-01-13" },
      { eventId: "e1", occurrence: null },
    ],
  );
  assert.equal(cleanCell("event", []), null);
});

test("two columns can show the same row differently", () => {
  const row = { tableId: "t", rowId: "r" };
  assert.notEqual(refKey("a", row), refKey("b", row));
  assert.equal(refKey("a", { userId: "u" }), refKey("b", { userId: "u" }));
  assert.equal(
    plainCell("user", [{ userId: "u" }], (ref) => ("userId" in ref ? "Ana" : "")),
    "Ana",
  );
});

test("a public form asks for nothing that names people or events", () => {
  for (const type of ["relation", "user", "event", "link"] as const)
    assert.equal(isPublicField(type), false);
});

test("los importes con separador de miles son números solo cuando no hay duda", () => {
  const read = (text: string) => cleanCell("number", text);
  assert.equal(read("1.234,50"), 1234.5);
  assert.equal(read("-1,234,567.8"), -1234567.8);
  assert.equal(read("1.234.567"), 1234567);
  assert.equal(read("3,5"), 3.5);
  assert.equal(read("1.234"), 1.234);
  for (const no of ["1.23,4", "12.34.56", "1,2,3", "1.2345,6"]) assert.equal(read(no), null, no);
  assert.equal(guessType(["1.234,50", "20", "-4"]), "number");
  assert.equal(guessType(["1.234,50", "1.234"]), "text");
  assert.equal(guessType(["1.234", "2,5"]), "number");
  assert.equal(guessType(["12.345.678", "9.876.543"]), "text");
});

test("an id with characters that cannot be kept does not reach the table as it came", () => {
  assert.deepEqual(cleanCell("event", [{ eventId: "a\u0000\ud800", occurrence: null }]), [
    { eventId: "a\ufffd", occurrence: null },
  ]);
  assert.deepEqual(cleanCell("user", [{ userId: "b\ud800" }]), [{ userId: "b\ufffd" }]);
});
