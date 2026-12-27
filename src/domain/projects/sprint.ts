import { addDays, dayNumber } from "../calendar/time.ts";

/**
 * What a sprint had left at the end of each day, and how much a team finishes. Points are of the
 * team: they are never turned into hours nor told by person.
 */

export const UNITS = ["points", "packages", "minutes"] as const;
export type Unit = (typeof UNITS)[number];

/** How a sprint is: what is in it, without what is cancelled, and what is done of it. */
export type Figures = {
  packages: number;
  packagesDone: number;
  points: number;
  pointsDone: number;
  /** The estimated effort, and what is left of it. */
  minutes: number;
  minutesLeft: number;
};
export type DayFigures = Figures & { day: string };

export const scopeOf = (figures: Figures, unit: Unit): number => figures[unit];
export const leftOf = (figures: Figures, unit: Unit): number =>
  unit === "minutes"
    ? figures.minutesLeft
    : unit === "points"
      ? figures.points - figures.pointsDone
      : figures.packages - figures.packagesDone;
export const doneOf = (figures: Figures, unit: Unit): number =>
  Math.max(0, scopeOf(figures, unit) - leftOf(figures, unit));

export type BurnDay = {
  day: string;
  /** An even pace over the days that are worked, from what there was at first. */
  ideal: number | null;
  /** Null: nobody wrote down how that day ended, or it has not come. */
  left: number | null;
  scope: number | null;
  done: number | null;
  /** It is over and nothing was written down: it is a gap, not a zero. */
  gap: boolean;
};

/** A year of days: a sprint is never longer. */
export const MOST_DAYS = 366;

export function burnOf(
  range: { from: string; to: string },
  photos: readonly DayFigures[],
  unit: Unit,
  { today, worked }: { today: string; worked: readonly boolean[] },
): BurnDay[] {
  const days = Math.min(MOST_DAYS, dayNumber(range.to) - dayNumber(range.from) + 1);
  const by = new Map(photos.map((photo) => [photo.day, photo]));
  const first = photos.length
    ? scopeOf(
        photos.reduce((a, b) => (a.day <= b.day ? a : b)),
        unit,
      )
    : null;
  // Without a calendar, or with none of its days worked, they all count.
  const counts = Array.from({ length: days }, (_, index) => worked[index] ?? true);
  const all = counts.filter(Boolean).length || days;
  const even = counts.some(Boolean);
  let gone = 0;
  return Array.from({ length: days }, (_, index) => {
    const day = addDays(range.from, index);
    if (!even || counts[index]) gone += 1;
    const photo = by.get(day);
    return {
      day,
      ideal: first === null ? null : Math.max(0, first * (1 - gone / all)),
      left: photo ? leftOf(photo, unit) : null,
      scope: photo ? scopeOf(photo, unit) : null,
      done: photo ? doneOf(photo, unit) : null,
      gap: !photo && day < today,
    };
  });
}

/** Of how many sprints it is the mean: with more, it tells of a team that is no longer the same. */
export const LAST = 3;
export type Velocity = { sprints: number; points: number; packages: number };

/** What the team finished in its last sprints, on average; the most recent first. */
export function velocityOf(ended: readonly Figures[]): Velocity | null {
  const last = ended.slice(0, LAST);
  if (!last.length) return null;
  const mean = (of: (figures: Figures) => number) =>
    Math.round((last.reduce((sum, one) => sum + of(one), 0) / last.length) * 10) / 10;
  return {
    sprints: last.length,
    points: mean((one) => one.pointsDone),
    packages: mean((one) => one.packagesDone),
  };
}
