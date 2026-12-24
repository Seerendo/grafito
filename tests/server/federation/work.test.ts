import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Capability } from "../../../src/domain/federation/capabilities.ts";
import type { Transport } from "../../../src/server/federation/hub-client.ts";
import "../server-functions.ts";
import type { Site } from "./bench.ts";

/**
 * What the Hub asks and how it ends, between a Hub and its nodes with a database each: sent more
 * than once and done once, answers that are lost, cancelling, suspending, and one node against
 * another. What each operation does is in remote.test.ts.
 */

// After the hooks of server-functions.ts, which resolve what the rules of the node import.
const { actor, beat, decide, direct, heard, linked } = await import("./bench.ts");
const asking = await import("../../../src/server/federation/asking.ts");
const inbox = await import("../../../src/server/federation/inbox.ts");
const node = await import("../../../src/server/federation/node.ts");
const { poll, workNow } = await import("../../../src/server/federation/poll.ts");
const { hold } = await import("../../../src/server/federation/switchboard.ts");
const { remoteEffects } = await import("../../../src/server/remote.ts");

const boss = { id: "u1", name: "Olga", secondFactor: true, everything: true };
const ORGS = "federation.organizations.manage";

/** A linked node with some capabilities, which the Hub knows. */
async function joined(name: string, ...capabilities: Capability[]) {
  // The Hub is made in the hook that runs before the first test.
  const hub = (await import("./bench.ts")).central;
  await hub.sql`
    insert into "user" (id, name, email, "emailVerified") values ('u1', 'Olga', 'o@x.test', true)
    on conflict do nothing
  `;
  const made = await linked(name);
  await delegate(made.at, ...capabilities);
  return { ...made, hub };
}
async function delegate(at: Site, ...capabilities: Capability[]) {
  const items = capabilities.map((capability) => ({ capability, approval: false }));
  assert.deepEqual(await node.saveDelegation(at.sql, actor, items), { ok: true });
  await beat(at);
}

/** One request of the node, with all it does because of it. */
async function call(at: Site, transport: Transport = direct) {
  const options = { dir: at.dir, transport };
  const how = await poll(at.sql, remoteEffects, options);
  await workNow(at.sql, remoteEffects, options);
  return how;
}
const operationsOf = async (hub: Site, id: string) =>
  (await asking.listOperations(hub.sql)).filter((item) => item.nodeId === id);
const stateOf = async (hub: Site, id: string) =>
  (await asking.listOperations(hub.sql)).find((item) => item.id === id)!.state;
const orgs = async (at: Site) =>
  (await at.sql<{ name: string }>`select name from app_org order by name`).map((row) => row.name);
async function order(hub: Site, id: string, name = "Taller") {
  const input = { name, parentId: null };
  const asked = await asking.askCommand(hub.sql, boss, id, "organizations.create", input, name);
  assert.ok(asked.ok, JSON.stringify(asked));
  return asked.id;
}
/** As if a minute went by without word of it. */
const later = (hub: Site) => hub.sql`update federation_operation set sent_at = null`;

/** Fails to bring the answer of one kind of request, which did arrive. */
const losing =
  (action: string, times = 1): Transport =>
  async (to, path, message) => {
    const reply = await direct(to, path, message);
    if (path.endsWith(action) && times-- > 0) throw new Error("cut");
    return reply;
  };

test("a command: asked, done once and told, and its content does not stay", async () => {
  const { at, id, hub } = await joined("done", ORGS);
  const order1 = await order(hub, id);
  assert.equal(await stateOf(hub, order1), "pending");
  assert.equal(await call(at), "again");
  assert.equal(await stateOf(hub, order1), "succeeded");
  assert.deepEqual(await orgs(at), ["Taller"]);
  const [kept] = await hub.sql<{ input: unknown; result: { id: string }; attempts: number }>`
    select input, result, attempts from federation_operation where id = ${order1}
  `;
  assert.equal(kept!.input, null);
  assert.ok(kept!.result.id);
  assert.equal(kept!.attempts, 1);
  assert.equal(
    (await at.sql`select 1 from federation_inbox where input is null and told = state`).length,
    1,
  );
  // The same thread on both sides.
  const [there] = await hub.sql<{ correlation_id: string }>`
    select correlation_id from federation_operation where id = ${order1}
  `;
  for (const side of [hub, at])
    assert.ok(
      (
        await side.sql`
          select 1 from federation_event
          where correlation_id = ${there!.correlation_id} and operation = 'organizations.create'
        `
      ).length,
    );
});

