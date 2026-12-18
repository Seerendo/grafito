import assert from "node:assert/strict";
import { test } from "node:test";
import { nextMark, SETTLE_MS, type IndexMark } from "../../src/server/index/mark.ts";

const START: IndexMark = { rev: -1, settleRev: null, settleAt: 0, readRev: -1 };

test("the mark stays below a revision just read, so a document saved late is still seen", () => {
  const read = nextMark(START, 10, 1_000);
  assert.deepEqual(read, { rev: -1, settleRev: 10, settleAt: 1_000, readRev: 10 });
  assert.equal(nextMark(read, 10, 1_000 + SETTLE_MS - 1).rev, -1);
  const settled = nextMark(read, 10, 1_000 + SETTLE_MS);
  assert.equal(settled.rev, 10);
  assert.equal(settled.settleRev, null, "nothing else to wait for");
});

test("under constant writes the mark keeps moving, a minute behind", () => {
  let mark = START;
  for (let second = 0; second <= 600; second += 1) {
    mark = nextMark(mark, second, second * 1_000);
    assert.ok(mark.rev <= Math.max(-1, second - SETTLE_MS / 1_000), `at ${second}: ${mark.rev}`);
  }
  assert.ok(mark.rev >= 600 - (2 * SETTLE_MS) / 1_000 - 1, `left behind: ${mark.rev}`);
  assert.equal(mark.readRev, 600);
});

test("the mark never passes work left over in a cut batch", () => {
  const read = nextMark(START, 10, 0);
  const cut = nextMark(read, 4, SETTLE_MS * 2);
  assert.equal(cut.rev, -1);
  assert.equal(cut.settleRev, 10);
  assert.equal(nextMark(cut, 10, SETTLE_MS * 2 + 1).rev, 10);
});
