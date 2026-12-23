import assert from "node:assert/strict";
import { test } from "node:test";
import { nextSettleMark, SETTLE_MS, startMark } from "../../../src/app/vault/settle-mark.ts";

test("the mark waits before moving to a revision, and then moves to it", () => {
  let mark = nextSettleMark(startMark(3), 7, 1000);
  assert.equal(mark.rev, 3);
  mark = nextSettleMark(mark, 9, 1000 + SETTLE_MS - 1);
  assert.equal(mark.rev, 3, "still settling");
  mark = nextSettleMark(mark, 9, 1000 + SETTLE_MS);
  assert.equal(mark.rev, 7, "the one that waited, not the one just read");
  mark = nextSettleMark(mark, 9, 1000 + 2 * SETTLE_MS);
  assert.equal(mark.rev, 9);
  assert.equal(
    nextSettleMark(mark, 9, 1000 + 9 * SETTLE_MS).next,
    null,
    "nothing left to wait for",
  );
});

test("a clock set back does not hold the mark for as long as it went back", () => {
  let mark = nextSettleMark(startMark(0), 5, 10_000_000);
  mark = nextSettleMark(mark, 5, 1000);
  assert.equal(nextSettleMark(mark, 5, 1000 + SETTLE_MS).rev, 5);
});
