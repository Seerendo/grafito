import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { MODULES } from "../../src/domain/modules/catalog.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What a module costs while it is off (docs/MODULES-DESIGN.md): nothing, however many there are. */

let switches: typeof import("../../src/server/switches.ts");
let loops: typeof import("../../src/server/module-loops.ts");

/** The same database, counting what it is asked. */
function counted() {
  const asked: string[] = [];
  const spy = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      asked.push(strings.join("?").replace(/\s+/g, " ").trim());
      return (sql as any)(strings, ...values);
    },
    { query: sql.query, transaction: sql.transaction },
  );
  return { asked, spy: spy as unknown as typeof sql };
}

before(async () => {
  switches = (await loadFunctions("switches.ts")) as never;
  loops = (await loadFunctions("module-loops.ts")) as never;
  await person("ana", "miembro");
  await sql`update app_plugin set enabled = false`;
});
after(closeDatabase);

test("one question says which modules are on, whoever and however many they are", async () => {
  switches.forgetExtensionChoice();
  const { asked, spy } = counted();
  await Promise.all(MODULES.map((module) => switches.moduleOn(spy, module.id)));
  await switches.closedKeys(spy, "ana");
  assert.equal(asked.length, 1, asked.join("\n"));
});

test("chosen for some organizations, one more question for each person and not for each module", async () => {
  await sql`update app_plugin set enabled = true, scope = 'chosen'`;
  switches.forgetExtensionChoice();
  const { asked, spy } = counted();
  await switches.closedKeys(spy, "ana");
  await switches.closedKeys(spy, "ana");
  const places = asked.filter((one) => one.includes("module_open"));
  // Projects are asked about again: whoever is put in their first one hears of it at once.
  assert.ok(places.length <= 6, asked.join("\n"));
  assert.ok(MODULES.length > 20);
  await sql`update app_plugin set enabled = false, scope = 'all'`;
  switches.forgetExtensionChoice();
});

test("the background work of a module does not start until it is on, unless it left something", async () => {
  const started: string[] = [];
  const loop = (of: string, left?: boolean) => ({
    of,
    start: async () => started.push(of),
    ...(left === undefined ? {} : { left: async () => left }),
  });
  const waiting = await loops.begin([
    loop("git"),
    loop("grafo", false),
    loop("videollamadas", true),
  ]);
  assert.deepEqual(started, ["videollamadas"]);
  await sql`update app_plugin set enabled = true where id = 'git'`;
  switches.forgetExtensionChoice();
  assert.deepEqual(
    (await loops.begin(waiting)).map((one) => one.of),
    ["grafo"],
  );
  assert.deepEqual(started, ["videollamadas", "git"]);
});

test("a loop of a module is only started through the ones that wait", () => {
  const text = readFileSync("src/server/background.ts", "utf8");
  const always = text.slice(
    text.indexOf("const [{ startNotifier }"),
    text.indexOf("tendModules(["),
  );
  const own = new Set(
    MODULES.filter((module) => !module.fixed)
      .flatMap((module) => module.jobs ?? [])
      .filter((job) => job.startsWith("start")),
  );
  for (const [, name] of always.matchAll(/\b(start\w+)\(/g)) assert.ok(!own.has(name!), name);
});