test("an answer that is lost, wherever, does not repeat the effect", async () => {
  const { at, id, hub } = await joined("lost", ORGS);
  // The order leaves and does not arrive.
  const first = await order(hub, id, "Uno");
  assert.equal(await call(at, losing("poll")), "failed");
  assert.equal(await stateOf(hub, first), "dispatched");
  await call(at);
  assert.deepEqual(await orgs(at), [], "not yet: it may be on its way");
  await later(hub);
  await call(at);
  assert.deepEqual(await orgs(at), ["Uno"]);

  // It is done and the Hub does not hear.
  const second = await order(hub, id, "Dos");
  await call(at, losing("answers", 9));
  await call(at);
  assert.equal(await stateOf(hub, second), "succeeded");
  assert.deepEqual(await orgs(at), ["Dos", "Uno"]);

  // The Hub sends it again after it was done.
  await hub.sql`
    update federation_operation set state = 'dispatched', sent_at = null, ended_at = null,
      input = ${JSON.stringify({ name: "Dos", parentId: null })}::jsonb where id = ${second}
  `;
  await at.sql`delete from app_org where name = 'Dos'`;
  await call(at);
  await call(at);
  assert.equal(await stateOf(hub, second), "succeeded");
  assert.deepEqual(await orgs(at), ["Uno"], "told again, not done again");
});

test("the same key with another content is refused, and the first stays", async () => {
  const { at, id, hub } = await joined("conflict", ORGS);
  const one = await order(hub, id, "Uno");
  await call(at);
  await hub.sql`
    update federation_operation set state = 'dispatched', sent_at = null, ended_at = null,
      input = ${JSON.stringify({ name: "Otro", parentId: null })}::jsonb where id = ${one}
  `;
  await call(at);
  const [row] = await operationsOf(hub, id);
  assert.deepEqual([row!.state, row!.code], ["rejected", "idempotency_conflict"]);
  assert.deepEqual(await orgs(at), ["Uno"]);
});

test("half a command is none: what fails takes back what was done before", async () => {
  const { at, id, hub } = await joined("half", "federation.roles.manage");
  // The second permission is not there, and the database says so.
  await at.sql`delete from app_permission where key = 'notes.edit'`;
  const input = { name: "Revisor", permissions: ["notes.create", "notes.edit"] };
  const asked = await asking.askCommand(hub.sql, boss, id, "roles.create", input);
  assert.ok(asked.ok);
  await call(at);
  assert.equal(await stateOf(hub, asked.id), "awaiting_approval");
  assert.deepEqual(await inbox.decideReceived(at.sql, actor, asked.id, true), { ok: true });
  await call(at);
  assert.equal(await stateOf(hub, asked.id), "failed");
  assert.equal((await at.sql`select 1 from app_role where name = 'Revisor'`).length, 0);
});

test("the approval: both answers, and only once", async () => {
  const { at, id, hub } = await joined("approve", "federation.roles.manage");
  const ask = async (name: string) => {
    const asked = await asking.askCommand(hub.sql, boss, id, "roles.create", {
      name,
      permissions: [],
    });
    assert.ok(asked.ok);
    return asked.id;
  };
  const [yes, no] = [await ask("Bueno"), await ask("Malo")];
  await call(at);
  await call(at);
  assert.equal((await at.sql`select 1 from app_role where name in ('Bueno', 'Malo')`).length, 0);
  assert.deepEqual(await inbox.decideReceived(at.sql, actor, yes, true), { ok: true });
  assert.deepEqual(await inbox.decideReceived(at.sql, actor, no, false), { ok: true });
  assert.equal((await inbox.decideReceived(at.sql, actor, no, true)).ok, false);
  await call(at);
  assert.equal(await stateOf(hub, yes), "succeeded");
  const refused = (await operationsOf(hub, id)).find((item) => item.id === no)!;
  assert.deepEqual([refused.state, refused.code], ["rejected", "declined"]);
  assert.deepEqual(await at.sql`select name from app_role where name in ('Bueno', 'Malo')`, [
    { name: "Bueno" },
  ]);
});

