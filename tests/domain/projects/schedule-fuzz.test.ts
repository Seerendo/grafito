import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf, dayNumber } from "../../../src/domain/calendar/time.ts";
import {
  compileCalendar,
  nextDay,
  type CompiledCalendar,
} from "../../../src/domain/projects/calendar.ts";
import {
  planChanges,
  reachedBy,
  schedule,
  type Dependency,
  type PlannedItem,
  type PlanInput,
  type PlanItem,
} from "../../../src/domain/projects/schedule.ts";
import { DAY, FULL, item, RANGE, type Case } from "./plan-help.ts";

/**
 * The engine against a second one that shares nothing with it but the compiled minutes: it walks
 * day by day, gives the dependencies of a parent to all under it, repeats until nothing moves,
 * and finds the floats by really delaying each package. The projects are chosen at random, the
 * same ones each run; FUZZ_SEED and FUZZ_STEPS change them.
 */

const SEED = Number(process.env.FUZZ_SEED ?? 1);
const STEPS = Number(process.env.FUZZ_STEPS ?? 1000);

/** mulberry32: a plainer one repeats itself soon, and compares the same projects again. */
let state = SEED;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), state | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 0x100000000;
};
const int = (below: number) => Math.floor(random() * below);
const chance = (share: number) => random() < share;

type Place = { start: number; end: number };
type Walked = { places: Map<string, Place>; end: number; broken: number };

function walk(input: PlanInput, delay?: { id: string; days: number }): Walked {
  const { items } = input;
  const minutes = (key: string) => {
    const calendar = input.calendars.get(key)!;
    return (day: number) => calendar.minutes[day - calendar.base];
  };
  const project = minutes("project");
  const under = (id: string): PlanItem[] => {
    const inside = items.filter((one) => one.parentId === id);
    return inside.length
      ? inside.flatMap((one) => under(one.id))
      : items.filter((one) => one.id === id);
  };
  const leaves = items.filter((one) => !items.some((other) => other.parentId === one.id));
  const links = input.dependencies.flatMap((link) =>
    under(link.from).flatMap((a) => under(link.to).map((b) => ({ ...link, from: a.id, to: b.id }))),
  );
  const next = (works: (day: number) => number, day: number) => {
    while (!works(day)) day += 1;
    return day;
  };
  const shift = ({ lag, lagUnit }: Dependency, limit: number) => {
    if (lagUnit === "calendar") return limit + lag;
    for (let left = lag; left > 0; left -= 1) limit = next(project, limit) + 1;
    for (let left = lag; left < 0; left += 1) {
      limit -= 1;
      while (!project(limit)) limit -= 1;
    }
    return limit;
  };
  const places = new Map<string, Place>();
  const place = (one: PlanItem, start: number): Place => {
    if (one.amount.kind === "milestone") return { start: start + 1, end: start + 1 };
    const works = minutes(one.calendar);
    let left = one.amount.kind === "days" ? one.amount.days : one.amount.minutes;
    let day = start;
    for (; ; day += 1) {
      left -= one.amount.kind === "days" ? Number(works(day) > 0) : works(day);
      if (left <= 0) return { start, end: day + 1 };
    }
  };
  const held = (one: PlanItem, { start, end }: Place) =>
    links.some((link) => {
      const from = link.to === one.id && places.get(link.from);
      if (!from) return false;
      const limit = shift(link, link.type === "FS" || link.type === "FF" ? from.end : from.start);
      return link.type === "FS" || link.type === "SS" ? start < limit : end < limit;
    });

  const status = input.statusDate ? dayNumber(input.statusDate) : 0;
  const begun = (one: PlanItem) => one.mode === "auto" && one.actualStart !== null;
  const still = (one: PlanItem) => one.mode === "manual" || one.actualFinish !== null;
  for (const one of leaves) {
    const works = minutes(one.calendar);
    const point = one.amount.kind === "milestone";
    if (still(one)) {
      const start = dayNumber((one.actualFinish ? one.actualStart : one.start)!);
      const end = dayNumber((one.actualFinish ?? one.finish)!) + 1;
      places.set(one.id, { start: point ? end : start, end });
    } else if (begun(one)) {
      const { start, end } = place(one, dayNumber(one.actualStart!));
      places.set(one.id, { start, end: next(works, Math.max(end - 1, status)) + 1 });
    } else {
      const above = items.find((other) => other.id === one.parentId);
      const outer = items.find((other) => other.id === above?.parentId);
      const low = [one, above, outer].map((it) => (it?.notBefore ? dayNumber(it.notBefore) : 0));
      const first = Math.max(dayNumber(input.projectStart), status, ...low);
      places.set(one.id, place(one, next(works, first)));
    }
  }
  const later = (one: PlanItem) => {
    const works = minutes(one.calendar);
    const { start, end } = places.get(one.id)!;
    if (begun(one)) places.set(one.id, { start, end: next(works, end) + 1 });
    else
      places.set(
        one.id,
        place(one, next(works, one.amount.kind === "milestone" ? start : start + 1)),
      );
  };
  const settle = () => {
    for (let moved = true; moved;) {
      moved = false;
      for (const one of leaves)
        while (
          !still(one) &&
          // What has begun does not start again: only its finish can be held.
          held(
            one,
            begun(one) ? { start: Infinity, end: places.get(one.id)!.end } : places.get(one.id)!,
          )
        ) {
          later(one);
          moved = true;
        }
    }
  };
  settle();
  for (let left = delay?.days ?? 0; left > 0; left -= 1)
    later(items.find((one) => one.id === delay!.id)!);
  if (delay) settle();

  let broken = 0;
  for (const one of items) {
    const all = under(one.id).map((leaf) => places.get(leaf.id)!.end);
    if (one.actualFinish === null && one.deadline)
      broken += Number(Math.max(...all) > dayNumber(one.deadline) + 1);
  }
  for (const one of leaves)
    if (one.mode === "manual" && one.actualFinish === null)
      broken += Number(held(one, places.get(one.id)!));
  return { places, end: Math.max(...[...places.values()].map(({ end }) => end)), broken };
}

