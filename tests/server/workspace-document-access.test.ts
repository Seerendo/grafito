import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { documentLevel } from "../../src/domain/workspace-view.ts";
import type { Sql } from "../../src/lib/db.ts";
import {
  clearDocumentAccess,
  copyDocumentAccess,
  copyWorkspaceAccess,
  grantWorkspaceFolders,
  liveSubtree,
  replaceDocumentAccess,
  setDocumentAccess,
  setDocumentDefault,
  setWorkspaceDefault,
  workspaceDocumentLevel,
  workspaceDocumentReaders,
  workspaceGrants,
  workspaceReach,
} from "../../src/server/workspace-access.ts";

/** Access of the documents of a workspace: their folder's, or their own (migration 0069). */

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
  "0070_workspace_document_rule.sql",
])
  await db.exec(
    (await readFile(new URL(name, here), "utf8")).replace(/update share_item[\s\S]*$/, ""),
  );
// ana and luis are of the organization, eva of one inside it; "fuera" of none.
await db.exec(`
  insert into app_org values ('org', 'Org', null), ('sub', 'Sub', 'org'), ('otra', 'Otra', null);
  insert into app_org_member values ('org', 'ana'), ('org', 'luis'), ('sub', 'eva'),
    ('otra', 'fuera');
  insert into workspace values ('org', 'ws', 'root', 'share', null);
`);

const PEOPLE = ["ana", "eva", "luis", "fuera"];

/** root > a > b, and x beside a; a document in each, two in a, one of a in the trash. */
beforeEach(async () => {
  await db.exec(`
    delete from vault_doc; delete from vault_portfolio;
    delete from workspace_access; delete from workspace_default_access;
    delete from workspace_doc_access; delete from workspace_doc_default;
    insert into vault_portfolio (user_id, id, name, parent_id) values
      ('ws', 'root', 'Raíz', null), ('ws', 'a', 'A', 'root'), ('ws', 'b', 'B', 'a'),
      ('ws', 'x', 'X', 'root'), ('yo', 'p', 'P', null), ('yo', 'q', 'Q', null);
    insert into vault_doc (user_id, id, portfolio_id, deleted) values
      ('ws', 'da', 'a', false), ('ws', 'da2', 'a', false), ('ws', 'db', 'b', false),
      ('ws', 'dx', 'x', false), ('ws', 'bin', 'a', true), ('yo', 'mio', 'p', false);
  `);
});

/** Who can do what with a document, asked in every way there is: they must agree. */
async function who(doc: string): Promise<string[]> {
  const folder = (
    await db.query<{ portfolio_id: string | null }>(
      `select portfolio_id from vault_doc where user_id = 'ws' and id = $1`,
      [doc],
    )
  ).rows[0]!.portfolio_id;
  const out: string[] = [];
  for (const person of PEOPLE) {
    const level = await workspaceDocumentLevel(sql, "ws", doc, person);
    const grants = await workspaceGrants(sql, "ws", person);
    assert.equal(
      documentLevel(grants, { id: doc, portfolioId: folder }),
      level,
      `${person} in ${doc}: the list and the document say the same`,
    );
    if (level) out.push(`${person}:${level}`);
  }
  const readers = (await workspaceDocumentReaders(sql, "ws", doc)).sort();
  assert.deepEqual(
    readers.filter((person) => person !== "fuera"),
    out
      .map((item) => item.split(":")[0]!)
      .filter((person) => person !== "fuera")
      .sort(),
    `${doc}: the readers`,
  );
  return out;
}

const move = (doc: string, folder: string | null, owner = "ws") =>
  db.query(`update vault_doc set portfolio_id = $3 where user_id = $1 and id = $2`, [
    owner,
    doc,
    folder,
  ]);
const rows = async () =>
  (
    await db.query<{ n: number }>(
      `select (select count(*) from workspace_doc_access)::int
        + (select count(*) from workspace_doc_default)::int as n`,
    )
  ).rows[0]!.n;

test("sin permiso propio, el documento tiene exactamente el de su carpeta", async () => {
  await setWorkspaceDefault(sql, "ws", ["a"], "read");
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "edit");
  await grantWorkspaceFolders(sql, "ws", ["a"], "luis", "none");
  await grantWorkspaceFolders(sql, "ws", ["x"], "fuera", "read");
  for (const doc of ["da", "da2", "db", "dx"]) {
    const folder = { da: "a", da2: "a", db: "b", dx: "x" }[doc];
    const before = (
      await db.query<{ user_id: string; access: string }>(
        `select user_id, access from workspace_effective_access
         where owner_id = 'ws' and portfolio_id = $1`,
        [folder],
      )
    ).rows.map((row) => `${row.user_id}:${row.access}`);
    assert.deepEqual((await who(doc)).sort(), before.sort(), doc);
  }
  assert.deepEqual(await who("da"), ["ana:edit", "eva:read"]);
  assert.equal(await rows(), 0);
});

