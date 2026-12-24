import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { CompactSign, SignJWT } from "jose";
import type { Sql } from "../../../src/lib/db.ts";
import {
  checkFederationEvents,
  recordFederationEvent,
  sweepFederationEvents,
} from "../../../src/server/federation/events.ts";
import { ensureIdentity, readIdentity } from "../../../src/server/federation/identity.ts";
import {
  createInstanceKey,
  type InstanceKey,
  KEY_FILE,
} from "../../../src/server/federation/instance-key.ts";
import {
  type Outgoing,
  signMessage,
  sweepNonces,
  verifyMessage,
} from "../../../src/server/federation/signing.ts";
import { startFederation } from "../../../src/server/federation/start.ts";

const db = new PGlite({ extensions: { pg_trgm } });
const wrap = (on: Pick<PGlite, "query">): Sql => {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  return Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      ),
    {
      query,
      transaction: (run: (sql: Sql) => Promise<unknown>) =>
        db.transaction((tx) => run(wrap(tx as unknown as PGlite))),
    },
  ) as unknown as Sql;
};
const sql = wrap(db);
const root = mkdtempSync(join(tmpdir(), "grafito-federation-"));
const own = join(root, "own");

before(async () => {
  for (const name of (await readdir("migrations")).filter((item) => item.endsWith(".sql")).sort())
    await db.exec(await readFile(`migrations/${name}`, "utf8"));
});
after(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

const path = "/api/federation/v1/heartbeat";

/** Another instance this one knows. */
async function peer(name: string): Promise<{ instanceId: string; key: InstanceKey }> {
  const key = createInstanceKey(join(root, name));
  const instanceId = randomUUID();
  await sql`insert into federation_key (key_id, instance_id, public_key, state)
    values (${key.id}, ${instanceId}, ${key.publicKey}, 'active')`;
  return { instanceId, key };
}

test("standalone leaves nothing behind", async () => {
  delete process.env.FEDERATION_MODE;
  process.env.GRAFITO_SECRETS_DIR = join(root, "standalone");
  await startFederation(sql);
  assert.equal(await readIdentity(sql), null);
  for (const table of ["self", "key", "nonce", "event"]) {
    const rows = await sql.query<{ n: number }>(
      `select count(*)::int as n from federation_${table}`,
    );
    assert.equal(rows[0]!.n, 0, table);
  }
  await assert.rejects(readFile(join(root, "standalone", KEY_FILE)));
  delete process.env.GRAFITO_SECRETS_DIR;
  const shown = await sql`select key from app_permission where key like 'federation.%'`;
  assert.equal(shown.length, 0);
});

test("replicas starting at once agree on one identity, and it survives a restart", async () => {
  const made = await Promise.all([1, 2, 3, 4].map(() => ensureIdentity(sql, own)));
  assert.equal(new Set(made.map((item) => item.instanceId)).size, 1);
  assert.ok(made.every((item) => item.state === "ready"));
  assert.deepEqual(await readIdentity(sql, own), await ensureIdentity(sql, own));
  const created = await sql`select 1 from federation_event where operation = 'identity.create'`;
  assert.equal(created.length, 1);
});

test("a copy of the database without its key is not the instance, and gets no other key", async () => {
  const empty = join(root, "restored");
  assert.equal((await ensureIdentity(sql, empty)).state, "unlinked");
  await assert.rejects(readFile(join(empty, KEY_FILE)));
  createInstanceKey(join(root, "stranger"));
  assert.equal((await ensureIdentity(sql, join(root, "stranger"))).state, "unlinked");
  assert.equal((await readIdentity(sql, own))?.state, "ready");
});

test("a damaged key is an error, not a reason to make another", async () => {
  const dir = join(root, "damaged");
  createInstanceKey(dir);
  writeFileSync(join(dir, KEY_FILE), "x".repeat(80));
  await assert.rejects(ensureIdentity(sql, dir));
  assert.equal(await readFile(join(dir, KEY_FILE), "utf8"), "x".repeat(80));
});

test("the private key is nowhere in the database", async () => {
  const secret = (await readFile(join(own, KEY_FILE), "utf8")).trim().slice(-64);
  for (const table of ["federation_self", "federation_key", "federation_event", "audit_event"]) {
    const rows = await sql.query(`select * from ${table}`);
    assert.ok(!JSON.stringify(rows).includes(secret), table);
  }
});

test("a good message is taken once", async () => {
  const me = (await readIdentity(sql, own))!.instanceId;
  const a = await peer("a");
  const token = await signMessage(a, {
    targetInstanceId: me,
    path,
    operation: "orgs.rename",
    payload: { name: "ñandú" },
  });
  const read = await verifyMessage(sql, token, { target: me, path });
  assert.ok(read.ok);
  assert.equal(read.message.sourceInstanceId, a.instanceId);
  assert.deepEqual(read.message.payload, { name: "ñandú" });
  assert.deepEqual(await verifyMessage(sql, token, { target: me, path }), {
    ok: false,
    code: "replayed",
  });

  const twice = await signMessage(a, { targetInstanceId: me, path, payload: {} });
  const both = await Promise.all([1, 2].map(() => verifyMessage(sql, twice, { target: me, path })));
  assert.equal(both.filter((item) => item.ok).length, 1);
});

test("each reason to refuse a message", async () => {
  const me = (await readIdentity(sql, own))!.instanceId;
  const b = await peer("b");
  const c = await peer("c");
  const good: Outgoing = { targetInstanceId: me, path, payload: { x: 1 } };
  const code = async (token: string, more: { now?: number; path?: string } = {}) => {
    const read = await verifyMessage(sql, token, { target: me, path, ...more });
    return read.ok ? "ok" : read.code;
  };
  const now = Date.now();

  const token = await signMessage(b, good);
  const [head, body, mark] = token.split(".") as [string, string, string];
  const other = Buffer.from(
    Buffer.from(body, "base64url").toString().replace('"x":1', '"x":2'),
  ).toString("base64url");
  assert.equal(await code(`${head}.${other}.${mark}`), "bad_signature");
  const foreign = await signMessage(c, good);
  assert.equal(await code(`${head}.${body}.${foreign.split(".")[2]}`), "bad_signature");
  // C signs properly, but says that it is B.
  assert.equal(
    await code(await signMessage({ ...c, instanceId: b.instanceId }, good)),
    "bad_signature",
  );

  assert.equal(await code("not a message"), "invalid_message");
  assert.equal(await code("a".repeat(70_000)), "too_large");
  assert.equal(await code(token, { path: "/api/federation/v1/poll" }), "invalid_message");
  assert.equal(
    await code(await signMessage(b, { ...good, targetInstanceId: c.instanceId })),
    "invalid_message",
  );
  assert.equal(await code(await signMessage(b, good, now - 61_000), { now }), "clock_skew");
  assert.equal(await code(await signMessage(b, good, now + 61_000), { now }), "clock_skew");
  assert.equal(await code(await signMessage(b, good, now - 60_000), { now }), "expired");

  const stranger = createInstanceKey(join(root, "nobody"));
  assert.equal(
    await code(await signMessage({ instanceId: b.instanceId, key: stranger }, good)),
    "unknown_key",
  );

  // Other algorithms, with a key that is known.
  const none = Buffer.from(
    JSON.stringify({ alg: "none", typ: "grafito-federation+jws", kid: b.key.id }),
  ).toString("base64url");
  assert.equal(await code(`${none}.${body}.`), "bad_signature");
  const hmac = await new SignJWT({ x: 1 })
    .setProtectedHeader({ alg: "HS256", typ: "grafito-federation+jws", kid: b.key.id })
    .sign(Buffer.from(b.key.publicKey, "base64url"));
  assert.equal(await code(hmac), "bad_signature");

  /** Signed by B, but not made by `signMessage`. */
  const raw = (change: Record<string, unknown>) => {
    const whole = JSON.parse(Buffer.from(body, "base64url").toString());
    return new CompactSign(Buffer.from(JSON.stringify({ ...whole, ...change })))
      .setProtectedHeader({ alg: "EdDSA", typ: "grafito-federation+jws", kid: b.key.id })
      .sign(b.key.privateKey);
  };
  assert.equal(await code(await raw({ protocolVersion: "2.0" })), "incompatible_protocol");
  assert.equal(await code(await raw({ messageId: "1" })), "invalid_message");
  assert.equal(
    await code(await raw({ expiresAt: new Date(now + 3_600_000).toISOString() })),
    "invalid_message",
  );
  // A field of a newer version does not matter.
  assert.equal(await code(await raw({ protocolVersion: "1.7", added: true })), "ok");
});

test("a retiring key works until its hour, and a revoked one never", async () => {
  const me = (await readIdentity(sql, own))!.instanceId;
  const d = await peer("d");
  const ask = async () => {
    const token = await signMessage(d, { targetInstanceId: me, path, payload: {} });
    const read = await verifyMessage(sql, token, { target: me, path });
    return read.ok ? "ok" : read.code;
  };
  await sql`update federation_key set state = 'retiring', retire_at = now() + interval '1 hour'
    where key_id = ${d.key.id}`;
  assert.equal(await ask(), "ok");
  await sql`update federation_key set retire_at = now() - interval '1 second' where key_id = ${d.key.id}`;
  assert.equal(await ask(), "unknown_key");
  await sql`update federation_key set state = 'revoked' where key_id = ${d.key.id}`;
  assert.equal(await ask(), "unknown_key");
});

test("a message that the other side would refuse is not sent", async () => {
  const e = await peer("e");
  await assert.rejects(signMessage(e, { targetInstanceId: "hub", path, payload: {} }));
});

test("old messages are forgotten, and recent ones are not", async () => {
  await sql`update federation_nonce set expires_at = now() - interval '6 minutes'
    where message_id = (select message_id from federation_nonce limit 1)`;
  const count = async () => (await sql`select 1 from federation_nonce`).length;
  const held = await count();
  await sweepNonces(sql);
  assert.equal(await count(), held - 1);
});

test("the record: events at once keep the chain, and a change shows", async () => {
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      recordFederationEvent(sql, {
        actor: "Ana",
        operation: "test.run",
        resource: `r${index} \0 \ud800`,
        correlationId: randomUUID(),
        outcome: index % 2 ? "ok" : "denied",
      }),
    ),
  );
  const whole = await checkFederationEvents(sql);
  assert.equal(whole.brokenAt, null);
  assert.ok(whole.checked >= 21);
  const local =
    await sql`select 1 from audit_event where area = 'Federación' and action = 'test.run'`;
  assert.equal(local.length, 20);

  const [row] = await sql<{ seq: number }>`
    select seq from federation_event where outcome = 'denied' order by seq limit 1`;
  await sql`update federation_event set outcome = 'ok' where seq = ${row!.seq}`;
  assert.equal((await checkFederationEvents(sql)).brokenAt, Number(row!.seq));
  await sql`update federation_event set outcome = 'denied' where seq = ${row!.seq}`;
  assert.equal((await checkFederationEvents(sql)).brokenAt, null);

  // One taken out of the middle.
  await sql`delete from federation_event where seq = ${row!.seq}`;
  assert.notEqual((await checkFederationEvents(sql)).brokenAt, null);
});

