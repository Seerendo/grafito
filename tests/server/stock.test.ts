import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { readQuantity } from "../../src/domain/stock.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Inventario, the first module made only with the registry (docs/MODULES-DESIGN.md, phase 7).
 * `norte` has `norte-uno` below it; `sur` is apart. Ada keeps the stock of `norte`, Leo moves it,
 * Eva is of `sur`, and Nil has no permission.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Functions = Record<string, (call?: any) => Promise<any>>;
let stock: Functions;
let orgs: Functions;
let switches: typeof import("../../src/server/switches.ts");
let reach: typeof import("../../src/server/module-reach.ts");
let main: string;
let van: string;
let pump: string;

const as = async (who: string, name: string, data: object = {}) => stock[name]!({ as: who, data });
const good = async (who: string, name: string, data: object = {}) => {
  const answer = await as(who, name, data);
  assert.equal(answer.ok, true, answer.error);
  return answer;
};
const bad = async (who: string, name: string, data: object, said: RegExp) => {
  const answer = await as(who, name, data);
  assert.equal(answer.ok, false);
  assert.match(answer.error, said);
};
const move = (kind: string, quantity: string, more: object = {}) => ({
  id: randomUUID(),
  itemId: pump,
  kind,
  quantity,
  ...more,
});
const item = async (who = "ada") => (await good(who, "stockItem", { id: pump })).item;
const held = async () =>
  Object.fromEntries(
    (await item()).levels.map((level: { placeId: string; quantity: number }) => [
      level.placeId === main ? "main" : "van",
      level.quantity,
    ]),
  );
const turn = async (enabled: boolean) => {
  await sql`update app_plugin set enabled = ${enabled} where id = 'inventario'`;
  switches.forgetExtensionChoice();
};

