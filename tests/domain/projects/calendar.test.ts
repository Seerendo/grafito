import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf, dayNumber, local } from "../../../src/domain/calendar/time.ts";
import {
  addLag,
  calendarsFor,
  compileCalendar,
  daysUntil,
  finishOf,
  levelOf,
  nextDay,
  previousDay,
  startOf,
  startReaching,
  takeLag,
  validHours,
  zoneOf,
  type CalendarLevel,
  type WorkCalendar,
} from "../../../src/domain/projects/calendar.ts";

const WEEK = [480, 480, 480, 480, 480, 0, 0];
const range = { from: "2027-01-01", to: "2027-03-31" };
const on = (levels: CalendarLevel[], date: string) => {
  const made = compileCalendar(levels, range)!;
  return made.minutes[dayNumber(date) - made.base];
};
const off = (from: string, to = from) => ({ from, to, minutes: 0 });

test("the nearest exception decides, and only then the nearest week", () => {
  const org = { week: WEEK, exceptions: [off("2027-01-06")] };
  const sixDays = { week: [480, 480, 480, 480, 480, 240, 0], exceptions: [] };
  assert.equal(on([sixDays, org], "2027-01-09"), 240);
  assert.equal(on([sixDays, org], "2027-01-06"), 0, "its own week keeps the holiday");
  const works = { week: null, exceptions: [{ ...off("2027-01-06"), minutes: 300 }] };
  assert.equal(on([works, org], "2027-01-06"), 300);
  assert.equal(on([works, org], "2027-01-07"), 480);
});

test("within one level the shortest range wins, in whatever order they come", () => {
  const away = off("2027-01-04", "2027-01-15");
  const half = { from: "2027-01-06", to: "2027-01-06", minutes: 240 };
  for (const exceptions of [
    [away, half],
    [half, away],
  ])
    assert.equal(on([{ week: WEEK, exceptions }], "2027-01-06"), 240);
});

test("without a week there is no calendar; exceptions may go past the range", () => {
  assert.equal(compileCalendar([{ week: null, exceptions: [] }], range), null);
  const made = compileCalendar(
    [
      {
        week: WEEK,
        exceptions: [off("2020-01-01", "2027-01-04"), off("2027-03-30", "2031-01-01")],
      },
    ],
    range,
  )!;
  assert.equal(dateOf(made.nth[0]), "2027-01-05");
  assert.equal(dateOf(made.nth.at(-1)!), "2027-03-29");
});

test("a person works within the project, and dedication never empties a day", () => {
  const project = compileCalendar([{ week: WEEK, exceptions: [off("2027-01-06")] }], range)!;
  const everyDay = { week: Array(7).fill(300), exceptions: [] };
  const made = compileCalendar([everyDay], range, { within: project, percent: 50 })!;
  const at = (date: string) => made.minutes[dayNumber(date) - made.base];
  assert.deepEqual(["2027-01-05", "2027-01-06", "2027-01-09"].map(at), [150, 0, 0]);
  const scarce = compileCalendar([{ week: Array(7).fill(30), exceptions: [] }], range, {
    percent: 1,
  })!;
  assert.equal(scarce.minutes[0], 1);
});

test("hours are in order, apart and within a day", () => {
  assert.ok(validHours([]));
  assert.ok(
    validHours([
      [480, 720],
      [780, 1020],
    ]),
  );
  assert.ok(validHours([[0, 1440]]));
  for (const bad of [
    [[720, 480]],
    [[480, 480]],
    [[1320, 1500]],
    [[-60, 60]],
    [[480.5, 600]],
    [
      [480, 720],
      [700, 900],
    ],
  ] as [number, number][][])
    assert.ok(!validHours(bad), JSON.stringify(bad));
});

