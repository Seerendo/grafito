import assert from "node:assert/strict";
import { test } from "node:test";
import { rankPassagePairs, type Part } from "../../../src/domain/vault/passage-relations.ts";

const part = (id: string, seq: number, words: string, vector?: number[]): Part => ({
  id,
  seq,
  words: words.split(" "),
  vector: vector ? Float32Array.from(vector) : undefined,
});

test("las páginas duplicadas de un vecino producen una sola arista y gana la cita más específica", () => {
  const source = [part("a", 0, "aedes criaderos vigilancia"), part("a", 1, "obra presupuesto")];
  const rows = [
    part("a", 0, "aedes criaderos vigilancia"),
    part("b", 0, "aedes criaderos campaña tanques"),
    part("b", 1, "aedes criaderos vigilancia"),
    part("c", 0, "presupuesto campaña"),
    part("c", 1, "obra zancudo"),
  ];
  const result = rankPassagePairs(source, rows, false);
  assert.equal(result.pairs.length, 1);
  assert.equal(result.pairs[0]!.to.id, "b");
  assert.equal(result.pairs[0]!.to.seq, 1);
  assert.equal(result.pairs[0]!.from.seq, 0);
});

test("un encabezado aislado y una similitud débil se descartan incluso con vectores", () => {
  const source = [part("a", 0, "anexos", [1, 0]), part("a", 1, "atencion pediatrica", [0, 1])];
  const rows = [
    part("b", 0, "anexos", [1, 0]),
    part("c", 0, "recetas cocina", [0.6, 0.8]),
    part("d", 1, "medicina infantil", [0, 1]),
  ];
  assert.deepEqual(rankPassagePairs(source, rows, false).pairs, []);
  const matches = rankPassagePairs(source, rows, true).pairs;
  assert.deepEqual(
    matches.map((r) => r.to.id),
    ["d"],
  );
  assert.deepEqual(matches[0]?.terms, []);
});

test("los términos ubicuos no justifican relaciones y se conserva el límite de doce documentos", () => {
  const source = [part("a", 0, "ministerio nacional estudios criaderos")];
  const same = Array.from({ length: 20 }, (_, n) => part("n" + n, 0, "ministerio nacional"));
  assert.equal(rankPassagePairs(source, same, false).pairs.length, 0);
  const real = Array.from({ length: 14 }, (_, n) => part("r" + n, 1, "estudios criaderos"));
  assert.equal(rankPassagePairs(source, [...same, ...real], false).pairs.length, 12);
});
