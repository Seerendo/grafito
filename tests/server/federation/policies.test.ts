import assert from "node:assert/strict";
import { test } from "node:test";
import type { Values } from "../../../src/domain/federation/policies.ts";
import type { Transport } from "../../../src/server/federation/hub-client.ts";
import "../server-functions.ts";
import type { Site } from "./bench.ts";

/**
 * Policies between a Hub and its nodes, with a database each: what is weaker never counts, what
 * is stricter waits for a yes, and what a node had comes back when the policy goes.
 */

process.env.FEDERATION_MODE = "node";
// After the hooks of server-functions.ts, which resolve what the settings of the node import.
const { actor, decide, direct, idOf, linked } = await import("./bench.ts");
const node = await import("../../../src/server/federation/node.ts");
const policies = await import("../../../src/server/federation/policies.ts");
const received = await import("../../../src/server/federation/received.ts");
const { signPolicy } = await import("../../../src/server/federation/signing.ts");
const { readIdentity } = await import("../../../src/server/federation/identity.ts");
const { policyEffects } = await import("../../../src/server/policy.ts");
const { policyFloor } = await import("../../../src/server/policy-floor.ts");
const lease = await import("../../../src/server/lease.ts");
const { retentionDays, setRetentionDays } = await import("../../../src/server/audit.ts");
const { readPolicy, readLocalPolicy } = await import("../../../src/server/classification.ts");
const clamav = await import("../../../src/server/clamav.ts");

const HOUR = 3600;
let antivirus = false;
const effects = { ...policyEffects, antivirusAnswers: async () => antivirus };
const hubSite = async () => (await import("./bench.ts")).central;

async function joined(name: string, approval = true, capability = "federation.policies.manage") {
  const made = await linked(name);
  const items = [{ capability: capability as never, approval }];
  assert.deepEqual(await node.saveDelegation(made.at.sql, actor, items), { ok: true });
  await settle(made.at);
  return { ...made, hub: await hubSite() };
}
/** Heartbeats until there is nothing new to say: what is asked, what is found and what is told. */
async function settle(at: Site, transport: Transport = direct, times = 3) {
  for (let turn = 0; turn < times; turn++) {
    await at.sql`update federation_link set next_at = now(), lease_until = null`;
    await node.tend(at.sql, {
      dir: at.dir,
      transport,
      software: "1.2.3",
      policies: effects,
    });
  }
  lease.forgetTtl();
  assert.equal((await node.showLink(at.sql))!.error, "");
}
async function publish(
  rules: Values,
  options: { id?: string; to?: string; startsAt?: number } = {},
) {
  const hub = await hubSite();
  const made = await policies.publishPolicy(
    hub.sql,
    actor,
    { id: options.id ?? null, name: "Norma", startsAt: options.startsAt ?? null, rules },
    hub.dir,
  );
  assert.ok(made.ok, JSON.stringify(made));
  if (options.to) {
    const input = { id: made.id, nodeId: options.to, assigned: true };
    assert.deepEqual(await policies.assignPolicy(hub.sql, actor, input), { ok: true });
  }
  return made.id;
}
const ofHub = async (id: string, nodeId: string) => {
  const policy = (await policies.listPolicies((await hubSite()).sql)).find((one) => one.id === id)!;
  return policy.assignments.find((item) => item.nodeId === nodeId)!;
};
const states = async (id: string, nodeId: string) =>
  Object.fromEntries((await ofHub(id, nodeId)).results.map((item) => [item.rule, item.state]));
const accept = (at: Site, id: string, version: number, rule: string, yes = true) =>
  received.decideRule(at.sql, actor, { id, version, rule, accept: yes }, effects);
async function ttl(at: Site) {
  lease.forgetTtl();
  return lease.readTtl(at.sql);
}