test("levels go from one's own up to the instance, and the nearest zone counts", () => {
  const made = (
    scope: WorkCalendar["scope"],
    ownerId: string | null,
    timeZone: string | null,
  ): WorkCalendar => ({ scope, ownerId, week: null, timeZone, exceptions: [] });
  const all = [
    made("instance", null, "UTC"),
    made("org", "top", "America/Lima"),
    made("org", "other", "Asia/Tokyo"),
    made("project", "p", null),
    made("person", "p", null),
  ];
  const orgs = [
    { id: "top", name: "", parentId: null },
    { id: "low", name: "", parentId: "top" },
    { id: "other", name: "", parentId: null },
  ];
  const found = calendarsFor(all, { scope: "project", id: "p", orgId: "low" }, orgs);
  assert.deepEqual(
    found.map((item) => [item.scope, item.ownerId]),
    [
      ["project", "p"],
      ["org", "top"],
      ["instance", null],
    ],
  );
  assert.equal(zoneOf(found), "America/Lima");
  assert.equal(zoneOf(calendarsFor(all, { scope: "person", id: "x", orgId: null }, orgs)), "UTC");
  const loop = [
    { id: "a", name: "", parentId: "b" },
    { id: "b", name: "", parentId: "a" },
  ];
  assert.equal(calendarsFor(all, { scope: "project", id: "p", orgId: "a" }, loop).length, 2);
});

test("intervals become minutes", () => {
  const hours: [number, number][] = [
    [480, 720],
    [780, 1020],
  ];
  const level = levelOf({
    scope: "instance",
    ownerId: null,
    week: [hours, hours, hours, hours, [[480, 720]], [], []],
    timeZone: "UTC",
    exceptions: [{ from: "2027-01-06", to: "2027-01-06", hours: null }],
  });
  assert.deepEqual(level, {
    week: [480, 480, 480, 480, 240, 0, 0],
    exceptions: [off("2027-01-06")],
  });
});

test("T33: today is the day of the project's zone", () => {
  const now = Date.parse("2027-01-05T02:30Z");
  assert.equal(local(now, "America/Mexico_City").date, "2027-01-04");
});

test("every step against walking day by day, for all days, lags and sizes", () => {
  const made = compileCalendar(
    [
      {
        week: [480, 0, 300, 60, 480, 0, 120],
        exceptions: [off("2027-01-20", "2027-01-29"), off("2027-02-14")],
      },
    ],
    range,
  )!;
  const { base, minutes } = made;
  const last = base + minutes.length;
  const works = (day: number) => minutes[day - base] > 0;
  for (let day = base + 25; day < base + 60; day += 1) {
    let next = day;
    while (!works(next)) next += 1;
    assert.equal(nextDay(made, day), next);
    let previous = day;
    while (!works(previous)) previous -= 1;
    assert.equal(previousDay(made, day), previous);
    for (let lag = -5; lag <= 5; lag += 1) {
      let to = day;
      for (let left = lag; left > 0; left -= 1) to = nextDay(made, to) + 1;
      for (let left = lag; left < 0; left += 1) to = previousDay(made, to - 1);
      assert.equal(addLag(made, day, lag), to);
      let most = day - 40 > base ? day - 40 : base;
      for (let from = most; from < day + 25; from += 1)
        if (addLag(made, from, lag) <= day) most = from;
      if (most < day + 24) assert.equal(takeLag(made, day, lag), most, `${dateOf(day)} ${lag}`);
    }
    for (const amount of [
      { kind: "days", days: 1 },
      { kind: "days", days: 4 },
      { kind: "effort", minutes: 60 },
      { kind: "effort", minutes: 961 },
    ] as const) {
      let finish = day - 1;
      for (let left: number = amount.kind === "days" ? amount.days : amount.minutes; left > 0;) {
        finish += 1;
        left -= amount.kind === "days" ? Number(works(finish)) : minutes[finish - base];
      }
      assert.equal(finishOf(made, day, amount), finish);
      let latest = base;
      for (let from = base; from <= day; from += 1)
        if (works(from) && finishOf(made, from, amount) <= day) latest = from;
      const found = startOf(made, day, amount);
      assert.equal(works(found) ? found : nextDay(made, found), latest);
      let first = base;
      while (!works(first) || finishOf(made, first, amount) < day) first += 1;
      assert.equal(startReaching(made, day, amount), first);
    }
  }
  assert.equal(nextDay(made, last), Infinity);
  assert.equal(finishOf(made, last - 3, { kind: "effort", minutes: 9999 }), Infinity);
  assert.equal(previousDay(made, base - 5), base);
  assert.equal(daysUntil(made, base - 5), 0);
});
