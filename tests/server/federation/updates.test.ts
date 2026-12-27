import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DAY_MS } from "../../../src/domain/federation/updates.ts";
import "../server-functions.ts";
import type { Site } from "./bench.ts";

/**
 * An update that the Hub asks for: approved with a day, moved, dropped, late and done. What runs in
 * these tests says the version of package.json, 0.1.1 or later.
 */

const { actor, beat, direct, linked, seen } = await import("./bench.ts");
const asking = await import("../../../src/server/federation/asking.ts");
const inbox = await import("../../../src/server/federation/inbox.ts");
const node = await import("../../../src/server/federation/node.ts");
const { poll, workNow } = await import("../../../src/server/federation/poll.ts");
const releases = await import("../../../src/server/federation/releases.ts");
const updates = await import("../../../src/server/federation/updates.ts");
const { remoteEffects } = await import("../../../src/server/remote.ts");
const { APP_VERSION } = await import("../../../src/server/version.ts");

const boss = { id: "u1", name: "Olga", secondFactor: true, everything: true };
const NEXT = "99.0.0";
const HOUR = 3_600_000;
const soon = () => Date.now() + 3 * DAY_MS;

async function joined(name: string, approval = true) {
  const hub = (await import("./bench.ts")).central;
  await hub.sql`
    insert into "user" (id, name, email, "emailVerified") values ('u1', 'Olga', 'o@x.test', true)
    on conflict do nothing
  `;
  const made = await linked(name);
  assert.deepEqual(
    await node.saveDelegation(made.at.sql, actor, [
      { capability: "federation.updates.request", approval },
    ]),
    { ok: true },
  );
  await beat(made.at);
  return { ...made, hub };
}
async function call(at: Site) {
  const options = { dir: at.dir, transport: direct };
  await poll(at.sql, remoteEffects, options);
  await workNow(at.sql, remoteEffects, options);
}
async function ask(hub: Site, id: string, version = NEXT, before = Date.now() + 30 * DAY_MS) {
  const input = { version, before, urgent: true };
  return asking.askCommand(hub.sql, boss, id, "updates.request", input, `Grafito ${version}`);
}
const stateOf = async (hub: Site, id: string) =>
  (await asking.listOperations(hub.sql)).find((item) => item.id === id)!;
const told = async (at: Site) =>
  (await at.sql<{ kind: string }>`select kind from notice order by created_at`)
    .map((row) => row.kind)
    .filter((kind) => kind.startsWith("update"));

test("asked, approved with a day, moved and dropped: the Hub sees each step", async () => {
  // Without approval in the delegation: it is asked for all the same.
  const { at, id, hub } = await joined("plan", false);
  const asked = await ask(hub, id);
  assert.ok(asked.ok);
  await call(at);
  assert.equal((await stateOf(hub, asked.id)).state, "awaiting_approval");
  assert.equal(await updates.readPlan(at.sql), null);
  const [shown] = await inbox.listReceived(at.sql, remoteEffects);
  assert.equal(shown!.described!.subject, `Grafito ${NEXT}`);
  assert.deepEqual(
    shown!.described!.changes.map((item) => item.what),
    ["Versión", "Antes del", "Urgente"],
  );

  // Nobody approves it without saying when, nor for yesterday.
  assert.equal((await inbox.decideReceived(at.sql, actor, asked.id, true)).ok, false);
  assert.equal((await inbox.decideReceived(at.sql, actor, asked.id, true, 1)).ok, false);
  const day = soon();
  assert.deepEqual(await inbox.decideReceived(at.sql, actor, asked.id, true, day), { ok: true });
  await call(at);
  assert.equal((await stateOf(hub, asked.id)).state, "succeeded");
  const plan = (await updates.readPlan(at.sql))!;
  assert.deepEqual(
    [plan.version, plan.at, plan.state, plan.urgent, plan.approvedBy],
    [NEXT, day, "planned", true, "Ana"],
  );
  assert.match(plan.askedBy, /^Olga @ /);

  await beat(at, direct, undefined, "0102_federation_update.sql");
  const node1 = await seen(id);
  assert.deepEqual(node1.update, { version: NEXT, at: day, state: "planned" });
  assert.equal(node1.data, "0102_federation_update.sql");

  assert.deepEqual(await updates.changePlan(at.sql, actor, day + HOUR), { ok: true });
  assert.equal((await updates.changePlan(at.sql, actor, Date.now() - 1)).ok, false);
  await beat(at);
  assert.equal((await seen(id)).update!.at, day + HOUR);
  assert.deepEqual(await updates.changePlan(at.sql, actor, null), { ok: true });
  await beat(at);
  assert.equal((await seen(id)).update!.state, "dropped");
  assert.equal((await updates.changePlan(at.sql, actor, day)).ok, false);
});

