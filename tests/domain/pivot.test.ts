import assert from "node:assert/strict";
import { test } from "node:test";
import {
  axisTicks,
  cleanWidgets,
  dateBucket,
  filledBuckets,
  OTHERS,
  pivot,
  resultOf,
  type Group,
} from "../../src/domain/vault/pivot.ts";
import { cleanLayout } from "../../src/domain/vault/table.ts";

type Sale = { zone: string[]; month: string; amount: number | null };
const sales: Sale[] = [
  { zone: ["Norte"], month: "2026-01", amount: 10 },
  { zone: ["Norte"], month: "2026-02", amount: 20 },
  { zone: ["Sur"], month: "2026-01", amount: 60 },
  { zone: ["Sur", "Norte"], month: "2026-01", amount: 30 },
  { zone: [], month: "2026-02", amount: null },
];
const groups = (values: string[]): Group[] =>
  (values.length ? values : [""]).map((value) => ({ key: value, label: value, order: value }));
const read = {
  row: (sale: Sale) => groups(sale.zone),
  column: (sale: Sale) => groups([sale.month]),
  value: (sale: Sale) => sale.amount,
};

test("agrupa por fila y columna, con los vacíos al final", () => {
  const table = pivot(sales, read);
  assert.deepEqual(
    table.rows.map((row) => row.key),
    ["Norte", "Sur", ""],
  );
  assert.deepEqual(
    table.columns.map((column) => column.key),
    ["2026-01", "2026-02"],
  );
  assert.equal(resultOf(table.cell("Norte", "2026-01"), "sum"), 40);
  assert.equal(resultOf(table.cell("Sur", "2026-02"), "sum"), null);
  assert.equal(resultOf(table.rowTotal(""), "count"), 1);
  assert.equal(resultOf(table.rowTotal(""), "sum"), null);
});

test("los totales son de las filas: ni repiten las de varios valores ni promedian promedios", () => {
  const table = pivot(sales, read);
  assert.equal(resultOf(table.total, "count"), 5);
  assert.equal(resultOf(table.total, "sum"), 120);
  assert.equal(resultOf(table.total, "avg"), 30);
  assert.equal(resultOf(table.rowTotal("Norte"), "avg"), 20);
  assert.equal(resultOf(table.columnTotal("2026-01"), "max"), 60);
  assert.equal(resultOf(table.columnTotal("2026-01"), "min"), 10);
});

test("las columnas de más se juntan en una sin perder filas", () => {
  const rows = "aaabbcde".split("");
  const one = (value: string) => groups([value]);
  const table = pivot(rows, { row: () => groups(["x"]), column: one, value: () => 1 }, 3);
  assert.deepEqual(
    table.columns.map((column) => column.key),
    ["a", "b", OTHERS],
  );
  assert.equal(resultOf(table.cell("x", OTHERS), "sum"), 3);
});

test("fechas por día, mes, trimestre y año, sin huecos en la línea", () => {
  assert.deepEqual(
    (["day", "month", "quarter", "year"] as const).map((unit) => dateBucket("2026-05-09", unit)),
    ["2026-05-09", "2026-05", "2026-Q2", "2026"],
  );
  assert.deepEqual(filledBuckets(["2027-02", "2026-11"], "month"), [
    "2026-11",
    "2026-12",
    "2027-01",
    "2027-02",
  ]);
  assert.deepEqual(filledBuckets(["2026-Q3", "2027-Q1"], "quarter").length, 3);
  assert.deepEqual(filledBuckets(["2028-02-28", "2028-03-01"], "day").length, 3);
  assert.deepEqual(filledBuckets(["0001-01-01", "2026-01-01"], "day").length, 2);
});

test("los ejes llevan números redondos y el cero", () => {
  assert.deepEqual(axisTicks(3, 87), [0, 50, 100]);
  assert.deepEqual(axisTicks(-5, 5), [-5, 0, 5]);
  assert.deepEqual(axisTicks(0, 0), [0, 1]);
});

test("lo guardado se limpia y la vista de la tabla lo conserva", () => {
  const [widget, ...rest] = cleanWidgets([
    { id: "a", kind: "pie", aggregate: "drop", title: " Ventas ", rowFieldId: 3 },
    { id: "a" },
    null,
    { kind: "bars" },
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [widget!.kind, widget!.aggregate, widget!.title, widget!.rowFieldId, widget!.unit],
    ["pivot", "count", "Ventas", null, "month"],
  );
  assert.deepEqual(cleanLayout({ mode: "dashboard", widgets: [widget] }).widgets, [widget]);
  assert.deepEqual(cleanLayout(null).widgets, []);
});

test("resume veinte mil filas de una vez sin que se note", () => {
  const rows = Array.from({ length: 20_000 }, (_, index) => index);
  const start = performance.now();
  pivot(rows, {
    row: (row) => groups([String(row % 200)]),
    column: (row) => groups([String(row % 12)]),
    value: (row) => row,
  });
  assert.ok(performance.now() - start < 500);
});
