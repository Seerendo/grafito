import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { downloadRules, mayDownload, setDownload } from "../../src/server/workspace-download.ts";

/** Who may download what is in the folders of a workspace (migration 0086). */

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
  create table vault_portfolio (user_id text, id text, parent_id text);
  create table vault_doc (user_id text, id text, portfolio_id text);
  insert into vault_portfolio values ('ws', 'raiz', null), ('ws', 'a', 'raiz'), ('ws', 'b', 'a');
  insert into vault_doc values ('ws', 'doc-a', 'a'), ('ws', 'doc-b', 'b');
`);
await db.exec(
  await readFile(new URL("../../migrations/0086_workspace_download.sql", import.meta.url), "utf8"),
);
beforeEach(async () => {
  await db.exec("delete from workspace_download");
});

const set = (portfolioId: string, userId: string | null, allowed: boolean) =>
  setDownload(sql, { ownerId: "ws", portfolioId, userId, allowed });
const can = async (userId: string, folder: string) =>
  (await downloadRules(sql, "ws", userId)).allows(folder);
const written = async () => (await db.query("select 1 from workspace_download")).rows.length;

test("without rules, whoever reads may download", async () => {
  assert.equal(await can("ana", "b"), true);
  assert.equal((await downloadRules(sql, "ws", "ana")).stamp, "");
});

test("a folder covers what is inside, and one below may say something else", async () => {
  await set("a", null, false);
  assert.equal(await can("ana", "raiz"), true);
  assert.equal(await can("ana", "a"), false);
  assert.equal(await can("ana", "b"), false);
  await set("b", null, true);
  assert.equal(await can("ana", "b"), true);
  assert.equal(await can("ana", "a"), false);
});

test("what was said for a person counts before what was said for everybody", async () => {
  await set("a", null, false);
  await set("a", "ana", true);
  assert.equal(await can("ana", "b"), true);
  assert.equal(await can("luis", "b"), false);
  await set("raiz", "luis", false);
  await set("b", null, true);
  assert.equal(await can("luis", "b"), false);
});

test("the same as the rest is not written down", async () => {
  await set("a", "ana", true);
  assert.equal(await written(), 0);
  await set("a", "ana", false);
  assert.equal(await written(), 1);
  await set("a", "ana", true);
  assert.equal(await written(), 0);
});

test("one document, by who asks", async () => {
  await set("a", "ana", false);
  const share = { ownerId: "ws", access: "read" };
  assert.equal(await mayDownload(sql, share, "ana", "doc-b"), false);
  assert.equal(await mayDownload(sql, share, "luis", "doc-b"), true);
  assert.equal(await mayDownload(sql, { ...share, access: "admin" }, "ana", "doc-b"), true);
});