test("a weaker policy never counts: the node says it holds, and nothing changes", async () => {
  const { at, id } = await joined("weaker", false);
  await lease.writeTtl(at.sql, HOUR);
  await setRetentionDays(at.sql, 700);
  const policy = await publish({ "session.max": 604800, "audit.keep": 30 }, { to: id });
  await settle(at);
  assert.deepEqual(await states(policy, id), {
    "session.max": "compliant",
    "audit.keep": "compliant",
  });
  assert.equal(await ttl(at), HOUR);
  assert.equal(await retentionDays(at.sql), 700);
  assert.ok((await ofHub(policy, id)).results.every((item) => !item.applied));
});

test("a stricter one waits for a yes, applies, and gives back what there was", async () => {
  const { at, id, hub } = await joined("stricter");
  const before = await readPolicy(at.sql);
  assert.equal(before.internal.download, true);
  const policy = await publish(
    { "session.max": HOUR, "audit.keep": 700, "classes.forbid": ["internal.download"] },
    { to: id },
  );
  await settle(at);
  assert.deepEqual(new Set(Object.values(await states(policy, id))), new Set(["pending"]));
  assert.equal(await ttl(at), 28800);
  assert.deepEqual(await policyFloor(at.sql), {});

  await at.sql`
    insert into "user" (id, name, email, "emailVerified") values ('p1', 'Pía', 'p@x.test', true)
  `;
  await at.sql`
    insert into app_lease (user_id, expires_at) values ('p1', now() + interval '8 hours')
  `;
  for (const rule of ["session.max", "audit.keep", "classes.forbid"])
    assert.deepEqual(await accept(at, policy, 1, rule), { ok: true });
  assert.equal(await ttl(at), HOUR);
  const [kept] = await at.sql<{ soon: boolean }>`
    select expires_at < now() + interval '61 minutes' as soon from app_lease
  `;
  assert.equal(kept!.soon, true, "who was in does not stay longer than that");
  assert.equal(await retentionDays(at.sql), 700);
  assert.equal((await readPolicy(at.sql)).internal.download, false);
  assert.equal(
    (await readLocalPolicy(at.sql)).internal.download,
    true,
    "the setting is not touched",
  );
  await settle(at);
  const told = (await ofHub(policy, id)).results;
  assert.ok(told.every((item) => item.state === "compliant" && item.applied));

  // Changed here meanwhile: what comes back is the last one, not the one of that day.
  await setRetentionDays(at.sql, 400);
  assert.equal(await retentionDays(at.sql), 700);
  assert.deepEqual(await policies.deletePolicy(hub.sql, actor, policy), { ok: true });
  await settle(at);
  assert.equal(await ttl(at), 28800);
  assert.equal(await retentionDays(at.sql), 400);
  assert.deepEqual(await readPolicy(at.sql), before);
  assert.deepEqual(await policyFloor(at.sql), {});
});

test("without asking, if the node chose so; and of two policies, the strictest", async () => {
  const { at, id, hub } = await joined("alone", false);
  await publish({ "session.max": HOUR }, { to: id });
  const second = await publish({ "session.max": 900 }, { to: id });
  await settle(at);
  assert.equal(await ttl(at), 900);
  const out = { id: second, nodeId: id, assigned: false };
  assert.deepEqual(await policies.assignPolicy(hub.sql, actor, out), { ok: true });
  await settle(at);
  assert.equal(await ttl(at), HOUR);
});

test("a new version: what asks for less applies, what asks for more waits again", async () => {
  const { at, id } = await joined("versions");
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  assert.deepEqual(await accept(at, policy, 1, "session.max"), { ok: true });
  await publish({ "session.max": 900 }, { id: policy });
  await settle(at);
  assert.equal(await ttl(at), HOUR, "the one accepted goes on");
  assert.equal((await states(policy, id))["session.max"], "pending");
  // Whoever decides is looking at the version before.
  assert.equal((await accept(at, policy, 1, "session.max")).ok, false);
  assert.deepEqual(await accept(at, policy, 2, "session.max"), { ok: true });
  assert.equal(await ttl(at), 900);
  await publish({ "session.max": HOUR }, { id: policy });
  await settle(at);
  assert.equal(await ttl(at), HOUR);
  assert.equal((await states(policy, id))["session.max"], "compliant");
});

