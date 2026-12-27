import assert from "node:assert/strict";
import { test } from "node:test";
import {
  check,
  clockOf,
  copyToWorkdays,
  draftOf,
  hoursOf,
  minutesOf,
  minutesOfDay,
  PROPOSED_WEEK,
  sameDraft,
  spansOf,
  zonesWith,
  type CalendarDraft,
} from "../../src/app/projects/work-calendar.ts";

const empty = (): CalendarDraft => ({ week: null, timeZone: null, exceptions: [], reserved: "0" });

test("minutes and the clock, with midnight as the end of the day", () => {
  assert.equal(clockOf(480), "08:00");
  assert.equal(clockOf(1020), "17:00");
  assert.equal(clockOf(0), "00:00");
  assert.equal(clockOf(1440), "00:00");
  assert.equal(minutesOf("08:30"), 510);
  assert.equal(minutesOf("00:00"), 0);
  assert.equal(minutesOf("00:00", true), 1440);
  assert.equal(minutesOf("23:59", true), 1439);
  assert.equal(minutesOf("08:30:00"), 510);
  assert.equal(minutesOf(""), null);
  assert.equal(minutesOf("24:00"), null);
  assert.equal(minutesOf("8:30"), null);
  assert.deepEqual(spansOf([[1320, 1440]]), [{ from: "22:00", to: "00:00" }]);
  assert.deepEqual(hoursOf(spansOf([[1320, 1440]])), [[1320, 1440]]);
  assert.deepEqual(hoursOf([{ from: "00:00", to: "00:00" }]), [[0, 1440]]);
});

test("hours are put in order and checked as the server does", () => {
  assert.deepEqual(
    hoursOf([
      { from: "13:00", to: "17:00" },
      { from: "08:00", to: "12:00" },
    ]),
    [
      [480, 720],
      [780, 1020],
    ],
  );
  // Touching is not overlapping.
  assert.ok(
    Array.isArray(
      hoursOf([
        { from: "08:00", to: "12:00" },
        { from: "12:00", to: "13:00" },
      ]),
    ),
  );
  assert.ok(
    !Array.isArray(
      hoursOf([
        { from: "08:00", to: "12:00" },
        { from: "11:00", to: "13:00" },
      ]),
    ),
  );
  assert.ok(!Array.isArray(hoursOf([{ from: "12:00", to: "12:00" }])));
  assert.ok(!Array.isArray(hoursOf([{ from: "17:00", to: "08:00" }])));
  assert.ok(!Array.isArray(hoursOf([{ from: "08:00", to: "" }])));
  const many = Array.from({ length: 9 }, (_, n) => ({
    from: clockOf(n * 60),
    to: clockOf(n * 60 + 30),
  }));
  assert.ok(!Array.isArray(hoursOf(many)));
  assert.equal(minutesOfDay(spansOf(PROPOSED_WEEK[0]!)), 480);
  assert.equal(minutesOfDay([{ from: "09:00", to: "" }]), 0);
});

test("a day is copied to Monday to Friday, and only to them", () => {
  const week = PROPOSED_WEEK.map(() => [] as { from: string; to: string }[]);
  week[5] = [{ from: "09:00", to: "14:00" }];
  const copied = copyToWorkdays(week, 5);
  for (const day of [0, 1, 2, 3, 4])
    assert.deepEqual(copied[day], [{ from: "09:00", to: "14:00" }]);
  assert.deepEqual(copied[5], [{ from: "09:00", to: "14:00" }]);
  assert.deepEqual(copied[6], []);
  copied[0]![0]!.from = "10:00";
  assert.equal(copied[1]![0]!.from, "09:00");
  assert.equal(week[5]![0]!.from, "09:00");
});

test("a saved calendar round trips, and keys do not make it different", () => {
  const saved = {
    week: PROPOSED_WEEK,
    timeZone: "Europe/Madrid",
    exceptions: [{ from: "2027-01-06", to: "2027-01-06", hours: null, label: "Reyes" }],
    reservedPercent: 0,
  };
  const a = draftOf(saved);
  const b = draftOf(saved);
  assert.notEqual(a.exceptions[0]!.key, b.exceptions[0]!.key);
  assert.ok(sameDraft(a, b));
  const checked = check(a, "instance");
  assert.ok(checked.ok);
  assert.deepEqual(checked.input, saved);
  b.exceptions[0]!.label = "Epifanía";
  assert.ok(!sameDraft(a, b));
});

test("what the server would refuse is said before sending", () => {
  const instance = check({ ...empty(), timeZone: "UTC" }, "instance");
  assert.ok(!instance.ok);
  assert.deepEqual(instance.at, { day: 0 });
  const noZone = check(
    draftOf({ timeZone: null, exceptions: [], week: PROPOSED_WEEK }),
    "instance",
  );
  assert.ok(!noZone.ok && "zone" in noZone.at);
  const idle = check({ ...empty(), week: [[], [], [], [], [], [], []] }, "org");
  assert.ok(!idle.ok && idle.fault.text === "Tiene que haber al menos un día laborable.");
  const bad = draftOf({ timeZone: null, exceptions: [], week: PROPOSED_WEEK });
  bad.week![2] = [{ from: "10:00", to: "09:00" }];
  const day = check(bad, "project");
  assert.ok(!day.ok);
  assert.deepEqual(day.at, { day: 2 });
  // Above says all: nothing to send but what was written.
  assert.ok(check(empty(), "org").ok);
});

test("periods: dates in order, at most a year, and hours when they are worked", () => {
  const period = (
    from: string,
    to: string,
    hours: CalendarDraft["exceptions"][number]["hours"] = null,
  ) => ({
    ...empty(),
    exceptions: [{ key: "k", from, to, hours, label: "  Cierre   de verano " }],
  });
  const fine = check(period("2027-08-01", "2027-08-15"), "org");
  assert.ok(fine.ok);
  assert.equal(fine.input.exceptions[0]!.label, "Cierre de verano");
  const person = check(period("2027-08-01", "2027-08-15"), "person");
  assert.ok(person.ok);
  assert.equal(person.input.exceptions[0]!.label, "");
  const backwards = check(period("2027-08-15", "2027-08-01"), "org");
  assert.ok(!backwards.ok);
  assert.deepEqual(backwards.at, { exception: "k" });
  assert.ok(!check(period("2027-01-01", "2028-01-03"), "org").ok);
  assert.ok(check(period("2028-01-01", "2028-12-31"), "org").ok);
  assert.ok(!check(period("", "2027-08-01"), "org").ok);
  assert.ok(!check(period("2027-08-01", "2027-08-01", []), "org").ok);
  const short = check(
    period("2027-12-24", "2027-12-24", [{ from: "08:00", to: "14:00" }]),
    "project",
  );
  assert.ok(short.ok);
  assert.deepEqual(short.input.exceptions[0]!.hours, [[480, 840]]);
});

test("the zones keep those chosen even if this browser does not list them", () => {
  assert.deepEqual(zonesWith(["Europe/Madrid", "America/Lima"], "UTC", null, "Europe/Madrid"), [
    "America/Lima",
    "Europe/Madrid",
    "UTC",
  ]);
});
