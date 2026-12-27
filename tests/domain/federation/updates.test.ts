import assert from "node:assert/strict";
import { test } from "node:test";
import { alwaysApproved, OPERATIONS } from "../../../src/domain/federation/operations.ts";
import { heartbeatSchema } from "../../../src/domain/federation/trust-messages.ts";
import {
  checksOf,
  compareVersions,
  DAY_MS,
  planState,
  toTell,
  newestRelease,
} from "../../../src/domain/federation/updates.ts";

const NOW = Date.UTC(2027, 0, 10, 12);
const HOUR = 3_600_000;

test("versions are compared by their numbers", () => {
  assert.ok(compareVersions("0.2.0", "0.1.1") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
  assert.ok(compareVersions("1.0.0", "0.99.99") > 0);
  assert.equal(compareVersions("0.2.0", "0.2.0-rc1"), 0);
  assert.ok(compareVersions("", "0.0.1") < 0);
});

test("a request is three fields and no more", () => {
  const { input } = OPERATIONS["updates.request"];
  const good = { version: "0.2.0", before: NOW, urgent: false };
  assert.ok(input.safeParse(good).success);
  for (const bad of [
    { ...good, version: "0.2" },
    { ...good, version: "latest" },
    { ...good, version: "0.2.0; rm -rf /" },
    { ...good, version: "0.2.0\n" },
    { ...good, before: "mañana" },
    { ...good, before: -1 },
    { ...good, urgent: "yes" },
    { ...good, message: "Run this" },
    { ...good, digest: "sha256:00" },
    { ...good, at: NOW },
    { ...good, by: "Ana" },
  ])
    assert.equal(input.safeParse(bad).success, false, JSON.stringify(bad));
  assert.equal(alwaysApproved("updates.request"), true);
});

test("the plan is late when its hour goes by, and everybody is told from the day before", () => {
  assert.equal(planState("planned", NOW + 1, NOW), "planned");
  assert.equal(planState("planned", NOW, NOW), "late");
  assert.equal(planState("done", NOW - 1, NOW), "done");
  assert.equal(planState("dropped", NOW - 1, NOW), "dropped");
  const at = NOW + 2 * DAY_MS;
  assert.equal(toTell(at, NOW), null);
  assert.equal(toTell(at, at - DAY_MS), at);
  assert.equal(toTell(at, at + HOUR / 2), at);
  assert.equal(toTell(at, at + HOUR), null);
});

test("what is not known before an update is not taken for good", () => {
  const nothing = { database: null, files: null, check: null, space: null, calls: null };
  assert.deepEqual(
    checksOf(nothing, NOW).map((item) => item.ok),
    [null, null, null, null, null],
  );
  const good = checksOf(
    {
      database: { okAt: NOW - HOUR },
      files: { okAt: NOW - HOUR },
      check: { at: NOW - HOUR, ok: true },
      space: { total: 100, used: 89 },
      calls: 0,
    },
    NOW,
  );
  assert.ok(good.every((item) => item.ok === true));
  const bad = checksOf(
    {
      database: { okAt: NOW - 25 * HOUR },
      files: { okAt: null },
      check: { at: NOW, ok: false },
      space: { total: 100, used: 90 },
      calls: 1,
    },
    NOW,
  );
  assert.ok(bad.every((item) => item.ok === false));
});

test("of what GitHub answers, only a number and a date of a release that is out", () => {
  const good = {
    tag_name: "v0.2.0",
    published_at: "2027-01-12T10:00:00Z",
    draft: false,
    prerelease: false,
    body: "<script>",
  };
  assert.deepEqual(newestRelease(good), { version: "0.2.0", at: Date.UTC(2027, 0, 12, 10) });
  for (const wrong of [
    { tag_name: "0.2.0" },
    { tag_name: "v0.2.0-rc1" },
    { tag_name: "v0.2.0; reboot" },
    { tag_name: undefined },
    { published_at: "soon" },
    { published_at: null },
    { draft: true },
    { prerelease: true },
  ])
    assert.equal(newestRelease({ ...good, ...wrong }), null, JSON.stringify(wrong));
  for (const other of [null, "v0.2.0", [good], {}]) assert.equal(newestRelease(other), null);
});

test("a heartbeat with a plan that is not understood goes on without it", () => {
  const beat = { name: "", software: "", paused: false, delegation: [], continuity: null };
  const read = heartbeatSchema.parse({
    ...beat,
    data: "<b>0102</b>",
    update: { version: "0.2.0", at: NOW, state: "exploded" },
  });
  assert.deepEqual([read.data, read.update], [undefined, undefined]);
  assert.equal(heartbeatSchema.parse(beat).update, undefined);
});
