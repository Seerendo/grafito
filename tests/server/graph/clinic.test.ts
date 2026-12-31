import assert from "node:assert/strict";
import { test } from "node:test";
import { clinicNode, kinOps } from "../../../src/server/graph/clinic-sync.ts";

/** Who is whose, as it is written into Grafeno. */

test("somebody and their parents: only ids, in place of what there was", () => {
  const ops = kinOps("hija", [
    { person: "hija", kind: "father", relative: "padre" },
    { person: "hija", kind: "mother", relative: "madre" },
  ]);
  assert.deepEqual(
    ops.map((one) => one.op),
    [
      "upsert_node",
      "delete_edges_from",
      "upsert_node",
      "create_edge",
      "upsert_node",
      "create_edge",
    ],
  );
  assert.deepEqual(ops[3], {
    op: "create_edge",
    edge: { from: clinicNode("hija"), label: "father", to: clinicNode("padre"), props: {} },
  });
  assert.deepEqual(ops[2], {
    op: "upsert_node",
    node: { id: clinicNode("padre"), labels: ["ClinicPerson"], props: { gid: "padre" } },
  });
  assert.equal(kinOps("sola", []).length, 2);
});
