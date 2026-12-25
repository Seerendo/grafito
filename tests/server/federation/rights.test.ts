import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "../server-functions.ts";

/** Who may use each screen of the federation, and who may hand that out. */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
const secrets = mkdtempSync(join(tmpdir(), "grafito-rights-"));
process.env.GRAFITO_SECRETS_DIR = secrets;

const federation = await loadFunctions("federation.functions.ts");
const admin = await loadFunctions("admin.functions.ts");
const { addPermissions } = await import("../../../src/server/federation/access.ts");
const { forgetRoleGrants } = await import("../../../src/server/profile.ts");

const NODE = randomUUID();
const OTHER = randomUUID();
const mode = (name: string) => {
  process.env.FEDERATION_MODE = name;
};
async function role(id: string, ...keys: string[]) {
  await sql`insert into app_role (id, name, fixed) values (${id}, ${id}, false)`;
  for (const key of keys)
    await sql`insert into app_role_permission (role_id, permission_key) values (${id}, ${key})`;
  await person(id, id);
}

before(async () => {
  assert.equal(
    (await sql`select 1 from app_permission where key like 'federation.%'`).length,
    0,
    "an installation without a mode has none",
  );
  await addPermissions(sql, "hub");
  await addPermissions(sql, "node");
  await role("mira", "admin.access", "federation.view");
  await role("lleva", "admin.access", "federation.manage", "roles.manage");
  await role("opera", "admin.access", "federation.operate");
  await role("norma", "admin.access", "federation.policies");
  await role("delega", "admin.access", "federation.delegate");
  await role("nadie", "admin.access", "roles.manage", "users.update");
  await person("jefa", "admin");
  for (const id of [NODE, OTHER])
    await sql`
      insert into federation_node (id, name, trust, delegation) values (${id}, ${id}, 'active',
        ${JSON.stringify([
          { capability: "federation.organizations.manage", approval: false },
          { capability: "federation.users.read", approval: false },
        ])}::jsonb)
    `;
});
beforeEach(() => forgetRoleGrants());
after(async () => {
  delete process.env.FEDERATION_MODE;
  await closeDatabase();
  rmSync(secrets, { recursive: true, force: true });
});

const command = {
  id: NODE,
  operation: "organizations.create",
  input: { name: "Taller", parentId: null },
  subject: "Taller",
};
const CALLS: Record<string, unknown> = {
  renameInstance: { name: "X" },
  hubState: undefined,
  nodeHistory: { id: NODE, period: "day" },
  saveKeptDays: { days: 90 },
  inviteNode: { label: "X", url: "https://hub.test", hours: 1 },
  cancelInvite: { id: NODE },
  decideNode: { id: OTHER, to: "active" },
  commandNode: command,
  cancelCommand: { id: NODE },
  operatorCandidates: { query: "" },
  saveOperator: { userId: "opera", nodeId: OTHER, capabilities: [] },
  publishPolicy: { id: null, name: "X", startsAt: null, rules: { "audit.keep": 90 } },
  deletePolicy: { id: NODE },
  assignPolicy: { id: NODE, nodeId: OTHER, assigned: true },
  decideException: { id: NODE, nodeId: OTHER, rule: "audit.keep", at: 1, until: null },
  nodeState: undefined,
  decideRule: { id: NODE, version: 1, rule: "audit.keep", accept: true },
  askException: { id: NODE, version: 1, rule: "audit.keep", reason: "x" },
  readCode: { code: "x" },
  saveDelegated: { delegation: [], organizations: null, until: null },
  orgCandidates: { query: "" },
  decideReceived: { id: NODE, approve: true },
  pauseLink: { paused: true },
  leaveHub: undefined,
  rotateKey: undefined,
};
/** Which of the calls get past the door. */
async function open(as: string): Promise<string[]> {
  const through = [];
  for (const [name, data] of Object.entries(CALLS)) {
    if (name === "rotateKey") continue;
    const answer = (await federation[name]!({ as, data })) as unknown;
    const shut = Array.isArray(answer)
      ? answer.length === 0
      : (answer as { ok: boolean }).ok === false &&
        ["Sin permiso.", undefined].includes((answer as { error?: string }).error);
    if (!shut) through.push(name);
  }
  return through.sort();
}

test("without a mode nobody has anything, whatever their role", async () => {
  mode("");
  for (const as of ["jefa", "mira", "lleva", "opera", "norma", "delega"]) {
    assert.equal(await federation.federationSection!({ as }), null);
    assert.deepEqual(await open(as), []);
  }
});

