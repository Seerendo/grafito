import assert from "node:assert/strict";
import test from "node:test";
import { findInGraph, graphGroups, relationsOnly } from "../../../src/domain/vault/graph-groups.ts";

const doc = (id: string, title = id) => ({ id, title, kind: "file" as const });
const folder = (id: string, title = id) => ({ id, title, kind: "portfolio" as const });

test("only relations: the folders go, and the documents that had no other link", () => {
  const { nodes, edges } = relationsOnly(
    [doc("a"), doc("b"), doc("c"), folder("f")],
    [
      { from: "a", to: "f" },
      { from: "c", to: "f" },
      { from: "a", to: "b" },
      { from: "c", to: "c" },
      { from: "a", to: "gone" },
    ],
  );
  assert.deepEqual(
    nodes.map((node) => node.id),
    ["a", "b"],
  );
  assert.deepEqual(edges, [{ from: "a", to: "b" }]);
});

test("search ignores accents and case, asks for every word, and puts what starts with it first", () => {
  const nodes = [
    doc("1", "Informe de vacunación 2021"),
    doc("2", "VACUNACION en Loja"),
    doc("3", "Dengue"),
  ];
  const ids = (query: string, most = 8) => findInGraph(nodes, query, most).map((node) => node.id);
  assert.deepEqual(ids("vacunacion"), ["2", "1"]);
  assert.deepEqual(ids("2021 informe"), ["1"]);
  assert.deepEqual(ids("vacunación", 1), ["2"]);
  assert.deepEqual(ids("  "), []);
});

test("a community is named after the deepest folder that holds most of it", () => {
  const folders = [
    { id: "root", name: "Vigilancia", parentId: null },
    { id: "dengue", name: "Dengue", parentId: "root" },
    { id: "d21", name: "2021", parentId: "dengue" },
    { id: "iaas", name: "IAAS", parentId: "root" },
    { id: "i21", name: "2021", parentId: "iaas" },
  ];
  const place: Record<string, string | null> = {
    a: "d21",
    b: "d21",
    c: "dengue",
    d: "i21",
    e: "i21",
    f: "dengue",
    g: "iaas",
    h: null,
  };
  const group: Record<string, number> = {
    a: 0,
    b: 0,
    c: 0,
    d: 1,
    e: 1,
    f: 2,
    g: 2,
    h: 2,
    i21: 1,
    z: 40,
  };
  const rank: Record<string, number> = { h: 900, f: 10 };
  const nodes = [..."abcdefgh"].map((id) => doc(id, `Título ${id}`));
  const analysis = new Map(
    Object.entries(group).map(([id, community]) => [id, { community, rank: rank[id] ?? 1 }]),
  );
  const groups = graphGroups(
    [...nodes, folder("i21", "2021"), doc("z")],
    Object.entries(place).map(([id, portfolioId]) => ({ id, portfolioId })),
    folders,
    analysis,
  );
  assert.deepEqual(
    groups.map(({ community, name, ids }) => [community, name, ids.length]),
    [
      // Two of its three documents are of 2021, which says nothing without its folder.
      [0, "Dengue / 2021", 3],
      [1, "IAAS / 2021", 3],
      // Spread evenly: the folder of all of them holds two of three.
      [2, "Vigilancia", 3],
    ],
  );
});

test("a community without a folder takes the title of its most important document", () => {
  const analysis = new Map([
    ["a", { community: 0, rank: 5 }],
    ["b", { community: 0, rank: 800 }],
  ]);
  const placed = ["a", "b"].map((id) => ({ id, portfolioId: null }));
  assert.equal(
    graphGroups([doc("a", "Uno"), doc("b", "Dos")], placed, [], analysis)[0]?.name,
    "Dos",
  );
});

test("folders in a loop do not hang it", () => {
  const folders = [
    { id: "x", name: "X", parentId: "y" },
    { id: "y", name: "Y", parentId: "x" },
  ];
  const analysis = new Map([["a", { community: 0, rank: 1 }]]);
  assert.ok(graphGroups([doc("a")], [{ id: "a", portfolioId: "x" }], folders, analysis)[0]);
});

test("two communities of one folder are told apart by the folder inside with most of each", () => {
  const folders = [
    { id: "iaas", name: "IAAS", parentId: null },
    { id: "i21", name: "2021", parentId: "iaas" },
    { id: "i22", name: "2022", parentId: "iaas" },
  ];
  const place: Record<string, string> = { a: "i21", b: "iaas", c: "i22", d: "iaas" };
  const analysis = new Map(
    Object.entries({ a: 0, b: 0, c: 1, d: 1 }).map(([id, community]) => [
      id,
      { community, rank: 1 },
    ]),
  );
  const groups = graphGroups(
    [..."abcd"].map((id) => doc(id)),
    Object.entries(place).map(([id, portfolioId]) => ({ id, portfolioId })),
    folders,
    analysis,
  );
  assert.deepEqual(
    groups.map((group) => group.name),
    ["IAAS / 2021", "IAAS / 2022"],
  );
});

test("names that repeat in the vault say where they are, as far up as it takes", () => {
  const folders = [
    { id: "dengue", name: "Dengue", parentId: null },
    { id: "rabia", name: "Rabia", parentId: null },
    ...["dengue", "rabia"].flatMap((top) => [
      { id: `${top}-h`, name: "Hojas de cálculo", parentId: top },
      { id: `${top}-23`, name: "2023", parentId: `${top}-h` },
      { id: `${top}-s`, name: "Sin año", parentId: top },
    ]),
  ];
  const place: Record<string, string> = {
    a: "dengue-23",
    b: "rabia-23",
    c: "dengue-s",
    d: "rabia",
  };
  const analysis = new Map(
    Object.entries({ a: 0, b: 1, c: 2, d: 3 }).map(([id, community]) => [
      id,
      { community, rank: 1 },
    ]),
  );
  assert.deepEqual(
    graphGroups(
      [..."abcd"].map((id) => doc(id)),
      Object.entries(place).map(([id, portfolioId]) => ({ id, portfolioId })),
      folders,
      analysis,
    ).map((group) => group.name),
    [
      "Dengue / Hojas de cálculo / 2023",
      "Rabia / Hojas de cálculo / 2023",
      "Dengue / Sin año",
      "Rabia",
    ],
  );
});
