import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowsMultiple,
  clampWidth,
  chosenOptions,
  cleanFieldCell,
  isMultiple,
  parseFieldType,
  plainCell,
  sortKey,
} from "../../../src/domain/vault/table.ts";

/** Columns that hold one value or several: selections, people, relations and events. */

test("a selection holds one value unless it says so; references several unless they say so", () => {
  assert.equal(isMultiple({ type: "select" }), false);
  assert.equal(isMultiple({ type: "select", multiple: true }), true);
  assert.equal(isMultiple({ type: "user" }), true);
  assert.equal(isMultiple({ type: "user", multiple: false }), false);
  assert.equal(isMultiple({ type: "text", multiple: true }), false);
  assert.deepEqual(
    (["select", "user", "relation", "event", "text", "link"] as const).filter(allowsMultiple),
    ["select", "user", "relation", "event"],
  );
});

test("a multiple selection keeps a list without repeats, from a list or a text with commas", () => {
  const field = { type: "select" as const, multiple: true };
  assert.deepEqual(cleanFieldCell(field, ["Rojo", "Azul", "rojo", "", 3]), ["Rojo", "Azul", "3"]);
  assert.deepEqual(cleanFieldCell(field, "Rojo, Azul;Verde"), ["Rojo", "Azul", "Verde"]);
  assert.deepEqual(cleanFieldCell(field, "Rojo"), ["Rojo"]);
  assert.equal(cleanFieldCell(field, []), null);
  assert.equal(cleanFieldCell(field, " , "), null);
});

test("a single selection keeps the first of a list", () => {
  assert.equal(cleanFieldCell({ type: "select" }, ["Rojo", "Azul"]), "Rojo");
  assert.equal(cleanFieldCell({ type: "select" }, "Rojo"), "Rojo");
});

test("a single person, row or event keeps only the first", () => {
  const people = [{ userId: "a" }, { userId: "b" }];
  assert.deepEqual(cleanFieldCell({ type: "user", multiple: false }, people), [{ userId: "a" }]);
  assert.deepEqual(cleanFieldCell({ type: "user" }, people), people);
  assert.equal(cleanFieldCell({ type: "relation", multiple: false }, []), null);
});

test("other columns are cleaned as before", () => {
  assert.equal(cleanFieldCell({ type: "number" }, "1,5"), 1.5);
  assert.equal(cleanFieldCell({ type: "text", multiple: true }, "a, b"), "a, b");
});

test("a selection of several sorts, searches and reads as its options", () => {
  assert.deepEqual(chosenOptions(["Rojo", "Azul"]), ["Rojo", "Azul"]);
  assert.deepEqual(chosenOptions("Rojo"), ["Rojo"]);
  assert.deepEqual(chosenOptions(null), []);
  assert.equal(
    sortKey("select", ["Rojo", "Azul"], () => ""),
    "Rojo, Azul",
  );
  assert.equal(plainCell("select", ["Rojo", "Azul"]), "Rojo Azul");
});

test("a dragged column width is whole pixels between 60 and 1200", () => {
  assert.equal(clampWidth(10), 60);
  assert.equal(clampWidth(240.6), 241);
  assert.equal(clampWidth(5000), 1200);
  assert.equal(clampWidth(Number.NaN), 60);
});

test("a column type is read from its id, its Spanish name or a name that says how many", () => {
  assert.deepEqual(parseFieldType("select"), { type: "select" });
  assert.deepEqual(parseFieldType("Selección múltiple"), { type: "select", multiple: true });
  assert.deepEqual(parseFieldType("multi-select"), { type: "select", multiple: true });
  assert.deepEqual(parseFieldType("Número"), { type: "number" });
  assert.deepEqual(parseFieldType("usuarios"), { type: "user", multiple: true });
  assert.deepEqual(parseFieldType("Usuario"), { type: "user", multiple: false });
  assert.deepEqual(parseFieldType("calendario"), { type: "date" });
  assert.deepEqual(parseFieldType("Relación"), { type: "relation" });
  assert.deepEqual(parseFieldType("FORMULA"), { type: "formula" });
  assert.equal(parseFieldType("color"), null);
  assert.equal(parseFieldType(" "), null);
});
