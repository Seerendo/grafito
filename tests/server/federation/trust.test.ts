import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Sql } from "../../../src/lib/db.ts";
import { readJoinCode, writeJoinCode } from "../../../src/domain/federation/join-code.ts";
import { federationDoor } from "../../../src/server/federation/door.ts";
import { checkFederationEvents } from "../../../src/server/federation/events.ts";
import * as hub from "../../../src/server/federation/hub.ts";
import {
  callHub,
  HubUnreachable,
  type Transport,
} from "../../../src/server/federation/hub-client.ts";
import { ensureIdentity } from "../../../src/server/federation/identity.ts";
import { createInstanceKey, KEY_FILE } from "../../../src/server/federation/instance-key.ts";
import * as node from "../../../src/server/federation/node.ts";

/** A Hub and its nodes in one process, each with its own database and its own folder of secrets. */

const root = mkdtempSync(join(tmpdir(), "grafito-trust-"));
const actor = { id: "u1", name: "Ana" };
const open: PGlite[] = [];
let empty: Blob;

const wrap = (db: PGlite, on: Pick<PGlite, "query"> = db, inside = false): Sql => {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      ),
    {
      query,
      transaction: (run: (sql: Sql) => Promise<unknown>): Promise<unknown> =>
        inside
          ? run(sql as unknown as Sql)
          : db.transaction((tx) => run(wrap(db, tx as unknown as PGlite, true))),
    },
  );
  return sql as unknown as Sql;
};

type Site = { sql: Sql; dir: string; db: PGlite };

async function site(name: string, from: Blob = empty): Promise<Site> {
  const db = new PGlite({ extensions: { pg_trgm }, loadDataDir: from });
  open.push(db);
  return { db, sql: wrap(db), dir: join(root, name) };
}

let central: Site;
/** Everything that reaches the Hub. */
const heard: string[] = [];
const direct: Transport = async (_, path, message) => {
  heard.push(message);
  const reply = await hub.answerNode(central.sql, path.split("/").pop() as hub.Action, message, {
    dir: central.dir,
  });
  return { status: reply.status, body: JSON.stringify(reply.body) };
};
const down: Transport = async () => {
  throw new HubUnreachable("connection");
};

before(async () => {
  const db = new PGlite({ extensions: { pg_trgm } });
  for (const name of (await readdir("migrations")).filter((item) => item.endsWith(".sql")).sort())
    await db.exec(await readFile(`migrations/${name}`, "utf8"));
  empty = await db.dumpDataDir("none");
  await db.close();
  central = await site("hub");
  await ensureIdentity(central.sql, central.dir);
});
after(async () => {
  await Promise.all(open.map((db) => db.close()));
  rmSync(root, { recursive: true, force: true });
});

async function invite(hours = 24): Promise<string> {
  const made = await hub.createInvite(
    central.sql,
    actor,
    { label: "", url: "https://hub.test", hours },
    central.dir,
  );
  assert.ok(made.ok);
  return made.code;
}

const enter = (at: Site, code: string, transport = direct) =>
  node.join(
    at.sql,
    actor,
    {
      code,
      name: "Sede",
      delegation: [
        { capability: "federation.users.read", approval: true },
        { capability: "federation.roles.manage", approval: false },
      ],
      allowPrivate: false,
      caPem: null,
    },
    { dir: at.dir, transport },
  );

/** One heartbeat, without waiting for its hour. */
async function beat(at: Site, transport = direct) {
  await at.sql`update federation_link set next_at = now(), lease_until = null`;
  await node.tend(at.sql, { dir: at.dir, transport, software: "1.2.3" });
  return (await node.showLink(at.sql))!;
}
const idOf = async (at: Site) =>
  (await at.sql<{ instance_id: string }>`select instance_id from federation_self`)[0]!.instance_id;
const seen = async (id: string) =>
  (await hub.listNodes(central.sql)).find((item) => item.id === id)!;
const decide = (id: string, to: "active" | "suspended" | "revoked") =>
  hub.decide(central.sql, actor, id, to);

