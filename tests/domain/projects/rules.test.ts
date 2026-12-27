import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asksWhoReads,
  chainStops,
  firedBy,
  readRule,
  ruleSchema,
  waitAfter,
} from "../../../src/domain/projects/rules.ts";

const event = (kind: string, fields: string[] = [], statusId = "new") => ({
  kind,
  fields,
  statusId,
});

test("what sets a rule off", () => {
  assert.ok(firedBy({ on: "created" }, event("created")));
  assert.ok(!firedBy({ on: "created" }, event("updated")));
  const dates = { on: "changed", fields: ["deadline"] } as const;
  assert.ok(firedBy({ ...dates, fields: [...dates.fields] }, event("planned", ["deadline"])));
  assert.ok(!firedBy({ on: "changed", fields: ["deadline"] }, event("updated", ["title"])));
  assert.ok(firedBy({ on: "changed", fields: [] }, event("moved-state", ["statusId"])));
  assert.ok(!firedBy({ on: "changed", fields: [] }, event("created", ["title"])));
  assert.ok(!firedBy({ on: "changed", fields: [] }, event("commented")));
  assert.ok(firedBy({ on: "moved", to: ["done"] }, event("moved-state", ["statusId"], "done")));
  assert.ok(!firedBy({ on: "moved", to: ["done"] }, event("moved-state", ["statusId"], "open")));
  assert.ok(firedBy({ on: "moved", to: [] }, event("moved-state")));
  assert.ok(!firedBy({ on: "due", days: 0 }, event("updated")), "dates do not come by a change");
});

test("a chain has no circles and an end", () => {
  assert.equal(chainStops("a", []), null);
  assert.equal(chainStops("a", ["b", "a"]), "loop");
  assert.equal(chainStops("a", ["b", "c", "d", "e"]), null);
  assert.equal(chainStops("a", ["b", "c", "d", "e", "f"]), "long");
});

test("only what is in the list, and nothing that runs", () => {
  const rule = {
    trigger: { on: "created" },
    where: [],
    actions: [{ do: "comment", text: "Hola" }],
  };
  assert.ok(readRule(rule));
  for (const bad of [
    { ...rule, actions: [] },
    { ...rule, actions: [{ do: "script", text: "1" }] },
    { ...rule, actions: [{ do: "comment", text: "Hola", sql: "select 1" }] },
    { ...rule, trigger: { on: "weekly", days: [] } },
    { ...rule, more: 1 },
  ])
    assert.equal(ruleSchema.safeParse(bad).success, false);
});

test("a rule has no «me», and waits longer each time", () => {
  assert.ok(asksWhoReads({ field: "assigneeId", op: "is", value: "me" }));
  assert.ok(asksWhoReads({ field: "assigneeId", op: "is", value: ["x", "me"] }));
  assert.ok(asksWhoReads({ field: "toApprove", op: "is", value: true }));
  assert.ok(!asksWhoReads({ field: "title", op: "has", value: "mejora" }));
  assert.deepEqual([1, 2, 3].map(waitAfter), [60_000, 240_000, 960_000]);
});
