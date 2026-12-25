/**
 * A hundred simulated nodes on a light Hub, as it is installed: every one with its own key, a
 * request always held, a heartbeat a minute with a full report and three policies. It measures
 * processor, memory, disk and delay, how many heartbeats fit in a second, and how long the hundred
 * take to come back when the Hub is restored from a copy. Run by hand (about five minutes):
 *
 *   docker compose -f tests/federation/compose.yml build
 *   node --experimental-strip-types --test tests/federation/load.e2e.mjs
 *
 * LOAD_NODES and LOAD_SECONDS change how many and for how long.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Agent, request } from "node:http";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { keyFromSeed } from "../../src/server/federation/instance-key.ts";
import { signMessage } from "../../src/server/federation/signing.ts";

process.env.FEDERATION_LIGHT = "1";
process.env.FEDERATION_HEARTBEAT = "60";
const { compose, docker, enter, pages, project, query, SITES, until } = await import("./bench.mjs");

const NODES = Number(process.env.LOAD_NODES ?? 100);
const SECONDS = Number(process.env.LOAD_SECONDS ?? 130);
const HUB = ["app", "backup", "gateway", "postgres"];
const agent = new Agent({ keepAlive: true, maxSockets: 1000 });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** All of them come from this address, as behind a proxy that Grafito does not know. */
function post(path, body, signal) {
  return new Promise((resolve, reject) => {
    const call = request(
      { host: "127.0.0.1", port: SITES.hub.port, path, method: "POST", agent, signal },
      (reply) => {
        const parts = [];
        reply.on("data", (part) => parts.push(part));
        reply.on("end", () =>
          resolve({ status: reply.statusCode, body: Buffer.concat(parts).toString() }),
        );
        reply.on("error", reject);
      },
    );
    call.on("error", reject);
    call.end(body);
  });
}

const delegation = [
  "monitoring.read",
  "storage.read",
  "services.read",
  "backups.read",
  "security.read",
  "users.read",
  "users.manage",
  "policies.read",
  "policies.manage",
].map((name) => ({
  capability: `federation.${name}`,
  approval: false,
  limited: false,
  until: null,
}));
const report = () => ({
  monitoring: {
    cpu: Math.random() * 100,
    cores: 8,
    memory: { total: 16e9, used: 8e9 + Math.random() * 1e9 },
    uptime: 1000,
  },
  storage: { files: { total: 2e12, used: 1e12 }, database: 5e9 },
  services: ["grafo", "latex", "correo", "minio", "redis"].map((id) => ({ id, state: "on" })),
  backups: { database: null, files: null, check: null },
  security: { people: 400, secondFactor: 100, fileEncryption: "on", antivirus: "on" },
});

const nodes = Array.from({ length: NODES }, (_, index) => ({
  id: randomUUID(),
  name: `Sede ${String(index + 1).padStart(3, "0")}`,
  key: keyFromSeed(randomBytes(32)),
  continuity: randomBytes(32).toString("base64url"),
  policies: [],
  trust: "active",
  seen: 0,
}));
let hub;
let hubKey;
const problems = [];
const took = { heartbeat: [] };
let polls = 0;
let stop = new AbortController();

async function say(node, action, payload, signal) {
  const path = `/api/federation/v1/${action}`;
  const message = await signMessage(
    { instanceId: node.id, key: node.key },
    { targetInstanceId: hub, path, payload: { ...payload, hubKey } },
  );
  const reply = await post(path, message, signal);
  if (reply.status !== 200) throw new Error(`${action} ${reply.status} ${reply.body.slice(0, 80)}`);
  const { message: signed } = JSON.parse(reply.body);
  return JSON.parse(Buffer.from(signed.split(".")[1], "base64url")).payload;
}

/** One at a time for each node, as a real one. */
function beat(node, note = took.heartbeat) {
  const turn = (node.turn ?? Promise.resolve()).then(() => beatNow(node, note));
  node.turn = turn.catch(() => {});
  return turn;
}
async function beatNow(node, note) {
  const began = performance.now();
  const answer = await say(node, "heartbeat", {
    name: node.name,
    software: "0.1.1",
    paused: false,
    delegation,
    continuity: node.continuity,
    report: report(),
    policies: node.policies,
  });
  note.push(performance.now() - began);
  node.continuity = answer.continuity ?? node.continuity;
  node.trust = answer.trust;
  node.reason = answer.reason;
  node.seen = Date.now();
  node.policies = (answer.policies ?? []).map(({ id, version, digest }) => ({
    id,
    version,
    digest,
    rules: [{ rule: "session.max", state: "compliant", applied: true, now: 3600 }],
    exceptions: [],
  }));
}