test("el permiso propio de una persona manda, en los dos sentidos y solo en ese documento", async () => {
  await setWorkspaceDefault(sql, "ws", ["a"], "read");
  await setDocumentAccess(sql, "ws", ["da"], "ana", "edit");
  await setDocumentAccess(sql, "ws", ["da"], "luis", "none");
  await setDocumentAccess(sql, "ws", ["dx"], "eva", "read");
  assert.deepEqual(await who("da"), ["ana:edit", "eva:read"]);
  assert.deepEqual(await who("da2"), ["ana:read", "eva:read", "luis:read"]);
  assert.deepEqual(await who("dx"), ["eva:read"]);
  await setDocumentAccess(sql, "ws", ["da"], "luis", null);
  assert.deepEqual(await who("da"), ["ana:edit", "eva:read", "luis:read"]);
});

test("el de toda la organización en el documento manda sobre la carpeta, y bajo el de la persona", async () => {
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "edit");
  await setDocumentDefault(sql, "ws", ["da"], "read");
  assert.deepEqual(await who("da"), ["ana:read", "eva:read", "luis:read"]);
  await setDocumentDefault(sql, "ws", ["da"], "none");
  await setDocumentAccess(sql, "ws", ["da"], "eva", "edit");
  assert.deepEqual(await who("da"), ["eva:edit"]);
  await clearDocumentAccess(sql, "ws", ["da"]);
  assert.deepEqual(await who("da"), ["ana:edit"]);
});

test("una copia tiene los permisos propios del original, y no otros", async () => {
  await setWorkspaceDefault(sql, "ws", ["a"], "edit");
  await setDocumentDefault(sql, "ws", ["da"], "none");
  await setDocumentAccess(sql, "ws", ["da"], "ana", "read");
  await setDocumentAccess(sql, "ws", ["da2"], "luis", "edit");
  await copyDocumentAccess(sql, "ws", "da", "da2");
  assert.deepEqual(await who("da2"), await who("da"));
  assert.deepEqual(await who("da2"), ["ana:read"]);
});

test("moverlo a una carpeta más abierta no da nada a nadie", async () => {
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "edit");
  await setWorkspaceDefault(sql, "ws", ["x"], "read");
  await grantWorkspaceFolders(sql, "ws", ["x"], "luis", "edit");
  assert.deepEqual(await who("da"), ["ana:edit"]);
  await move("da", "x");
  // ana had more than the new folder gives her; the others, nothing.
  assert.deepEqual(await who("da"), ["ana:read"]);
  await db.exec(`insert into app_org_member values ('org', 'nueva')`);
  assert.equal(await workspaceDocumentLevel(sql, "ws", "da", "nueva"), null, "nor who comes later");
  await db.exec(`delete from app_org_member where user_id = 'nueva'`);
  await clearDocumentAccess(sql, "ws", ["da"]);
  assert.deepEqual(await who("da"), ["ana:read", "eva:read", "luis:edit"], "until it is opened");
});

test("moverlo a una más cerrada o igual lo deja con los de ella, sin permisos propios", async () => {
  await setWorkspaceDefault(sql, "ws", ["a", "b"], "edit");
  await setWorkspaceDefault(sql, "ws", ["x"], "read");
  await move("da", "b");
  await move("da2", "x");
  assert.deepEqual(await who("da"), ["ana:edit", "eva:edit", "luis:edit"]);
  assert.deepEqual(await who("da2"), ["ana:read", "eva:read", "luis:read"]);
  assert.equal(await rows(), 0);
});

test("moverlo se lleva sus permisos propios", async () => {
  await setWorkspaceDefault(sql, "ws", ["a", "x"], "read");
  await setDocumentAccess(sql, "ws", ["da"], "ana", "none");
  await setDocumentAccess(sql, "ws", ["da"], "luis", "edit");
  await move("da", "x");
  assert.deepEqual(await who("da"), ["eva:read", "luis:edit"]);
  await move("da", "b");
  assert.deepEqual(await who("da"), ["luis:edit"]);
});

test("moverlo entre carpetas de personas distintas no suma unas y otras", async () => {
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "edit");
  await grantWorkspaceFolders(sql, "ws", ["x"], "luis", "edit");
  await move("da", "x");
  assert.deepEqual(await who("da"), []);
});

test("fuera de los espacios de trabajo, mover no apunta nada", async () => {
  await move("mio", "q", "yo");
  assert.equal(await rows(), 0);
});

test("dar el acceso a todo lo de dentro alcanza a los documentos de esa persona", async () => {
  await setDocumentAccess(sql, "ws", ["da", "db"], "ana", "none");
  await setDocumentAccess(sql, "ws", ["da"], "luis", "none");
  await setDocumentDefault(sql, "ws", ["da2"], "none");
  await grantWorkspaceFolders(sql, "ws", await liveSubtree(sql, "ws", "a"), "ana", "edit", true);
  for (const doc of ["da", "da2", "db"]) assert.deepEqual(await who(doc), ["ana:edit"], doc);
  // Only in that folder: no change below, nor in its documents.
  await setDocumentAccess(sql, "ws", ["da"], "ana", "read");
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "edit");
  assert.deepEqual(await who("da"), ["ana:read"]);
  await grantWorkspaceFolders(sql, "ws", await liveSubtree(sql, "ws", "a"), "ana", "none", true);
  for (const doc of ["da", "da2", "db"]) assert.deepEqual(await who(doc), [], doc);
});

