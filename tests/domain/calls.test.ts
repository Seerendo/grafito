import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrange,
  callInLink,
  clock,
  columnsFor,
  DEFAULT_LIMITS,
  mbpsOf,
  planFor,
  refusal,
  withPerson,
  type CallPerson,
} from "../../src/domain/calls.ts";

test("cuantas más personas, menos vídeo para cada una", () => {
  let before = Infinity;
  for (const people of [4, 12, 50, 100]) {
    const { kbps } = planFor(people);
    assert.ok(kbps < before, `${people}`);
    before = kbps;
  }
  assert.equal(mbpsOf(1), 0);
  assert.ok(
    mbpsOf(100) <= DEFAULT_LIMITS.mbps,
    "una llamada de 100 cabe con los límites de fábrica",
  );
});

test("los límites: personas de una llamada, de todas y la subida del servidor", () => {
  const limits = { calls: 5, people: 10, total: 20, recordings: 1, mbps: 1000 };
  assert.equal(refusal(limits, 0, []), null);
  assert.equal(refusal(limits, 9, [10]), null);
  assert.match(refusal(limits, 10, [])!, /completa/);
  assert.match(refusal(limits, 9, [10, 1])!, /demasiadas/);
  // Dos llamadas de dos personas piden 7,2 Mbit/s.
  assert.equal(refusal({ ...limits, mbps: 8 }, 1, [2]), null);
  assert.match(refusal({ ...limits, mbps: 7 }, 1, [2])!, /demasiadas/);
  // La primera persona de una llamada no recibe nada: siempre cabe en la subida.
  assert.equal(refusal({ ...limits, mbps: 1 }, 0, [2]), null);
});

test("quien dirige va primero, y un cambio sustituye a la persona", () => {
  const person = (id: string, role: CallPerson["role"]): CallPerson => ({
    id,
    name: id,
    role,
    state: "in",
    hand: false,
  });
  const people = [person("b", "member"), person("z", "host")].reduce<CallPerson[]>(
    (all, item) => withPerson(all, item),
    [person("a", "member")],
  );
  assert.deepEqual(
    people.map((item) => item.id),
    ["z", "a", "b"],
  );
  assert.equal(withPerson(people, person("b", "cohost"))[1]!.id, "b");
  assert.equal(withPerson(people, person("b", "cohost")).length, 3);
});

test("el reloj de la llamada", () => {
  assert.equal(clock(-5), "0:00");
  assert.equal(clock(307_000), "5:07");
  assert.equal(clock(3_727_000), "1:02:07");
});

test("cada persona conserva su sitio; quien habla desde otra página pasa a la primera", () => {
  const people = ["yo", "a", "b", "c", "d"];
  assert.deepEqual(arrange([], people, [], {}, 3), people);
  // «a» habló hace poco: cede el sitio «b».
  assert.deepEqual(arrange(people, people, ["d"], { a: 9, d: 10 }, 3), ["yo", "a", "d", "c", "b"]);
  assert.deepEqual(arrange(people, people, ["a"], {}, 3), people, "ya estaba a la vista");
  assert.deepEqual(arrange(people, ["yo", "b", "e"], [], {}, 3), ["yo", "b", "e"]);
  // Todos los de la primera página hablan: nadie se mueve.
  assert.deepEqual(arrange(people, people, ["a", "b", "d"], {}, 3), people);
});

test("las columnas que hacen más grande cada imagen", () => {
  assert.equal(columnsFor(1, 1200, 700), 1);
  assert.equal(columnsFor(2, 1200, 500), 2);
  assert.equal(columnsFor(2, 390, 600), 1);
  assert.equal(columnsFor(9, 1600, 900), 3);
});

test("la videollamada de un enlace", () => {
  const id = "0b9a2c4e-1111-4222-8333-abcdefabcdef";
  assert.equal(callInLink(` https://grafito.example/calls?call=${id} `), id);
  assert.equal(callInLink(id.toUpperCase()), id);
  assert.equal(callInLink("https://grafito.example/chat?conversation=1"), null);
});