test("refusing one leaves the setting of the node, and the Hub hears it", async () => {
  const { at, id } = await joined("refusing");
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  assert.deepEqual(await accept(at, policy, 1, "session.max"), { ok: true });
  assert.deepEqual(await accept(at, policy, 1, "session.max", false), { ok: true });
  assert.equal(await ttl(at), 28800);
  await settle(at);
  const [told] = (await ofHub(policy, id)).results;
  assert.equal(told!.state, "non_compliant");
  assert.equal(told!.declined, true);
});

test("what cannot be done says so, and what is only checked is not applied", async () => {
  const { at, id } = await joined("checked", false);
  const policy = await publish(
    {
      "password.min": 12,
      "tokens.max": 30,
      "files.encrypted": true,
      "backups.every": 24,
      "documents.keep": 365,
    },
    { to: id },
  );
  await settle(at);
  assert.deepEqual(await states(policy, id), {
    "password.min": "not_supported",
    "tokens.max": "not_supported",
    "files.encrypted": "non_compliant",
    "backups.every": "unknown",
    "documents.keep": "compliant",
  });
  assert.deepEqual(await policyFloor(at.sql), {});
  for (const rule of ["files.encrypted", "tokens.max", "session.max", "toString"])
    assert.equal((await accept(at, policy, 1, rule)).ok, false, rule);
});

test("a rule of a newer Hub is not supported, and the rest counts", async () => {
  const { at, id, hub } = await joined("newer", false);
  const policy = await publish({ "session.max": HOUR }, { to: id });
  const [row] = await hub.sql<{ document: string }>`
    select document from federation_policy_version where policy_id = ${policy}
  `;
  const document = JSON.parse(row!.document) as { rules: Record<string, unknown> };
  document.rules["future.rule"] = { anything: 1 };
  const text = JSON.stringify(document);
  await hub.sql`
    update federation_policy_version set document = ${text}, digest = ${policies.digestOf(text)}
    where policy_id = ${policy}
  `;
  await settle(at);
  assert.deepEqual(await states(policy, id), {
    "session.max": "compliant",
    "future.rule": "not_supported",
  });
  assert.equal(await ttl(at), HOUR);
});

test("the antivirus is not turned on where it does not answer", async () => {
  const { at, id } = await joined("antivirus", false);
  await clamav.writeClamavSettings(at.sql, {
    ...(await clamav.readLocalClamav(at.sql)),
    enabled: false,
  });
  const policy = await publish({ "antivirus.on": true }, { to: id });
  antivirus = false;
  await settle(at);
  assert.equal((await clamav.readClamavSettings(at.sql)).enabled, false);
  assert.equal((await states(policy, id))["antivirus.on"], "non_compliant");
  assert.equal((await accept(at, policy, 1, "antivirus.on")).ok, false);
  antivirus = true;
  await settle(at);
  assert.equal((await clamav.readClamavSettings(at.sql)).enabled, true);
  assert.equal((await clamav.readLocalClamav(at.sql)).enabled, false);
  assert.equal((await states(policy, id))["antivirus.on"], "compliant");
  // It stopped answering: protection is not turned off because of it.
  antivirus = false;
  await settle(at);
  assert.equal((await clamav.readClamavSettings(at.sql)).enabled, true);
});

