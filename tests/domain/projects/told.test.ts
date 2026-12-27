import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTICE_KINDS } from "../../../src/domain/notices.ts";
import { choicesFrom, classOf, WORK_NOTICES } from "../../../src/domain/projects/told.ts";

test("every notice of the work is in a class, but the one of a rule that stopped", () => {
  for (const kind of NOTICE_KINDS)
    if (kind.startsWith("work-") && kind !== "work-rule-paused") assert.ok(classOf(kind), kind);
  assert.equal(classOf("work-rule-paused"), null);
  assert.equal(classOf("share"), null);
});

test("what was not chosen rings the bell and sends no mail", () => {
  const choices = choicesFrom([
    { kind: "state", bell: false, mail: "daily" },
    { kind: "due", bell: true, mail: "pigeon" },
    { kind: "gone", bell: false, mail: "now" },
  ]);
  assert.deepEqual(Object.keys(choices).sort(), [...WORK_NOTICES].sort());
  assert.deepEqual(choices.state, { bell: false, mail: "daily" });
  assert.deepEqual(choices.due, { bell: true, mail: "none" });
  assert.deepEqual(choices.assigned, { bell: true, mail: "none" });
});
