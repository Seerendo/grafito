import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appText,
  cleanDesign,
  columnsNeeded,
  filteredField,
  packRows,
  passes,
  tablesOf,
  unpackRows,
} from "../../src/domain/vault/app.ts";
import type { TableField, TableRow } from "../../src/domain/vault/table.ts";

const field = (id: string, name: string, type: TableField["type"]): TableField =>
  ({ id, name, type, position: 0, width: null }) as TableField;
const tables: Record<string, TableField[]> = {
  ventas: [
    field("p", "Producto", "text"),
    field("z", "Zona", "select"),
    field("u", "Unidades", "number"),
    field("i", "Importe", "number"),
    field("f", "Doble", "formula"),
  ],
  metas: [
    field("mz", "zona ", "select"),
    field("mt", "Zona", "text"),
    field("m", "Meta", "number"),
  ],
};
const fieldsOf = (id: string) => tables[id];
const chart = (id: string, tableId: string, widget: object) => ({
  id,
  type: "chart",
  tableId,
  widget,
});

test("a design keeps what can be drawn and drops the rest", () => {
  const design = cleanDesign({
    rev: 3,
    pages: [
      null,
      {
        id: "a",
        name: "  Inicio ",
        filters: [{ id: "f", tableId: "ventas", fieldId: "z" }, { id: "g" }],
        items: [
          chart("1", "ventas", { kind: "bars", rowFieldId: "z", title: "Por zona", wide: 3 }),
          chart("1", "ventas", {}),
          { id: "2", type: "text", text: "Hola\u0000", wide: 9, tall: 1 },
          { id: "3", type: "link", pageId: "gone" },
          { id: "4", type: "link", pageId: "b", title: "Ver" },
          { id: "5", type: "list", tableId: "metas", fieldIds: ["m", "m", 4] },
          { id: "6", type: "script", tableId: "metas" },
        ],
      },
      { id: "b", name: "Otra" },
      { id: "b", name: "Repetida" },
    ],
  });
  assert.equal(design.rev, 3);
  assert.deepEqual(
    design.pages.map((page) => [page.name, page.items.map((item) => item.id)]),
    [
      ["Inicio", ["1", "2", "4", "5"]],
      ["Otra", []],
    ],
  );
  const [first, text, , list] = design.pages[0]!.items;
  assert.ok(first!.type === "chart" && first!.widget.wide === null);
  assert.ok(text!.type === "text" && text!.wide === 4 && text!.tall === 2);
  assert.deepEqual(text!.type === "text" && text!.blocks, [
    { style: "p", runs: [{ text: "Hola" }] },
  ]);
  assert.ok(list!.type === "list" && list!.fieldIds.length === 1);
  assert.equal(design.pages[0]!.filters.length, 1);
  assert.deepEqual(tablesOf(design.pages), ["ventas", "metas"]);
  assert.equal(appText(design), "Inicio\nPor zona\nHola\nVer\nOtra");
  assert.deepEqual(cleanDesign("x"), { rev: 0, pages: [], tables: [] });
});

test("a filter reaches the columns of other tables with its name and type", () => {
  const filter = { id: "f", tableId: "ventas", fieldId: "z" };
  assert.equal(filteredField(filter, "ventas", fieldsOf)?.id, "z");
  assert.equal(filteredField(filter, "metas", fieldsOf)?.id, "mz");
  assert.equal(filteredField({ ...filter, fieldId: "p" }, "metas", fieldsOf), null);
  assert.equal(filteredField({ ...filter, tableId: "no" }, "metas", fieldsOf), null);
});

test("a page asks only for the columns it shows, and for all when there is a formula", () => {
  const page = (items: object[]) =>
    cleanDesign({
      pages: [{ id: "a", filters: [{ id: "f", tableId: "ventas", fieldId: "z" }], items }],
    }).pages[0]!;
  const one = page([
    chart("1", "ventas", { kind: "bars", rowFieldId: "p", valueFieldId: "u", aggregate: "sum" }),
  ]);
  assert.deepEqual(columnsNeeded(one, "ventas", fieldsOf)?.sort(), ["p", "u", "z"]);
  assert.deepEqual(columnsNeeded(one, "metas", fieldsOf), ["mz"]);
  const dots = page([
    chart("1", "ventas", { kind: "scatter", rowFieldId: "u", valueFieldId: "i" }),
  ]);
  assert.ok(columnsNeeded(dots, "ventas", fieldsOf)?.includes("p"));
  const formula = page([{ id: "1", type: "list", tableId: "ventas", fieldIds: ["f"] }]);
  assert.equal(columnsNeeded(formula, "ventas", fieldsOf), null);
});

test("what passes a filter", () => {
  const cell = (raw: unknown, ...labels: string[]) => ({
    raw,
    groups: () => labels.map((label) => ({ key: label, label, order: label })),
  });
  assert.ok(passes({ values: [] }, cell("Norte", "Norte")));
  assert.ok(passes({ values: ["norte"] }, cell(["Sur", "Norte"], "Sur", "Norte")));
  assert.ok(!passes({ values: ["norte"] }, cell("Sur", "Sur")));
  assert.ok(passes({ from: "2", to: "" }, cell(10)));
  assert.ok(!passes({ from: "", to: "9" }, cell(10)));
  assert.ok(passes({ from: "0", to: "5" }, cell(0)));
  assert.ok(!passes({ from: "0", to: "" }, cell(null)));
  assert.ok(passes({ from: "2026-01-01", to: "2026-01-31" }, cell("2026-01-31")));
  assert.ok(!passes({ from: "2026-02-01", to: "" }, cell("2026-01-31")));
});

test("rows travel without the names of their columns", () => {
  const row = (id: string, cells: TableRow["cells"]): TableRow => ({
    id,
    position: 1,
    cells,
    updatedAt: 5,
    updatedBy: "ana",
  });
  const packed = packRows(
    [row("a", { p: "Pan", u: 2, z: ["Sur"] }), row("b", { u: 0 })],
    ["p", "u"],
  );
  assert.equal(packed.values, '[["Pan",2],[null,0]]');
  assert.deepEqual(
    unpackRows(packed).map((item) => item.cells),
    [
      { p: "Pan", u: 2 },
      { p: null, u: 0 },
    ],
  );
});