test("cancelled before leaving, while it waits there, and too late", async () => {
  const { at, id, hub } = await joined("cancel", ORGS, "federation.roles.manage");
  const early = await order(hub, id, "Uno");
  assert.deepEqual(await asking.cancelCommand(hub.sql, boss, early), { ok: true });
  assert.equal(await stateOf(hub, early), "cancelled");

  const asked = await asking.askCommand(hub.sql, boss, id, "roles.create", {
    name: "Rol",
    permissions: [],
  });
  assert.ok(asked.ok);
  await call(at);
  assert.deepEqual(await asking.cancelCommand(hub.sql, boss, asked.id), { ok: true });
  assert.equal(await stateOf(hub, asked.id), "awaiting_approval", "until the node says so");
  await call(at);
  assert.equal(await stateOf(hub, asked.id), "cancelled");
  assert.equal((await inbox.decideReceived(at.sql, actor, asked.id, true)).ok, false);

  const late = await order(hub, id, "Dos");
  await call(at);
  assert.equal((await asking.cancelCommand(hub.sql, boss, late)).ok, false);
  assert.deepEqual(await orgs(at), ["Dos"]);
});

test("withdrawn or suspended: the one waiting, the new one and the one to approve", async () => {
  const { at, id, hub } = await joined("stop", ORGS, "federation.roles.manage");
  const role = await asking.askCommand(hub.sql, boss, id, "roles.create", {
    name: "Rol",
    permissions: [],
  });
  assert.ok(role.ok);
  await call(at);
  const waiting = await order(hub, id, "Uno");
  // Withdrawn here, and the Hub does not know yet.
  assert.deepEqual(await node.saveDelegation(at.sql, actor, []), { ok: true });
  await inbox.decideReceived(at.sql, actor, role.id, true);
  await call(at);
  await call(at);
  for (const item of await operationsOf(hub, id))
    assert.deepEqual([item.state, item.code], ["rejected", "capability_not_delegated"], waiting);
  await beat(at);
  assert.equal(
    (
      await asking.askCommand(hub.sql, boss, id, "roles.delete", {
        roleId: "x",
        expected: { name: "x" },
      })
    ).ok,
    false,
  );

  await delegate(at, ORGS);
  await order(hub, id, "Uno");
  assert.deepEqual(await node.pause(at.sql, actor, true), { ok: true });
  assert.equal(await call(at), "idle", "suspended here, it does not call");
  assert.deepEqual(await orgs(at), []);
  await node.pause(at.sql, actor, false);
  await decide(id, "suspended");
  assert.equal(await call(at), "idle");
  assert.deepEqual(await orgs(at), []);
  await decide(id, "active");
  await beat(at);
  await call(at);
  assert.deepEqual(await orgs(at), ["Uno"]);
});

test("revoked: what was open closes on both sides", async () => {
  const { at, id, hub } = await joined("revoked", ORGS, "federation.roles.manage");
  const role = await asking.askCommand(hub.sql, boss, id, "roles.create", {
    name: "Rol",
    permissions: [],
  });
  assert.ok(role.ok);
  await call(at);
  const waiting = await order(hub, id);
  await decide(id, "revoked");
  assert.equal(await stateOf(hub, waiting), "cancelled");
  assert.equal(await stateOf(hub, role.id), "unknown");
  await beat(at);
  assert.equal(await call(at), "idle");
  assert.deepEqual(await at.sql`select state from federation_inbox`, [{ state: "cancelled" }]);
});

