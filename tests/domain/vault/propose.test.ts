import assert from "node:assert/strict";
import test from "node:test";
import { cleanDesign, periodOf, searcher, webAddress } from "../../../src/domain/vault/app.ts";
import { proposedCharts, proposedPage } from "../../../src/domain/vault/propose.ts";
import type { TableField } from "../../../src/domain/vault/table.ts";

let next = 0;
const id = () => `n${(next += 1)}`;
const field = (name: string, type: TableField["type"], position = 0): TableField => ({
  id: name,
  name,
  type,
  position,
});
const SALES = [
  field("Cliente", "text"),
  field("Zona", "select"),
  field("Estado", "select"),
  field("Importe", "number"),
  field("Fecha", "date"),
];

test("the charts come from the types of the columns", () => {
  const charts = proposedCharts(SALES, id);
  assert.deepEqual(
    charts.map(({ kind, rowFieldId, valueFieldId, aggregate }) => [
      kind,
      rowFieldId,
      valueFieldId,
      aggregate,
    ]),
    [
      ["number", null, null, "count"],
      ["number", null, "Importe", "sum"],
      ["line", "Fecha", "Importe", "sum"],
      ["columns", "Zona", "Importe", "sum"],
      ["donut", "Estado", null, "count"],
      ["pivot", "Zona", "Importe", "sum"],
    ],
  );
  assert.deepEqual(
    proposedCharts([field("Nota", "text")], id).map((chart) => chart.kind),
    ["number"],
  );
});

test("a proposed page is whole: nothing of it is cleaned away, and nothing covers anything", () => {
  const page = proposedPage({ id: "t", title: "Ventas", fields: SALES }, id);
  const [kept] = cleanDesign({ pages: [page] }).pages;
  assert.equal(kept!.items.length, page.items.length);
  assert.deepEqual(
    kept!.items.map((item) => item.spot),
    page.items.map((item) => item.spot),
  );
  const spots = page.items.map((item) => item.spot!);
  for (const a of spots)
    for (const b of spots)
      if (a !== b)
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
});

test("a search looks for every word in any column, without accents", () => {
  const says = searcher("  garcia NORTE");
  assert.ok(says(["José García", "Norte", "12"]));
  assert.ok(!says(["José García", "Sur"]));
  assert.ok(searcher(" ")([]));
});

test("the periods are those of the day it is", () => {
  const sunday = new Date(2026, 1, 1);
  assert.deepEqual(periodOf("today", sunday), { from: "2026-02-01", to: "2026-02-01" });
  assert.deepEqual(periodOf("week", sunday), { from: "2026-01-26", to: "2026-02-01" });
  assert.deepEqual(periodOf("month", sunday), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(periodOf("year", sunday), { from: "2026-01-01", to: "2026-12-31" });
});

test("a button only opens addresses of the web or of a mail", () => {
  assert.equal(webAddress("ejemplo.org/a"), "https://ejemplo.org/a");
  assert.equal(webAddress("mailto:a@b.org"), "mailto:a@b.org");
  assert.equal(webAddress("javascript:alert(1)"), null);
  assert.equal(webAddress("data:text/html,x"), null);
  assert.equal(webAddress(" "), null);
});
