import assert from "node:assert/strict";
import { test } from "node:test";
import { alertsOf, BACKUP_HOURS } from "../../../src/domain/federation/alerts.ts";
import { delegatedOnly, type Report, reportSchema } from "../../../src/domain/federation/report.ts";

const copy = (okAt: number | null, ok = true) => ({ at: okAt ?? 1, ok, okAt, encrypted: true });
const NOW = 2_000_000_000_000;

test("what cannot be is not known, and what is not understood stops nothing else", () => {
  const read = reportSchema.parse({
    monitoring: { cpu: 140, cores: 4, memory: { total: 10, used: 20 }, uptime: -1 },
    storage: { files: { total: 0, used: 0 }, database: "many" },
    services: [{ id: "grafo", state: "sleeping" }],
    security: { people: 3, secondFactor: null, fileEncryption: "on", antivirus: "on" },
    documents: [{ title: "Secreto" }],
  });
  assert.deepEqual(read, {
    monitoring: { cpu: null, cores: 4, memory: null, uptime: null },
    storage: { files: null, database: null },
    services: undefined,
    security: { people: 3, secondFactor: null, fileEncryption: "on", antivirus: "on" },
  });
});

test("names and texts have no place in a report", () => {
  const read = reportSchema.parse({
    monitoring: { cpu: 1, cores: 1, memory: null, uptime: 1, hostname: "srv-interno" },
    services: [{ id: "grafo", state: "down", detail: "http://grafeno:8080 no responde" }],
  });
  assert.ok(!/srv-interno|grafeno:8080/.test(JSON.stringify(read)));
  assert.equal(
    reportSchema.parse({ services: [{ id: "Ana Pérez", state: "on" }] }).services,
    undefined,
  );
});

test("only the sections delegated remain", () => {
  const report: Report = {
    storage: { files: null, database: 5 },
    security: { people: 1, secondFactor: 0, fileEncryption: null, antivirus: null },
  };
  assert.deepEqual(delegatedOnly(report, [{ capability: "federation.storage.read" }]), {
    storage: { files: null, database: 5 },
  });
  assert.deepEqual(delegatedOnly(report, [{ capability: "federation.users.read" }]), {});
});

const kinds = (
  report: Report | null,
  node: Partial<Parameters<typeof alertsOf>[0]> = {},
): string[] =>
  alertsOf({ trust: "active", reason: "", seenAt: NOW, report, ...node }, NOW, 180).map(
    (item) => `${item.kind}:${item.detail}`,
  );

test("alerts: who is silent, and what the report says is wrong", () => {
  assert.deepEqual(kinds(null), []);
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds(null, { seenAt: NOW - 180_000 }), []);
  assert.deepEqual(kinds(null, { seenAt: NOW - 180_001 }), ["offline:"]);
  assert.deepEqual(kinds(null, { trust: "enrolling", seenAt: null }), ["approve:"]);
  assert.deepEqual(kinds(null, { trust: "suspended", reason: "duplicate" }), ["duplicate:"]);
  assert.deepEqual(kinds(null, { trust: "suspended", seenAt: 1 }), []);
  assert.deepEqual(kinds(null, { trust: "revoked", reason: "duplicate", seenAt: 1 }), []);

  assert.deepEqual(kinds({ storage: { files: { total: 100, used: 89 }, database: 1 } }), []);
  assert.deepEqual(kinds({ storage: { files: { total: 100, used: 90 }, database: 1 } }), ["disk:"]);
  assert.deepEqual(
    kinds({
      services: [
        { id: "latex", state: "down" },
        { id: "correo", state: "off" },
        { id: "grafo", state: "on" },
      ],
      security: { people: 1, secondFactor: 1, fileEncryption: "missing", antivirus: "down" },
    }),
    ["key:", "service:antivirus,latex"],
  );
});

test("alerts of the backups: old, never good, or that did not pass the check", () => {
  const old = NOW - BACKUP_HOURS * 3_600_000 - 1;
  const backups = (part: Partial<NonNullable<Report["backups"]>>) =>
    kinds({ backups: { database: null, files: null, check: null, ...part } });
  // Not known is not an alert: the backups may be made by other means.
  assert.deepEqual(backups({}), []);
  assert.deepEqual(backups({ database: copy(NOW), files: copy(NOW) }), []);
  // One failure after a recent good one is tried again before it is news.
  assert.deepEqual(backups({ database: copy(NOW - 3_600_000, false) }), []);
  assert.deepEqual(backups({ database: copy(old), files: copy(null, false) }), [
    "backup:database,files",
  ]);
  assert.deepEqual(backups({ check: copy(NOW, false) }), ["backup:check"]);
});