async function linked(name: string) {
  const at = await site(name);
  assert.deepEqual(await enter(at, await invite()), { ok: true });
  const id = await idOf(at);
  assert.deepEqual(await decide(id, "active"), { ok: true });
  assert.equal((await beat(at)).state, "active");
  return { at, id };
}

test("a node joins, waits for the approval and becomes active", async () => {
  const a = await site("a");
  const code = await invite();
  assert.deepEqual(await enter(a, ` ${code.slice(0, 40)}\n${code.slice(40)} `), { ok: true });
  const id = await idOf(a);
  assert.equal((await beat(a)).state, "enrolling");
  const waiting = await seen(id);
  assert.equal(waiting.trust, "enrolling");
  assert.equal(waiting.keyId, createInstanceKey(a.dir).id);
  // Approval is set where it is always asked, and dropped where it means nothing.
  assert.deepEqual(waiting.delegation, [
    { capability: "federation.roles.manage", approval: true },
    { capability: "federation.users.read", approval: false },
  ]);
  await decide(id, "active");
  assert.equal((await beat(a)).state, "active");
  assert.equal((await seen(id)).software, "1.2.3");
  assert.equal((await seen(id)).approvedBy, "Ana");
  assert.match(String((await enter(a, await invite())).ok), /false/);

  const secret = readJoinCode(code)!.secret;
  for (const message of heard)
    assert.ok(!Buffer.from(message.split(".")[1]!, "base64url").toString().includes(secret));
  assert.ok(!JSON.stringify(await central.sql`select * from federation_invite`).includes(secret));
});

test("an invitation: used, cancelled, expired, invented and two at once", async () => {
  const code = await invite();
  const b = await site("b");
  const c = await site("c");
  const both = await Promise.all([enter(b, code), enter(c, code)]);
  assert.equal(both.filter((item) => item.ok).length, 1);
  const d = await site("d");
  const refused = { ok: false, error: node.explain("invalid_invite") };
  assert.deepEqual(await enter(d, code), refused);

  const cancelled = await invite();
  await hub.cancelInvite(central.sql, actor, readJoinCode(cancelled)!.inviteId);
  assert.deepEqual(await enter(d, cancelled), refused);

  const late = await invite();
  await central.sql`update federation_invite set expires_at = now() - interval '1 second'
    where id = ${readJoinCode(late)!.inviteId}`;
  assert.deepEqual(await enter(d, late), refused);

  const right = readJoinCode(await invite())!;
  assert.deepEqual(await enter(d, writeJoinCode({ ...right, inviteId: randomUUID() })), refused);
  assert.deepEqual(await enter(d, writeJoinCode({ ...right, secret: "A".repeat(43) })), refused);
  assert.equal((await enter(d, "grafito-join1-abc")).ok, false);
  assert.equal(await node.showLink(d.sql), null);
  // What failed did not spend it.
  assert.deepEqual(await enter(d, writeJoinCode(right)), { ok: true });
});

test("a false Hub gets neither the link nor the secret, and cannot use what it hears", async () => {
  const e = await site("e");
  const code = await invite();
  const got: string[] = [];
  // It hears the message and answers with its own key.
  const liar = await site("liar");
  await ensureIdentity(liar.sql, liar.dir);
  const result = await enter(e, code, async (_, path, message) => {
    got.push(message);
    const reply = await hub.answerNode(liar.sql, path.split("/").pop() as hub.Action, message, {
      dir: liar.dir,
    });
    return { status: 200, body: JSON.stringify(reply.body) };
  });
  assert.equal(result.ok, false);
  assert.equal(await node.showLink(e.sql), null);
  assert.ok(!got.some((item) => item.includes(readJoinCode(code)!.secret)));
  // An answer that nobody signed ends nothing either.
  const { at } = await linked("unsigned");
  const link = await beat(at, async () => ({
    status: 403,
    body: JSON.stringify({ error: { code: "revoked" }, trust: "revoked" }),
  }));
  assert.equal(link.state, "active");
  assert.notEqual(link.error, "");
});