before(async () => {
  stock = (await loadFunctions("stock.functions.ts")) as Functions;
  orgs = (await loadFunctions("orgs.functions.ts")) as Functions;
  switches = (await loadFunctions("switches.ts")) as never;
  reach = (await loadFunctions("module-reach.ts")) as never;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role (id, name, fixed) values ('almacen', 'Almacén', false), ('mozo', 'Mozo', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('almacen', 'stock.use'), ('almacen', 'stock.move'), ('almacen', 'stock.manage'),
    ('mozo', 'stock.use'), ('mozo', 'stock.move')`;
  await person("ada", "almacen");
  await person("bea", "almacen");
  await person("leo", "mozo");
  await person("eva", "almacen");
  await person("nil", "miembro");
  for (const [id, parent] of [
    ["norte", null],
    ["norte-uno", "norte"],
    ["sur", null],
  ])
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${id}, ${parent})`;
  for (const [org, who] of [
    ["norte", "ada"],
    ["norte", "bea"],
    ["norte", "leo"],
    ["norte", "nil"],
    ["sur", "eva"],
  ])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, ${who})`;
});
after(closeDatabase);

test("it starts off, and only administrators have it", async () => {
  const [row] = await sql<{ enabled: boolean }>`
    select enabled from app_plugin where id = 'inventario'`;
  assert.equal(row!.enabled, false);
  await bad("ada", "stockReach", {}, /desactivada/);
  const roles = await sql<{ role_id: string }>`
    select distinct role_id from app_role_permission where permission_key like 'stock.%'
      and role_id not in ('almacen', 'mozo')`;
  assert.deepEqual(roles, [{ role_id: "admin" }]);
  await turn(true);
  assert.deepEqual((await good("ada", "stockReach")).orgs, [{ id: "norte", name: "norte" }]);
  assert.equal((await good("root", "stockReach")).orgs.length, 3);
  await bad("nil", "stockReach", {}, /permiso/);
});

test("quantities as they are written", () => {
  assert.equal(readQuantity(" 1,5 "), "1.5");
  assert.equal(readQuantity("0.001"), "0.001");
  for (const text of ["", "-1", "1.2345", "1e3", "1.234,5", "a", "9999999999"])
    assert.equal(readQuantity(text), null, text);
});

test("places and items: who sets them up, and what cannot be twice", async () => {
  main = (await good("ada", "saveStockPlace", { orgId: "norte", name: "Central" })).id;
  van = (await good("ada", "saveStockPlace", { orgId: "norte", name: "Furgoneta" })).id;
  await bad("ada", "saveStockPlace", { orgId: "norte", name: "central" }, /Ya hay un almacén/);
  await bad("leo", "saveStockPlace", { orgId: "norte", name: "Otro" }, /permiso/);
  await bad("eva", "saveStockPlace", { orgId: "norte", name: "Otro" }, /acceso/);
  const data = { orgId: "norte", code: "BM-1", name: "Bomba", unit: "ud", minimum: "5" };
  pump = (await good("ada", "saveStockItem", data)).id;
  await bad("ada", "saveStockItem", { ...data, code: "bm-1" }, /Ya hay un artículo/);
  await bad("ada", "saveStockItem", { ...data, id: pump, version: 9 }, /Otra persona/);
  await good("ada", "saveStockItem", { ...data, id: pump, version: 1, name: "Bomba de agua" });
  assert.equal((await item()).name, "Bomba de agua");
});

test("what goes in, out, across and is counted adds up", async () => {
  await good("leo", "recordStockMove", move("in", "10,5", { toId: main }));
  await good("leo", "recordStockMove", move("transfer", "4", { fromId: main, toId: van }));
  assert.deepEqual(await held(), { main: 6.5, van: 4 });
  await good("leo", "recordStockMove", move("out", "0.1", { fromId: main }));
  await good("leo", "recordStockMove", move("out", "0.2", { fromId: main }));
  assert.equal((await held()).main, 6.2, "exact, and not of a computer");
  await good("leo", "recordStockMove", move("count", "7", { toId: main }));
  await good("leo", "recordStockMove", move("count", "3", { toId: van }));
  await good("leo", "recordStockMove", move("count", "3", { toId: van, reason: "Otra vez" }));
  assert.deepEqual(await held(), { main: 7, van: 3 });

  await bad("leo", "recordStockMove", move("out", "7.001", { fromId: main }), /No hay tantas/);
  await bad("leo", "recordStockMove", move("in", "0", { toId: main }), /mayor que cero/);
  await bad(
    "leo",
    "recordStockMove",
    move("transfer", "1", { fromId: main, toId: main }),
    /distintos/,
  );
  await bad("leo", "recordStockMove", move("in", "1", { toId: "de-otra" }), /almacén/);
  assert.deepEqual(await held(), { main: 7, van: 3 });
  const { moves } = await good("leo", "stockMoves", { orgId: "norte" });
  assert.equal(moves.length, 7);
  assert.deepEqual([moves[0].quantity, moves[0].reason, moves[0].to], [0, "Otra vez", "Furgoneta"]);
  // What there is, is what the movements say.
  const [sum] = await sql<{ total: string }>`
    select sum(case when from_id is null then quantity when to_id is null then -quantity else 0 end)
      as total from stock_move where item_id = ${pump}`;
  assert.equal(Number(sum!.total), 10);
});

test("the same movement sent twice is one, and of two at once only one takes the last", async () => {
  const once = move("in", "1", { toId: main });
  await good("leo", "recordStockMove", once);
  await good("leo", "recordStockMove", once);
  assert.equal((await held()).main, 8);
  const both = await Promise.all(
    [1, 2].map(() => as("leo", "recordStockMove", move("out", "8", { fromId: main }))),
  );
  assert.deepEqual(both.map((one) => one.ok).sort(), [false, true]);
  assert.deepEqual(await held(), { van: 3 });
});

test("below the minimum, whoever keeps it is told, and not whoever moved it", async () => {
  const told = await sql<{ user_id: string; target: any }>`
    select user_id, target from notice where kind = 'stock-low' order by user_id`;
  assert.deepEqual(
    told.map((one) => one.user_id),
    ["ada", "bea"],
  );
  assert.deepEqual(told[0]!.target.view, { kind: "module", id: "stock", place: pump });
  // Still below: it is not said again.
  await good("ada", "recordStockMove", move("out", "1", { fromId: van }));
  assert.equal((await sql`select 1 from notice where kind = 'stock-low'`).length, 2);
  assert.equal((await good("ada", "stockItems", { orgId: "norte", low: true })).items.length, 1);
});

test("each organization sees its own, whatever is asked", async () => {
  await bad("eva", "stockItems", { orgId: "norte" }, /acceso/);
  await bad("eva", "stockPlaces", { orgId: "norte" }, /acceso/);
  await bad("eva", "stockMoves", { orgId: "norte" }, /acceso/);
  await bad("eva", "stockItem", { id: pump }, /acceso/);
  await bad("eva", "recordStockMove", move("in", "1", { toId: main }), /acceso/);
  const theirs = (await good("eva", "saveStockPlace", { orgId: "sur", name: "Central" })).id;
  await bad("ada", "recordStockMove", move("in", "1", { toId: theirs }), /almacén/);
  await bad(
    "eva",
    "saveStockItem",
    { id: pump, version: 2, orgId: "sur", code: "X", name: "X" },
    /ya no está/,
  );
  await bad("eva", "saveStockPlace", { id: main, orgId: "sur", name: "X" }, /ya no está/);
});

test("with stock inside nothing is archived; what is archived does not move", async () => {
  await bad(
    "ada",
    "saveStockPlace",
    { id: van, orgId: "norte", name: "Furgoneta", archived: true },
    /existencias/,
  );
  const data = { id: pump, orgId: "norte", code: "BM-1", name: "Bomba de agua", archived: true };
  await bad("ada", "saveStockItem", { ...data, version: 2 }, /existencias/);
  await good("ada", "saveStockPlace", {
    id: main,
    orgId: "norte",
    name: "Central",
    archived: true,
  });
  await bad("leo", "recordStockMove", move("in", "1", { toId: main }), /en uso/);
  await good("ada", "saveStockPlace", { id: main, orgId: "norte", name: "Central" });
});

test("only for some organizations: the others neither see nor move theirs", async () => {
  await reach.saveReach(sql, "inventario", { some: true, orgIds: ["sur"], withoutOrg: true });
  switches.forgetExtensionChoice();
  await bad("ada", "stockReach", {}, /permiso/);
  await good("eva", "stockItems", { orgId: "sur" });
  assert.deepEqual(
    (await good("root", "stockReach")).orgs.map((org: { id: string }) => org.id),
    ["sur"],
  );
  await bad("root", "stockItem", { id: pump }, /acceso/);
  await reach.saveReach(sql, "inventario", { some: false, orgIds: [], withoutOrg: true });
  switches.forgetExtensionChoice();
  assert.equal((await item()).total, 2);
});

test("off nothing answers nor is told, and on again it is as it was", async () => {
  const rows = () =>
    sql`select (select json_agg(l order by l.item_id, l.place_id) from stock_level l) as levels,
      (select count(*)::int from stock_move) as moves, (select count(*)::int from notice) as notices`;
  const was = await rows();
  await turn(false);
  for (const [name, data] of [
    ["stockReach", {}],
    ["stockItems", { orgId: "norte" }],
    ["stockItem", { id: pump }],
    ["stockPlaces", { orgId: "norte" }],
    ["stockMoves", { orgId: "norte" }],
    ["saveStockPlace", { orgId: "norte", name: "Otro" }],
    ["saveStockItem", { orgId: "norte", code: "O", name: "Otro" }],
    ["recordStockMove", move("in", "1", { toId: main })],
  ] as const)
    await bad("ada", name, data, /desactivada/);
  await turn(true);
  assert.deepEqual(await rows(), was);
});

test("an organization with movements is not deleted; one with none, with what it had set up", async () => {
  const remove = (id: string) => orgs.deleteOrgFn!({ as: "root", data: { id } });
  assert.match((await remove("norte")).error, /inventario/);
  assert.equal((await remove("sur")).ok, true);
  assert.equal((await sql`select 1 from stock_place where org_id = 'sur'`).length, 0);
});

test("whoever goes leaves what they moved, with their name", async () => {
  const [{ n }] = (await sql<{ n: number }>`
    select count(*)::int as n from stock_move where actor_id = 'leo'`) as [{ n: number }];
  await sql`delete from "user" where id = 'leo'`;
  const [left] = await sql<{ n: number; name: string }>`
    select count(*)::int as n, min(actor_name) as name from stock_move where actor_id is null`;
  assert.equal(left!.n, n);
  assert.ok(left!.name);
});
