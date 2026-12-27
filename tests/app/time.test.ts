import assert from "node:assert/strict";
import { test } from "node:test";
import { hoursFault, readHours, showMinutes } from "../../src/app/projects/time.ts";

test("hours are read as people write them", () => {
  const cases: [string, number][] = [
    ["2 h 30", 150],
    ["2h30", 150],
    ["2 h 30 min", 150],
    ["2 horas 5 minutos", 125],
    ["1,5 h", 90],
    ["1.5h", 90],
    ["0,25 h", 15],
    ["90 min", 90],
    ["90m", 90],
    ["45 minutos", 45],
    ["2:30", 150],
    ["0:05", 5],
    ["24:00", 1440],
    ["8", 480],
    ["1,5", 90],
    ["  3   H ", 180],
    ["2 hours 15 minutes", 135],
  ];
  for (const [text, minutes] of cases) assert.equal(readHours(text), minutes, text);
});

test("what says nothing is not guessed", () => {
  assert.equal(readHours(""), null);
  assert.equal(readHours("   "), null);
  for (const text of [
    "2 30",
    "1,5 h 30",
    "2 h 75",
    "2:75",
    "abc",
    "h",
    "-2 h",
    "2 días",
    "1,234 h",
  ])
    assert.ok(Number.isNaN(readHours(text)), text);
});

test("hours are read again as the screens write them", () => {
  for (const minutes of [1, 59, 60, 61, 90, 150, 479, 1440])
    assert.equal(readHours(showMinutes(minutes)), minutes, showMinutes(minutes));
});

test("one day takes from a minute to 24 h", () => {
  assert.equal(hoursFault(1), null);
  assert.equal(hoursFault(1440), null);
  assert.match(hoursFault(0)!, /al menos/);
  assert.match(hoursFault(1441)!, /24 h/);
  assert.match(hoursFault(null)!, /cuánto/);
  assert.match(hoursFault(Number.NaN)!, /2 h 30/);
  assert.match(hoursFault(readHours("25 h"))!, /24 h/);
});
