import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanCode,
  findRefs,
  formatRef,
  isCode,
  parseRef,
  proposeCode,
  refsIn,
  withRefs,
} from "../../../src/domain/projects/refs.ts";

const names = (text: string, codes?: Set<string>) =>
  refsIn(text, codes).map((ref) => formatRef(ref.code, ref.number));

test("an identifier has four digits at least and is never cut", () => {
  assert.equal(formatRef("MPI", 42), "MPI-0042");
  assert.equal(formatRef("MPI", 9999), "MPI-9999");
  assert.equal(formatRef("MPI", 123456), "MPI-123456");
});

test("a reference is read with or without capitals and zeros", () => {
  for (const text of ["MPI-0042", "mpi-42", " Mpi-000042 "])
    assert.deepEqual(parseRef(text), { code: "MPI", number: 42 });
  for (const text of [
    "",
    "MPI",
    "MPI-",
    "MPI-0",
    "MPI 42",
    "M-42",
    "1PI-42",
    "MPI-4.2",
    "MPI--42",
    "ABCDEFGHIJK-1",
    "MPI-1234567890123456",
    "MÑI-42",
    "MPI-42 y más",
    "0b9c1a52-1111-4222-8333-444455556666",
  ])
    assert.equal(parseRef(text), null, text);
});

test("what is written comes back when it is read", () => {
  for (const number of [1, 42, 10_000, 999_999_999_999_999])
    assert.deepEqual(parseRef(formatRef("A1", number)), { code: "A1", number });
});

test("a code is two to ten capitals or digits, with a letter first", () => {
  for (const code of ["MP", "MPI", "P2027", "ABCDEFGHIJ"]) assert.ok(isCode(code), code);
  for (const code of ["M", "mpi", "2MPI", "ABCDEFGHIJK", "MP-I", "ÑAN", "MPI\n"])
    assert.ok(!isCode(code), code);
  assert.equal(cleanCode(" 2ñandú-x "), "NANDUX");
  assert.equal(cleanCode("abcdefghijklm"), "ABCDEFGHIJ");
});

test("references are found in commits, branches, links and prose", () => {
  assert.deepEqual(names("MPI-0042: corrige el cierre (ver GRAF-0234, FHIR-7)."), [
    "MPI-0042",
    "GRAF-0234",
    "FHIR-0007",
  ]);
  assert.deepEqual(names("https://grafito.test/work/MPI-42?x=1 [SEG-0081]"), [
    "MPI-0042",
    "SEG-0081",
  ]);
  assert.deepEqual(names("feature/fix-mpi-42-cierre", new Set(["MPI"])), ["MPI-0042"]);
});

test("what only looks like a reference is left out", () => {
  assert.deepEqual(names("sha-256, mpi-42, xMPI-42, MPI-42x, MPI_42, ÁMPI-4, MPI-0"), []);
  // Without the codes nobody can know that this one is not a project.
  assert.deepEqual(names("UTF-8 y MPI-1"), ["UTF-0008", "MPI-0001"]);
  assert.deepEqual(names("UTF-8 y MPI-1", new Set(["MPI"])), ["MPI-0001"]);
});

test("a mention says where it is, and the same package is looked up once", () => {
  const text = "🙂 mpi-42 y MPI-0042";
  const found = findRefs(text, new Set(["MPI"]));
  assert.deepEqual(
    found.map((item) => [item.index, item.text]),
    [
      [3, "mpi-42"],
      [12, "MPI-0042"],
    ],
  );
  for (const item of found)
    assert.equal(text.slice(item.index, item.index + item.text.length), item.text);
  assert.deepEqual(names(text, new Set(["MPI"])), ["MPI-0042"]);
});

test("a very long text is read at once and gives a limited number of references", () => {
  const start = performance.now();
  assert.equal(
    refsIn(Array.from({ length: 50_000 }, (_, i) => `MPI-${i + 1}`).join(" ")).length,
    50,
  );
  assert.deepEqual(findRefs("A".repeat(500_000)), []);
  assert.deepEqual(findRefs("MPI-".repeat(100_000)), []);
  assert.deepEqual(findRefs(`MPI-${"1".repeat(500_000)}`), []);
  assert.ok(performance.now() - start < 2000);
});

test("a code is proposed from the name of the project", () => {
  const cases: [string, string][] = [
    ["Migración de la Plataforma Institucional", "MPI"],
    ["Grafito", "GRAF"],
    ["Historia clínica", "HC"],
    ["Plan 2027", "P2027"],
    ["2027: Ñandú único", "NU"],
    ["La de los", "LDL"],
    ["X", "PRY"],
    ["2027", "PRY"],
    ["プロジェクト", "PRY"],
    ["", "PRY"],
  ];
  for (const [name, code] of cases) assert.equal(proposeCode(name), code, name);
  assert.ok(isCode(proposeCode("uno dos tres cuatro cinco seis siete ocho nueve diez once doce")));
});

test("a code that was used gets a number and still is a code", () => {
  assert.equal(proposeCode("Grafito", new Set(["GRAF"])), "GRAF2");
  assert.equal(proposeCode("Grafito", new Set(["GRAF", "GRAF2"])), "GRAF3");
  const long = "b c d f g h j k l m n";
  const taken = new Set<string>();
  for (let i = 0; i < 120; i++) {
    const code = proposeCode(long, taken);
    assert.ok(isCode(code) && !taken.has(code), code);
    taken.add(code);
  }
});

test("in a text they become links, but not in code, links or addresses", () => {
  const known = new Set(["MPI"]);
  assert.equal(withRefs("Ver MPI-42.", known), "Ver [MPI-42](/projects?work=MPI-0042).");
  for (const same of [
    "`MPI-42`",
    "```\nMPI-42\n```",
    "[MPI-42](https://x.test)",
    "https://x.test/MPI-42",
    "ABC-42",
  ])
    assert.equal(withRefs(same, known), same);
});