/** What a node does by itself until it is told to stop. */
function live(node, signal) {
  const rest = (ms) => wait(ms, null, { signal }).catch(() => {});
  const beating = (async () => {
    await rest(Math.random() * 60_000);
    while (!signal.aborted) {
      await beat(node).catch((error) => problems.push(error.message));
      await rest(60_000);
    }
  })();
  const polling = (async () => {
    while (!signal.aborted) {
      try {
        const answer = await say(node, "poll", {}, signal);
        polls += 1;
        if (answer.trust === "active") continue;
        // As the real one: it stops asking, says a heartbeat at once, and then one a minute.
        node.suspended?.(performance.now());
        await beat(node);
        while (node.trust !== "active" && !signal.aborted) await rest(200);
      } catch (error) {
        if (!signal.aborted) problems.push(error.message);
        await pause(500);
      }
    }
  })();
  return Promise.all([beating, polling]);
}

const at = (list, share) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? NaN;
};
const delays = (list) =>
  `median ${at(list, 0.5).toFixed(0)} ms, 95% ${at(list, 0.95).toFixed(0)} ms, ` +
  `most ${Math.max(...list).toFixed(0)} ms (${list.length})`;

const watching = new Set();
/** The containers of the Hub, about once a second. Returns how to stop and what was seen. */
function watch() {
  const names = compose("ps", "-q", ...HUB)
    .split("\n")
    .filter(Boolean);
  const seen = {};
  const child = spawn("docker", [
    "stats",
    "--format",
    "{{.Name}} {{.CPUPerc}} {{.MemUsage}}",
    ...names,
  ]);
  watching.add(child);
  child.stdout.on("data", (part) => {
    for (const [, name, cpu, amount, unit] of String(part).matchAll(
      new RegExp(`${project}-(\\w+)-1 ([\\d.]+)% ([\\d.]+)(\\w+)`, "g"),
    )) {
      const mb = Number(amount) * { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit];
      (seen[name] ??= []).push({ cpu: Number(cpu), mb });
    }
  });
  return () => {
    child.kill();
    return Object.fromEntries(
      Object.entries(seen).map(([name, list]) => [
        name,
        {
          cpu: list.reduce((sum, item) => sum + item.cpu, 0) / list.length,
          most: Math.max(...list.map((item) => item.cpu)),
          mb: Math.max(...list.map((item) => item.mb)),
        },
      ]),
    );
  };
}
const usage = (seen) =>
  Object.entries(seen)
    .map(
      ([name, item]) =>
        `${name}: ${item.cpu.toFixed(1)}% of a core (most ${item.most.toFixed(0)}%), ${item.mb.toFixed(0)} MB`,
    )
    .join("\n    ");
const found = {};
const tell = (name, text) => {
  found[name] = text;
  console.log(`  ${name}:\n    ${text}`);
};
/** The tables that take the most, in KB. */
const tables = async () =>
  Object.fromEntries(
    (
      await query(
        "hub",
        `select relname, pg_total_relation_size(oid)::int / 1024 kb from pg_class
         where relkind = 'r' and relname like 'federation%'`,
      )
    ).map((row) => [row.relname, row.kb]),
  );
const size = async () => Number((await query("hub", `select pg_database_size('grafito') n`))[0].n);

let lives = [];
const start = () => {
  stop = new AbortController();
  lives = nodes.map((node) => live(node, stop.signal));
};
const end = async () => {
  stop.abort();
  await Promise.all(lives);
};

