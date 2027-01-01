import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { closeDatabase, sql } from "./server-functions.ts";

/** Inventario left Grafito: what a database that had it keeps, and what goes (0149_stock_out.sql). */
const out = await readFile(new URL("../../migrations/0149_stock_out.sql", import.meta.url), "utf8");
const had = async () => {
  for (const text of [
    "insert into app_plugin (id, name, description, enabled, built_in) values ('inventario', 'Inventario', '', true, true)",
    "insert into app_permission (key, label, description, area, sort) values ('stock.use', 'Ver', '', 'Inventario', 90)",
    "insert into app_role_permission (role_id, permission_key) values ('admin', 'stock.use')",
    "insert into module_org (module_id, org_id) values ('inventario', 'loja')",
    "insert into notice (id, user_id, kind, created_at) values ('low', 'ana', 'stock-low', 1)",
    "create table stock_place (id text primary key, org_id text not null references app_org(id) on delete restrict)",
    "create table stock_item (id text primary key, org_id text not null references app_org(id) on delete restrict)",
    "create table stock_level (item_id text references stock_item(id), place_id text references stock_place(id))",
    "create table stock_move (id text primary key, org_id text not null references app_org(id) on delete restrict, item_id text references stock_item(id))",
  ])
    await sql.query(text);
};
const count = async (from: string) =>
  Number((await sql.query<{ n: unknown }>(`select count(*) as n from ${from}`))[0]!.n);
const left = async () => ({
  tables: await count("pg_tables where tablename like 'stock\\_%'"),
  shared:
    (await count("app_permission where key like 'stock.%'")) +
    (await count("app_role_permission where permission_key like 'stock.%'")) +
    (await count("app_plugin where id = 'inventario'")) +
    (await count("module_org where module_id = 'inventario'")) +
    (await count("notice where kind = 'stock-low'")),
});
const run = async () => {
  // One statement at a time: the block has its own semicolons.
  const at = out.indexOf("do $$");
  for (const text of out.slice(0, at).split(";")) if (/delete/.test(text)) await sql.query(text);
  await sql.query(out.slice(at));
};
const ofOthers = async () => [
  await count("app_plugin where id <> 'inventario'"),
  await count("app_permission where key not like 'stock.%'"),
  await count("app_role_permission where permission_key not like 'stock.%'"),
  await count("pg_tables where schemaname = 'public' and tablename not like 'stock\\_%'"),
];
let others: number[];

before(async () => {
  await sql.query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ('ana', 'Ana', 'ana@grafito.app', false, now(), now())`,
  );
  await sql.query("insert into app_org (id, name) values ('loja', 'Loja')");
  others = await ofOthers();
});
after(closeDatabase);

test("a new database has nothing of it", async () => {
  assert.deepEqual(await left(), { tables: 0, shared: 0 });
});

test("empty, all of it goes, and nothing of the rest", async () => {
  await had();
  for (let time = 0; time < 2; time++) await run();
  assert.deepEqual(await left(), { tables: 0, shared: 0 });
  assert.deepEqual(await ofOthers(), others);
});

test("with something in it its tables stay, and its organization can be deleted", async () => {
  await had();
  await sql.query("insert into stock_place values ('bodega', 'loja')");
  await run();
  assert.deepEqual(await left(), { tables: 4, shared: 0 });
  await sql.query("delete from app_org where id = 'loja'");
  assert.equal(await count("stock_place"), 1);
  assert.deepEqual(await ofOthers(), others);
});
