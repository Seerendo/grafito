import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { closeDatabase, sql } from "./server-functions.ts";

/** Salud left Grafito: what a database that had it keeps, and what goes (0148_salud_out.sql). */
const out = await readFile(new URL("../../migrations/0148_salud_out.sql", import.meta.url), "utf8");
const had = async () => {
  for (const text of [
    "insert into app_plugin (id, name, description, enabled, built_in) values ('salud', 'Salud', '', true, true), ('salud-citas', 'Citas', '', true, true)",
    "insert into app_permission (key, label, description, area, sort) values ('clinic.use', 'Ver', '', 'Salud', 1)",
    "insert into app_role_permission (role_id, permission_key) values ('admin', 'clinic.use')",
    "create table clinic_patient (id text primary key)",
    "create table clinic_access (patient_id text references clinic_patient(id))",
    "create function clinic_stays() returns trigger as $$ begin raise exception 'only added to'; end $$ language plpgsql",
    "create trigger stays before update or delete on clinic_access for each row execute function clinic_stays()",
  ])
    await sql.query(text);
};
const count = async (from: string) =>
  Number((await sql.query<{ n: unknown }>(`select count(*) as n from ${from}`))[0]!.n);
const left = async () => ({
  tables: await count("pg_tables where tablename like 'clinic\\_%'"),
  functions: await count("pg_proc where proname like 'clinic\\_%'"),
  permissions: await count("app_permission where key like 'clinic.%'"),
  extensions: await count("app_plugin where id like 'salud%'"),
});
const run = async () => {
  // One statement at a time: the block has its own semicolons.
  const at = out.indexOf("do $$");
  for (const text of out.slice(0, at).split(";")) if (/delete/.test(text)) await sql.query(text);
  await sql.query(out.slice(at));
};
let others: number[];
const ofOthers = async () => [
  await count("app_plugin where id not like 'salud%'"),
  await count("app_permission where key not like 'clinic.%'"),
  await count("app_role_permission where permission_key not like 'clinic.%'"),
  await count("pg_tables where schemaname = 'public' and tablename not like 'clinic\\_%'"),
];

before(async () => {
  others = await ofOthers();
});
after(closeDatabase);

test("a new database has nothing of it", async () => {
  assert.deepEqual(await left(), { tables: 0, functions: 0, permissions: 0, extensions: 0 });
});

test("with a patient, only what it left in the tables of everybody goes", async () => {
  await had();
  await sql.query("insert into clinic_patient values ('elsa')");
  await sql.query("insert into clinic_access values ('elsa')");
  await run();
  assert.deepEqual(await left(), { tables: 2, functions: 1, permissions: 0, extensions: 0 });
  assert.deepEqual(await ofOthers(), others);
});

test("without patients all of it goes, and nothing of the rest", async () => {
  await sql.query("drop table clinic_access, clinic_patient");
  await sql.query("drop function clinic_stays()");
  await had();
  for (let time = 0; time < 2; time++) await run();
  assert.deepEqual(await left(), { tables: 0, functions: 0, permissions: 0, extensions: 0 });
  assert.deepEqual(await ofOthers(), others);
});
