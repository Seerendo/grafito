import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { computeFormulas } from "../../../src/domain/vault/formula.ts";
import type { TableField } from "../../../src/domain/vault/table.ts";

function field(
  partial: Pick<TableField, "id" | "name" | "type"> & { formula?: string },
): TableField {
  return { position: 0, ...partial };
}

const price = field({ id: "p", name: "Precio", type: "number" });
const qty = field({ id: "q", name: "Cantidad", type: "number" });
const total = field({ id: "t", name: "Total", type: "formula", formula: "{Precio} * {Cantidad}" });

test("multiplica dos columnas de la misma fila", () => {
  const run = computeFormulas([price, qty, total], { p: 2.5, q: 4 });
  assert.equal(run.errors.t, undefined);
  assert.equal(run.values.t, 10);
});

test("si, redondear, texto y comparaciones", () => {
  const done = field({ id: "d", name: "Hecho", type: "checkbox" });
  const label = field({
    id: "l",
    name: "Etiqueta",
    type: "formula",
    formula: 'si({Hecho}, "sí", "pendiente")',
  });
  const tax = field({
    id: "x",
    name: "Con IVA",
    type: "formula",
    formula: "redondear({Precio} * 1.21, 2)",
  });
  const run = computeFormulas([price, done, label, tax], { p: 10, d: true });
  assert.equal(run.values.l, "sí");
  assert.equal(run.values.x, 12.1);
  const pending = computeFormulas([done, label], { d: false });
  assert.equal(pending.values.l, "pendiente");
});

test("hoy, dias, vacio, largo, contiene, y, o y no", () => {
  const start = field({ id: "s", name: "Inicio", type: "date" });
  const note = field({ id: "n", name: "Nota", type: "text" });
  const age = field({ id: "a", name: "Días", type: "formula", formula: "dias({Inicio}, hoy())" });
  const blank = field({ id: "b", name: "Vacía", type: "formula", formula: "vacio({Nota})" });
  const size = field({ id: "z", name: "Largo", type: "formula", formula: "largo({Nota})" });
  const has = field({
    id: "h",
    name: "Tiene",
    type: "formula",
    formula: 'contiene({Nota}, "ana") y no vacio({Nota})',
  });
  const run = computeFormulas(
    [start, note, age, blank, size, has],
    { s: "2026-10-01", n: "Ana" },
    "2026-10-29",
  );
  assert.equal(run.values.a, 28);
  assert.equal(run.values.b, false);
  assert.equal(run.values.z, 3);
  assert.equal(run.values.h, true);
  const empty = computeFormulas([note, blank], {}, "2026-10-29");
  assert.equal(empty.values.b, true);
});

test("una fórmula puede usar otra, y un ciclo se señala", () => {
  const a = field({ id: "a", name: "A", type: "formula", formula: "{B} + 1" });
  const b = field({ id: "b", name: "B", type: "formula", formula: "{Precio} * 2" });
  const run = computeFormulas([price, a, b], { p: 3 });
  assert.equal(run.values.b, 6);
  assert.equal(run.values.a, 7);
  const loopA = field({ id: "a", name: "A", type: "formula", formula: "{B}" });
  const loopB = field({ id: "b", name: "B", type: "formula", formula: "{A} + 1" });
  const loop = computeFormulas([loopA, loopB], {});
  assert.equal(loop.values.a, null);
  assert.match(loop.errors.a ?? "", /sí misma|no se entiende/);
});

test("lo que no se entiende no rompe el resto de las columnas", () => {
  const bad = field({ id: "b", name: "Rota", type: "formula", formula: "{Precio} +" });
  const missing = field({ id: "m", name: "Falta", type: "formula", formula: "{Nope}" });
  const run = computeFormulas([price, qty, total, bad, missing], { p: 2, q: 3 });
  assert.equal(run.values.t, 6);
  assert.equal(run.values.b, null);
  assert.match(run.errors.b ?? "", /no se entiende/);
  assert.match(run.errors.m ?? "", /Nope/);
});

test("no divide por cero y concatena con &", () => {
  const div = field({ id: "d", name: "Div", type: "formula", formula: "{Precio} / 0" });
  const join = field({ id: "j", name: "Une", type: "formula", formula: '{Precio} & " €"' });
  const run = computeFormulas([price, div, join], { p: 4 });
  assert.equal(run.values.d, null);
  assert.match(run.errors.d ?? "", /cero/);
  assert.equal(run.values.j, "4 €");
});

test("lo que depende de una fórmula que falla falla también, sea cual sea el orden", () => {
  const bad = field({ id: "b", name: "Mala", type: "formula", formula: "{Precio} / 0" });
  const uses = field({ id: "u", name: "Usa", type: "formula", formula: "{Mala} + 1" });
  for (const order of [
    [price, bad, uses],
    [price, uses, bad],
  ]) {
    const run = computeFormulas(order, { p: 4 });
    assert.equal(run.values.u, null);
    assert.match(run.errors.u ?? "", /cero/);
  }
});

test("redondear rounds halves away from zero, decimals included", () => {
  const rounded = (value: number, places: number) =>
    computeFormulas(
      [
        price,
        field({ id: "r", name: "R", type: "formula", formula: `redondear({Precio}, ${places})` }),
      ],
      { p: value },
    ).values.r;
  assert.equal(rounded(1.005, 2), 1.01);
  assert.equal(rounded(8.325, 2), 8.33);
  assert.equal(rounded(-2.5, 0), -3);
  assert.equal(rounded(2.5, 0), 3);
  assert.equal(rounded(1.004, 2), 1);
  assert.ok(Object.is(rounded(-0.2, 0), 0), "no minus zero");
  assert.equal(rounded(123456789012345680, 2), 123456789012345680);
});

test("hoy is the date where the person is, not the one in Greenwich", () => {
  const zone = process.env.TZ;
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 24, 2, 30) });
  try {
    const today = field({ id: "h", name: "Hoy", type: "formula", formula: "hoy()" });
    process.env.TZ = "America/Lima";
    assert.equal(computeFormulas([today], {}).values.h, "2026-12-23");
    process.env.TZ = "Asia/Tokyo";
    assert.equal(computeFormulas([today], {}).values.h, "2026-12-24");
  } finally {
    mock.timers.reset();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
