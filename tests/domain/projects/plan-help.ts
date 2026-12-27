import { dayNumber } from "../../../src/domain/calendar/time.ts";
import {
  compileCalendar,
  type CalendarLevel,
  type CompiledCalendar,
} from "../../../src/domain/projects/calendar.ts";
import type { Dependency, PlanInput, PlanItem } from "../../../src/domain/projects/schedule.ts";

/** Short ways to write a plan, for the tests of the engine. */

export const RANGE = { from: "2026-01-01", to: "2030-12-31" };
export const FULL = [480, 480, 480, 480, 480, 0, 0];
export const HALF = [240, 240, 240, 240, 240, 0, 0];
export const INSTANCE: CalendarLevel = { week: FULL, exceptions: [] };
export const DAY = dayNumber("2027-01-04");

export type Case = Partial<Omit<PlanItem, "amount">> & {
  id: string;
  days?: number;
  effort?: number;
  milestone?: boolean;
};

export function item({ days = 1, effort, milestone, ...rest }: Case): PlanItem {
  return {
    parentId: null,
    mode: "auto",
    amount: milestone
      ? { kind: "milestone" }
      : effort !== undefined
        ? { kind: "effort", minutes: effort }
        : { kind: "days", days },
    calendar: "project",
    start: null,
    finish: null,
    notBefore: null,
    deadline: null,
    actualStart: null,
    actualFinish: null,
    cancelled: false,
    ...rest,
  };
}

/** «A>B», «A>B SS+2», «A>B FS-1», «A>B FS+2c» (calendar days). Its id is the pair. */
export function link(text: string): Dependency {
  const [, from, to, type = "FS", lag = "0", days] =
    /^(\w+)>(\w+)(?: (FS|SS|FF|SF)([+-]\d+)?(c)?)?$/.exec(text)!;
  return {
    id: `${from}>${to}`,
    from,
    to,
    type: type as Dependency["type"],
    lag: Number(lag),
    lagUnit: days ? "calendar" : "working",
  };
}

export type Options = {
  levels?: CalendarLevel[];
  people?: Record<string, CalendarLevel[]>;
  status?: string;
  start?: string;
};

export function plan(items: Case[], links: string[] = [], options: Options = {}): PlanInput {
  const project = compileCalendar(options.levels ?? [INSTANCE], RANGE)!;
  const calendars = new Map<string, CompiledCalendar>([["project", project]]);
  for (const [name, levels] of Object.entries(options.people ?? {}))
    calendars.set(name, compileCalendar(levels, RANGE, { within: project })!);
  return {
    projectStart: options.start ?? "2027-01-04",
    statusDate: options.status ?? null,
    calendars,
    items: items.map(item),
    dependencies: links.map(link),
  };
}