test("on a Hub, each permission opens its part and no more", async () => {
  mode("hub");
  assert.deepEqual(await open("nadie"), []);
  assert.deepEqual(await open("delega"), []);
  assert.deepEqual(await open("mira"), ["hubState", "nodeHistory"]);
  assert.deepEqual(await open("opera"), ["cancelCommand", "commandNode", "hubState"]);
  assert.deepEqual(await open("lleva"), [
    "cancelInvite",
    "decideNode",
    "hubState",
    "inviteNode",
    "nodeHistory",
    "operatorCandidates",
    "renameInstance",
    "saveKeptDays",
    "saveOperator",
  ]);
  assert.deepEqual(await open("norma"), [
    "assignPolicy",
    "decideException",
    "deletePolicy",
    "hubState",
    "nodeHistory",
    "publishPolicy",
  ]);
  assert.equal(await federation.federationSection!({ as: "nadie" }), null);
  assert.equal(await federation.federationSection!({ as: "opera" }), "hub");
});

test("on a node, only whoever may delegate", async () => {
  mode("node");
  for (const as of ["nadie", "mira", "lleva", "opera", "norma"])
    assert.deepEqual(await open(as), []);
  const mine = await open("delega");
  for (const name of [
    "nodeState",
    "saveDelegated",
    "decideReceived",
    "decideRule",
    "askException",
    "leaveHub",
  ])
    assert.ok(mine.includes(name), name);
  assert.ok(!mine.includes("hubState"));
});

test("whoever operates sees and asks only the nodes assigned to them", async () => {
  mode("hub");
  const state = () => federation.hubState!({ as: "opera" });
  assert.deepEqual((await state()).nodes, []);
  assert.equal((await federation.commandNode!({ as: "opera", data: command })).ok, false);
  const given = {
    userId: "opera",
    nodeId: NODE,
    capabilities: ["federation.organizations.manage", "federation.roles.manage"],
  };
  assert.deepEqual(await federation.saveOperator!({ as: "lleva", data: given }), { ok: true });
  const [node, ...rest] = (await state()).nodes;
  assert.equal(rest.length, 0);
  assert.deepEqual(node.askable, ["federation.organizations.manage"]);
  assert.equal(node.report, null);
  assert.equal((await federation.commandNode!({ as: "opera", data: command })).ok, true);
  assert.equal((await state()).operations.length, 1);
  assert.equal(
    (await federation.commandNode!({ as: "opera", data: { ...command, id: OTHER } })).ok,
    false,
  );
});

test("whoever assigns does not assign themselves", async () => {
  mode("hub");
  const data = { userId: "lleva", nodeId: NODE, capabilities: ["federation.users.read"] };
  assert.equal((await federation.saveOperator!({ as: "lleva", data })).ok, false);
});

test("a query and an order are not taken one for the other, nor what does not exist", async () => {
  mode("hub");
  for (const [name, operation] of [
    ["commandNode", "users.list"],
    ["askNode", "users.delete"],
    ["commandNode", "sql.run"],
    ["askNode", "__proto__"],
  ])
    await assert.rejects(federation[name!]!({ as: "jefa", data: { ...command, operation } }));
});

test("only the system's administrators hand out these permissions", async () => {
  mode("hub");
  const give = (as: string, roleId: string) =>
    admin.setRolePermission!({ as, data: { roleId, key: "federation.manage", granted: true } });
  // Has it, and may manage roles.
  assert.equal((await give("lleva", "nadie")).ok, false);
  assert.deepEqual(await give("jefa", "nadie"), { ok: true });
  const move = { userId: "nadie", name: "Nadie", roleId: "mira", email: "" };
  assert.equal((await admin.updateVaultUser!({ as: "nadie", data: move })).ok, false);
});

test("the permissions shown are those of the mode", async () => {
  const shown = async () =>
    (await admin.adminState!({ as: "jefa" })).permissions
      .map((item: { key: string }) => item.key)
      .filter((key: string) => key.startsWith("federation."));
  mode("hub");
  assert.deepEqual(await shown(), [
    "federation.view",
    "federation.manage",
    "federation.operate",
    "federation.policies",
    "federation.travel",
    "federation.share",
  ]);
  mode("node");
  assert.deepEqual(await shown(), ["federation.delegate", "federation.travel", "federation.share"]);
  mode("");
  assert.deepEqual(await shown(), []);
});
