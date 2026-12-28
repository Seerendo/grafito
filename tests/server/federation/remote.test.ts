import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import type { OperationName } from "../../../src/domain/federation/operations.ts";
import type { Work } from "../../../src/domain/federation/trust-messages.ts";
import { closeDatabase, person, sql } from "../server-functions.ts";

/**
 * What a node does with each operation of the registry, on a database with people, roles and
 * organizations: only what it delegated, never above the ceiling, in the organizations it said and
 * with the approval of somebody there.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";

// After the hooks of server-functions.ts.
const { OPERATIONS, alwaysApproved, OPERATION_VERSION } =
  await import("../../../src/domain/federation/operations.ts");
const { CAPABILITIES } = await import("../../../src/domain/federation/capabilities.ts");
const inbox = await import("../../../src/server/federation/inbox.ts");
const { remoteEffects } = await import("../../../src/server/remote.ts");
const { forgetRoleGrants } = await import("../../../src/server/profile.ts");
after(closeDatabase);

const HUB = randomUUID();
const NAMES = Object.keys(OPERATIONS) as OperationName[];
const commands = NAMES.filter((name) => OPERATIONS[name].kind === "command");

/** Something each operation can do on the database below. */
const SAMPLE: Record<OperationName, Record<string, unknown>> = {
  "users.list": {},
  "roles.list": {},
  "organizations.list": {},
  "workspaces.list": {},
  "audit.list": {},
  "projects.list": {},
  "projects.figures": { projectId: "obra" },
  "users.create": {
    name: "Nueva",
    username: "nueva",
    email: "nueva@x.test",
    roleId: "lector",
    organizationId: "norte",
  },
  "users.update": { userId: "ana", name: "Ana B", roleId: "editor" },
  "users.delete": { userId: "ana", expected: { name: "ana" } },
  "roles.create": { name: "Revisor", permissions: ["notes.edit"] },
  "roles.rename": { roleId: "lector", name: "Lectura" },
  "roles.permissions": { roleId: "lector", give: ["notes.edit"], take: ["notes.read"] },
  "roles.delete": { roleId: "libre", expected: { name: "Libre" } },
  "organizations.create": { name: "Taller", parentId: "norte" },
  "organizations.rename": { organizationId: "norte", name: "Norte 2" },
  "organizations.move": { organizationId: "aula", parentId: "sur" },
  "organizations.member": { organizationId: "aula", userId: "ana", member: true },
  "organizations.delete": { organizationId: "aula", expected: { name: "Aula", people: 0 } },
  "workspaces.create": { organizationId: "aula" },
  "workspaces.limit": { organizationId: "norte", bytes: 1000 },
  "updates.request": { version: "99.0.0", before: Date.now() + 9 * 86_400_000, urgent: false },
};

const work = (
  operation: string,
  input: Record<string, unknown>,
  more: Partial<Work> = {},
): Work => ({
  id: randomUUID(),
  correlationId: randomUUID(),
  operation,
  version: OPERATION_VERSION,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  actor: { id: "h1", name: "Olga", secondFactor: true },
  input,
  ...more,
});

async function delegate(name: OperationName, orgIds: string[] | null = null, approval = false) {
  await sql`delete from federation_delegation`;
  await sql`
    insert into federation_delegation (capability, approval, org_ids, granted_by)
    values (${OPERATIONS[name].capability}, ${approval},
      ${orgIds && JSON.stringify(orgIds)}::jsonb, 'jefa')
  `;
}

type Told = {
  state: string;
  code: string;
  message: string;
  result: Record<string, unknown> | null;
};
/** What the Hub would be told. */
const told = async (id: string) =>
  (await sql<Told>`select state, code, message, result from federation_inbox where id = ${id}`)[0]!;

/** Asks, and approves when it is asked. */
async function ask(name: string, input: Record<string, unknown>): Promise<Told> {
  const item = work(name, input);
  const kind = OPERATIONS[name as OperationName]?.kind;
  if (kind === "query") return (await inbox.answerQuery(sql, item, remoteEffects)) as Told;
  await inbox.receive(sql, item, remoteEffects);
  if ((await told(item.id)).state === "awaiting_approval") {
    const jefa = { id: "jefa", name: "jefa" };
    const day = name === "updates.request" ? Date.now() + 86_400_000 : null;
    assert.deepEqual(await inbox.decideReceived(sql, jefa, item.id, true, day), { ok: true });
  }
  await inbox.runWaiting(sql, remoteEffects);
  return told(item.id);
}

