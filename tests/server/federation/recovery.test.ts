import assert from "node:assert/strict";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as asking from "../../../src/server/federation/asking.ts";
import * as hub from "../../../src/server/federation/hub.ts";
import { createInstanceKey, KEY_FILE } from "../../../src/server/federation/instance-key.ts";
import * as node from "../../../src/server/federation/node.ts";
import { assignPolicy, publishPolicy } from "../../../src/server/federation/policies.ts";
import * as recovery from "../../../src/server/federation/recovery.ts";
import { actor, beat, central, decide, enter, invite, linked, site, toHub } from "./bench.ts";

/**
 * A Hub that comes back from a copy of its database. Restoring a dump makes its tables anew: here
 * that is told by naming another home, and the real thing is in tests/federation.
 */

let copies = 0;
async function copy() {
  // A Hub that answered somebody knows where it lives.
  await recovery.lookOnce(central.sql, central.dir);
  const blob = await central.db.dumpDataDir("none");
  return async (withKey = true) => {
    const back = await site(`back-${(copies += 1)}`, blob);
    mkdirSync(back.dir, { recursive: true });
    if (withKey) cpSync(central.dir, back.dir, { recursive: true });
    await back.sql`update federation_self set home = 'elsewhere'`;
    return { ...back, to: toHub(back.sql, back.dir) };
  };
}
const at = async (sql: typeof central.sql, id: string) =>
  (await hub.listNodes(sql)).find((item) => item.id === id)!;

test("restored from a dump: its nodes go on without linking again, and copies are still noticed", async () => {
  const a = await linked("rec-a");
  const b = await linked("rec-b");
  const restore = await copy();
  for (let round = 0; round < 3; round += 1) await Promise.all([beat(a.at), beat(b.at)]);
  const clone = await site("rec-clone", await b.at.db.dumpDataDir("none"));
  cpSync(b.at.dir, clone.dir, { recursive: true });

  const back = await restore();
  assert.equal((await beat(a.at, back.to)).state, "active");
  assert.equal((await beat(a.at, back.to)).state, "active");
  const state = await recovery.recoveryState(back.sql);
  assert.ok(state.restored?.from);
  assert.ok(state.restored.back < state.restored.nodes);

  // Both have the same last value: the first is taken, and then they part.
  assert.equal((await beat(clone, back.to)).state, "active");
  await beat(clone, back.to);
  assert.equal((await beat(b.at, back.to)).state, "suspended");
  assert.equal((await at(back.sql, b.id)).reason, "duplicate");
  // Noticed once: from here on it is a Hub like any other.
  assert.equal(await recovery.noticeRestore(back.sql, back.dir), false);
  await recovery.closeRestored(back.sql);
  assert.equal((await recovery.recoveryState(back.sql)).restored, null);
});

test("a node taken for a copy before the dump stays so, and one revoked too", async () => {
  const a = await linked("rec-dup");
  const b = await linked("rec-revoked");
  await a.at.sql`update federation_link set continuity = ${"x".repeat(43)}`;
  assert.equal((await beat(a.at)).state, "suspended");
  await decide(b.id, "revoked");
  const back = await (await copy())();
  assert.equal((await beat(a.at, back.to)).state, "suspended");
  assert.equal((await beat(b.at, back.to)).state, "revoked");
});

test("what was pending in the copy is not asked again, nor are its invitations worth anything", async () => {
  const a = await linked("rec-pending");
  const code = await invite();
  const id = crypto.randomUUID();
  await central.sql`
    insert into federation_operation (id, correlation_id, node_id, operation, version, capability,
      input, actor_id, actor_name, expires_at)
    values (${id}, ${id}, ${a.id}, 'users.enable', 1, 'federation.users.manage', '{}'::jsonb, 'u1',
      'Ana', now() + interval '1 hour')`;
  const back = await (await copy())();
  await beat(a.at, back.to);
  const turn = await asking.waitForWork(back.sql, a.id, { holdMs: 0 });
  assert.deepEqual(turn?.work, []);
  const [row] = await back.sql<{ state: string; input: unknown }>`
    select state, input from federation_operation where id = ${id}`;
  assert.deepEqual(row, { state: "cancelled", input: null });
  assert.equal((await enter(await site("rec-late"), code, back.to)).ok, false);
  await central.sql`update federation_operation set state = 'cancelled', ended_at = now() where id = ${id}`;
});

test("a node that changed its key after the copy shows how, and nobody else can", async () => {
  const a = await linked("rec-key");
  const other = await linked("rec-other");
  const restore = await copy();
  for (let round = 0; round < 2; round += 1) {
    await node.rotateNodeKey(a.at.sql, actor, { dir: a.at.dir });
    await beat(a.at);
  }
  const back = await restore();
  // With the keys of another node there is no way from the one the Hub knows.
  await node.rotateNodeKey(other.at.sql, actor, { dir: other.at.dir });
  await beat(other.at);
  const forged = await site("rec-forged", await other.at.db.dumpDataDir("none"));
  cpSync(other.at.dir, forged.dir, { recursive: true });
  await forged.sql`update federation_self set instance_id = ${a.id}`;
  await forged.sql`update federation_key set instance_id = ${a.id} where instance_id = ${other.id}`;
  assert.notEqual((await beat(forged, back.to)).error, "");

  const link = await beat(a.at, back.to);
  assert.equal(link.error, "");
  assert.equal(link.state, "active");
  assert.equal((await at(back.sql, a.id)).keyId, createInstanceKey(a.at.dir).id);
});