test("a query: its answer reaches who waits and is written nowhere", async () => {
  const { at, id, hub } = await joined("query", "federation.organizations.read");
  await at.sql`insert into app_org (id, name) values ('o1', 'Marca-secreta-77')`;
  const asked = asking.askQuery(hub.sql, boss, id, "organizations.list", { query: "", page: 0 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await call(at);
  const answer = await asked;
  assert.ok(answer.ok);
  assert.equal(answer.data.rows[0]!.name, "Marca-secreta-77");
  for (const side of [hub, at]) {
    const tables = await side.sql<{ name: string }>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_name like 'federation%' or table_name = 'audit_event'
    `;
    assert.ok(tables.length > 10);
    for (const { name } of tables)
      assert.doesNotMatch(
        JSON.stringify(await side.sql.query(`select * from ${name}`)),
        /Marca-secreta-77/,
        name,
      );
  }
  const [event] = await hub.sql<{ reason: string }>`
    select reason from federation_event where operation = 'organizations.list'
  `;
  assert.equal(event!.reason, "1 rows");
});

test("a query nobody takes ends, and is not there when the node calls", async () => {
  const { at, id, hub } = await joined("quiet", "federation.roles.read");
  const answer = await asking.askQuery(hub.sql, boss, id, "roles.list", {}, 50);
  assert.equal(answer.ok, false);
  await call(at);
  assert.equal(
    (await at.sql`select 1 from federation_event where operation = 'roles.list'`).length,
    0,
  );
});

test("a node neither sees nor answers what is of another", async () => {
  const a = await joined("one", ORGS);
  const b = await joined("two", ORGS, "federation.roles.read");
  const mine = await order(a.hub, a.id);
  await call(b.at);
  assert.equal(await stateOf(a.hub, mine), "pending");
  const answer = {
    id: mine,
    state: "succeeded" as const,
    code: "",
    message: "",
    result: { id: "x" },
  };
  await asking.takeAnswers(a.hub.sql, b.id, [answer]);
  assert.equal(await stateOf(a.hub, mine), "pending");
  // Nor a query: B answers one of A with its id.
  await delegate(a.at, "federation.roles.read");
  const { askNow, answered } = await import("../../../src/server/federation/switchboard.ts");
  const id = randomUUID();
  const waits = askNow(a.id, {
    id,
    correlationId: randomUUID(),
    operation: "roles.list",
    version: 1,
    expiresAt: new Date(Date.now() + 200).toISOString(),
    actor: { id: "u1", name: "Olga", secondFactor: true },
    input: {},
  });
  await answered(b.id, { ...answer, id });
  assert.equal(await waits, null);
});

test("who may ask: administrators, and others what they were assigned on that node", async () => {
  const { at, id, hub } = await joined("operators", ORGS, "federation.roles.read");
  const other = await joined("operators2", ORGS);
  await hub.sql`
    insert into "user" (id, name, email, "emailVerified") values ('op', 'Pía', 'p@x.test', true)
  `;
  const op = { id: "op", name: "Pía", secondFactor: false, everything: false };
  const input = { name: "De Pía", parentId: null };
  const ask = (nodeId: string) =>
    asking.askCommand(hub.sql, op, nodeId, "organizations.create", input);
  assert.equal((await ask(id)).ok, false);
  const give = (capabilities: Capability[]) =>
    asking.setOperator(hub.sql, actor, { userId: "op", nodeId: id, capabilities });
  assert.deepEqual(await give([ORGS]), { ok: true });
  assert.equal((await ask(other.id)).ok, false);
  assert.equal(
    (await asking.askQuery(hub.sql, op, id, "roles.list", {}, 10)).ok,
    false,
    "another capability",
  );
  assert.equal((await ask(id)).ok, true);
  assert.equal((await asking.listOperations(hub.sql, "op")).length, 1);
  // Taken out: what did not leave yet goes with it.
  assert.deepEqual(await give([]), { ok: true });
  assert.equal((await asking.listOperations(hub.sql, "op"))[0]!.state, "cancelled");
  await call(at);
  assert.deepEqual(await orgs(at), []);
});

test("time: what never left expires, and of what did the node tells", async () => {
  const { at, id, hub } = await joined("time", "federation.roles.manage", ORGS);
  const old = await order(hub, id);
  await hub.sql`update federation_operation set expires_at = now() - interval '2 hours'`;
  await asking.sweepOperations(hub.sql);
  assert.equal(await stateOf(hub, old), "expired");

  // Sent, and the Hub gave it up: when it asks, it had never arrived.
  const never = await order(hub, id);
  await hub.sql`
    update federation_operation set state = 'dispatched', sent_at = null,
      expires_at = now() - interval '2 hours' where id = ${never}
  `;
  await asking.sweepOperations(hub.sql);
  assert.equal(await stateOf(hub, never), "unknown");
  await call(at);
  assert.equal(await stateOf(hub, never), "expired");

  // One that was being done when the server stopped: nobody does it again nor asks for ever.
  const cut = await order(hub, id);
  await call(at);
  await at.sql`
    update federation_inbox set state = 'running', started_at = now() - interval '1 hour'
    where id = ${cut}
  `;
  await hub.sql`
    update federation_operation set state = 'running', sent_at = null, ended_at = null
    where id = ${cut}
  `;
  await inbox.sweepInbox(at.sql);
  await call(at);
  await call(at);
  const [row] = (await operationsOf(hub, id)).filter((item) => item.id === cut);
  assert.deepEqual([row!.state, row!.code], ["unknown", "cut"]);
  await later(hub);
  assert.equal(await call(at), "idle");
});

test("no more than a number of them wait for a node", async () => {
  const { id, hub } = await joined("many", ORGS);
  await hub.sql`
    insert into federation_operation (id, correlation_id, node_id, operation, version, capability,
      asked_by, actor_id, actor_name, expires_at)
    select gen_random_uuid(), gen_random_uuid(), ${id}, 'organizations.create', 1, 'x', 'u1', 'u1',
      'Olga', now() + interval '1 day' from generate_series(1, 200)
  `;
  const input = { name: "Una más", parentId: null };
  const asked = await asking.askCommand(hub.sql, boss, id, "organizations.create", input);
  assert.equal(asked.ok, false);
  await hub.sql`delete from federation_operation where node_id = ${id}`;
});

test("limits of a delegation: organizations, a date, and what does not fit in them", async () => {
  const { at, id, hub } = await joined("limits", ORGS);
  const items = [{ capability: ORGS as Capability, approval: false }];
  const roles = { capability: "federation.roles.manage" as Capability, approval: true };
  const save = (more: typeof items, organizations: string[] | null, until: number | null) =>
    node.saveDelegation(at.sql, actor, more, { organizations, until });
  assert.equal((await save([...items, roles], ["o1"], null)).ok, false);
  assert.equal((await save(items, null, Date.now() - 1)).ok, false);
  const until = Date.now() + 86_400_000;
  assert.deepEqual(await save(items, ["o1"], until), { ok: true });
  await beat(at);
  const { listNodes } = await import("../../../src/server/federation/hub.ts");
  const shown = (await listNodes(hub.sql)).find((item) => item.id === id)!.delegation;
  assert.deepEqual(shown, [{ capability: ORGS, approval: false, limited: true, until }]);
  const sent = Buffer.from(heard.at(-1)!.split(".")[1]!, "base64url").toString();
  assert.match(sent, /"limited":true/);
  assert.doesNotMatch(sent, /"o1"/);
});

test("one request held for each node: another ends the first, and something new wakes it", async () => {
  const first = hold("n1")!;
  const second = hold("n1")!;
  assert.equal(first.over(), true);
  assert.equal(second.over(), false);
  const { wake } = await import("../../../src/server/federation/switchboard.ts");
  const since = Date.now();
  setTimeout(() => void wake("n1"), 20);
  await second.next(5000);
  assert.ok(Date.now() - since < 2000);
  first.end();
  second.end();
  const gone = new AbortController();
  const third = hold("n1", gone.signal)!;
  gone.abort();
  assert.equal(third.over(), true);
  third.end();
});