test("a second request does not touch the plan until it is approved, and there is one", async () => {
  const { at, id, hub } = await joined("second");
  const first = await ask(hub, id);
  assert.ok(first.ok);
  await call(at);
  await inbox.decideReceived(at.sql, actor, first.id, true, soon());
  await call(at);
  const second = await ask(hub, id, "99.1.0");
  assert.ok(second.ok);
  await call(at);
  assert.equal((await updates.readPlan(at.sql))!.version, NEXT);
  const waits = (await inbox.listReceived(at.sql, remoteEffects)).find((item) => item.described)!;
  assert.ok(waits.described!.changes.some((item) => item.before === NEXT));
  await inbox.decideReceived(at.sql, actor, second.id, true, soon());
  await call(at);
  // Told again because the answer was lost: still one.
  await hub.sql`update federation_operation set state = 'dispatched', ended_at = null, sent_at = null,
    input = '{}'::jsonb where id = ${second.id}`;
  await call(at);
  assert.equal((await at.sql`select 1 from federation_update`).length, 1);
  assert.equal((await updates.readPlan(at.sql))!.version, "99.1.0");
});

test("the instance refuses: going back, the same one, a past date, and what is not delegated", async () => {
  const { at, id, hub } = await joined("refuse");
  for (const [version, before] of [
    [APP_VERSION, soon()],
    ["0.0.1", soon()],
    [NEXT, Date.now() + 500 * DAY_MS],
  ] as const) {
    const asked = await ask(hub, id, version, before);
    assert.ok(asked.ok);
    await call(at);
    const { state, message } = await stateOf(hub, asked.id);
    assert.equal(state, "rejected", version);
    assert.ok(message);
  }
  // Asked with one more field, by a Hub that does not check.
  const asked = await ask(hub, id);
  assert.ok(asked.ok);
  await hub.sql`
    update federation_operation set input = input || ${JSON.stringify({ at: soon(), by: "Ana" })}::jsonb
    where id = ${asked.id}
  `;
  await call(at);
  const refused = await stateOf(hub, asked.id);
  assert.deepEqual([refused.state, refused.code], ["rejected", "invalid_payload"]);

  // Taken back at the instance before the Hub knows.
  const late = await ask(hub, id);
  assert.ok(late.ok);
  await node.saveDelegation(at.sql, actor, [
    { capability: "federation.users.read", approval: false },
  ]);
  await call(at);
  assert.equal((await stateOf(hub, late.id)).code, "capability_not_delegated");
  assert.equal(await updates.readPlan(at.sql), null);
  assert.equal(
    (await inbox.listReceived(at.sql, remoteEffects)).some((item) => item.described),
    false,
  );
});

test("the bell once the day before and once at the hour; then late, and done with the new version", async () => {
  const { at, id, hub } = await joined("tend");
  await at.sql`
    insert into "user" (id, name, email, "emailVerified") values ('u1', 'Ana', 'a@x.test', true)
    on conflict do nothing
  `;
  await at.sql`
    insert into app_user_role (user_id, role_id, login_name) values ('u1', 'admin', 'ana')
    on conflict do nothing
  `;
  const asked = await ask(hub, id);
  assert.ok(asked.ok);
  await call(at);
  const day = soon();
  await inbox.decideReceived(at.sql, actor, asked.id, true, day);
  await call(at);
  const tend = (now: number, running = APP_VERSION) => updates.tendPlan(at.sql, running, now);

  await tend(day - 25 * HOUR);
  assert.deepEqual(await told(at), []);
  await tend(day - 23 * HOUR);
  await tend(day - 22 * HOUR);
  assert.deepEqual(await told(at), ["update-soon"]);
  await tend(day + 1);
  await tend(day + 2);
  assert.deepEqual(await told(at), ["update-soon", "update-now"]);

  await at.sql`update federation_update set at = now() - interval '1 minute'`;
  await beat(at);
  assert.equal((await seen(id)).update!.state, "late");

  await tend(Date.now(), NEXT);
  assert.equal((await updates.readPlan(at.sql))!.state, "done");
  await beat(at);
  assert.equal((await seen(id)).update!.state, "done");

  // No longer delegated: the Hub forgets it, and the instance does not.
  await node.saveDelegation(at.sql, actor, []);
  await beat(at);
  assert.equal((await seen(id)).update, null);
  assert.equal((await updates.readPlan(at.sql))!.state, "done");
});