test("a node suspended by itself that changed its key is heard again too", async () => {
  const a = await linked("rec-paused");
  const restore = await copy();
  await node.rotateNodeKey(a.at.sql, actor, { dir: a.at.dir });
  await beat(a.at);
  const back = await restore();
  await hub.decide(back.sql, actor, a.id, "suspended");
  const link = await beat(a.at, back.to);
  assert.deepEqual([link.error, link.state], ["", "suspended"]);
});

test("the key of the Hub changed after the copy: it follows it by what is beside the key", async () => {
  const near = await linked("rec-near");
  const away = await linked("rec-away");
  const restore = await copy();
  await hub.rotateHubKey(central.sql, actor, central.dir);
  await hub.rotateHubKey(central.sql, actor, central.dir);
  await beat(near.at);
  const back = await restore();
  assert.equal((await beat(near.at, back.to)).error, "");
  // One that never heard of the change follows it as always.
  const link = await beat(away.at, back.to);
  assert.deepEqual([link.error, link.state], ["", "active"]);
  assert.equal(link.hubKeyId, createInstanceKey(central.dir).id);
  // The key of another installation beside the copy is not taken.
  const foreign = await restore();
  rmSync(join(foreign.dir, KEY_FILE));
  createInstanceKey(foreign.dir);
  await recovery.lookOnce(foreign.sql, foreign.dir);
  assert.equal(await hub.ready(foreign.sql, foreign.dir), null);
});

test("the recovery code: another key without the old one, and only with the right code", async () => {
  const before = await linked("rec-code");
  const code = recovery.newRecovery();
  assert.deepEqual(await recovery.keepRecovery(central.sql, actor, code), { ok: true });
  assert.equal((await recovery.keepRecovery(central.sql, actor, recovery.newRecovery())).ok, false);
  assert.ok(!JSON.stringify(await central.sql`select * from federation_self`).includes(code));
  await beat(before.at);
  const later = await linked("rec-code-later");
  const restore = await copy();
  await hub.rotateHubKey(central.sql, actor, central.dir);
  await beat(before.at);

  const back = await restore(false);
  assert.equal(await hub.ready(back.sql, back.dir), null);
  assert.notEqual((await beat(before.at, back.to)).error, "");
  for (const wrong of ["", "x", recovery.newRecovery(), code.slice(0, -1)])
    assert.equal((await recovery.recover(back.sql, actor, wrong, back.dir)).ok, false);
  const typed = ` ${code.toUpperCase().slice(0, 30)}\n${code.slice(30)}`;
  assert.deepEqual(await recovery.recover(back.sql, actor, typed, back.dir), { ok: true });
  // One knows a key this Hub never had, and the other the one of the copy.
  for (const { at: site } of [before, later]) {
    const link = await beat(site, back.to);
    assert.deepEqual([link.error, link.state], ["", "active"]);
    assert.equal(link.hubKeyId, createInstanceKey(back.dir).id);
    // The Hub of before, with its key and all, is no longer believed.
    assert.notEqual((await beat(site)).error, "");
  }
  // Changed again as always, and recovered once more.
  await hub.rotateHubKey(back.sql, actor, back.dir);
  assert.equal((await beat(before.at, back.to)).error, "");
  const stolen = createInstanceKey(back.dir).id;
  assert.deepEqual(await recovery.recover(back.sql, actor, code, back.dir), { ok: true });
  assert.notEqual(createInstanceKey(back.dir).id, stolen);
  for (const { at: site } of [before, later]) assert.equal((await beat(site, back.to)).error, "");
});

test("a node takes the recovery code of its Hub once, and an old use of it brings nothing back", async () => {
  const a = await linked("rec-pin");
  const read = async () =>
    (
      await a.at.sql<{ recovery_key: string; recovered_at: number }>`
        select recovery_key, recovered_at from federation_link`
    )[0]!;
  const first = await read();
  assert.ok(first.recovery_key);
  // Whoever has the key of the Hub signs that the code is another one.
  const [self] = await central.sql<{ recovery_public_key: string }>`
    select recovery_public_key from federation_self`;
  await central.sql`update federation_self set recovery_public_key = ${"A".repeat(43)}, recovered_at = 9e15`;
  await beat(a.at);
  assert.deepEqual(await read(), first);
  await central.sql`
    update federation_self set recovery_public_key = ${self!.recovery_public_key}, recovered_at = 0`;
});

test("a policy published after restoring gets a version its nodes did not have", async () => {
  const a = await linked("rec-policy");
  const rules = { "antivirus.on": true };
  const made = await publishPolicy(
    central.sql,
    actor,
    { id: null, name: "P", startsAt: null, rules },
    central.dir,
  );
  assert.ok(made.ok, JSON.stringify(made));
  await assignPolicy(central.sql, actor, { id: made.id, nodeId: a.id, assigned: true });
  const back = await (await copy())();
  await back.sql`update federation_policy_assignment set held_version = 5 where policy_id = ${made.id}`;
  const next = { id: made.id, name: "P", startsAt: null, rules };
  assert.ok((await publishPolicy(back.sql, actor, next, back.dir)).ok);
  const last = async () =>
    (
      await back.sql<{ version: number }>`
        select max(version) as version from federation_policy_version where policy_id = ${made.id}`
    )[0]!.version;
  assert.equal(await last(), 6);
  // What no Hub ever wrote does not use them up.
  await back.sql`update federation_policy_assignment set held_version = 2000000000 where policy_id = ${made.id}`;
  assert.ok((await publishPolicy(back.sql, actor, next, back.dir)).ok);
  assert.equal(await last(), 7);
});