test("the Hub revokes: the next request knows it, and only a new invitation brings it back", async () => {
  const { at, id } = await linked("f");
  await decide(id, "revoked");
  const link = await beat(at);
  assert.equal(link.state, "revoked");
  assert.deepEqual(await node.listDelegation(at.sql), []);
  assert.equal(await node.tend(at.sql, { dir: at.dir, transport: direct }), false);
  assert.equal((await decide(id, "active")).ok, false);

  const before = createInstanceKey(at.dir).id;
  assert.deepEqual(await enter(at, await invite()), { ok: true });
  assert.notEqual(createInstanceKey(at.dir).id, before);
  assert.equal(await idOf(at), id);
  assert.equal((await seen(id)).trust, "enrolling");
});

test("either side suspends, and only that side resumes", async () => {
  const { at, id } = await linked("g");
  // With the Hub down it counts here at once.
  assert.deepEqual(await node.pause(at.sql, actor, true), { ok: true });
  assert.equal((await beat(at, down)).paused, true);
  assert.equal((await seen(id)).trust, "active");
  await beat(at);
  assert.equal((await seen(id)).suspendedBy, "node");
  assert.equal((await decide(id, "active")).ok, false);
  await node.pause(at.sql, actor, false);
  await beat(at);
  assert.equal((await seen(id)).trust, "active");

  await decide(id, "suspended");
  assert.equal((await beat(at)).state, "suspended");
  assert.equal((await seen(id)).trust, "suspended");
  await decide(id, "active");
  assert.equal((await beat(at)).state, "active");
});

test("leaving works without the Hub, and tells it when it can", async () => {
  const one = await linked("h");
  assert.deepEqual(await node.leave(one.at.sql, actor, { dir: one.at.dir, transport: down }), {
    ok: true,
    told: false,
  });
  assert.equal((await node.showLink(one.at.sql))!.state, "disconnected");
  const two = await linked("i");
  assert.deepEqual(await node.leave(two.at.sql, actor, { dir: two.at.dir, transport: direct }), {
    ok: true,
    told: true,
  });
  assert.equal((await seen(two.id)).trust, "disconnected");
});

test("a copy of the whole server: both stop, and only linking again helps", async () => {
  const { at, id } = await linked("j");
  const copy = await site("j-copy", await at.db.dumpDataDir("none"));
  cpSync(at.dir, copy.dir, { recursive: true });
  await beat(copy);
  // It may be an answer that was lost: it shows when the first one speaks again.
  assert.equal((await beat(at)).state, "active");
  assert.equal((await beat(copy)).state, "suspended");
  assert.equal((await seen(id)).reason, "duplicate");
  assert.equal((await beat(at)).state, "suspended");
  assert.equal((await decide(id, "active")).ok, false);
  assert.equal((await enter(copy, await invite())).ok, false);

  await decide(id, "revoked");
  await beat(at);
  assert.deepEqual(await enter(at, await invite()), { ok: true });
  await decide(id, "active");
  assert.equal((await beat(at)).state, "active");
  // The copy still has the old key: it is worth nothing.
  assert.notEqual((await beat(copy)).error, "");
  assert.equal((await seen(id)).trust, "active");
});

test("a database restored elsewhere is not the node, and can be linked again", async () => {
  const { at, id } = await linked("k");
  const restored = await site("k-restored", await at.db.dumpDataDir("none"));
  const link = await beat(restored);
  assert.equal(link.error, node.explain("no_key"));
  const code = await invite();
  assert.deepEqual(await enter(restored, code), {
    ok: false,
    error: node.explain("duplicate_instance"),
  });
  await decide(id, "revoked");
  assert.deepEqual(await enter(restored, code), { ok: true });
  assert.equal((await beat(restored)).state, "enrolling");
  assert.notEqual((await beat(at)).error, "");
});

test("an old copy of the database put back in the same server is noticed", async () => {
  const { at, id } = await linked("l");
  const old = await at.db.dumpDataDir("none");
  await beat(at);
  await beat(at);
  const back = { ...(await site("l-back", old)), dir: at.dir };
  assert.equal((await beat(back)).state, "suspended");
  assert.equal((await seen(id)).reason, "duplicate");
});

