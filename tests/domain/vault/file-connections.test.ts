import assert from "node:assert/strict";
import { test } from "node:test";
import {
  connectionIndex,
  branchesFor,
  connectionsFor,
  crossLinks,
} from "../../../src/domain/vault/file-connections.ts";
import type { ManualLink } from "../../../src/domain/vault/types.ts";

function note(id: string, title: string, content = "", links: ManualLink[] = []) {
  return { id, title, content, links, kind: "markdown" as const, file: null };
}
function file(id: string, title: string, name: string) {
  return { ...note(id, title), kind: "file" as const, file: { name, mime: "application/pdf" } };
}
function link(targetId: string): ManualLink {
  return { targetId, kind: "referencia" };
}

test("prioriza los vínculos en ambos sentidos y no duplica las sugerencias", () => {
  const index = connectionIndex([
    note("a", "Dengue", "[[Guía|leer]]", [link("b")]),
    note("b", "Dengue Loja", "", [link("a")]),
    note("c", "Guía"),
    note("d", "Ficha", "", [link("a")]),
    note("e", "Laboratorio"),
    note("f", "Revisión"),
  ]);
  const graph = { items: [{ source: "b" }, { source: "f" }], related: ["b", "e", "e"] };
  assert.deepEqual(
    connectionsFor(index, "a", graph).map(({ id, reason }) => [id, reason]),
    [
      ["b", "both"],
      ["c", "out"],
      ["d", "in"],
      ["f", "in"],
      ["e", "neighbors"],
    ],
  );
  assert.equal(connectionsFor(index, "a", graph, false).length, 4);
});

test("omite enlaces a carpetas, externos, retirados, referencias propias e identificadores ajenos", () => {
  const index = connectionIndex([
    note("a", "Inicio", "[[Inicio]]", [
      link("a"),
      link("borrado"),
      { ...link("b"), shareId: "privado" },
      { ...link("c"), target: "portfolio" },
    ]),
    note("b", "Otro", "", [{ ...link("a"), shareId: "x" }]),
    note("c", "Tercero"),
  ]);
  assert.deepEqual(
    connectionsFor(index, "a", {
      items: [{ source: "a" }, { source: "no-visible" }],
      related: ["no-visible", "a"],
    }),
    [],
  );
  assert.deepEqual(connectionsFor(index, "no-visible", null), []);
});

test("no convierte títulos ambiguos ni código en enlaces", () => {
  const index = connectionIndex([
    note("a", "Uno", "[[Dos]] `[[Tres]]`"),
    note("b", "Dos"),
    note("c", "Dos"),
    note("d", "Tres"),
  ]);
  assert.deepEqual(connectionsFor(index, "a", null), []);
});

test("distingue una coincidencia de nombre, descarta la extensión y explica sus palabras", () => {
  const index = connectionIndex([
    file("a", "Informe final", "Dengue-Pediatría-2026.PDF"),
    file("b", "Final", "Dengue-2025.pdf"),
    file("c", "Pediatria", "Resumen_dengue.pdf"),
    file("d", "Informe", "2026.pdf"),
  ]);
  assert.deepEqual(connectionsFor(index, "a", null), [
    { id: "c", reason: "name", terms: ["dengue", "pediatria"] },
    { id: "b", reason: "name", terms: ["dengue"] },
  ]);
  assert.deepEqual(connectionsFor(index, "a", null, false), []);
});

test("traza una sola arista real entre dos vecinos, incluso si es recíproca", () => {
  const index = connectionIndex([
    note("a", "Centro", "[[Dos]] [[Tres]] [[Cuatro]]"),
    note("b", "Dos", "[[Tres]]"),
    note("c", "Tres", "", [link("b")]),
    note("d", "Cuatro", "", [link("a")]),
  ]);
  const nodes = connectionsFor(index, "a", null);
  assert.deepEqual(crossLinks(index, nodes), [[0, 1]]);
  assert.deepEqual(crossLinks(index, nodes.slice(1)), []);
});

test("una palabra ubicua no genera cientos de sugerencias", () => {
  const docs = Array.from({ length: 100 }, (_, i) => note(String(i), `Proyecto ${i}`));
  assert.deepEqual(connectionsFor(connectionIndex(docs), "0", null), []);
});

test("reutiliza el índice al navegar y retira los vínculos al cambiar la bóveda", () => {
  const docs = [note("a", "Uno", "[[Dos]]"), note("b", "Dos")];
  const first = connectionIndex(docs);
  assert.equal(connectionIndex(docs), first);
  assert.equal(first.outgoing("a"), first.outgoing("a"));
  assert.deepEqual([...first.outgoing("a")], ["b"]);
  const next = connectionIndex([docs[0]!]);
  assert.notEqual(first, next);
  assert.deepEqual(connectionsFor(next, "a", null), []);
});

test("el segundo nivel agrupa por tema sin recorrer ciclos, semejanzas ni destinos compartidos", () => {
  const ix = connectionIndex([
    note("a", "Base", "", [link("b"), link("c")]),
    note("b", "Visita Loja", "", [link("a"), link("d"), { ...link("x"), shareId: "externo" }]),
    note("c", "Acta Loja", "[[Detalle]]"),
    note("d", "Detalle"),
    note("x", "Visita externa"),
  ]);
  const tree = branchesFor(ix, "a", connectionsFor(ix, "a", null, false));
  assert.equal(tree.length, 1);
  assert.equal(tree[0]?.topic, "loja");
  assert.deepEqual(
    tree[0]?.items.map((item) => item.children.map((c) => c.id)),
    [["d"], ["d"]],
  );
});
