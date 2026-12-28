import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_MS, addDays } from "../../../src/domain/calendar/time.ts";
import {
  compileCalendar,
  levelOf,
  type Interval,
  type WorkCalendar,
} from "../../../src/domain/projects/calendar.ts";
import { dueAfter, workedBetween } from "../../../src/domain/projects/sla.ts";

const MADRID = "Europe/Madrid";
const DAY: Interval[] = [
  [540, 840],
  [900, 1080],
];
const OFFICE = [DAY, DAY, DAY, DAY, DAY, [], []];
const ALWAYS = Array(7).fill([[0, 1440]]);
const NIGHTS = Array(7).fill([
  [0, 120],
  [1200, 1440],
]);
type Exceptions = WorkCalendar["exceptions"];
const level = (
  scope: WorkCalendar["scope"],
  week: Interval[][] | null,
  exceptions: Exceptions = [],
): WorkCalendar => ({ scope, ownerId: null, week, timeZone: null, exceptions });
const office = [level("instance", OFFICE)];
const off = (from: string, to = from) => ({ from, to, hours: null });
const at = Date.parse;

/** Both ways: so many minutes from one instant to the other, and that one is when they are due. */
function counts(
  calendars: WorkCalendar[],
  from: string,
  to: string,
  minutes: number,
  zone = MADRID,
) {
  assert.equal(workedBetween(calendars, zone, at(from), at(to)), minutes);
  assert.equal(dueAfter(calendars, zone, at(from), minutes), at(to));
}

test("within a day, and across lunch", () => {
  counts(office, "2027-01-04T10:00+01:00", "2027-01-04T12:30+01:00", 150);
  counts(office, "2027-01-04T13:00+01:00", "2027-01-04T16:00+01:00", 120);
  // Due at the end of the morning, not when the afternoon starts.
  counts(office, "2027-01-04T13:00+01:00", "2027-01-04T14:00+01:00", 60);
});

test("a weekend is not worked", () => {
  counts(office, "2027-01-08T17:00+01:00", "2027-01-11T10:00+01:00", 120);
});

test("a holiday of the organization, a short day and a Saturday that works", () => {
  const holiday = [level("org", null, [off("2027-01-06")]), ...office];
  counts(holiday, "2027-01-05T17:00+01:00", "2027-01-07T10:00+01:00", 120);
  counts(office, "2027-01-05T17:00+01:00", "2027-01-07T10:00+01:00", 600);
  const short = [
    level("instance", OFFICE, [{ from: "2027-01-07", to: "2027-01-07", hours: [[540, 840]] }]),
  ];
  counts(short, "2027-01-07T13:00+01:00", "2027-01-08T10:00+01:00", 120);
  counts(short, "2027-01-07T13:00+01:00", "2027-01-08T09:01+01:00", 61);
  const saturday = [
    level("project", null, [{ from: "2027-01-09", to: "2027-01-09", hours: [[600, 720]] }]),
    ...office,
  ];
  counts(saturday, "2027-01-08T17:00+01:00", "2027-01-11T10:00+01:00", 240);
  counts(saturday, "2027-01-08T17:00+01:00", "2027-01-09T10:30+01:00", 90);
});

test("the levels decide each day as the plan does", () => {
  const calendars = [
    level("project", null, [
      { from: "2027-01-06", to: "2027-01-06", hours: [[540, 660]] },
      { from: "2027-01-09", to: "2027-01-09", hours: [[600, 720]] },
    ]),
    level(
      "org",
      [DAY, DAY, DAY, DAY, [[540, 840]], [], []],
      [
        off("2027-01-06"),
        off("2027-02-01", "2027-02-12"),
        { from: "2027-02-03", to: "2027-02-03", hours: [[540, 600]] },
        { from: "2027-03-01", to: "2027-03-01", hours: DAY },
        { from: "2027-03-01", to: "2027-03-01", hours: [[600, 720]] },
      ],
    ),
    level("instance", OFFICE, [off("2027-01-01"), off("2027-01-18")]),
  ];
  const range = { from: "2027-01-01", to: "2027-03-31" };
  const plan = compileCalendar(calendars.map(levelOf), range)!;
  for (let day = 0; day < plan.minutes.length; day += 1) {
    const start = (plan.base + day) * DAY_MS;
    assert.equal(
      workedBetween(calendars, "UTC", start, start + DAY_MS),
      plan.minutes[day],
      addDays(range.from, day),
    );
  }
});

test("intervals up to midnight, and a week that never stops", () => {
  const nights = [level("instance", NIGHTS)];
  counts(nights, "2027-01-04T23:00+01:00", "2027-01-05T01:00+01:00", 120);
  counts(nights, "2027-01-04T23:00+01:00", "2027-01-05T00:00+01:00", 60);
  const always = [level("instance", ALWAYS)];
  counts(always, "2027-01-01T00:00+01:00", "2028-01-01T00:00+01:00", 525_600);
});

