import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

/**
 * Workspace folder access that reaches what is created later, and the organization's default
 * (migration 0065): a subfolder created after the access was given "to the subfolders" is born
 * with it, and a person's own row wins over the organization's default.
 */

const db = new PGlite();
after(() => db.close());

await db.exec(`
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null);
  create table workspace (org_id text not null, owner_id text not null, root_portfolio_id text,
    share_id text, bytes bigint);
  create table vault_portfolio (user_id text not null, id text not null, name text not null,
    parent_id text, rev bigint not null default 1, deleted boolean not null default false,
    primary key (user_id, id));
`);
const here = new URL("../../migrations/", import.meta.url);
for (const name of ["0032_workspace_access.sql", "0065_workspace_inherited_access.sql"])
  await db.exec(
    (await readFile(new URL(name, here), "utf8")).replace(/update share_item[\s\S]*$/, ""),
  );
await db.exec(`
  insert into app_org values ('org', 'Org', null), ('sub', 'Sub', 'org');
  insert into app_org_member values ('org', 'ana'), ('sub', 'luis'), ('org', 'eva');
  insert into workspace values ('org', 'ws', 'root', 'share', null);
  insert into vault_portfolio (user_id, id, name, parent_id) values ('ws', 'root', 'Raíz', null),
    ('ws', 'a', 'A', 'root');
`);

const effective = async (portfolio: string) =>
  (
    await db.query<{ user_id: string; access: string }>(
      `select user_id, access from workspace_effective_access
       where owner_id = 'ws' and portfolio_id = $1 order by user_id`,
      [portfolio],
    )
  ).rows.map((row) => `${row.user_id}:${row.access}`);

test("una subcarpeta creada después hereda el acceso dado a las subcarpetas", async () => {
  await db.exec(`
    insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
    values ('ws', 'a', 'ana', 'edit', true), ('ws', 'a', 'eva', 'read', false);
  `);
  // Created while the upload goes on: after the access was given.
  await db.exec(`
    insert into vault_portfolio (user_id, id, name, parent_id) values ('ws', 'a1', 'A1', 'a');
    insert into vault_portfolio (user_id, id, name, parent_id) values ('ws', 'a11', 'A11', 'a1');
  `);
  assert.deepEqual(await effective("a1"), ["ana:edit"]);
  assert.deepEqual(await effective("a11"), ["ana:edit"], "and the folders inside it");
});

test("el acceso de toda la organización llega a sus suborganizaciones", async () => {
  await db.exec(`
    insert into workspace_default_access (owner_id, portfolio_id, access, inherit)
    values ('ws', 'root', 'read', true);
  `);
  assert.deepEqual(await effective("root"), ["ana:read", "eva:read", "luis:read"]);
  await db.exec(`
    insert into vault_portfolio (user_id, id, name, parent_id) values ('ws', 'b', 'B', 'root');
  `);
  assert.deepEqual(await effective("b"), ["ana:read", "eva:read", "luis:read"]);
});

test("lo puesto a la persona manda sobre lo de la organización, también 'sin acceso'", async () => {
  await db.exec(`
    insert into workspace_access (owner_id, portfolio_id, user_id, access)
    values ('ws', 'b', 'luis', 'none'), ('ws', 'b', 'eva', 'edit');
  `);
  assert.deepEqual(await effective("b"), ["ana:read", "eva:edit"]);
});

test("una carpeta en la raíz de otra bóveda no hereda nada", async () => {
  await db.exec(`
    insert into vault_portfolio (user_id, id, name, parent_id) values ('otro', 'x', 'X', null);
  `);
  const rows = await db.query(`select * from workspace_access where portfolio_id = 'x'`);
  assert.equal(rows.rows.length, 0);
});
