import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MODULES } from "../../src/domain/modules/catalog.ts";
import { STARTS } from "../../src/domain/modules/starts.ts";
import { closeDatabase, loadFunctions, sql } from "./server-functions.ts";

/** What a new installation starts with (docs/MODULES-DESIGN.md, phase 6). */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SETUP_CODE = "codigo-de-prueba";

let admin: Record<string, (call?: any) => Promise<any>>;
let first: typeof import("../../src/server/first-modules.ts");
let switches: typeof import("../../src/server/switches.ts");
const on = async () =>
  (await sql<{ id: string }>`select id from app_plugin where enabled order by id`).map(
    ({ id }) => id,
  );
const every = MODULES.filter((module) => !module.fixed)
  .map(({ id }) => id)
  .sort();
const install = (data: object = {}) =>
  admin.createInitialAdmin!({
    data: { username: "jefa", password: "una-de-prueba", setupCode: "codigo-de-prueba", ...data },
  });

before(async () => {
  admin = (await loadFunctions("admin.functions.ts")) as never;
  first = (await loadFunctions("first-modules.ts")) as never;
  switches = (await loadFunctions("switches.ts")) as never;
});
after(closeDatabase);

test("each start is of modules that exist, with those they need", () => {
  for (const { id, modules } of STARTS)
    for (const one of modules ?? []) {
      const module = MODULES.find((known) => known.id === one);
      assert.ok(module && !module.fixed, `${id}: ${one}`);
      for (const needed of module.needs ?? [])
        assert.ok((modules as readonly string[]).includes(needed), `${id}: ${one} → ${needed}`);
    }
});

test("a new one is asked, and each start leaves on what it says", async () => {
  const state = await admin.accessState!();
  assert.deepEqual(
    state.starts.map((start: { id: string }) => start.id),
    ["nucleo", "colaboracion", "completo"],
  );
  assert.equal(state.starts[2].modules.length, every.length);
  assert.equal(await switches.moduleOn(sql, "chat"), true);
  await first.startWith(sql, "completo");
  assert.deepEqual(await on(), every);
  await first.startWith(sql, "colaboracion");
  assert.deepEqual(await on(), [...STARTS[1].modules].sort());
  await first.startWith(sql, "nucleo");
  assert.deepEqual(await on(), []);
  assert.equal(await switches.moduleOn(sql, "chat"), false, "at once, and not in 5 s");
});

test("a wrong code changes nothing", async () => {
  await sql`update app_plugin set enabled = true`;
  assert.equal((await install({ setupCode: "otro" })).ok, false);
  assert.deepEqual(await on(), every);
});

test("one that has accounts is not asked nor changed, without an administrator either", async () => {
  await sql`insert into "user" (id, name, email, "emailVerified") values ('ana', 'Ana', 'ana@x.test', false)`;
  assert.deepEqual((await admin.accessState!()).starts, []);
  assert.equal(await first.startWith(sql, "nucleo"), false);
  assert.equal((await install()).ok, true);
  assert.deepEqual(await on(), every);
  await sql`delete from "user"`;
  await sql`delete from app_admin`;
  await sql`delete from app_setting where key = 'job:setup-admin'`;
});

test("without choosing it is the core, and later it does not change", async () => {
  await sql`update app_plugin set enabled = true`;
  const made = await install();
  assert.equal(made.ok, true, made.error);
  assert.deepEqual(await on(), []);
  await sql`update app_plugin set enabled = true where id = 'chat'`;
  await sql`delete from app_setting where key = 'job:setup-admin'`;
  assert.equal((await install({ start: "completo" })).ok, false);
  assert.equal(await first.startWith(sql, "completo"), false);
  assert.deepEqual(await on(), ["chat"]);
});
