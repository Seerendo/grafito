import assert from "node:assert/strict";
import { test } from "node:test";
import {
  joined,
  parseCenter,
  standsOut,
  type Around,
  type AroundNode,
} from "../../../src/domain/projects/around.ts";

const node = (key: string, more: Partial<AroundNode> = {}): AroundNode => {
  const [kind, id] = key.split(":") as [AroundNode["kind"], string];
  return { key, kind, id, name: id, ...more };
};
const pack = (id: string, projectId: string, more: Partial<AroundNode> = {}) =>
  node(`package:${id}`, { projectId, assigned: true, ...more });
const edge = (from: string, label: string, to: string) => ({ from, label, to });

const seen: Around = {
  nodes: [
    node("project:p"),
    node("project:q"),
    node("person:ana"),
    node("person:blas"),
    node("team:web"),
    node("team:redes"),
    pack("a", "p"),
    pack("b", "p", { blocked: true }),
    pack("c", "q", { assigned: false }),
    pack("d", "p", { closed: true, assigned: false, blocked: true }),
  ],
  edges: [
    edge("package:a", "assigned_to", "person:ana"),
    edge("package:a", "responsible", "person:ana"),
    edge("package:b", "assigned_to", "person:ana"),
    edge("package:c", "responsible", "person:blas"),
    edge("package:c", "reviews", "person:ana"),
    edge("package:d", "assigned_to", "person:blas"),
    edge("package:a", "for_team", "team:web"),
    edge("package:b", "for_team", "team:web"),
    edge("package:c", "for_team", "team:redes"),
    edge("package:b", "depends_on", "package:c"),
    edge("package:c", "blocks", "package:a"),
    edge("package:a", "depends_on", "package:b"),
  ],
};

test("what stands out, only of what is open", () => {
  const out = standsOut(seen);
  assert.deepEqual(out.unassigned, ["package:c"]);
  assert.deepEqual(out.blocked, ["package:b"]);
  // One is counted once, though they have it to do and in charge.
  assert.deepEqual(out.loaded, [
    { key: "person:ana", count: 2 },
    { key: "person:blas", count: 1 },
  ]);
  // Who waits is the one that depends, and the one that is blocked.
  assert.deepEqual(out.teams, [
    { from: "team:web", to: "team:redes", packages: ["package:b", "package:a"] },
  ]);
  assert.deepEqual(out.projects, [{ a: "project:p", b: "project:q", ties: 2 }]);
  assert.deepEqual(out.meeting, [{ key: "person:ana", projects: ["project:p", "project:q"] }]);
});

test("what is not there is not named", () => {
  const less = { ...seen, nodes: seen.nodes.filter((one) => one.key !== "team:redes") };
  assert.deepEqual(standsOut(less).teams, []);
  assert.deepEqual(standsOut({ nodes: [], edges: seen.edges }).loaded, []);
});

test("two together have each thing once", () => {
  const both = joined(seen, seen);
  assert.equal(both.nodes.length, seen.nodes.length);
  assert.equal(both.edges.length, seen.edges.length);
});

test("the middle is a kind and an id", () => {
  assert.deepEqual(parseCenter("person:a:b"), { kind: "person", id: "a:b" });
  for (const bad of ["", "person", "person:", "document:x", `team:${"x".repeat(81)}`])
    assert.equal(parseCenter(bad), null, bad);
});