test("an exception: asked for, given for a time, over by itself and taken back", async () => {
  const { at, id, hub } = await joined("exception");
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  await accept(at, policy, 1, "session.max");
  const about = { id: policy, version: 1, rule: "session.max" };
  assert.deepEqual(
    await received.askException(at.sql, actor, { ...about, reason: "Turno de noche" }, effects),
    { ok: true },
  );
  assert.equal(await ttl(at), HOUR, "asking is not having");
  await settle(at);
  const [asked] = (await ofHub(policy, id)).exceptions;
  assert.equal(asked!.reason, "Turno de noche");
  assert.equal(asked!.state, "asked");
  const answer = (until: number | null) =>
    policies.decideException(hub.sql, actor, {
      id: policy,
      nodeId: id,
      rule: "session.max",
      at: asked!.at,
      until,
    });
  assert.equal((await answer(Date.now() - 1)).ok, false);
  assert.equal((await answer(Date.now() + 400 * 86_400_000)).ok, false);
  assert.deepEqual(await answer(Date.now() + 86_400_000), { ok: true });
  await settle(at);
  assert.equal(await ttl(at), 28800);
  assert.equal((await states(policy, id))["session.max"], "excepted");

  // Its time passes with nobody doing anything.
  await at.sql`
    update federation_policy_received
    set exceptions = jsonb_set(exceptions, '{0,until}', to_jsonb(1000::bigint))
  `;
  assert.equal(await received.enforce(at.sql, effects), true);
  assert.equal(await ttl(at), HOUR);
  await settle(at);
  assert.equal(await ttl(at), 28800, "the Hub still gives it");
  assert.deepEqual(await answer(null), { ok: true });
  await settle(at);
  assert.equal(await ttl(at), HOUR);
});

test("a node cannot give itself an exception", async () => {
  const { at, id } = await joined("self-given");
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  await received.askException(
    at.sql,
    actor,
    { id: policy, version: 1, rule: "session.max", reason: "x" },
    effects,
  );
  await at.sql`
    update federation_policy_received set exceptions = jsonb_set(
      jsonb_set(exceptions, '{0,state}', '"approved"'), '{0,until}', ${String(Date.now() + 9e8)}::jsonb)
  `;
  await settle(at);
  assert.equal((await ofHub(policy, id)).exceptions[0]!.state, "asked");
});

test("it starts on its day, and until then the one before counts", async () => {
  const { at, id } = await joined("later", false);
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  await publish({ "session.max": 900 }, { id: policy, startsAt: Date.now() + 3_600_000 });
  await settle(at);
  assert.equal(await ttl(at), HOUR);
  assert.equal((await states(policy, id))["session.max"], "pending");
  await at.sql`update federation_policy_received set starts_at = now() - interval '1 second'`;
  await received.enforce(at.sql, effects);
  assert.equal(await ttl(at), 900);
});

test("an old version again, another signature or another text: not taken", async () => {
  const { at, id, hub } = await joined("poisoned", false);
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await publish({ "session.max": 900 }, { id: policy });
  await settle(at);
  assert.equal(await ttl(at), 900);
  const versions = await hub.sql<{ version: number; document: string; digest: string }>`
    select version, document, digest from federation_policy_version where policy_id = ${policy}
    order by version
  `;
  const link = { id: await idOf(hub), name: "Hub", publicKey: "" };
  const mine = await readIdentity(hub.sql, hub.dir);
  const other = await readIdentity(at.sql, at.dir);
  assert.ok(mine?.state === "ready" && other?.state === "ready");
  link.publicKey = mine.key.publicKey;
  const give = async (version: number, text: string, key = mine.key, digest?: string) => {
    await received.receivePolicies(at.sql, link, [
      {
        id: policy,
        version,
        digest: digest ?? policies.digestOf(text),
        document: await signPolicy(key, text),
        exceptions: [],
      },
    ]);
    await received.enforce(at.sql, effects);
    const [row] = await at.sql<{ version: number }>`select version from federation_policy_received`;
    return row!.version;
  };
  const changed = (edit: Record<string, unknown>) =>
    JSON.stringify({ ...JSON.parse(versions[1]!.document), ...edit });
  assert.equal(await give(1, versions[0]!.document), 2, "an older one");
  const loose = changed({ rules: { "session.max": 604800 } });
  assert.equal(await give(2, loose), 2, "the same version with something else");
  const next = changed({ version: 3, rules: { "session.max": 604800 } });
  assert.equal(await give(3, next, other.key), 2, "signed by somebody else");
  assert.equal(await give(3, next, mine.key, "0".repeat(64)), 2, "not the text it says");
  assert.equal(await give(4, next), 2, "not the version it says");
  const foreign = changed({ version: 3, issuer: crypto.randomUUID() });
  assert.equal(await give(3, foreign), 2, "of another Hub");
  assert.equal(await ttl(at), 900);
  const refused = await at.sql<{ reason: string }>`
    select reason from federation_event where operation = 'policy.receive' and outcome = 'denied'
  `;
  assert.equal(refused.length, 6);
  assert.equal(await give(3, next), 3, "and the good one is");
  assert.equal(await ttl(at), 28800);
});