before(async () => {
  const [self] = await query("hub", `select instance_id, key_id from federation_self`);
  hub = self.instance_id;
  hubKey = self.key_id;
  const policies = [];
  for (const name of ["A", "B", "C"]) {
    const id = randomUUID();
    const now = new Date().toISOString();
    const text = JSON.stringify({
      policyId: id,
      version: 1,
      issuer: hub,
      name,
      issuedAt: now,
      startsAt: now,
      rules: { "session.max": 3600 },
    });
    await query(
      "hub",
      `insert into federation_policy (id, name, created_by) values ($1, $2, 'x')`,
      [id, name],
    );
    await query(
      "hub",
      `insert into federation_policy_version (policy_id, version, document, digest, starts_at, published_by)
       values ($1, 1, $2, $3, now(), 'x')`,
      [id, text, createHash("sha256").update(text).digest("hex")],
    );
    policies.push(id);
  }
  for (const node of nodes) {
    // As if each had been approved: joining one by one is in federation.e2e.mjs.
    await query(
      "hub",
      `insert into federation_node (id, name, trust, delegation, continuity_hash, approved_by, approved_at)
       values ($1, $2, 'active', $3, $4, 'x', now())`,
      [
        node.id,
        node.name,
        JSON.stringify(delegation),
        createHash("sha256").update(node.continuity).digest(),
      ],
    );
    await query(
      "hub",
      `insert into federation_key (key_id, instance_id, public_key, state) values ($1, $2, $3, 'active')`,
      [node.key.id, node.id, node.key.publicKey],
    );
    for (const id of policies)
      await query(
        "hub",
        `insert into federation_policy_assignment (policy_id, node_id, assigned_by) values ($1, $2, 'x')`,
        [id, node.id],
      );
  }
});
after(async () => {
  stop.abort();
  agent.destroy();
  for (const child of watching) child.kill();
  console.log(JSON.stringify(found, null, 2));
});

test(`${NODES} nodes at their usual pace`, { timeout: 600_000 }, async () => {
  const seen = watch();
  await pause(15_000);
  tell("at rest", usage(seen()));
  start();
  // All of them have spoken once before it is measured.
  await until(() => nodes.every((node) => node.seen), "every node spoke", 90_000);
  took.heartbeat.length = 0;
  polls = 0;
  const [before, had, over] = [await size(), await tables(), watch()];
  const began = Date.now();
  // Meanwhile somebody looks at the screen, and suspends a node and resumes it.
  const page = pages.hub;
  const screen = [];
  const asked = [];
  const woken = [];
  while (Date.now() - began < SECONDS * 1000) {
    const opened = performance.now();
    await page.reload();
    await page.locator(`[data-node="Sede 001"]`).waitFor();
    screen.push(performance.now() - opened);
    asked.push(
      ...(await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .filter((item) => item.name.includes("/_serverFn/"))
          .sort((a, b) => b.encodedBodySize - a.encodedBodySize)
          .slice(0, 1)
          .map((item) => item.duration),
      )),
    );
    const node = nodes[woken.length % NODES];
    const row = page.locator(`[data-node="${node.name}"]`);
    const heard = new Promise((resolve) => (node.suspended = resolve));
    const clicked = performance.now();
    await row.getByRole("button", { name: "Suspender", exact: true }).click();
    const when = await Promise.race([heard, pause(10_000)]);
    assert.ok(when, `${node.name} heard that it is suspended`);
    woken.push(when - clicked);
    // It hears this one with its next heartbeat.
    await row.getByRole("button", { name: "Reanudar", exact: true }).click();
    await pause(8_000);
  }
  const seconds = (Date.now() - began) / 1000;
  tell("usual pace", usage(over()));
  tell("heartbeat", delays(took.heartbeat));
  tell("requests", `${((took.heartbeat.length + polls) / seconds).toFixed(1)} a second`);
  tell("a decision reaches the node", delays(woken));
  tell("the screen with all of them, reloading the page", delays(screen));
  tell("of it, the answer of the Hub", delays(asked));
  const grown = Object.entries(await tables())
    .map(([name, kb]) => [name, kb - (had[name] ?? 0)])
    .filter(([, kb]) => kb > 0);
  tell("tables that grew", grown.map(([name, kb]) => `${name} ${kb} KB`).join(", "));
  tell(
    "database",
    `${(before / 1e6).toFixed(1)} MB, and ${(((await size()) - before) / 1024).toFixed(0)} KB more in ${seconds.toFixed(0)} s`,
  );
  assert.deepEqual(problems, []);
  assert.ok(at(took.heartbeat, 0.95) < 500, "heartbeats under half a second");
  // Seconds would be it asking a service that a light Hub does not have.
  assert.ok(at(screen, 0.95) < 2000, "the screen opens at once");
  const [{ n }] = await query(
    "hub",
    `select count(*)::int n from federation_node where trust = 'active' and seen_at > now() - interval '130 seconds'`,
  );
  assert.equal(n, NODES);
});

