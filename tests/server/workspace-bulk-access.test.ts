import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import {
  copyWorkspaceAccess,
  grantFolderCreator,
  grantWorkspaceFolders,
  liveSubtree,
  setWorkspaceDefault,
  workspaceReach,
} from "../../src/server/workspace-access.ts";

/**
 * Workspace access given to a folder and everything inside it, over folders that already had
 * access from before (their rows with inherit = false, as migration 0065 left them): in bulk,
 * person by person, and one after the other.
 */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;
after(() => db.close());

await db.exec(`
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null);
  create table workspace (org_id text not null, owner_id text not null, root_portfolio_id text,
    share_id text, bytes bigint);
  create table vault_portfolio (user_id text not null, id text not null, name text not null,
    parent_id text, rev bigint not null default 1, deleted boolean not null default false,
    primary key (user_id, id));
  create table vault_doc (user_id text not null, id text not null, portfolio_id text,
    deleted boolean not null default false, primary key (user_id, id));
`);
const here = new URL("../../migrations/", import.meta.url);
for (const name of [
  "0032_workspace_access.sql",
  "0065_workspace_inherited_access.sql",
  "0067_workspace_moved_access.sql",
  "0069_workspace_document_access.sql",
])
  await db.exec(
    (await readFile(new URL(name, here), "utf8")).replace(/update share_item[\s\S]*$/, ""),
  );
await db.exec(`
  insert into app_org values ('org', 'Org', null);
  insert into app_org_member values ('org', 'ana'), ('org', 'luis'), ('org', 'eva');
  insert into workspace values ('org', 'ws', 'root', 'share', null);
`);

/** root > a > b > c > d, a sibling x, and a folder of b in the trash. */
beforeEach(async () => {
  await db.exec(`
    delete from vault_portfolio; delete from workspace_access; delete from workspace_default_access;
    insert into vault_portfolio (user_id, id, name, parent_id, deleted) values
      ('ws', 'root', 'Raíz', null, false), ('ws', 'a', 'A', 'root', false),
      ('ws', 'b', 'B', 'a', false), ('ws', 'c', 'C', 'b', false), ('ws', 'd', 'D', 'c', false),
      ('ws', 'bin', 'Papelera', 'b', true), ('ws', 'x', 'X', 'root', false);
  `);
});

const ALL = ["ana", "eva", "luis"];

const effective = async (portfolio: string) =>
  (
    await db.query<{ user_id: string; access: string }>(
      `select user_id, access from workspace_effective_access
       where owner_id = 'ws' and portfolio_id = $1 order by user_id`,
      [portfolio],
    )
  ).rows.map((row) => `${row.user_id}:${row.access}`);

const under = (folder: string) => liveSubtree(sql, "ws", folder);
const everyone = async (folder: string, access: "read" | "edit" | null) =>
  setWorkspaceDefault(sql, "ws", await under(folder), access, true);
const person = async (folder: string, who: string, access: "read" | "edit" | "none" | null) =>
  grantWorkspaceFolders(sql, "ws", await under(folder), who, access, true);
const only = (folder: string, who: string, access: "read" | "edit" | "none" | null) =>
  grantWorkspaceFolders(sql, "ws", [folder], who, access);

test("una persona recibe el acceso en todas las carpetas que ya había, a cualquier nivel", async () => {
  await only("b", "ana", "read");
  await person("a", "ana", "edit");
  for (const folder of ["a", "b", "c", "d", "bin"])
    assert.deepEqual(await effective(folder), ["ana:edit"], folder);
  assert.deepEqual(await effective("root"), [], "the folder above does not change");
  assert.deepEqual(await effective("x"), [], "nor its sibling");
});

test("en lote, quien tenía un permiso propio en una subcarpeta recibe el de todos", async () => {
  await only("c", "ana", "read");
  await everyone("a", "edit");
  for (const folder of ["a", "b", "c", "d"])
    assert.deepEqual(
      await effective(folder),
      ALL.map((who) => `${who}:edit`),
      folder,
    );
});

test("en lote, el permiso propio de la carpeta manda también debajo", async () => {
  await person("a", "ana", "edit");
  await everyone("a", "read");
  assert.deepEqual(await effective("a"), ["ana:edit", "eva:read", "luis:read"]);
  assert.deepEqual(await effective("d"), ["ana:edit", "eva:read", "luis:read"]);
});