test("darlo a toda la organización abre los documentos, menos los cerrados a propósito", async () => {
  await setDocumentAccess(sql, "ws", ["da"], "ana", "read");
  await setDocumentAccess(sql, "ws", ["da"], "luis", "none");
  await setDocumentDefault(sql, "ws", ["db"], "read");
  await setDocumentDefault(sql, "ws", ["da2"], "none");
  await setDocumentAccess(sql, "ws", ["da2"], "eva", "read");
  const inside = await liveSubtree(sql, "ws", "a");
  await setWorkspaceDefault(sql, "ws", inside, "edit", true);
  assert.deepEqual(await who("da"), ["ana:edit", "eva:edit"]);
  assert.deepEqual(await who("db"), ["ana:edit", "eva:edit", "luis:edit"]);
  assert.deepEqual(await who("da2"), ["eva:read"], "closed, and who was let in stays");
  await setDocumentDefault(sql, "ws", ["db"], "read");
  await setWorkspaceDefault(sql, "ws", inside, null, true);
  for (const doc of ["da", "db"]) assert.deepEqual(await who(doc), [], doc);
});

test("aplicar los permisos de la carpeta deja iguales los documentos de dentro", async () => {
  await grantWorkspaceFolders(sql, "ws", ["a"], "ana", "read");
  await setDocumentDefault(sql, "ws", ["da"], "none");
  await setDocumentAccess(sql, "ws", ["db"], "luis", "edit");
  await setDocumentAccess(sql, "ws", ["db"], "eva", "edit");
  await setDocumentAccess(sql, "ws", ["dx"], "luis", "read");
  await setDocumentAccess(sql, "ws", ["bin"], "ana", "none");
  assert.deepEqual(await workspaceReach(sql, "ws", "a"), {
    replicated: false,
    subfolders: 1,
    ownDocuments: 2,
  });
  await copyWorkspaceAccess(sql, "ws", await liveSubtree(sql, "ws", "a"));
  for (const doc of ["da", "da2", "db"]) assert.deepEqual(await who(doc), ["ana:read"], doc);
  assert.equal((await workspaceReach(sql, "ws", "a")).ownDocuments, 0);
  assert.deepEqual(await who("dx"), ["luis:read"], "another folder's does not change");
  assert.deepEqual(await who("bin"), [], "in the trash it keeps what it had");
});

test("borrar y restaurar no cambia sus permisos", async () => {
  await setWorkspaceDefault(sql, "ws", ["a"], "read");
  await setDocumentAccess(sql, "ws", ["da"], "ana", "none");
  const before = await who("da");
  await db.exec(`update vault_doc set deleted = true where id = 'da'`);
  await db.exec(`update vault_doc set deleted = false, portfolio_id = 'a' where id = 'da'`);
  assert.deepEqual(await who("da"), before);
  // Its folder gone for good: it comes back at the top, where only who runs the space sees it.
  await move("da", null);
  assert.deepEqual(await who("da"), []);
});

test("lo que ocupa el sitio de un documento queda con sus permisos, o con los menores", async () => {
  const level = (doc: string, person: string) => workspaceDocumentLevel(sql, "ws", doc, person);
  await setWorkspaceDefault(sql, "ws", ["a"], "edit");
  // Saved over in its folder: the same permissions, also what it gave beyond the folder.
  await setDocumentDefault(sql, "ws", ["da"], "none");
  await setDocumentAccess(sql, "ws", ["da"], "ana", "edit");
  await replaceDocumentAccess(sql, "ws", "da", "da2", true);
  assert.deepEqual([await level("da2", "ana"), await level("da2", "luis")], ["edit", null]);
  // From elsewhere: the lower of both, for each person.
  await grantWorkspaceFolders(sql, "ws", ["b"], "ana", "read");
  await grantWorkspaceFolders(sql, "ws", ["b"], "luis", "edit");
  await replaceDocumentAccess(sql, "ws", "da", "db", false);
  assert.deepEqual([await level("db", "ana"), await level("db", "luis")], ["read", null]);
  for (const person of PEOPLE)
    assert.equal(
      documentLevel(await workspaceGrants(sql, "ws", person), { id: "db", portfolioId: "b" }),
      await level("db", person),
    );
  // Nothing of its own in the old one: nothing to keep.
  await clearDocumentAccess(sql, "ws", ["da", "da2"]);
  await replaceDocumentAccess(sql, "ws", "da", "da2", true);
  assert.equal(await level("da2", "luis"), "edit");
});

test("lo que un documento da a todos es para la organización, no para quien no es de ella", async () => {
  await setDocumentDefault(sql, "ws", ["da"], "edit");
  assert.equal(await workspaceDocumentLevel(sql, "ws", "da", "ana"), "edit");
  assert.equal(await workspaceDocumentLevel(sql, "ws", "da", "fuera"), null);
  const given = await workspaceGrants(sql, "ws", "fuera");
  assert.equal(documentLevel(given, { id: "da", portfolioId: "a" }), null);
});
