import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRetention, retentionCutoff, sweepEvery } from "../../src/domain/retention.ts";

/** File retention: when untouched documents expire, from minutes to years. */

const now = Date.UTC(2026, 11, 1, 12, 0, 0);

test("the cutoff of each unit; never expires nothing", () => {
  assert.equal(retentionCutoff({ amount: 0, unit: "never", scope: "files" }, now), null);
  assert.equal(
    retentionCutoff({ amount: 5, unit: "minutes", scope: "files" }, now),
    now - 5 * 60_000,
  );
  assert.equal(
    retentionCutoff({ amount: 2, unit: "hours", scope: "files" }, now),
    now - 2 * 3_600_000,
  );
  assert.equal(
    retentionCutoff({ amount: 30, unit: "days", scope: "all" }, now),
    now - 30 * 86_400_000,
  );
  // Months and years follow the calendar.
  assert.equal(
    retentionCutoff({ amount: 3, unit: "months", scope: "files" }, now),
    Date.UTC(2026, 8, 1, 12),
  );
  assert.equal(
    retentionCutoff({ amount: 1, unit: "years", scope: "files" }, now),
    Date.UTC(2025, 11, 1, 12),
  );
});

test("only sensible policies are accepted", () => {
  assert.deepEqual(parseRetention({ amount: 6, unit: "months", scope: "all" }), {
    amount: 6,
    unit: "months",
    scope: "all",
  });
  assert.deepEqual(parseRetention({ amount: 99, unit: "never", scope: "files" }), {
    amount: 0,
    unit: "never",
    scope: "files",
  });
  assert.equal(parseRetention({ amount: 0, unit: "days", scope: "files" }), null);
  assert.equal(parseRetention({ amount: 1.5, unit: "days", scope: "files" }), null);
  assert.equal(parseRetention({ amount: 1, unit: "weeks", scope: "files" }), null);
  assert.equal(parseRetention({ amount: 1, unit: "days", scope: "everything" }), null);
  assert.equal(parseRetention(null), null);
  assert.equal(sweepEvery({ amount: 5, unit: "minutes", scope: "files" }), 60_000);
  assert.equal(sweepEvery({ amount: 1, unit: "years", scope: "files" }), 600_000);
});
