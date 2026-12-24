import assert from "node:assert/strict";
import { test } from "node:test";
import type { Report } from "../../../src/domain/federation/report.ts";
import * as node from "../../../src/server/federation/node.ts";
import {
  centralBytes,
  keptDays,
  listAlerts,
  listMetrics,
  listReports,
  saveReport,
  setKeptDays,
  sweepStatus,
  watchNodes,
} from "../../../src/server/federation/status.ts";
import {
  actor,
  beat,
  central,
  decide,
  direct,
  down,
  enter,
  idOf,
  invite,
  linked,
  site,
} from "./bench.ts";

const FULL: Report = {
  monitoring: { cpu: 40, cores: 8, memory: { total: 1000, used: 250 }, uptime: 3600 },
  storage: { files: { total: 2000, used: 500 }, database: 12_345_678_901 },
  services: [{ id: "grafo", state: "on" }],
  backups: { database: null, files: null, check: null },
  security: { people: 12, secondFactor: 3, fileEncryption: "off", antivirus: "on" },
};
const ALL = [
  "federation.monitoring.read",
  "federation.storage.read",
  "federation.services.read",
  "federation.backups.read",
  "federation.security.read",
] as const;
const measure = async () => FULL;
const delegate = (at: { sql: typeof central.sql }, names: readonly (typeof ALL)[number][]) =>
  node.saveDelegation(
    at.sql,
    actor,
    names.map((capability) => ({ capability, approval: false })),
  );
const reportOf = async (id: string) => (await listReports(central.sql)).get(id)?.report;
const LONG_AGO = 0;
const opened = async (id: string) =>
  (await listAlerts(central.sql))
    .filter((item) => item.nodeId === id && !item.closedAt)
    .map((item) => item.kind);

test("the Hub keeps the figures of the node as they are, and the node sees what it sent", async () => {
  const { at, id } = await linked("figures");
  await delegate(at, ALL);
  const link = await beat(at, direct, measure);
  assert.deepEqual(await reportOf(id), FULL);
  assert.deepEqual(link.report, FULL);
});

test("nothing is sent of what is not delegated, whatever the measure says", async () => {
  const { at, id } = await linked("cut");
  let asked: string[] = [];
  const nosy = async (_: unknown, delegated: readonly { capability: string }[]) => {
    asked = delegated.map((item) => item.capability);
    return FULL;
  };
  let sent = "";
  const listen: typeof direct = (to, path, message) => {
    sent = Buffer.from(message.split(".")[1]!, "base64url").toString();
    return direct(to, path, message);
  };
  await delegate(at, ["federation.storage.read"]);
  await beat(at, listen, nosy);
  assert.deepEqual(asked, ["federation.storage.read"]);
  assert.ok(sent.includes("12345678901") && !sent.includes("secondFactor"));
  assert.deepEqual(await reportOf(id), { storage: FULL.storage });
  // Withdrawn: the next report no longer has it.
  await delegate(at, []);
  await beat(at, listen, nosy);
  assert.deepEqual(await reportOf(id), {});
});

test("nothing is measured before the approval, nor while the node is suspended on either side", async () => {
  const at = await site("quiet");
  let measured = 0;
  const count = async () => {
    measured += 1;
    return FULL;
  };
  await enter(at, await invite());
  await delegate(at, ALL);
  await beat(at, direct, count);
  assert.equal(measured, 0);
  const id = await idOf(at);
  await decide(id, "active");
  await beat(at, direct, count);
  await beat(at, direct, count);
  assert.equal(measured, 1);
  await node.pause(at.sql, actor, true);
  assert.equal((await beat(at, direct, count)).report, null);
  assert.equal(measured, 1);
});

test("what is decided while it measures counts: a report withdrawn is not sent", async () => {
  const { at, id } = await linked("late");
  await delegate(at, ALL);
  await beat(at, direct, async () => {
    await delegate(at, ["federation.services.read"]);
    return FULL;
  });
  assert.deepEqual(await reportOf(id), { services: FULL.services });
  await beat(at, direct, async () => {
    await node.pause(at.sql, actor, true);
    return FULL;
  });
  assert.deepEqual(await reportOf(id), { services: FULL.services });
});

test("summaries: average, highest and last, by hour and by day, and what is unknown does not count", async () => {
  const { id } = await linked("sums");
  const start = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 2 * 3_600_000;
  const add = (minutes: number, cpu: number | null, database: number | null) =>
    saveReport(
      central.sql,
      id,
      {
        monitoring: { cpu, cores: null, memory: null, uptime: null },
        storage: { files: null, database },
      },
      new Date(start + minutes * 60_000),
    );
  await add(0, 10, 100);
  await add(1, 50, 200);
  await add(2, null, null);
  await add(61, 90, 300);
  const [second, first] = await listMetrics(central.sql, id, "hour");
  assert.equal(first!.at, start);
  assert.deepEqual(
    [first!.reports, first!.cpu, first!.cpuMax, first!.database, first!.memory, first!.files],
    [3, 30, 50, 200, null, null],
  );
  assert.deepEqual([second!.reports, second!.cpu], [1, 90]);
  const days = await listMetrics(central.sql, id, "day");
  assert.equal(
    days.reduce((sum, item) => sum + item.reports, 0),
    4,
  );
  assert.ok(days.every((item) => item.at % 86_400_000 === 0));
});

