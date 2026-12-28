import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CellError,
  dayOf,
  emptySettings,
  guessColumns,
  guessWords,
  itemOf,
  minutesOf,
  translate,
} from "../../../src/domain/imports/items.ts";

/** What comes from another tool, before it is written. */

test("a day is read as it is said, and one that is not a day is refused", () => {
  assert.equal(dayOf("2026-1-5", "dmy"), "2026-01-05");
  assert.equal(dayOf("2026-01-05T10:00:00", "dmy"), "2026-01-05");
  assert.equal(dayOf("3/4/2026", "dmy"), "2026-04-03");
  assert.equal(dayOf("3/4/26", "mdy"), "2026-03-04");
  assert.equal(dayOf("", "dmy"), null);
  for (const bad of ["31/2/2026", "13/13/2026", "mañana", "2026"])
    assert.throws(() => dayOf(bad, "dmy"), CellError);
});

test("an effort in hours, in words or in ISO", () => {
  for (const [text, minutes] of [
    ["8", 480],
    ["7,5", 450],
    [2, 120],
    ["1h 30m", 90],
    ["2 d", 960],
    ["1 día y 2 horas", 600],
    ["PT8H", 480],
    ["P1DT2H", 1560],
    ["PT1H30M", 90],
    ["0", null],
    ["", null],
  ] as const)
    assert.equal(minutesOf(text), minutes, String(text));
  for (const bad of ["mucho", "3 lunas", "-2", "P"])
    assert.throws(() => minutesOf(bad), CellError, bad);
});

test("columns and words find their place by their name, once", () => {
  const field = {
    id: "f1",
    name: "Coste €",
    type: "money",
    multiple: false,
    options: {},
    archived: false,
  };
  assert.deepEqual(
    guessColumns(["ID", "Título", "Fecha límite", "coste €", "Nombre", "Otra"], [field as never]),
    ["id", "title", "deadline", "fields.f1", "", ""],
  );
  assert.deepEqual(guessWords(["en curso", "Raro"], [{ id: "s", name: "En Curso" }]), {
    "en curso": "s",
  });
});

test("what has no place here is told, and never guessed", () => {
  const settings = {
    ...emptySettings(),
    columns: ["id", "title", "status", "assignee", "startDate", "endDate", "progress"],
    typeId: "task",
  };
  settings.words.status = { Abierto: "open" };
  const item = itemOf(["#7", "Una", "Raro", "Ana", "5/1/2026", "4/1/2026", "140%"], settings);
  assert.equal(item.id, "7");
  const made = translate(item, settings, []);
  assert.deepEqual(
    [made.typeId, made.statusId, made.patch.assigneeId, made.patch.startDate, made.progress],
    ["task", null, null, null, 100],
  );
  assert.deepEqual(
    made.notes.map((note) => note.message.slice(0, 12)),
    ["Terminaba an", "Su estado no", "Su asignado "],
  );
});