test("the clocks of Madrid change in March and in October", () => {
  const sundays = [level("instance", [[], [], [], [], [], [], [[60, 240]]])];
  // 01:00 to 04:00 on the night the clock jumps from 02:00 to 03:00: two hours.
  counts(sundays, "2027-03-28T01:00+01:00", "2027-03-28T04:00+02:00", 120);
  counts(sundays, "2027-03-28T01:00+01:00", "2027-03-28T03:30+02:00", 90);
  // And on the night it goes back from 03:00 to 02:00: four.
  counts(sundays, "2027-10-31T01:00+02:00", "2027-10-31T04:00+01:00", 240);
  counts(sundays, "2027-10-31T01:00+02:00", "2027-10-31T02:30+01:00", 150);
  const always = [level("instance", ALWAYS)];
  counts(always, "2027-03-28T00:00+01:00", "2027-03-29T00:00+02:00", 1380);
  counts(always, "2027-10-31T00:00+02:00", "2027-11-01T00:00+01:00", 1500);
});

test("from outside the hours, the count starts when they do", () => {
  counts(office, "2027-01-04T20:00+01:00", "2027-01-05T10:00+01:00", 60);
  counts(office, "2027-01-04T20:00+01:00", "2027-01-05T09:30+01:00", 30);
  assert.equal(
    workedBetween(office, MADRID, at("2027-01-09T12:00+01:00"), at("2027-01-11T09:00+01:00")),
    0,
  );
});

test("zero minutes, and backwards", () => {
  const saturday = at("2027-01-09T12:00+01:00");
  assert.equal(workedBetween(office, MADRID, saturday, saturday), 0);
  assert.equal(workedBetween(office, MADRID, saturday + DAY_MS * 3, saturday), 0);
  assert.equal(dueAfter(office, MADRID, saturday, 0), saturday);
});

test("without a week there is no clock, and a week that never works has no due date", () => {
  const now = at("2027-01-04T10:00+01:00");
  for (const calendars of [[], [level("project", null, [off("2027-01-04")])]]) {
    assert.equal(workedBetween(calendars, MADRID, now, now + DAY_MS), null);
    assert.equal(dueAfter(calendars, MADRID, now, 60), null);
  }
  assert.equal(dueAfter([level("instance", Array(7).fill([]))], MADRID, now, 1), null);
  assert.equal(dueAfter(office, MADRID, now, 1e9), null);
});

test("a span of years is counted, and quickly", () => {
  const started = performance.now();
  // 2027 has 261 weekdays; its last, Friday 31 December, ends at 18:00.
  counts(office, "2027-01-01T00:00Z", "2027-12-31T18:00Z", 261 * 480, "UTC");
  const years = workedBetween(office, MADRID, at("2026-01-01T00:00Z"), at("2036-01-01T00:00Z"))!;
  assert.equal(dueAfter(office, MADRID, at("2026-01-01T00:00Z"), years), at("2035-12-31T17:00Z"));
  assert.ok(performance.now() - started < 2000, "ten years take too long");
});

test("dueAfter and workedBetween agree", () => {
  // A fixed seed: the same cases on every run.
  let seed = 20_271_227;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  const holidays: Exceptions = [
    off("2027-01-06"),
    off("2027-08-02", "2027-08-27"),
    { from: "2027-08-16", to: "2027-08-16", hours: [[600, 660]] },
    { from: "2027-12-24", to: "2027-12-24", hours: [[540, 840]] },
    { from: "2027-03-27", to: "2027-03-28", hours: [[60, 300]] },
  ];
  const cases = [
    { zone: MADRID, calendars: [level("org", null, holidays), ...office] },
    { zone: MADRID, calendars: [level("instance", NIGHTS)] },
    { zone: MADRID, calendars: [level("instance", ALWAYS)] },
    { zone: "America/New_York", calendars: office },
  ];
  const start = at("2026-12-01T00:00Z");
  for (let index = 0; index < 400; index += 1) {
    const { zone, calendars } = cases[index % cases.length]!;
    const from = start + Math.floor(random() * 400 * DAY_MS);
    const minutes = Math.floor(random() * 20_000);
    const due = dueAfter(calendars, zone, from, minutes)!;
    assert.equal(workedBetween(calendars, zone, from, due), minutes);
    if (minutes)
      assert.ok(workedBetween(calendars, zone, from, due - 1)! < minutes, "not the first");
    const to = from + Math.floor(random() * 60 * DAY_MS);
    const worked = workedBetween(calendars, zone, from, to)!;
    const reached = dueAfter(calendars, zone, from, worked)!;
    assert.ok(reached <= to);
    assert.equal(workedBetween(calendars, zone, from, reached), worked);
  }
});
