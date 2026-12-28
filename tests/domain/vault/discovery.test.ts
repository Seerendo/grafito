import assert from "node:assert/strict";
import { test } from "node:test";
import {
  categories,
  compareText,
  discoveryEdges,
  sequences,
  type Alert,
  type DisplayEdge,
} from "../../../src/domain/vault/discovery.ts";
import { neighbourhood, shortestPath } from "../../../src/domain/vault/graph.ts";

const words = Array.from({ length: 30 }, (_, i) => "término" + i);
const full = words.join(" ");
const revised = full.replace("término15", "cambio");

test("el texto coincidente admite espacios distintos y requiere el texto completo", () => {
  assert.equal(compareText(sequences([full]), sequences([words.join("  \n")]))?.kind, "same");
  assert.equal(compareText(sequences([" "]), sequences([" "])), undefined);
  assert.equal(compareText(sequences([full]), sequences([full], true))?.kind, "partial");
  assert.equal(compareText(sequences([full], true), sequences([full]))?.sampled, true);
  assert.equal(compareText(sequences([full]), sequences([revised]), true)?.kind, "partial");
});

test("los porcentajes describen secuencias distintas y la muestra conserva la ortografía", () => {
  const a = sequences([full]);
  const b = sequences([revised]);
  const version = compareText(a, b);
  assert.equal(version?.kind, "version");
  assert.equal(version?.common, 21);
  assert.equal(version?.from, 81);
  assert.equal(version?.to, 81);
  const partial = compareText(a, sequences([words.slice(0, 12).join(" ").toUpperCase()]));
  assert.equal(partial?.kind, "partial");
  assert.equal(partial?.common, 8);
  assert.equal(partial?.from, 31);
  assert.equal(partial?.to, 100);
  assert.equal(partial?.sample, "TÉRMINO0 TÉRMINO1 TÉRMINO2 TÉRMINO3 TÉRMINO4");
});

test("un encabezado repetido o un salto entre muestras no aporta secuencias espurias", () => {
  const repeated = "acta de la reunión semanal ".repeat(50);
  assert.equal(
    compareText(sequences([repeated + "actual"]), sequences([repeated + "anterior"])),
    undefined,
  );
  assert.equal(sequences(["uno dos tres", "cuatro cinco seis"], true).grams.size, 0);
});

test("las sugerencias respetan propiedad, filtros y vínculos en ambos sentidos sin cambiar caminos", () => {
  const owned = new Set(["a", "b", "c", "d"]);
  const explicit: DisplayEdge[] = [{ from: "b", to: "a", kind: "wiki" }];
  const hits = ["a", "b", "c", "shared"].map((id) => ({
    id,
    terms: [],
    indirect: false,
    finding: { kind: "same" as const },
  }));
  const alerts: Alert[] = [
    { source: "c", target: "a", kind: "same" },
    { source: "c", target: "d", kind: "version" },
    { source: "outside", target: "b", kind: "similar" },
  ];
  const extra = discoveryEdges(owned, "a", hits, alerts, categories, explicit);
  assert.deepEqual(extra, [
    { from: "a", to: "c", kind: "same" },
    { from: "c", to: "d", kind: "version" },
  ]);
  assert.deepEqual(discoveryEdges(owned, "a", hits, alerts, ["version"], explicit), [extra[1]]);
  assert.deepEqual(neighbourhood([...explicit, ...extra], "a", 1), new Set(["a", "b", "c"]));
  assert.equal(shortestPath(explicit, "a", "d"), null);
  assert.deepEqual(explicit, [{ from: "b", to: "a", kind: "wiki" }]);
});
