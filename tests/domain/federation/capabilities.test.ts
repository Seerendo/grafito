import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  aboveCeiling,
  CAPABILITIES,
  type Capability,
  isCapability,
  limitable,
  reachable,
} from "../../../src/domain/federation/capabilities.ts";

/** Every permission of Grafito, decided one by one: a new one must be added here. */
const OUT_OF_REACH = [
  "admin.access",
  "ai.manage",
  "ai.use",
  "auth.manage",
  "clinic.appoint",
  "clinic.manage",
  "clinic.nurse",
  "clinic.practise",
  "clinic.register",
  "clinic.supervise",
  "clinic.use",
  "mail.manage",
  "mailbox.manage",
  "monitor.view",
  "orgs.manage",
  "plugins.manage",
  "projects.admin",
  "resources.manage",
  "resources.view",
  "roles.manage",
  "security.manage",
  "session.manage",
  "sources.manage",
  "space.manage",
  "stock.manage",
  "stock.move",
  "stock.use",
  "users.create",
  "users.delete",
  "users.update",
  "vault.read",
  "vault.write",
];

test("every permission the migrations create is within reach or listed as out of it", () => {
  const found = new Set<string>();
  for (const name of readdirSync("migrations").filter((item) => item.endsWith(".sql")))
    for (const [, key] of readFileSync(`migrations/${name}`, "utf8").matchAll(
      /\(\s*'([a-z]+\.[a-z]+)'/g,
    ))
      found.add(key!);
  assert.ok(found.size > 30);
  assert.deepEqual([...found].filter((key) => !reachable(key)).sort(), OUT_OF_REACH);
});

test("the ceiling: the owner, the admin role and any permission of administration", () => {
  const plain = { roleId: "editor", permissions: ["notes.read", "files.upload"] };
  assert.equal(aboveCeiling(plain), false);
  assert.equal(aboveCeiling({ ...plain, owner: true }), true);
  assert.equal(aboveCeiling({ ...plain, roleId: "admin" }), true);
  assert.equal(aboveCeiling({ ...plain, permissions: ["notes.read", "users.update"] }), true);
  assert.equal(aboveCeiling({ ...plain, permissions: ["something.new"] }), true);
});

test("a capability that is not listed does not exist", () => {
  assert.equal(isCapability("federation.users.read"), true);
  for (const name of ["toString", "__proto__", "federation.sql.run", "", null, 1])
    assert.equal(isCapability(name), false);
});

test("what changes something always has an approval to ask for", () => {
  for (const [name, { approval }] of Object.entries(CAPABILITIES))
    if (name.endsWith(".manage")) assert.notEqual(approval, "none", name);
});

test("only what is about people, organizations and projects fits in some of them", () => {
  assert.deepEqual(
    (Object.keys(CAPABILITIES) as Capability[]).filter(limitable).map((name) => name.split(".")[1]),
    ["users", "users", "organizations", "organizations", "workspaces", "workspaces", "projects"],
  );
});

test("the figures of projects are read only, without approval, and nothing manages them", () => {
  assert.equal(CAPABILITIES["federation.projects.read"].approval, "none");
  assert.equal(isCapability("federation.projects.manage"), false);
});