test("retention takes the oldest and keeps the last, so the chain goes on", async () => {
  await sql`delete from federation_event`;
  for (let index = 0; index < 5; index += 1)
    await recordFederationEvent(sql, { operation: "test.keep", outcome: "ok" });
  const seqs = (await sql<{ seq: number }>`select seq from federation_event order by seq`).map(
    (row) => Number(row.seq),
  );
  // Old by its date only: the chain would show it, and here only the sweep is looked at.
  await sql`update federation_event set at = now() - interval '91 days' where seq <= ${seqs[1]}`;
  await sweepFederationEvents(sql);
  assert.deepEqual(await checkFederationEvents(sql), { checked: 3, brokenAt: null });

  await sql`update federation_event set at = now() - interval '91 days'`;
  await sweepFederationEvents(sql);
  assert.equal((await sql`select 1 from federation_event`).length, 1);
});

test("a server whose key is of another one says so and goes on", async () => {
  const dir = join(root, "moved");
  createInstanceKey(dir);
  copyFileSync(join(root, "stranger", KEY_FILE), join(dir, KEY_FILE));
  process.env.GRAFITO_SECRETS_DIR = dir;
  process.env.FEDERATION_MODE = "node";
  const said: string[] = [];
  const { error } = console;
  console.error = (...parts: unknown[]) => void said.push(parts.join(" "));
  try {
    await startFederation(sql);
    process.env.FEDERATION_MODE = "nodo";
    await startFederation(sql);
  } finally {
    console.error = error;
    delete process.env.FEDERATION_MODE;
    delete process.env.GRAFITO_SECRETS_DIR;
  }
  assert.match(said[0]!, /no está en la carpeta/);
  assert.match(said[1]!, /FEDERATION_MODE=nodo no es válido/);
});