function calendar(week: number[], percent = 100, within?: CompiledCalendar): CompiledCalendar {
  const exceptions = Array.from({ length: 4 }, () => {
    const from = DAY - 10 + int(70);
    return { from: dateOf(from), to: dateOf(from + int(3)), minutes: chance(0.7) ? 0 : 240 };
  });
  return compileCalendar([{ week, exceptions }], RANGE, { percent, within })!;
}

function project(): PlanInput {
  const base = calendar(FULL);
  const calendars = new Map([
    ["project", base],
    ["part", calendar([240, 0, 360, 240, 480, 0, 0], 50, base)],
    ["all", calendar(Array(7).fill(480))],
  ]);
  const size = 3 + int(7);
  const cases: Case[] = Array.from({ length: size }, (_, index) => {
    const key = ["project", "part", "all"][int(3)];
    const one: Case = { id: `t${index}`, calendar: key };
    const kind = random();
    if (kind < 0.15) one.milestone = true;
    else if (kind < 0.4) one.effort = 60 * (1 + int(30));
    else one.days = 1 + int(6);
    if (chance(0.15)) one.notBefore = dateOf(DAY + int(20));
    if (chance(0.08)) one.deadline = dateOf(DAY + 20 + int(50));
    if (chance(0.06)) {
      const day = nextDay(calendars.get(key)!, DAY + 10 + int(25));
      Object.assign(one, { mode: "manual", start: dateOf(day), finish: dateOf(day) });
    } else if (chance(0.15) && !one.milestone) {
      const day = DAY + int(6);
      one.actualStart = dateOf(day);
      if (chance(0.4)) one.actualFinish = dateOf(day + int(12));
    }
    return one;
  });
  // Up to two levels, G over P. A parent has nobody under it only if it does not exist.
  if (chance(0.5)) {
    for (const one of cases) if (chance(0.35)) one.parentId = "P";
    for (const one of cases) if (!one.parentId && chance(0.2)) one.parentId = "G";
    const has = (id: string) => cases.some((one) => one.parentId === id);
    if (has("P"))
      cases.push({ id: "P", parentId: "G", notBefore: chance(0.2) ? dateOf(DAY + 9) : null });
    if (has("G")) cases.push({ id: "G", deadline: chance(0.2) ? dateOf(DAY + 50) : null });
  }
  const has = (id: string) => cases.some((one) => one.parentId === id);
  const parentOf = (id: string) => cases.find((one) => one.id === id)?.parentId ?? "";
  const over = (id: string) => [id, parentOf(id), parentOf(parentOf(id))];
  const dependencies: Dependency[] = [];
  for (let index = 0; index < size + 1; index += 1) {
    let a = int(cases.length);
    let b = int(cases.length);
    if (a > b && chance(0.9)) [a, b] = [b, a];
    const from = cases[a].id;
    const to = cases[b].id;
    // Few of those that are always refused: they would leave little to compare.
    if ((over(from).includes(to) || over(to).includes(from)) && chance(0.98)) continue;
    const types = (["FS", "FS", "SS", "FF", "SF"] as const).filter(
      (type) =>
        !(has(to) && (type === "FF" || type === "SF")) &&
        !(has(from) && (type === "SS" || type === "SF")),
    );
    dependencies.push({
      id: String(index),
      from,
      to,
      type: types[int(types.length)],
      lag: chance(0.5) ? 0 : int(6) - 2,
      lagUnit: chance(0.2) ? "calendar" : "working",
    });
  }
  return {
    projectStart: dateOf(DAY),
    statusDate: chance(0.25) ? dateOf(DAY + int(8)) : null,
    calendars,
    items: cases.map(item),
    dependencies,
  };
}

