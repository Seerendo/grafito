/**
 * How long a revision waits before the indexing mark moves to it. A revision is reserved before
 * its document is written, so a pass can read a revision while an earlier one is still being
 * saved; until the mark moves, every pass looks again above it and finds that document.
 */
export const SETTLE_MS = 60_000;

export type IndexMark = {
  /** Every document at or below this revision is indexed. */
  rev: number;
  /** The revision the mark moves to next, and when it was seen; null when there is none. */
  settleRev: number | null;
  settleAt: number;
  /** The last revision read. */
  readRev: number;
};

/**
 * The mark after a pass that read the changes above `mark.rev` at `askedAt` and handled all of
 * them up to `reached`.
 */
export function nextMark(mark: IndexMark, reached: number, askedAt: number): IndexMark {
  const next = { ...mark, readRev: Math.max(mark.readRev, reached) };
  if (
    next.settleRev !== null &&
    reached >= next.settleRev &&
    askedAt - next.settleAt >= SETTLE_MS
  ) {
    next.rev = Math.max(next.rev, next.settleRev);
    next.settleRev = null;
  }
  if (next.settleRev === null && reached > next.rev) {
    next.settleRev = reached;
    next.settleAt = askedAt;
  }
  return next;
}