test("a lost answer is not taken for a copy, nor is a heartbeat that arrives late", async () => {
  const { at, id } = await linked("m");
  const lost: Transport = async (...args) => {
    await direct(...args);
    throw new HubUnreachable("timeout");
  };
  for (let round = 0; round < 3; round += 1) {
    assert.notEqual((await beat(at, lost)).error, "");
    assert.equal((await beat(at)).state, "active");
  }
  // Two losses in a row: it still has the value before the last.
  await beat(at, lost);
  await beat(at, lost);
  assert.equal((await beat(at)).state, "active");

  // One is held on the way while the next one is answered.
  let held: Parameters<Transport> | undefined;
  await beat(at, async (...args) => {
    held = args;
    throw new HubUnreachable("timeout");
  });
  await beat(at);
  assert.match((await direct(...held!)).body, /stale/);
  assert.equal((await beat(at)).state, "active");
  assert.equal((await seen(id)).trust, "active");
});

test("several replicas at once send one heartbeat", async () => {
  const { at } = await linked("n");
  await at.sql`update federation_link set next_at = now(), lease_until = null`;
  const done = await Promise.all(
    [1, 2, 3, 4].map(() => node.tend(at.sql, { dir: at.dir, transport: direct })),
  );
  assert.equal(done.filter(Boolean).length, 1);
});

test("a decision taken during a heartbeat is told in the next one, without waiting", async () => {
  const { at } = await linked("o");
  await beat(at, async (...args) => {
    const reply = await direct(...args);
    await node.pause(at.sql, actor, true);
    return reply;
  });
  assert.equal(await node.tend(at.sql, { dir: at.dir, transport: direct }), true);
  assert.equal((await seen(await idOf(at))).suspendedBy, "node");
});

test("a node changes its key, also when the answer is lost", async () => {
  const { at, id } = await linked("p");
  const old = createInstanceKey(at.dir).id;
  await node.rotateNodeKey(at.sql, actor, { dir: at.dir });
  await beat(at, async (...args) => {
    await direct(...args);
    throw new HubUnreachable("timeout");
  });
  assert.equal(createInstanceKey(at.dir).id, old);
  assert.equal((await beat(at)).state, "active");
  assert.notEqual(createInstanceKey(at.dir).id, old);
  assert.equal((await seen(id)).keyId, createInstanceKey(at.dir).id);
  const keys = await central.sql<{ state: string }>`
    select state from federation_key where instance_id = ${id} order by created_at`;
  assert.deepEqual(
    keys.map((row) => row.state),
    ["retiring", "active"],
  );
});

test("a node that was away follows the Hub through several changes of key", async () => {
  const { at } = await linked("q");
  const first = (await node.showLink(at.sql))!.hubKeyId;
  for (let round = 0; round < 3; round += 1)
    assert.deepEqual(await hub.rotateHubKey(central.sql, actor, central.dir), { ok: true });
  // A false step in the way is not followed.
  const link = await beat(at, async (...args) => {
    const reply = await direct(...args);
    const body = JSON.parse(reply.body);
    return { ...reply, body: JSON.stringify({ ...body, keys: body.keys.slice(1) }) };
  });
  assert.notEqual(link.error, "");
  assert.equal(link.hubKeyId, first);
  const after = await beat(at);
  assert.equal(after.error, "");
  assert.equal(after.hubKeyId, createInstanceKey(central.dir).id);
});

test("both sides change their key at once, and one leaves without knowing the Hub's new one", async () => {
  const { at, id } = await linked("both");
  await node.rotateNodeKey(at.sql, actor, { dir: at.dir });
  await hub.rotateHubKey(central.sql, actor, central.dir);
  const link = await beat(at);
  assert.equal(link.error, "");
  assert.equal(link.hubKeyId, createInstanceKey(central.dir).id);
  assert.equal((await seen(id)).keyId, createInstanceKey(at.dir).id);
  await hub.rotateHubKey(central.sql, actor, central.dir);
  assert.deepEqual(await node.leave(at.sql, actor, { dir: at.dir, transport: direct }), {
    ok: true,
    told: true,
  });
});

test("a code made before the Hub changed its key still works", async () => {
  const at = await site("late");
  const code = await invite();
  await hub.rotateHubKey(central.sql, actor, central.dir);
  assert.deepEqual(await enter(at, code), { ok: true });
  assert.equal((await node.showLink(at.sql))!.hubKeyId, createInstanceKey(central.dir).id);
});