/** Everything an operation could change. */
const everything = async () =>
  JSON.stringify([
    await sql`select id, name from "user" order by id`,
    await sql`select user_id, role_id from app_user_role order by 1`,
    await sql`select * from app_role order by id`,
    await sql`select * from app_role_permission order by 1, 2`,
    await sql`select id, name, parent_id from app_org order by id`,
    await sql`select org_id, user_id from app_org_member order by 1, 2`,
    await sql`select org_id, bytes from workspace order by 1`,
    await sql`select version, state from federation_update`,
  ]);

beforeEach(async () => {
  forgetRoleGrants();
  for (const table of ["federation_inbox", "federation_link", "federation_delegation", "notice"])
    await sql.query(`delete from ${table}`);
  for (const table of [
    "federation_update",
    "app_log",
    "app_admin",
    "workspace",
    "app_org",
    '"user"',
  ])
    await sql.query(`delete from ${table}`);
  await sql`delete from app_role where not fixed`;
  await sql`
    insert into federation_link (hub_id, hub_name, hub_url, state)
    values (${HUB}, 'Central', 'https://hub.test', 'active')
  `;
  for (const [id, name, keys] of [
    ["lector", "Lector", ["notes.read"]],
    ["editor", "Editor", ["notes.read", "notes.edit"]],
    ["libre", "Libre", ["notes.read"]],
    ["ayudante", "Ayudante", ["notes.read", "users.update"]],
  ] as const) {
    await sql`insert into app_role (id, name, fixed) values (${id}, ${name}, false)`;
    for (const key of keys)
      await sql`insert into app_role_permission (role_id, permission_key) values (${id}, ${key})`;
  }
  // red › norte › aula, and red › sur
  for (const [id, name, parent] of [
    ["red", "Red", null],
    ["norte", "Norte", "red"],
    ["aula", "Aula", "norte"],
    ["sur", "Sur", "red"],
  ] as const)
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${name}, ${parent})`;
  await person("jefa", "admin");
  await person("dueno", "editor");
  await sql`insert into app_admin (user_id, login_name) values ('dueno', 'dueno')`;
  await person("ayuda", "ayudante");
  await person("ana", "lector");
  await person("luis", "lector");
  await person("ambos", "lector");
  for (const [org, who] of [
    ["norte", "ana"],
    ["red", "ana"],
    ["sur", "luis"],
    ["norte", "ambos"],
    ["sur", "ambos"],
    ["norte", "ayuda"],
  ])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, ${who})`;
  const { createWorkspace } = await import("../../../src/server/workspace.ts");
  assert.deepEqual(await createWorkspace(sql, "norte"), { ok: true });
});

test("every operation is refused without its delegation, and changes nothing", async () => {
  const before = await everything();
  for (const name of NAMES) {
    // Everything else is delegated.
    await sql`delete from federation_delegation`;
    for (const capability of Object.keys(CAPABILITIES))
      if (capability !== OPERATIONS[name].capability)
        await sql`
          insert into federation_delegation (capability, granted_by) values (${capability}, 'jefa')
        `;
    const { state, code } = await ask(name, SAMPLE[name]);
    assert.deepEqual([state, code], ["rejected", "capability_not_delegated"], name);
  }
  assert.equal(await everything(), before);
});

test("a delegation past its date is none", async () => {
  await delegate("users.list");
  await sql`update federation_delegation set expires_at = now() - interval '1 second'`;
  assert.equal((await ask("users.list", {})).code, "capability_not_delegated");
});

// Those of projects need some that are shown: projects.test.ts.
for (const name of NAMES.filter((one) => !one.startsWith("projects.")))
  test(`${name}, delegated, is done`, async () => {
    await delegate(name);
    const before = await everything();
    const { state, code, message } = await ask(name, SAMPLE[name]);
    assert.deepEqual([state, code, message], ["succeeded", "", ""], name);
    if (OPERATIONS[name].kind === "command") assert.notEqual(await everything(), before);
    else assert.equal(await everything(), before);
    const [event] = await sql<{ actor: string; approval: string }>`
      select actor, approval from federation_event
      where operation = ${name} order by seq desc limit 1
    `;
    assert.equal(event!.actor, "Olga @ Central");
    assert.equal(event!.approval, alwaysApproved(name) ? "jefa" : "");
  });