test("before it: copies and calls, and what is not known", async () => {
  const { at } = await joined("checks");
  const nothing = async () => ({ database: null, files: null, check: null, space: null });
  const byId = async () =>
    Object.fromEntries(
      (await updates.planChecks(at.sql, nothing)).map((item) => [item.id, item.ok]),
    );
  assert.deepEqual(await byId(), {
    database: null,
    files: null,
    restore: null,
    space: null,
    calls: true,
  });
});

test("the Hub asks GitHub only when it is turned on, once a day, and tells once", async () => {
  const { at } = await joined("releases");
  const { sql } = at;
  const asked: { url: string; init: RequestInit }[] = [];
  let answer = (): Response | Promise<Response> => new Response("", { status: 500 });
  const ask = async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return answer();
  };
  const release = (version: string) => () =>
    Response.json({
      tag_name: `v${version}`,
      published_at: "2027-01-12T10:00:00Z",
      draft: false,
      prerelease: false,
    });
  const look = (now = false) => releases.lookForReleases(sql, "0.2.0", { now, ask });
  const known = async () => (await releases.readReleases(sql))?.newest?.version;
  const tomorrow = () =>
    sql`update app_setting set value = '0' where key = 'job:federation_releases'`;
  const bells = async () =>
    (await sql<{ title: string }>`select title from notice where kind = 'update-new'`).map(
      (row) => row.title,
    );
  await sql`
    insert into "user" (id, name, email, "emailVerified") values ('u9', 'Eva', 'e@x.test', true)
    on conflict do nothing
  `;
  await sql`insert into app_role (id, name) values ('r9', 'Federación') on conflict do nothing`;
  await sql`
    insert into app_permission (key, label, description, area)
    values ('federation.manage', 'x', 'x', 'x') on conflict do nothing
  `;
  await sql`insert into app_role_permission (role_id, permission_key) values ('r9', 'federation.manage')`;
  await sql`insert into app_user_role (login_name, user_id, role_id) values ('eva', 'u9', 'r9')`;

  await look();
  await look(true);
  assert.equal(asked.length, 0);
  assert.equal(await releases.readReleases(sql), null);

  // Turned on, it asks at once: one fixed address, with nothing of the installation.
  await releases.turnReleases(sql, true);
  await look(true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url, "https://api.github.com/repos/Seerendo/grafito/releases/latest");
  assert.deepEqual(asked[0]!.init.headers, {
    accept: "application/vnd.github+json",
    "user-agent": "Grafito",
  });
  assert.equal(asked[0]!.init.body, undefined);
  assert.equal(asked[0]!.init.redirect, "error");
  const first = await releases.readReleases(sql);
  assert.ok(first!.lookedAt);
  assert.deepEqual([first!.answered, first!.newest], [false, null]);

  // Not again until tomorrow.
  answer = release("0.3.0");
  await look();
  assert.equal(asked.length, 1);
  await tomorrow();
  await look();
  assert.equal(await known(), "0.3.0");
  await tomorrow();
  await look();
  assert.deepEqual(await bells(), ["0.3.0"]);

  // Whatever it answers, what was known stays.
  for (const strange of [
    () => new Response("<html>"),
    () => new Response("x".repeat(1_100_000)),
    () => Response.json({ tag_name: "v9.9.9; reboot" }),
    () => new Response("{}", { status: 403 }),
    () => Promise.reject(new Error("no way out")),
  ]) {
    answer = strange;
    await tomorrow();
    await look();
    const now = await releases.readReleases(sql);
    assert.deepEqual([now!.answered, now!.newest?.version], [false, "0.3.0"]);
  }

  // Turned off while it was asking: it stays off, and nothing is kept.
  answer = async () => {
    await releases.turnReleases(sql, false);
    return release("0.4.0")();
  };
  await look(true);
  assert.equal(await releases.readReleases(sql), null);
  assert.deepEqual(await bells(), ["0.3.0"]);

  // One that is not above the Hub's own rings nothing.
  await releases.turnReleases(sql, true);
  answer = release("0.2.0");
  await look(true);
  assert.equal(await known(), "0.2.0");
  assert.deepEqual(await bells(), ["0.3.0"]);
});

test("nothing of this starts a process nor speaks to Docker", () => {
  for (const file of [
    "src/server/federation/updates.ts",
    "src/server/federation/releases.ts",
    "src/domain/federation/updates.ts",
    "src/components/admin/federation/Updates.tsx",
  ])
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /child_process|docker\.sock|\bspawn\b|\bexec(File)?\(|process\.(exit|kill)/,
    );
});