test("a silent node: the alert opens at its time, rings once, and ends when it speaks", async () => {
  await central.sql`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values ('adm', 'adm', 'adm@x.test', false, now(), now())`;
  await central.sql`insert into app_user_role (user_id, role_id, login_name) values ('adm', 'admin', 'adm')`;
  const { at, id } = await linked("silent");
  const bells = async () =>
    (await central.sql`select 1 as one from notice where user_id = 'adm' and title = 'Sede'`)
      .length;
  const now = Date.now();
  await watchNodes(central.sql, { upSince: LONG_AGO, now: now + 170_000 });
  assert.deepEqual(await opened(id), []);
  const before = await bells();
  await watchNodes(central.sql, { upSince: LONG_AGO, now: now + 185_000 });
  await watchNodes(central.sql, { upSince: LONG_AGO, now: now + 195_000 });
  assert.deepEqual(await opened(id), ["offline"]);
  assert.equal(await bells(), before + 1);
  await beat(at);
  await watchNodes(central.sql, { upSince: LONG_AGO });
  assert.deepEqual(await opened(id), []);
  assert.equal((await listAlerts(central.sql)).filter((item) => item.nodeId === id).length, 1);
});

test("a Hub that was stopped does not take everybody for silent", async () => {
  const { id } = await linked("restart");
  const now = Date.now() + 3_600_000;
  await watchNodes(central.sql, { upSince: now - 10_000, now });
  assert.deepEqual(await opened(id), []);
  await watchNodes(central.sql, { upSince: now - 181_000, now });
  assert.deepEqual(await opened(id), ["offline"]);
  // Another replica that has just started does not end what is open.
  await watchNodes(central.sql, { upSince: now, now });
  assert.deepEqual(await opened(id), ["offline"]);
});

test("a service that is down for a moment shows, and rings only when it lasts", async () => {
  const { at, id } = await linked("service");
  await delegate(at, ALL);
  await beat(at, direct, async () => ({ ...FULL, services: [{ id: "latex", state: "down" }] }));
  const told = async () =>
    (
      await central.sql<{ told_at: unknown }>`
        select told_at from federation_alert where node_id = ${id} and kind = 'service'`
    )[0]!.told_at;
  const now = Date.now();
  await watchNodes(central.sql, { upSince: LONG_AGO, now });
  assert.deepEqual(await opened(id), ["service"]);
  assert.equal(await told(), null);
  await watchNodes(central.sql, { upSince: LONG_AGO, now: now + 170_000 });
  assert.equal(await told(), null);
  await central.sql`update federation_node set seen_at = now() + interval '3 minutes' where id = ${id}`;
  await watchNodes(central.sql, { upSince: LONG_AGO, now: now + 185_000 });
  assert.notEqual(await told(), null);
});

test("a node that waits, one that was copied and one that was revoked", async () => {
  const at = await site("waits");
  await enter(at, await invite());
  const id = await idOf(at);
  await watchNodes(central.sql, { upSince: LONG_AGO });
  assert.deepEqual(await opened(id), ["approve"]);
  await central.sql`update federation_node set trust = 'suspended', suspended_by = 'hub',
    trust_reason = 'duplicate' where id = ${id}`;
  await watchNodes(central.sql, { upSince: LONG_AGO });
  assert.deepEqual(await opened(id), ["duplicate"]);
  await decide(id, "revoked");
  await watchNodes(central.sql, { upSince: LONG_AGO });
  assert.deepEqual(await opened(id), []);
});

test("a report that is not understood does not stop the heartbeat", async () => {
  const { at, id } = await linked("odd");
  await delegate(at, ALL);
  const link = await beat(at, direct, async () => ({ storage: "a lot" }) as unknown as Report);
  assert.equal(link.error, "");
  assert.deepEqual(await reportOf(id), {});
});

test("the Hub down: the node keeps measuring nothing for later, and goes on", async () => {
  const { at, id } = await linked("later");
  await delegate(at, ALL);
  await beat(at, direct, measure);
  await beat(at, down, async () => ({ ...FULL, services: [] }));
  assert.deepEqual(await reportOf(id), FULL);
});

test("retention: hours and ended alerts by the setting, days for two years, and nothing of who left", async () => {
  const { id } = await linked("old");
  assert.equal(await keptDays(central.sql), 90);
  assert.equal(await setKeptDays(central.sql, 6), false);
  assert.equal(await setKeptDays(central.sql, 30), true);
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  await saveReport(central.sql, id, FULL, ago(800));
  await saveReport(central.sql, id, FULL, ago(40));
  await saveReport(central.sql, id, FULL);
  await sweepStatus(central.sql);
  const left = async (period: string) =>
    (
      await central.sql`select 1 as one from federation_metric where node_id = ${id}
      and period = ${period}`
    ).length;
  assert.equal(await left("hour"), 1);
  assert.equal(await left("day"), 2);
  await decide(id, "revoked");
  await sweepStatus(central.sql);
  assert.equal(await reportOf(id), undefined);
  assert.ok((await centralBytes(central.sql)) > 0);
});