test("the same dates and floats as walking day by day", () => {
  const seen = { projects: 0, refused: 0, broken: 0, floats: 0 };
  const different = new Set<string>();
  for (let step = 0; step < STEPS; step += 1) {
    const input = project();
    const told = `seed ${SEED}, project ${step}: ${JSON.stringify([input.projectStart, input.statusDate, input.items, input.dependencies])}`;
    different.add(JSON.stringify([input.items, input.dependencies]));
    const result = schedule(input);
    if (!result.ok) {
      assert.notEqual(result.code, "horizon", told);
      assert.notEqual(result.code, "parent_dependency", told);
      seen.refused += 1;
      continue;
    }
    seen.projects += 1;
    const walked = walk(input);
    const byId = new Map(input.items.map((one) => [one.id, one]));
    for (const [id, { start, end }] of walked.places) {
      const point = byId.get(id)!.amount.kind === "milestone" ? 1 : 0;
      const row: PlannedItem = result.items.get(id)!;
      assert.deepEqual(
        [row.start, row.finish],
        [dateOf(start - point), dateOf(end - 1)],
        `${id}, ${told}`,
      );
    }
    assert.equal(result.finish, dateOf(walked.end - 1), told);

    const said = result.warnings.filter(({ code }) => code === "conflict" || code === "deadline");
    assert.equal(said.length, walked.broken, told);
    if (walked.broken) seen.broken += 1;
    else
      for (const one of input.items) {
        const row: PlannedItem = result.items.get(one.id)!;
        if (row.parent || one.mode === "manual" || one.actualFinish) continue;
        let total = 0;
        let free = 0;
        for (let days = 1; days < 90; days += 1) {
          const late = walk(input, { id: one.id, days });
          if (late.end > walked.end || late.broken) break;
          total = days;
          const alone = [...late.places].every(([id, { start, end }]) => {
            const before = walked.places.get(id)!;
            return id === one.id || (before.start === start && before.end === end);
          });
          if (alone && free === days - 1) free = days;
        }
        assert.deepEqual([row.totalFloat, row.freeFloat], [total, free], `${one.id}, ${told}`);
        seen.floats += 1;
      }

    // A change only moves what it can reach, and once written there is nothing left to write.
    const stored = input.items.map((one) => {
      const row: PlannedItem = result.items.get(one.id)!;
      return one.mode === "manual" ? one : { ...one, start: row.start, finish: row.finish };
    });
    assert.deepEqual(planChanges(stored, result), [], told);
    const { id } = input.items[int(input.items.length)];
    const items = stored.map((one) =>
      one.id === id && one.amount.kind === "days"
        ? { ...one, amount: { kind: "days" as const, days: one.amount.days + 3 } }
        : one,
    );
    const after = schedule({ ...input, items });
    assert.ok(after.ok, told);
    const reach = reachedBy(input, id);
    for (const change of planChanges(items, after)) assert.ok(reach.has(change.id), told);
  }
  // The comparison is worth something only if most of them were really compared.
  assert.equal(different.size, STEPS, "the same project came twice");
  assert.ok(seen.projects > STEPS / 2 && seen.floats > STEPS, JSON.stringify(seen));
  if (process.env.FUZZ_STEPS) console.log(seen);
});
