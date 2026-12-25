import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { DEFAULT_POLICY } from "../../../src/domain/classification.ts";
import { closeDatabase, loadFunctions, person, sql } from "../server-functions.ts";

/** The local settings under a policy of the Hub: they may be stricter, never less than it. */

const session = await loadFunctions("session.functions.ts");
const audit = await loadFunctions("audit.functions.ts");
const classes = await loadFunctions("classification.functions.ts");
const antivirus = await loadFunctions("clamav.functions.ts");
const { writeFloor } = await import("../../../src/server/policy-floor.ts");
const { readLocalPolicy, readPolicy } = await import("../../../src/server/classification.ts");
const { readLocalClamav, readClamavSettings } = await import("../../../src/server/clamav.ts");
const { retentionDays } = await import("../../../src/server/audit.ts");

const as = "jefa";
const DENIED = /Una política del Hub no lo permite/;

before(async () => {
  process.env.FEDERATION_MODE = "node";
  await person(as, "admin");
  await writeFloor(sql, {
    session: 3600,
    audit: 90,
    forbid: ["internal.download"],
    antivirus: true,
  });
});
after(async () => {
  delete process.env.FEDERATION_MODE;
  await closeDatabase();
});

test("the audit: longer yes, shorter no", async () => {
  assert.match((await audit.saveAuditRetention!({ as, data: { days: 30 } })).error!, DENIED);
  assert.equal((await audit.saveAuditRetention!({ as, data: { days: 120 } })).ok, true);
  assert.equal(await retentionDays(sql), 120);
});

test("the classification: what the Hub closes stays closed, and what was here is not lost", async () => {
  const shown = await readPolicy(sql);
  assert.equal(shown.internal.download, false);
  const opened = { ...shown, internal: { ...shown.internal, download: true } };
  assert.match((await classes.saveClassPolicy!({ as, data: opened })).error!, DENIED);
  const stricter = { ...shown, public: { ...shown.public, mcp: false } };
  assert.equal((await classes.saveClassPolicy!({ as, data: stricter })).ok, true);
  const local = await readLocalPolicy(sql);
  assert.equal(local.public.mcp, false);
  assert.equal(local.internal.download, DEFAULT_POLICY.internal.download);
  assert.equal(local.internal.download, true, "for when the policy goes");
});

test("the antivirus is not turned off", async () => {
  const off = { ...(await readLocalClamav(sql)), enabled: false };
  assert.match((await antivirus.saveClamavSettings!({ as, data: off })).error!, DENIED);
  assert.equal((await readClamavSettings(sql)).enabled, true);
});

test("the session: shorter yes, longer no, and a refusal signs nobody out", async () => {
  const live = async () => (await sql`select 1 from "session"`).length;
  const people = await live();
  assert.ok(people > 0);
  assert.match((await session.setSessionTtl!({ as, data: { seconds: 28800 } })).error!, DENIED);
  assert.equal(await live(), people);
  assert.equal((await session.setSessionTtl!({ as, data: { seconds: 900 } })).ok, true);
});