test("leaving, or no longer delegating: what held stays, as the node's own", async () => {
  for (const how of ["leave", "delegation", "revoked"] as const) {
    const { at, id, hub } = await joined(`ends-${how}`, false);
    const policy = await publish(
      { "session.max": HOUR, "audit.keep": 700, "classes.forbid": ["internal.download"] },
      { to: id },
    );
    await settle(at);
    if (how === "leave") await node.leave(at.sql, actor, { dir: at.dir, transport: direct });
    else if (how === "delegation") await node.saveDelegation(at.sql, actor, []);
    else {
      await decide(id, "revoked");
      await at.sql`update federation_link set next_at = now(), lease_until = null`;
      await node.tend(at.sql, { dir: at.dir, transport: direct, policies: effects });
    }
    await received.enforce(at.sql, effects);
    assert.deepEqual(await policyFloor(at.sql), {}, how);
    lease.forgetTtl();
    assert.equal(await lease.readLocalTtl(at.sql), HOUR, how);
    assert.equal(await retentionDays(at.sql), 700, how);
    assert.equal((await readLocalPolicy(at.sql)).internal.download, false, how);
    assert.equal((await at.sql`select 1 from federation_policy_received`).length, 0);
    const listed = (await policies.listPolicies(hub.sql)).find((item) => item.id === policy)!;
    if (how !== "delegation") assert.equal(listed.assignments.length, 0, how);
    // And they are ordinary again: the administrator changes them.
    await lease.writeTtl(at.sql, 28800);
    assert.equal(await ttl(at), 28800);
  }
});

test("what is not delegated is neither told nor taken", async () => {
  const { at, id } = await joined("reading", false, "federation.users.read");
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  assert.equal((await ofHub(policy, id)).at, null);
  assert.equal((await at.sql`select 1 from federation_policy_received`).length, 0);
  // Only looking: it is told, and nothing applies until somebody here wants it.
  await node.saveDelegation(at.sql, actor, [
    { capability: "federation.policies.read", approval: false },
  ]);
  await settle(at);
  assert.equal((await states(policy, id))["session.max"], "non_compliant");
  assert.equal(await ttl(at), 28800);
  assert.deepEqual(await accept(at, policy, 1, "session.max"), { ok: true });
  assert.equal(await ttl(at), HOUR);
});

test("suspended here, the policies stay and no news go out", async () => {
  const { at, id } = await joined("paused", false);
  const policy = await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  await node.pause(at.sql, actor, true);
  const { at: before } = await ofHub(policy, id);
  await settle(at);
  assert.equal((await ofHub(policy, id)).at, before);
  assert.equal(await ttl(at), HOUR);
});

test("ten policies at most, one node, and only for those that are linked", async () => {
  const { id, hub } = await joined("many");
  const last = await publish({ "session.max": HOUR });
  for (let index = 0; index < 10; index++) await publish({ "session.max": HOUR }, { to: id });
  const input = { id: last, nodeId: id, assigned: true };
  assert.equal((await policies.assignPolicy(hub.sql, actor, input)).ok, false);
  const nobody = { ...input, nodeId: crypto.randomUUID() };
  assert.equal((await policies.assignPolicy(hub.sql, actor, nobody)).ok, false);
  const bad = { id: null, name: "x", startsAt: null, rules: { "session.max": 5 } };
  assert.equal((await policies.publishPolicy(hub.sql, actor, bad, hub.dir)).ok, false);
});

test("outside a node there is no floor at all", async () => {
  const { at, id } = await joined("mode", false);
  await publish({ "session.max": HOUR }, { to: id });
  await settle(at);
  assert.equal(await ttl(at), HOUR);
  process.env.FEDERATION_MODE = "standalone";
  assert.deepEqual(await policyFloor(at.sql), {});
  process.env.FEDERATION_MODE = "node";
});