test("what is always approved waits, delegated without approval too; the rest when chosen", async () => {
  for (const name of commands)
    for (const approval of [false, true]) {
      await delegate(name, null, approval);
      const item = work(name, SAMPLE[name]);
      const before = await everything();
      await inbox.receive(sql, item, remoteEffects);
      const waits = approval || alwaysApproved(name);
      assert.equal(
        (await told(item.id)).state,
        waits ? "awaiting_approval" : "acknowledged",
        `${name} ${approval}`,
      );
      if (waits) await inbox.runWaiting(sql, remoteEffects);
      assert.equal(await everything(), before, name);
      await sql`delete from federation_inbox`;
    }
  for (const name of ["users.create", "users.delete", "organizations.delete", "roles.create"])
    assert.equal(alwaysApproved(name as OperationName), true, name);
});

test("the ceiling: nothing touches an administrator nor gives what administers", async () => {
  const before = await everything();
  const above: [OperationName, Record<string, unknown>][] = [];
  for (const userId of ["jefa", "dueno", "ayuda"]) {
    above.push(["users.update", { userId, name: "X", roleId: "lector" }]);
    above.push(["users.delete", { userId, expected: { name: userId } }]);
    for (const member of [true, false])
      above.push(["organizations.member", { organizationId: "norte", userId, member }]);
  }
  for (const roleId of ["admin", "ayudante"]) {
    above.push(["users.create", { ...SAMPLE["users.create"], roleId }]);
    above.push(["users.update", { userId: "ana", name: "Ana", roleId }]);
    above.push(["roles.rename", { roleId, name: "Otro" }]);
    above.push(["roles.permissions", { roleId, give: ["notes.edit"], take: [] }]);
    above.push(["roles.delete", { roleId, expected: { name: "Ayudante" } }]);
  }
  const keys = (await sql<{ key: string }>`select key from app_permission`).map((row) => row.key);
  const { reachable } = await import("../../../src/domain/federation/capabilities.ts");
  for (const key of [...keys.filter((item) => !reachable(item)), "federation.delegate"]) {
    above.push(["roles.create", { name: "Otro", permissions: ["notes.read", key] }]);
    above.push(["roles.permissions", { roleId: "lector", give: [key], take: [] }]);
  }
  for (const [name, input] of above) {
    await delegate(name);
    const { state, code } = await ask(name, input);
    assert.deepEqual([state, code], ["rejected", "above_ceiling"], JSON.stringify([name, input]));
  }
  assert.equal(await everything(), before);
});

test("the ceiling is looked at again after the approval", async () => {
  await delegate("users.update", null, true);
  const item = work("users.update", SAMPLE["users.update"]);
  await inbox.receive(sql, item, remoteEffects);
  await sql`update app_user_role set role_id = 'admin' where user_id = 'ana'`;
  await inbox.decideReceived(sql, { id: "jefa", name: "jefa" }, item.id, true);
  await inbox.runWaiting(sql, remoteEffects);
  assert.equal((await told(item.id)).code, "above_ceiling");
});

test("a workspace's account is not a person", async () => {
  const [space] = await sql<{ owner_id: string }>`select owner_id from workspace`;
  const [owner] = await sql<{ name: string }>`
    select name from "user" where id = ${space!.owner_id}
  `;
  await delegate("users.delete");
  const input = { userId: space!.owner_id, expected: { name: owner!.name } };
  assert.equal((await ask("users.delete", input)).code, "refused");
  assert.equal((await sql`select 1 from workspace`).length, 1);
});

