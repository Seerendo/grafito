/** Video calls for a day and an hour: what the browser and the server both go by. */

export const MAX_PLAN_TEXT = 5000;
export const MAX_PLAN_PACKAGES = 50;
/** The person's planned calls in the calendar, among its preferences. */
export const CALLS_CALENDAR = "calls";
/** The door opens this long before, and closes this long after its end. */
const EARLY_MS = 15 * 60_000;
const LATE_MS = 2 * 3_600_000;
export const MAX_PLAN_MS = 24 * 3_600_000;
export const ALERTS = [0, 5, 10, 15, 30, 60, 1440] as const;
export const DEFAULT_ALERT = 10;

export type PlanAnswer = "none" | "yes" | "no";

export type PlannedCall = {
  id: string;
  name: string;
  description: string;
  start: number;
  end: number;
  /** Minutes before; null: no notice. */
  alert: number | null;
  host: { id: string; name: string };
  /** What one has to do with it. Null: they only see it in its project. */
  me: "host" | PlanAnswer | null;
  project: { id: string; name: string } | null;
  people: { id: string; name: string; answer: PlanAnswer }[];
  /** Only those that whoever looks may see. */
  packages: { id: string; ref: string; title: string }[];
  /** The call, when it is going on. */
  callId: string | null;
  inside: number;
  cancelled: boolean;
  version: number;
};

/** Whether it may be entered now. */
export const planOpen = (plan: { start: number; end: number }, now: number): boolean =>
  now >= plan.start - EARLY_MS && now <= plan.end + LATE_MS;
export const planOver = (plan: { end: number }, now: number): boolean => now > plan.end;
