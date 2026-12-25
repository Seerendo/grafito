import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { isSystemAdmin, systemAdminIds } from "../../src/server/profile.ts";

/**
 * Who counts as a system administrator: the installation's administrator and the built-in
 * Administrador role. They pass every workspace and no per-person limit binds them.
 */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;

await db.exec(`
  create table app_admin (user_id text primary key);
  create table app_user_role (user_id text primary key, role_id text not null, source text not null default 'local');
  insert into app_admin values ('dueno');
  insert into app_user_role values ('dueno', 'admin'), ('ana', 'admin'), ('luis', 'miembro');
`);
after(() => db.close());

test("el administrador de la instalación y el rol Administrador lo son", async () => {
  assert.equal(await isSystemAdmin(sql, "dueno"), true);
  assert.equal(await isSystemAdmin(sql, "ana"), true);
});

test("un miembro o alguien sin rol no lo es", async () => {
  assert.equal(await isSystemAdmin(sql, "luis"), false);
  assert.equal(await isSystemAdmin(sql, "nadie"), false);
});

test("la lista de administradores no repite a nadie", async () => {
  assert.deepEqual([...(await systemAdminIds(sql))].sort(), ["ana", "dueno"]);
});
