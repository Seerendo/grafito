import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { MODULES } from "../../src/domain/modules/catalog.ts";
import { holders, PARTS, type Module } from "../../src/domain/modules/module.ts";
import { closeDatabase } from "./server-functions.ts";
import { readInventory, type Inventory } from "./modules-inventory.ts";

/**
 * That no part of Grafito is left without a module, and that none of what it did when the modules
 * began is lost on the way (docs/MODULES-DESIGN.md, section 6).
 *
 * modules-start.json is what there was that day. It is not written again: what comes later is
 * added with MODULES_ADD=1, which never takes anything out nor changes what is there.
 */

const START = new URL("modules-start.json", import.meta.url);

/**
 * What was there and is not any more, or changed, and why. A line here is a decision: without it,
 * the test stops. `functions:table/tableOpen`, `tool:create_app`, `role:editor`, `extension:git`.
 */
const DECIDED: Record<string, string> = {
  "functions:clinic/clinicServices": "clinicCatalog gives them with the rest of the catalogues",
  "functions:clinic/saveClinicService": "saveClinicCatalog saves any of the catalogues",
  "tool:whoami": "It asks for mcp.use, which every role that had api.use has",
};

/** Permissions made later, and what the roles there were got them for. */
const LATER: Record<string, string> = {
  "mcp.use": "Whoever had api.use: it opened both",
  "webdav.use": "Every role: WebDAV asked for none",
  "clinic.use": "Only administrators: a new module is given to nobody else",
  "clinic.register": "Only administrators: a new module is given to nobody else",
  "clinic.manage": "Only administrators: a new module is given to nobody else",
  "clinic.appoint": "Only administrators: a new module is given to nobody else",
  "clinic.nurse": "Only administrators: a new module is given to nobody else",
  "clinic.practise": "Only administrators: a new module is given to nobody else",
  "clinic.supervise": "Only administrators: a new module is given to nobody else",
  "stock.use": "Only administrators: a new module is given to nobody else",
  "stock.move": "Only administrators: a new module is given to nobody else",
  "stock.manage": "Only administrators: a new module is given to nobody else",
  ...Object.fromEntries(
    ["tables", "apps", "office", "signatures", "drawings", "latex", "discovery"].map((one) => [
      `${one}.use`,
      "Whoever had notes.read, which is all it asked for",
    ]),
  ),
};

let now: Inventory;
let start: Inventory;

before(async () => {
  now = await readInventory();
  start = JSON.parse(readFileSync(START, "utf8")) as Inventory;
});
after(() => closeDatabase());

test("everything Grafito does is in one module, and only one", () => {
  const wrong = PARTS.flatMap((part) =>
    now[part].flatMap((name) => {
      const found = holders(MODULES, part, name);
      return found.length === 1 ? [] : [`${part} ${name}: ${found.join(" and ") || "in none"}`];
    }),
  );
  assert.deepEqual(wrong, [], "Say it in src/domain/modules/catalog.ts");
});

test("the list of modules names nothing that does not exist", () => {
  const unused = MODULES.flatMap((module) =>
    PARTS.flatMap((part) =>
      (module[part] ?? [])
        .filter(
          (entry) =>
            !now[part].some((name) => {
              const alone: Module = { id: module.id, name: "", [part]: [entry] };
              return holders([alone], part, name).length > 0;
            }),
        )
        .map((entry) => `${module.id}: ${part} ${entry}`),
    ),
  );
  assert.deepEqual(unused, []);
});

test("the modules: one identifier each, what they need exists, and every extension is one", () => {
  const ids = MODULES.map((module) => module.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const module of MODULES)
    for (const need of module.needs ?? []) {
      const needed = MODULES.find((other) => other.id === need);
      assert.ok(needed && !needed.needs?.includes(module.id), `${module.id} needs ${need}`);
    }
  for (const id of Object.keys(now.extensions)) {
    assert.ok(ids.includes(id), id);
    assert.ok(!MODULES.find((module) => module.id === id)?.fixed, id);
  }
  // A tool that waits for an extension waits for that of its own module.
  for (const [name, { extension }] of Object.entries(now.toolFacts))
    if (extension) assert.deepEqual(holders(MODULES, "tools", name), [extension], name);
});

test("nothing there was has disappeared or changed without saying why", () => {
  const lost: string[] = PARTS.flatMap((part) =>
    start[part].filter((name) => !now[part].includes(name)).map((name) => `${part}:${name}`),
  );
  const compare = (kind: string, was: Record<string, unknown>, is: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(was))
      if (JSON.stringify(is[name]) !== JSON.stringify(value)) lost.push(`${kind}:${name}`);
  };
  compare("tool", start.toolFacts, now.toolFacts);
  const before = Object.entries(now.roles).map(([role, keys]) => [
    role,
    keys.filter((key) => !LATER[key]),
  ]);
  compare("role", start.roles, Object.fromEntries(before));
  for (const [role, keys] of Object.entries(now.roles)) {
    assert.ok(keys.includes("webdav.use"), role);
    assert.equal(keys.includes("mcp.use"), keys.includes("api.use"), role);
    for (const [key, why] of Object.entries(LATER))
      if (why.startsWith("Whoever had notes.read"))
        assert.equal(keys.includes(key), keys.includes("notes.read"), `${role} ${key}`);
  }
  compare("extension", start.extensions, now.extensions);
  assert.deepEqual(
    lost.filter((what) => !DECIDED[what]),
    [],
    "If it is meant, say why in DECIDED",
  );
  // A reason for something that did not happen would hide it on the day it does.
  assert.deepEqual(
    Object.keys(DECIDED).filter((what) => !lost.includes(what)),
    [],
  );
});

test("the closest name decides, and a tie is said", () => {
  const list: Module[] = [
    { id: "a", name: "", routes: ["/", "/x"], tables: ["app_*"], functions: ["one", "two"] },
    { id: "b", name: "", routes: ["/x/y"], tables: ["app_link"], functions: ["one/some", "two"] },
  ];
  const of = (part: "routes" | "tables" | "functions", name: string) => holders(list, part, name);
  assert.deepEqual(of("routes", "/"), ["a"]);
  assert.deepEqual(of("routes", "/other"), []);
  assert.deepEqual(of("routes", "/xy"), []);
  assert.deepEqual(of("routes", "/x/z"), ["a"]);
  assert.deepEqual(of("routes", "/x/y/$id"), ["b"]);
  assert.deepEqual(of("tables", "app_role"), ["a"]);
  assert.deepEqual(of("tables", "app_link"), ["b"]);
  assert.deepEqual(of("functions", "one/some"), ["b"]);
  assert.deepEqual(of("functions", "one/other"), ["a"]);
  assert.deepEqual(of("functions", "two/any"), ["a", "b"]);
});

test("adding to what is kept", { skip: process.env.MODULES_ADD !== "1" }, () => {
  const kept = { ...start } as Inventory;
  for (const part of PARTS) kept[part] = [...new Set([...start[part], ...now[part]])].sort();
  kept.toolFacts = { ...now.toolFacts, ...start.toolFacts };
  kept.roles = { ...now.roles, ...start.roles };
  kept.extensions = { ...now.extensions, ...start.extensions };
  writeFileSync(START, `${JSON.stringify(kept, null, 2)}\n`);
});