test("en lote, quien estaba fuera sigue fuera, aquí o en una subcarpeta", async () => {
  await setWorkspaceDefault(sql, "ws", ["a", "c"], "read");
  await only("a", "luis", "none");
  await only("c", "eva", "none");
  await everyone("a", "edit");
  assert.deepEqual(await effective("a"), ["ana:edit", "eva:edit"]);
  assert.deepEqual(await effective("b"), ["ana:edit", "eva:edit"], "luis out below too");
  assert.deepEqual(await effective("c"), ["ana:edit"], "eva stays out where she was");
});

test("primero en lote y luego a una persona, y al revés", async () => {
  await everyone("a", "read");
  await person("a", "luis", "edit");
  assert.deepEqual(await effective("d"), ["ana:read", "eva:read", "luis:edit"]);
  await person("a", "luis", null);
  assert.deepEqual(await effective("d"), ["ana:read", "eva:read", "luis:read"]);
  await person("a", "luis", "none");
  for (const folder of ["a", "b", "c", "d"])
    assert.deepEqual(await effective(folder), ["ana:read", "eva:read"], folder);
});

test("sin acceso vale también donde solo la subcarpeta era de toda la organización", async () => {
  await setWorkspaceDefault(sql, "ws", ["c"], "read");
  await person("a", "ana", "edit");
  await person("a", "ana", "none");
  assert.deepEqual(await effective("a"), []);
  assert.deepEqual(await effective("c"), ["eva:read", "luis:read"], "not ana");
});

test("quitar el permiso de la organización deja los de cada persona", async () => {
  await person("a", "ana", "edit");
  await everyone("a", "read");
  await everyone("a", null);
  assert.deepEqual(await effective("d"), ["ana:edit"]);
});

test("aplicar los permisos de la carpeta deja iguales todas las de dentro", async () => {
  // Given before without "to the subfolders", and something else deeper.
  await only("a", "ana", "edit");
  await setWorkspaceDefault(sql, "ws", ["a"], "read");
  await only("a", "eva", "none");
  await only("c", "luis", "edit");
  await setWorkspaceDefault(sql, "ws", ["d"], "edit");
  await copyWorkspaceAccess(sql, "ws", await under("a"));
  for (const folder of ["a", "b", "c", "d", "bin"])
    assert.deepEqual(await effective(folder), ["ana:edit", "luis:read"], folder);
  assert.deepEqual(await effective("x"), []);
  assert.deepEqual(await workspaceReach(sql, "ws", "a"), {
    replicated: true,
    subfolders: 3,
    ownDocuments: 0,
  });
  await db.exec(`insert into vault_portfolio (user_id, id, name, parent_id)
    values ('ws', 'e', 'E', 'd')`);
  assert.deepEqual(await effective("e"), ["ana:edit", "luis:read"], "and those created later");
});

test("aplicar los permisos de una carpeta sin ninguno los quita debajo", async () => {
  await only("c", "luis", "edit");
  await setWorkspaceDefault(sql, "ws", ["d"], "edit");
  await copyWorkspaceAccess(sql, "ws", await under("a"));
  for (const folder of ["a", "b", "c", "d"]) assert.deepEqual(await effective(folder), [], folder);
});

test("una carpeta movida recibe el acceso que llega a las subcarpetas, y conserva el suyo", async () => {
  await person("a", "ana", "edit");
  await db.exec(`insert into vault_portfolio (user_id, id, name, parent_id)
    values ('ws', 'x1', 'X1', 'x')`);
  await only("x1", "ana", "read");
  await only("x1", "luis", "read");
  await db.exec(`update vault_portfolio set parent_id = 'a' where id = 'x'`);
  assert.deepEqual(await effective("x"), ["ana:edit"]);
  assert.deepEqual(await effective("x1"), ["ana:read", "luis:read"]);
});

test("quien crea una carpeta no rompe lo que hereda", async () => {
  await everyone("a", "edit");
  await grantFolderCreator(sql, "ws", "b", "ana");
  const own = await db.query(`select 1 from workspace_access`);
  assert.equal(own.rows.length, 0, "ana already edits it through the organization");
  await grantFolderCreator(sql, "ws", "x", "ana");
  assert.deepEqual(await effective("x"), ["ana:edit"]);
});