test("as many heartbeats as fit", { timeout: 120_000 }, async () => {
  await end();
  // A heartbeat signed in the same millisecond as the last one, or before, is refused.
  const note = [];
  const over = watch();
  const began = performance.now();
  await Promise.all(
    nodes.map(async (node) => {
      for (let turn = 0; turn < 25; turn += 1) await beat(node, note);
    }),
  );
  const seconds = (performance.now() - began) / 1000;
  tell("as many as fit", `${(note.length / seconds).toFixed(0)} a second; ${delays(note)}`);
  tell("then", usage(over()));
  assert.deepEqual(problems, []);
  // A hundred nodes ask for less than two.
  assert.ok(note.length / seconds > 20);
});

test(
  "restored from a copy: all of them come back without linking again",
  { timeout: 300_000 },
  async () => {
    const copying = performance.now();
    compose("exec", "-T", "backup", "grafito-backup", "now");
    tell("copying", `${((performance.now() - copying) / 1000).toFixed(1)} s`);
    await Promise.all(nodes.map((node) => beat(node, [])));
    await Promise.all(nodes.map((node) => beat(node, [])));
    compose("stop", "app");
    const restoring = performance.now();
    compose("exec", "-T", "backup", "grafito-backup", "restore-db");
    compose("up", "-d", "--wait", "--no-build", "app");
    tell("restoring", `${((performance.now() - restoring) / 1000).toFixed(1)} s until it answers`);
    // The gateway looks for the app again every ten seconds: until then a node hears 502 and, as the
    // real one, calls later.
    const began = performance.now();
    await Promise.all(
      nodes.map(async (node) => {
        for (;;) {
          try {
            return await beat(node, []);
          } catch (error) {
            if (!/ 502 /.test(error.message) || performance.now() - began > 30_000) throw error;
            await pause(1000);
          }
        }
      }),
    );
    tell(
      "all of them back",
      `${((performance.now() - began) / 1000).toFixed(1)} s, called at once`,
    );
    await Promise.all(nodes.map((node) => beat(node, [])));
    assert.ok(
      nodes.every((node) => node.trust === "active"),
      "none was taken for a copy",
    );
    // And the copy of one of them still is.
    const copy = { ...nodes[0] };
    await beat(nodes[0], []);
    await beat(nodes[0], []);
    await beat(copy, []);
    assert.deepEqual([copy.trust, copy.reason], ["suspended", "duplicate"]);
    pages.hub = await enter("hub", "admin@grafito.app");
    await pages.hub
      .locator('[data-ui="hub-restored"]')
      .getByText(`${NODES - 1} de ${NODES}`)
      .or(pages.hub.locator('[data-ui="hub-restored"]').getByText(`${NODES} de ${NODES}`))
      .waitFor();
  },
);

test("what it takes on disk", async () => {
  const of = (service, path) =>
    Number(compose("exec", "-T", service, "du", "-sk", path).split(/\s/)[0]) / 1024;
  const images = docker("image", "ls", "--format", "{{.Repository}}:{{.Tag}} {{.Size}}")
    .split("\n")
    .filter((line) =>
      /^(grafito-federation-test|postgres:16-alpine|nginx:1.31.11-alpine)/.test(line),
    );
  const logs = compose("logs", "--no-log-prefix", ...HUB).length;
  tell(
    "disk",
    [
      `Postgres ${of("postgres", "/var/lib/postgresql/data").toFixed(0)} MB, of them ${of("postgres", "/var/lib/postgresql/data/pg_wal").toFixed(0)} MB of WAL`,
      `copies ${of("backup", "/backups").toFixed(1)} MB`,
      `logs ${(logs / 1024).toFixed(0)} KB`,
      ...images,
    ].join("\n    "),
  );
});
