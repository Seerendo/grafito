import assert from "node:assert/strict";
import { test } from "node:test";
import { agendaRange, agendaTargets } from "../../../src/domain/calendar/agenda.ts";

test("a rolling week from a Sunday includes seven local dates across New Year", () => {
  const day = new Date(2026, 11, 27, 23, 45);
  const range = agendaRange(day);
  assert.equal(range.days, 7);
  assert.deepEqual(range.from, new Date(2026, 11, 27));
  assert.deepEqual(range.to, new Date(2027, 0, 3));
  assert.equal(day.getHours(), 23);
});

test("the week still ends at midnight across a change of clocks", () => {
  for (const month of [2, 10]) {
    const range = agendaRange(new Date(2026, month, month === 2 ? 7 : 1, 18));
    assert.deepEqual(range.to, new Date(2026, month, month === 2 ? 14 : 8));
  }
});

test("only visible, writable CalDAV targets are offered, identified by account", () => {
  const a = {
    id: "a",
    name: "Trabajo",
    ownerName: "ana@example.org",
    shown: true,
    kind: "mail",
    level: "edit",
  } as const;
  const choices = agendaTargets([
    a,
    { ...a, id: "b", level: "read" },
    { ...a, id: "c", shown: false },
    { ...a, id: "d", kind: "shared" },
    { ...a, id: "e", kind: "scheduled" },
    { ...a, id: "f", kind: "own" },
    { ...a, id: "g", kind: "org" },
    { ...a, id: "h", ownerName: "bea@example.org" },
  ]);
  assert.deepEqual(choices, [
    { id: "a", name: "Trabajo", accountEmail: "ana@example.org" },
    { id: "h", name: "Trabajo", accountEmail: "bea@example.org" },
  ]);
  assert.deepEqual(agendaTargets([]), []);
});