test("only in the organizations delegated, and not those themselves", async () => {
  const rowsOf = async (name: OperationName) =>
    ((await ask(name, {})).result!.rows as { id: string; path?: string }[]).map(
      (row) => row.path ?? row.id,
    );
  await delegate("users.list", ["norte"]);
  assert.deepEqual(await rowsOf("users.list"), ["ambos", "ana", "ayuda"]);
  await delegate("organizations.list", ["norte"]);
  // Neither the name of what is above.
  assert.deepEqual(await rowsOf("organizations.list"), ["Norte", "Norte › Aula"]);
  await delegate("workspaces.list", ["sur"]);
  assert.deepEqual(await rowsOf("workspaces.list"), []);

  const before = await everything();
  const out: [OperationName, Record<string, unknown>][] = [
    ["users.create", { ...SAMPLE["users.create"], organizationId: "sur" }],
    ["users.create", { ...SAMPLE["users.create"], organizationId: null }],
    ["users.update", { userId: "luis", name: "X", roleId: "lector" }],
    // Also of another organization.
    ["users.update", { userId: "ambos", name: "X", roleId: "lector" }],
    ["users.delete", { userId: "ambos", expected: { name: "ambos" } }],
    ["organizations.create", { name: "Otra", parentId: "sur" }],
    ["organizations.create", { name: "Otra", parentId: null }],
    ["organizations.rename", { organizationId: "red", name: "X" }],
    ["organizations.move", { organizationId: "aula", parentId: "sur" }],
    ["organizations.move", { organizationId: "norte", parentId: "aula" }],
    ["organizations.member", { organizationId: "sur", userId: "ana", member: true }],
    ["organizations.member", { organizationId: "norte", userId: "luis", member: true }],
    ["organizations.delete", { organizationId: "norte", expected: { name: "Norte", people: 3 } }],
    ["workspaces.create", { organizationId: "sur" }],
    ["workspaces.limit", { organizationId: "sur", bytes: 1 }],
  ];
  for (const [name, input] of out) {
    await delegate(name, ["norte"]);
    assert.equal((await ask(name, input)).code, "out_of_scope", JSON.stringify([name, input]));
  }
  // The organization is no longer there: nothing is left, and not everything.
  await delegate("organizations.create", ["gone"]);
  assert.equal(
    (await ask("organizations.create", { name: "Otra", parentId: "norte" })).code,
    "out_of_scope",
  );
  assert.equal(await everything(), before);
  await delegate("users.update", ["norte"]);
  assert.equal((await ask("users.update", SAMPLE["users.update"])).state, "succeeded");
});

test("what destroys says what it expects to find", async () => {
  for (const [name, expected] of [
    ["users.delete", { name: "Ana" }],
    ["roles.delete", { name: "Otro" }],
    ["organizations.delete", { name: "Aula", people: 4 }],
  ] as const) {
    await delegate(name);
    assert.equal(
      (await ask(name, { ...SAMPLE[name], expected })).code,
      "precondition_failed",
      name,
    );
  }
});

test("a new account: its link to get in stays here", async () => {
  await delegate("users.create");
  const answer = await ask("users.create", SAMPLE["users.create"]);
  assert.equal(answer.result!.mailed, false);
  assert.deepEqual(Object.keys(answer.result!).sort(), ["id", "mailed"]);
  assert.doesNotMatch(JSON.stringify(answer), /access#|http/);
  assert.deepEqual(
    await sql`select org_id from app_org_member where user_id = ${answer.result!.id} order by 1`,
    [{ org_id: "norte" }, { org_id: "red" }],
  );
});

test("what the rules of here refuse is told in their words", async () => {
  await delegate("roles.create");
  const { state, message } = await ask("roles.create", { name: "Lector", permissions: [] });
  assert.deepEqual([state, message], ["failed", "Ya hay un rol con ese nombre."]);
});

test("what is not in the registry, or not in its shape, is nothing", async () => {
  for (const capability of Object.keys(CAPABILITIES))
    await sql`insert into federation_delegation (capability, granted_by) values (${capability}, 'j')`;
  for (const name of ["sql.run", "toString", "__proto__", "constructor", "users.password"]) {
    const item = work(name, {});
    await inbox.receive(sql, item, remoteEffects);
    assert.equal((await told(item.id)).code, "unsupported_operation", name);
  }
  const other = work("users.update", SAMPLE["users.update"], { version: 2 });
  await inbox.receive(sql, other, remoteEffects);
  assert.equal((await told(other.id)).code, "unsupported_operation");
  for (const input of [
    { ...SAMPLE["users.update"], email: "mine@x.test" },
    { ...SAMPLE["users.update"], password: "x" },
    { userId: "ana" },
  ])
    assert.equal((await ask("users.update", input)).code, "invalid_payload");
  assert.equal((await ask("users.list", { query: "x".repeat(20_000) })).code, "too_large");
});

test("what is shown before approving comes from here, of every command", async () => {
  for (const name of commands) {
    await delegate(name, null, true);
    await inbox.receive(sql, work(name, SAMPLE[name]), remoteEffects);
  }
  const shown = await inbox.listReceived(sql, remoteEffects);
  assert.equal(shown.length, commands.length);
  for (const item of shown) {
    assert.ok(item.described!.subject, item.operation);
    assert.ok(item.described!.changes.length, item.operation);
  }
  assert.deepEqual(shown.find((item) => item.operation === "users.update")!.described, {
    subject: "ana (ana)",
    changes: [
      { what: "Nombre", before: "ana", after: "Ana B" },
      { what: "Rol", before: "Lector", after: "Editor" },
    ],
  });
});
