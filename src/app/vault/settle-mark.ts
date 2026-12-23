/**
 * Where a browser reads the changes of its vault from. The server reserves a revision before it
 * writes what changed under it, so a pull can read a revision while an earlier one is still being
 * written; starting the next pull after it would leave those changes out for good. The mark stays
 * on a revision until it has been known for a while, as the indexer's does (server/index/mark.ts).
 */

/** How long a write may take after reserving its revision. */
export const SETTLE_MS = 30_000;

export type SettleMark = {
  /** Everything at or below this revision was read. */
  rev: number;
  /** The revision the mark moves to next, and when it was first read; null when there is none. */
  next: number | null;
  at: number;
};

export function startMark(rev: number): SettleMark {
  return { rev, next: null, at: 0 };
}

/** The mark after a pull asked at `askedAt` that read everything written up to `reached`. */
export function nextSettleMark(mark: SettleMark, reached: number, askedAt: number): SettleMark {
  let { rev, next, at } = mark;
  // A clock set back starts the wait again.
  if (next !== null && askedAt < at) at = askedAt;
  if (next !== null && reached >= next && askedAt - at >= SETTLE_MS) {
    rev = Math.max(rev, next);
    next = null;
  }
  if (next === null && reached > rev) {
    next = reached;
    at = askedAt;
  }
  return { rev, next, at };
}