// Until the recovery of the Hub is written (docs/FEDERATION-DESIGN.md, phase 6).
test("a Hub put back from an old copy cannot tell its nodes from copies", async () => {
  const { at, id } = await linked("old-hub");
  const back = await site("hub-back", await central.db.dumpDataDir("none"));
  await beat(at);
  await beat(at);
  const link = await beat(at, async (_, path, message) => {
    const reply = await hub.answerNode(back.sql, path.split("/").pop() as hub.Action, message, {
      dir: central.dir,
    });
    return { status: reply.status, body: JSON.stringify(reply.body) };
  });
  assert.equal(link.state, "suspended");
  assert.equal((await hub.listNodes(back.sql)).find((item) => item.id === id)!.reason, "duplicate");
});

test("one node cannot speak for another", async () => {
  const one = await linked("r");
  const two = await linked("s");
  const forged = { ...one.at, dir: two.at.dir };
  await beat(forged);
  assert.equal((await seen(one.id)).trust, "active");
  assert.equal((await seen(two.id)).trust, "active");
  assert.equal((await beat(one.at)).state, "active");
});

test("where a node may call: no internal service, this machine or unconfirmed private network", async () => {
  const reason = (url: string, allowPrivate = false) =>
    callHub({ url, caPem: null, allowPrivate }, "/x", "m").then(
      () => "called",
      (error: HubUnreachable) => error.reason,
    );
  for (const url of [
    "https://postgres",
    "https://localhost",
    "https://127.0.0.1",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
    "https://169.254.169.254",
    "https://0.0.0.0",
  ])
    assert.equal(await reason(url, true), "forbidden_address", url);
  assert.equal(await reason("https://10.0.0.1"), "private_address");
  assert.equal(await reason("https://192.168.1.4:8443"), "private_address");
  const code = readJoinCode(await invite())!;
  for (const url of ["http://hub.test", "https://a:b@hub.test", "https://hub.test/x", "ftp://x"])
    assert.equal(readJoinCode(writeJoinCode({ ...code, url })), null, url);
});

test("the door: only in a Hub, with limits before any signature", async () => {
  const ask = (action: string, body = "x", ip = "203.0.113.1") =>
    federationDoor(
      new Request(`http://hub.test/api/federation/v1/${action}`, {
        method: "POST",
        body,
        headers: { "x-forwarded-for": ip },
      }),
      action,
      async () => central.sql,
    );
  process.env.GRAFITO_SECRETS_DIR = central.dir;
  try {
    for (const mode of ["", "standalone", "node"]) {
      process.env.FEDERATION_MODE = mode;
      assert.equal((await ask("heartbeat")).status, 404);
    }
    process.env.FEDERATION_MODE = "hub";
    assert.equal((await ask("poll")).status, 404);
    assert.equal((await ask("heartbeat")).status, 400);
    assert.equal((await ask("heartbeat", "x".repeat(70_000))).status, 413);
    const codes = [];
    for (let round = 0; round < 12; round += 1) codes.push((await ask("enroll")).status);
    assert.deepEqual(codes.slice(-2), [429, 429]);
    assert.equal(codes[0], 400);
    assert.equal((await ask("enroll", "x", "203.0.113.2")).status, 400);
  } finally {
    delete process.env.FEDERATION_MODE;
    delete process.env.GRAFITO_SECRETS_DIR;
  }
});

test("the wait after a failure grows to five minutes, and is not the same for all", () => {
  assert.equal(node.waitAfter(1, 0), 1);
  assert.equal(node.waitAfter(3, 1), 8);
  assert.equal(node.waitAfter(50, 1), 300);
  assert.equal(node.waitAfter(50, 0.5), 150);
});

test("both records keep their chain, and no private key is in a database", async () => {
  assert.equal((await checkFederationEvents(central.sql)).brokenAt, null);
  const secret = readFileSync(join(central.dir, KEY_FILE), "utf8").trim().slice(-64);
  for (const table of ["self", "key", "node", "invite", "event"])
    assert.ok(
      !JSON.stringify(await central.sql.query(`select * from federation_${table}`)).includes(
        secret,
      ),
    );
});
