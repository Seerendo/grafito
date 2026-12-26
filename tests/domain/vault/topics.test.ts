import assert from "node:assert/strict";
import { test } from "node:test";
import { rankTopics, termsOf } from "../../../src/domain/vault/topics.ts";
import { connectionIndex, connectionsFor } from "../../../src/domain/vault/file-connections.ts";

const corpus = new Map([
  ["1", termsOf("Dengue y vigilancia epidemiológica en Loja")],
  ["2", termsOf("Vigilancia de dengue. Aedes y criaderos en Catamayo")],
  ["3", termsOf("Estudio de criaderos de Aedes")],
  ["4", termsOf("Presupuesto de carpintería")],
  ["5", termsOf("Estudio de Aedes")],
]);

test("por tema encuentra contexto en otro documento sin atribuirle la palabra buscada", () => {
  const hits = rankTopics(corpus, { query: "DENGUE" });
  assert.deepEqual(
    new Set(hits.filter((hit) => !hit.indirect).map((hit) => hit.id)),
    new Set(["1", "2"]),
  );
  assert.deepEqual(
    hits.filter((hit) => hit.indirect).map((hit) => hit.id),
    ["3"],
  );
  assert.deepEqual(new Set(hits.at(-1)?.terms), new Set(["aedes", "criaderos"]));
  assert.equal(
    hits.some((hit) => hit.id === "5"),
    false,
  );
  assert.deepEqual(rankTopics(corpus, { query: "epidemiologica" })[0]?.id, "1");
});

test("al comparar se excluye el centro y se distinguen palabras compartidas de un puente", () => {
  const hits = rankTopics(corpus, { source: "1" });
  assert.equal(hits[0]?.id, "2");
  assert.equal(hits[0]?.indirect, false);
  assert.equal(hits[1]?.id, "3");
  assert.equal(hits[1]?.indirect, true);
  assert.ok(!hits.some((hit) => hit.id === "1"));
  assert.deepEqual(rankTopics(corpus, { source: "missing" }), []);
});

test("acota el vocabulario y no inventa similitud con frases vacías o desconocidas", () => {
  assert.deepEqual(termsOf("La del PDF 2026"), []);
  assert.equal(termsOf(Array.from({ length: 500 }, (_, i) => "term" + i).join(" ")).length, 96);
  assert.deepEqual(rankTopics(corpus, { query: "cualquiercosa" }), []);
  assert.deepEqual(rankTopics(corpus, { query: "la y de" }), []);
});

test("los vínculos escritos mandan, se omiten ids ajenos y se pueden ocultar sugerencias", () => {
  const docs = ["1", "2", "3"].map((id) => ({
    id,
    title: id,
    content: "",
    kind: "markdown" as const,
    links: id === "1" ? [{ targetId: "2", kind: "referencia" as const }] : [],
    file: null,
  }));
  const index = connectionIndex(docs);
  const related = [
    ...rankTopics(corpus, { source: "1" }),
    { id: "invisible", indirect: false, terms: ["extra"] },
  ];
  assert.deepEqual(
    connectionsFor(index, "1", null, true, related).map((n) => [n.id, n.reason]),
    [
      ["2", "out"],
      ["3", "context"],
    ],
  );
  assert.deepEqual(
    connectionsFor(index, "1", null, false, related).map((n) => n.id),
    ["2"],
  );
});
