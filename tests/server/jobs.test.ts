import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { claimJob, releaseHeldJobs, withJob } from "../../src/server/jobs.ts";

/** A pass is of one process at a time, and one that stops halfway does not hold the next one. */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;
await db.exec("create table app_setting (key text primary key, value text not null)");
beforeEach(() => db.exec("delete from app_setting"));
after(() => db.close());

const none = async () => {};
const pause = () => {
  let go = () => {};
  const until = new Promise<void>((resolve) => (go = resolve));
  return { until, go };
};

test("one at a time, and free again at its end, also when it fails", async () => {
  const { until, go } = pause();
  let inside = () => {};
  const started = new Promise<void>((resolve) => (inside = resolve));
  const first = withJob(sql, "copy", 60_000, async () => {
    inside();
    await until;
  });
  await started;
  assert.equal(await withJob(sql, "copy", 60_000, none), false);
  go();
  assert.equal(await first, true);
  await assert.rejects(
    withJob(sql, "copy", 60_000, () => Promise.reject(new Error("no"))),
    /no/,
  );
  assert.equal(await withJob(sql, "copy", 60_000, none), true);
});

test("a process that stops halfway leaves its turn to the next one", async () => {
  const { until, go } = pause();
  let inside = () => {};
  const started = new Promise<void>((resolve) => (inside = resolve));
  const cut = withJob(sql, "copy", 60_000, async () => {
    inside();
    await until;
  });
  await started;
  await releaseHeldJobs();
  assert.equal(await claimJob(sql, "copy", 90_000), true, "the next one does not wait");
  // The one that was cut ends late: the turn is no longer its own.
  go();
  await cut;
  assert.equal(await claimJob(sql, "copy", 60_000), false, "it is still of the next one");
});
