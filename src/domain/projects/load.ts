/**
 * How much work falls on a person and whether it fits (docs/PROJECTS-SCHEDULING.md, section 6).
 * Spreading is an assumption, as nobody follows a plan to the hour: the days only shade, and the
 * week is what says that there is too much.
 */

/** What is left of each day after the part kept for other things. */
export function capacityOf(minutes: number, reservedPercent: number): number {
  return Math.floor((minutes * (100 - reservedPercent)) / 100);
}

/**
 * Minutes over some days, by the capacity of each: half a day takes half. They always add up,
 * and without any capacity nothing is placed: it is said, never lost.
 */
export function spread(
  minutes: number,
  capacity: readonly number[],
): { load: number[]; unplaced: number } {
  const total = capacity.reduce((sum, value) => sum + value, 0);
  if (!total) return { load: capacity.map(() => 0), unplaced: minutes };
  let seen = 0;
  let given = 0;
  const load = capacity.map((value) => {
    seen += value;
    const until = Math.floor((minutes * seen) / total);
    const today = until - given;
    given = until;
    return today;
  });
  return { load, unplaced: 0 };
}

export type LoadItem = {
  id: string;
  /** Day numbers (calendar/time.ts), both included; null: without dates. */
  start: number | null;
  finish: number | null;
  /** Null: without an estimate. */
  remaining: number | null;
};

export type Load = {
  /** Minutes of each day, as long as the capacity given. */
  days: number[];
  /** What belongs to no day: past its finish, without room for it, or without dates. */
  overdue: number;
  unplaced: number;
  undated: number;
  /** Packages without an estimate: there is more work than the figures say. */
  unestimated: number;
};

/**
 * The remaining work of one person. `capacity` starts today and must reach the last finish, or
 * what falls after it would press on the days there are.
 */
export function loadOf(
  items: readonly LoadItem[],
  today: number,
  capacity: readonly number[],
): Load {
  const out: Load = {
    days: capacity.map(() => 0),
    overdue: 0,
    unplaced: 0,
    undated: 0,
    unestimated: 0,
  };
  for (const { start, finish, remaining } of items) {
    if (remaining === null) out.unestimated += 1;
    else if (start === null || finish === null) out.undated += remaining;
    else if (finish < today) out.overdue += remaining;
    else {
      if (finish - today >= capacity.length) throw new Error("loadOf: capacity is too short");
      const from = Math.max(0, start - today);
      const { load, unplaced } = spread(remaining, capacity.slice(from, finish - today + 1));
      load.forEach((minutes, index) => (out.days[from + index] += minutes));
      out.unplaced += unplaced;
    }
  }
  return out;
}
