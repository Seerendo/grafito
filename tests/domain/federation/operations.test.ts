import assert from "node:assert/strict";
import { test } from "node:test";
import { CAPABILITIES, isCapability } from "../../../src/domain/federation/capabilities.ts";
import {
  alwaysApproved,
  ENDED,
  follows,
  operation,
  OPERATION_STATES,
  OPERATIONS,
  type NodeState,
  type OperationName,
} from "../../../src/domain/federation/operations.ts";

const NAMES = Object.keys(OPERATIONS) as OperationName[];

test("each operation reads or changes what its capability says", () => {
  for (const name of NAMES) {
    const { kind, capability } = OPERATIONS[name];
    assert.ok(isCapability(capability), name);
    assert.equal(capability.endsWith(".read"), kind === "query", name);
  }
});

test("no capability of reading asks for approval, and what destroys always does", () => {
  for (const name of NAMES) {
    const item = operation(name)!;
    if (item.kind === "query") assert.equal(alwaysApproved(name), false, name);
    if (name.endsWith(".delete")) assert.ok(item.destructive && alwaysApproved(name), name);
    if (CAPABILITIES[item.capability].approval === "always") assert.ok(alwaysApproved(name), name);
  }
});

test("what is not in the registry does not exist", () => {
  for (const name of ["toString", "__proto__", "constructor", "users", ""])
    assert.equal(operation(name), null);
});

test("an end is an end, and an answer that comes late changes nothing", () => {
  const told = OPERATION_STATES.slice(2) as NodeState[];
  for (const end of ENDED) for (const to of told) assert.equal(follows(end, to), false);
  assert.equal(follows("running", "acknowledged"), false);
  assert.equal(follows("running", "succeeded"), true);
  assert.equal(follows("dispatched", "awaiting_approval"), true);
  // Nobody knew, and the node tells later.
  assert.equal(follows("unknown", "succeeded"), true);
  assert.equal(follows("running", "unknown"), true);
});

test("what a node says is cut before it is shown", () => {
  const read = operation("roles.list")!.output.parse({
    rows: [{ id: "r", name: "x".repeat(5000), people: -1 }],
  }) as { rows: { name: string; people: number | null }[] };
  assert.equal(read.rows[0]!.name.length, 80);
  assert.equal(read.rows[0]!.people, null);
  const many = { rows: Array.from({ length: 101 }, (_, id) => ({ id: `${id}` })) };
  assert.equal(operation("roles.list")!.output.safeParse(many).success, false);
});
