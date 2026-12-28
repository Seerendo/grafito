/** What of a drawing is in sight: a point in the middle, and how big a unit is on the screen. */

export type Spot = { x: number; y: number };
export type Limits = { left: number; right: number; top: number; bottom: number };
export type Size = { width: number; height: number };
export type Seen = Spot & { scale: number };

const MOST = 4;
/** What is small is not blown up. */
const BIGGEST_WHOLE = 1.4;

/** Half of a big thing of a drawing. */
const HALF = { width: 90, height: 40 };

const held = (at: number, low: number, high: number, span: number) =>
  high - low <= span ? (low + high) / 2 : Math.max(low + span / 2, Math.min(high - span / 2, at));

/** The drawing never goes out of the window that shows it. */
export function kept({ x, y, scale }: Seen, limits: Limits, size: Size): Seen {
  return {
    x: held(x, limits.left, limits.right, size.width / scale),
    y: held(y, limits.top, limits.bottom, size.height / scale),
    scale,
  };
}

/** All of it, as big as it fits in both directions. */
export function wholeOf(limits: Limits, size: Size): Seen {
  const [width, height] = [limits.right - limits.left, limits.bottom - limits.top];
  const scale = Math.min(size.width / width, size.height / height, BIGGEST_WHOLE);
  return { x: (limits.left + limits.right) / 2, y: (limits.top + limits.bottom) / 2, scale };
}

/** How it opens: all of it if it can be read, or else what matters, at a size that can. */
export function opening(limits: Limits, size: Size, focus: Spot, legible: number): Seen {
  const whole = wholeOf(limits, size);
  return whole.scale >= legible ? whole : kept({ ...focus, scale: legible }, limits, size);
}

export const isSeen = (at: Spot, seen: Seen, size: Size, margin = 0) =>
  Math.abs(at.x - seen.x) * seen.scale <= size.width / 2 - margin &&
  Math.abs(at.y - seen.y) * seen.scale <= size.height / 2 - margin;

/**
 * Bigger or smaller around what one looks at: what is chosen if it is in sight, or else what is
 * nearest to the middle. That point stays where it is, so it never ends in an empty corner.
 */
export function zoomed(
  seen: Seen,
  by: number,
  limits: Limits,
  size: Size,
  focus: Spot,
  points: readonly Spot[],
): Seen {
  const least = Math.min(0.3, wholeOf(limits, size).scale);
  const scale = Math.max(least, Math.min(MOST, seen.scale * by));
  const far = (at: Spot) => (at.x - seen.x) ** 2 + (at.y - seen.y) ** 2;
  const at = isSeen(focus, seen, size)
    ? focus
    : points.reduce<Spot>((best, one) => (far(one) < far(best) ? one : best), points[0] ?? focus);
  const back = seen.scale / scale;
  // Away from the edge, by about half of what is drawn there: it is seen whole.
  const near = (middle: number, spot: number, span: number, half: number) => {
    const most = Math.max(0, span / scale / 2 - half);
    return Math.max(spot - most, Math.min(spot + most, middle));
  };
  return kept(
    {
      x: near(at.x + (seen.x - at.x) * back, at.x, size.width, HALF.width),
      y: near(at.y + (seen.y - at.y) * back, at.y, size.height, HALF.height),
      scale,
    },
    limits,
    size,
  );
}
