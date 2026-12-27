import assert from "node:assert/strict";
import { test } from "node:test";
import { hookAnswer, hookUrlProblem, shownUrl } from "../../../src/domain/projects/hooks.ts";

test("an address is https and carries no password", () => {
  assert.equal(hookUrlProblem("https://casa.test/a?b=1"), null);
  for (const bad of [
    "casa.test",
    "http://casa.test/",
    "ftp://casa.test/",
    "https://ana:clave@casa.test/",
    `https://casa.test/${"a".repeat(1000)}`,
  ])
    assert.ok(hookUrlProblem(bad), bad);
});

test("what follows the server may be a key, and is not shown", () => {
  assert.equal(shownUrl("https://casa.test:8443/hook/T0K3N?key=1"), "https://casa.test:8443/…");
  assert.equal(shownUrl("https://casa.test"), "https://casa.test");
});

test("what is made of an answer: a redirect is not followed and counts as a failure", () => {
  assert.deepEqual([200, 204, 301, 404, 410, 500].map(hookAnswer), [
    "sent",
    "sent",
    "again",
    "again",
    "gone",
    "again",
  ]);
});
