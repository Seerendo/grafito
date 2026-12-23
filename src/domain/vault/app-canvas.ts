/**
 * The canvas of a page of an application: the surface its components are put on, wherever one
 * wants. Across it is measured in columns, so it is as wide as the window; down, in rows of a
 * fixed height. Relative imports permit direct Node tests.
 */

export const CANVAS_COLUMNS = 48;
/** Pixels of a row. */
export const CANVAS_ROW = 16;
export const MIN_SPOT = { w: 4, h: 3 };
const MAX_DOWN = 4000;
const MAX_HIGH = 200;

export const CANVAS_COLORS = [
  "none",
  "surface",
  "blue",
  "orange",
  "green",
  "yellow",
  "pink",
  "violet",
  "red",
] as const;
export type CanvasColor = (typeof CANVAS_COLORS)[number];
export const CANVAS_PATTERNS = ["none", "dots", "squares", "lines", "fade"] as const;
export type CanvasPattern = (typeof CANVAS_PATTERNS)[number];
export type Canvas = { color: CanvasColor; pattern: CanvasPattern };
export const PLAIN_CANVAS: Canvas = { color: "none", pattern: "none" };

/** Where a component is, and how large. */
export type Spot = { x: number; y: number; w: number; h: number };

export function cleanCanvas(value: unknown): Canvas | null {
  if (!value || typeof value !== "object") return null;
  const { color, pattern } = value as Record<string, unknown>;
  return {
    color: CANVAS_COLORS.includes(color as CanvasColor) ? (color as CanvasColor) : "none",
    pattern: CANVAS_PATTERNS.includes(pattern as CanvasPattern)
      ? (pattern as CanvasPattern)
      : "none",
  };
}

const between = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, Math.round(value)));

/** The same place without leaving the canvas. */
export function within({ x, y, w, h }: Spot): Spot {
  const wide = between(w, MIN_SPOT.w, CANVAS_COLUMNS);
  return {
    x: between(x, 0, CANVAS_COLUMNS - wide),
    y: between(y, 0, MAX_DOWN),
    w: wide,
    h: between(h, MIN_SPOT.h, MAX_HIGH),
  };
}

export function cleanSpot(value: unknown): Spot | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, w, h } = value as Record<string, unknown>;
  return [x, y, w, h].every((one) => typeof one === "number" && Number.isFinite(one))
    ? within({ x, y, w, h } as Spot)
    : null;
}

const touch = (a: Spot, b: Spot) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const bottomOf = (spots: readonly Spot[]): number =>
  spots.reduce((most, spot) => Math.max(most, spot.y + spot.h), 0);

/** The highest place where something of that size covers nothing, and the leftmost of those. */
export function freeSpot(taken: readonly Spot[], size: { w: number; h: number }): Spot {
  const { w, h } = within({ x: 0, y: 0, ...size });
  // It only fits first where something ends.
  const downs = [...new Set([0, ...taken.map((spot) => spot.y + spot.h)])].sort((a, b) => a - b);
  const across = [...new Set([0, ...taken.map((spot) => spot.x + spot.w)])].sort((a, b) => a - b);
  for (const y of downs)
    for (const x of across) {
      const spot = { x, y, w, h };
      if (x + w <= CANVAS_COLUMNS && !taken.some((other) => touch(spot, other))) return spot;
    }
  return { x: 0, y: bottomOf(taken), w, h };
}

/** One after another in lines, as text is written: how cards were before they had a canvas. */
export function inLines(sizes: readonly { w: number; h: number }[], from = 0): Spot[] {
  let [x, y, high] = [0, from, 0];
  return sizes.map((size) => {
    const { w, h } = within({ x: 0, y: 0, ...size });
    if (x + w > CANVAS_COLUMNS) [x, y, high] = [0, y + high, 0];
    const spot = { x, y, w, h };
    x += w;
    high = Math.max(high, h);
    return spot;
  });
}
