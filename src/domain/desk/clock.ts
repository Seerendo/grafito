import type { WorkCalendar } from "../projects/calendar.ts";
import { dueAfter, workedBetween } from "../projects/sla.ts";

/** The clocks of a ticket: until its first answer, and until it is solved. */

export const CLOCKS = ["first", "solve"] as const;
export type Clock = (typeof CLOCKS)[number];
/** What a rule may wait for: that little is left, or that there is none. */
export const SLA_EVENTS = [
  "first-warned",
  "first-breached",
  "solve-warned",
  "solve-breached",
] as const;
export type SlaEvent = (typeof SLA_EVENTS)[number];
/** The part of its time that has gone by when it is warned of. */
const WARN = 0.8;

export type Step = { at: number; statusId: string; closed: boolean };
export type Counted = {
  used: number;
  running: boolean;
  /** Null when it is stopped, or there is no calendar to count by. */
  dueAt: number | null;
  warned: boolean;
  breached: boolean;
  /** When it changes by itself. */
  nextAt: number | null;
};

/** The same states without the times the service desk was off, in order: nothing runs in them. */
export function withoutPauses(
  steps: readonly Step[],
  pauses: readonly { from: number; to: number | null }[],
): Step[] {
  let found = [...steps];
  for (const { from, to } of pauses) {
    const before = found.filter((step) => step.at < from);
    const after = to === null ? [] : found.filter((step) => step.at >= to);
    const into = before.at(-1);
    // How it was left, whatever happened to it meanwhile.
    const last = to === null ? undefined : found.filter((step) => step.at < to).at(-1);
    found = [
      ...before,
      ...(into ? [{ ...into, at: from, closed: true }] : []),
      ...(last && to !== null ? [{ ...last, at: to }] : []),
      ...after,
    ];
  }
  return found;
}

/**
 * What a clock has counted by `now`, or until it ended. All is worked out from the states the
 * ticket went through: null when no calendar says which hours are worked.
 */
export function count(
  hours: { calendars: readonly WorkCalendar[]; zone: string },
  steps: readonly Step[],
  pauses: ReadonlySet<string>,
  { target, now, endedAt }: { target: number; now: number; endedAt: number | null },
): Counted | null {
  const end = endedAt ?? now;
  let used = 0;
  let running = false;
  for (const [index, step] of steps.entries()) {
    running = !step.closed && !pauses.has(step.statusId);
    if (!running) continue;
    const until = Math.min(steps[index + 1]?.at ?? end, end);
    if (until <= step.at) continue;
    const minutes = workedBetween(hours.calendars, hours.zone, step.at, until);
    if (minutes === null) return null;
    used += minutes;
  }
  running &&= endedAt === null;
  const after = (minutes: number) =>
    running ? dueAfter(hours.calendars, hours.zone, now, minutes) : null;
  const warned = used >= target * WARN;
  // In time to the minute: what is answered in the last one is not late.
  const breached = used > target;
  const dueAt = breached ? null : after(target - used);
  return {
    used,
    running,
    dueAt,
    warned,
    breached,
    nextAt: warned ? dueAt : after(target * WARN - used),
  };
}
