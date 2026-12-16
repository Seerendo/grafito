import assert from "node:assert/strict";
import { test } from "node:test";
import { TTL_MS, touchPresence as touch } from "../../src/server/presence.ts";

const touchPresence = (...input: Parameters<typeof touch>) =>
  touch(...input).map((person) => person.name);

/** People currently editing a note. */

const note = { ownerId: "dueña", docId: "nota-1" };

test("cada una ve a las demás, no a sí misma", () => {
  assert.deepEqual(touchPresence({ ...note, userId: "ana", name: "Ana", editing: true }, 1000), []);
  assert.deepEqual(touchPresence({ ...note, userId: "luis", name: "Luis", editing: true }, 2000), [
    "Ana",
  ]);
  assert.deepEqual(touchPresence({ ...note, userId: "ana", name: "Ana", editing: true }, 3000), [
    "Luis",
  ]);
});

test("al dejar de editar desaparece", () => {
  touchPresence({ ...note, userId: "ana", name: "Ana", editing: false }, 4000);
  assert.deepEqual(
    touchPresence({ ...note, userId: "luis", name: "Luis", editing: true }, 5000),
    [],
  );
});

test("quien deja de avisar caduca", () => {
  const other = { ownerId: "dueña", docId: "nota-2" };
  touchPresence({ ...other, userId: "ana", name: "Ana", editing: true }, 10_000);
  assert.deepEqual(
    touchPresence({ ...other, userId: "luis", name: "Luis", editing: true }, 10_000 + TTL_MS - 1),
    ["Ana"],
  );
  assert.deepEqual(
    touchPresence({ ...other, userId: "luis", name: "Luis", editing: true }, 10_000 + TTL_MS + 1),
    [],
  );
});

test("cada nota tiene su lista", () => {
  touchPresence(
    { ownerId: "dueña", docId: "nota-3", userId: "ana", name: "Ana", editing: true },
    1,
  );
  assert.deepEqual(
    touchPresence(
      { ownerId: "otra", docId: "nota-3", userId: "luis", name: "Luis", editing: true },
      2,
    ),
    [],
  );
});

test("says where each one is; without a caret, at the beginning", () => {
  const live = { ownerId: "dueña", docId: "nota-4" };
  touch({ ...live, userId: "ana", name: "Ana", editing: true, start: 4, end: 9 }, 1);
  touch({ ...live, userId: "eva", name: "Eva", editing: true }, 1);
  assert.deepEqual(touch({ ...live, userId: "luis", name: "Luis", editing: false }, 2), [
    { id: "ana", name: "Ana", start: 4, end: 9 },
    { id: "eva", name: "Eva", start: 0, end: 0 },
  ]);
});
