/** Where a floating list or panel goes so that all of it stays on the screen. */

type Rect = { top: number; bottom: number; left: number };
type Size = { width: number; height: number };
export type Placement = { top: number; left: number; maxHeight: number };

const MARGIN = 8;
const GAP = 4;

/**
 * Under its anchor when it fits there or there is more room than above; else above it, touching
 * it. It never passes the edges, and is as tall as the side it is on allows.
 */
export function placePopover(anchor: Rect, box: Size, screen: Size): Placement {
  const below = screen.height - MARGIN - (anchor.bottom + GAP);
  const above = anchor.top - GAP - MARGIN;
  const under = box.height <= below || below >= above;
  const maxHeight = Math.max(0, under ? below : above);
  const height = Math.min(box.height, maxHeight);
  return {
    top: under ? anchor.bottom + GAP : anchor.top - GAP - height,
    left: Math.max(MARGIN, Math.min(anchor.left, screen.width - box.width - MARGIN)),
    maxHeight,
  };
}
