import assert from "node:assert/strict";
import { test } from "node:test";
import ICAL from "ical.js";
import {
  formatRule,
  lastOccurrence,
  occurrences,
  parseRule,
  type Rule,
} from "../../../src/domain/calendar/rule.ts";
import { addDays, dateOf, dayNumber, weekday } from "../../../src/domain/calendar/time.ts";

const rule = (change: Partial<Rule>): Rule => ({
  freq: "daily",
  interval: 1,
  days: [],
  nth: null,
  until: null,
  count: null,
  ...change,
});

/** The same rule by ical.js, which the calendar does not use to repeat its own events. */
function byLibrary(text: string, start: string, from: string, to: string): string[] {
  const iterator = ICAL.Recur.fromString(text).iterator(ICAL.Time.fromDateString(start));
  const out: string[] = [];
  for (let next = iterator.next(); next; next = iterator.next()) {
    const date = next.toString().slice(0, 10);
    if (date > to) break;
    if (date >= from) out.push(date);
  }
  return out;
}

test("repite como iCalendar, con miles de reglas al azar", () => {
  let state = 7;
  const random = (size: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * size);
  };
  for (let round = 0; round < 3000; round += 1) {
    const start = dateOf(dayNumber("2024-01-01") + random(1500));
    const freq = (["daily", "weekly", "monthly", "yearly"] as const)[random(4)]!;
    const day = Number(start.slice(8));
    const one = rule({
      freq,
      interval: 1 + random(5),
      days:
        freq === "weekly"
          ? [...new Set([weekday(dayNumber(start)), random(7), random(7)])].sort()
          : [],
      nth: freq === "monthly" && random(2) && day <= 28 ? Math.ceil(day / 7) : null,
      count: random(3) === 0 ? 1 + random(40) : null,
      until: random(3) === 0 ? addDays(start, random(900)) : null,
    });
    if (one.count) one.until = null;
    const text = formatRule(one, start);
    assert.deepEqual(formatRule(parseRule(text)!, start), text);
    const from = addDays(start, random(800) - 100);
    const to = addDays(from, random(500));
    assert.deepEqual(
      occurrences(one, start, from, to),
      byLibrary(text, start, from, to),
      `${text} desde ${start}, de ${from} a ${to}`,
    );
    const last = lastOccurrence(one, start);
    if (one.count || one.until)
      assert.equal(last, byLibrary(text, start, start, "2299-12-31").at(-1), text);
    else assert.equal(last, null);
  }
});

test("el último viernes, y los días que un mes no tiene", () => {
  assert.deepEqual(
    occurrences(rule({ freq: "monthly", nth: -1 }), "2026-01-30", "2026-01-01", "2026-05-31"),
    ["2026-01-30", "2026-02-27", "2026-03-27", "2026-04-24", "2026-05-29"],
  );
  assert.deepEqual(
    occurrences(rule({ freq: "monthly" }), "2026-01-31", "2026-01-01", "2026-06-30"),
    ["2026-01-31", "2026-03-31", "2026-05-31"],
  );
  assert.deepEqual(
    occurrences(rule({ freq: "yearly" }), "2024-02-29", "2024-01-01", "2033-01-01"),
    ["2024-02-29", "2028-02-29", "2032-02-29"],
  );
});

test("una serie muy antigua se lee al momento, sin recorrerla entera", () => {
  const began = performance.now();
  for (let index = 0; index < 2000; index += 1)
    occurrences(rule({}), "1900-01-01", "2199-01-01", "2199-01-31");
  assert.ok(performance.now() - began < 1500);
});

test("lo que el calendario no sabe repetir se rechaza", () => {
  for (const text of [
    "",
    "FREQ=HOURLY",
    "FREQ=DAILY;INTERVAL=0",
    "FREQ=DAILY;COUNT=0",
    "FREQ=DAILY;COUNT=1000000",
    "FREQ=MONTHLY;BYDAY=MO,TU",
    "FREQ=MONTHLY;BYSETPOS=2;BYDAY=MO",
    "FREQ=WEEKLY;BYDAY=XX",
    "FREQ=DAILY;UNTIL=20269999",
  ])
    assert.equal(parseRule(text), null, text);
});
