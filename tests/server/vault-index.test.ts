import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { clearVaultIndex, vaultIndex } from "../../src/server/vault-index.ts";

/** The index of a vault in memory, when it is read while something is being written. */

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
  create table vault_state (user_id text primary key, revision bigint not null);
  create table vault_portfolio (user_id text not null, id text not null, name text not null,
    parent_id text, color text not null default '', rev bigint not null, deleted boolean not null default false,
    primary key (user_id, id));
  create table vault_doc (user_id text not null, id text not null, title text not null,
    kind text not null default 'markdown', portfolio_id text, content text not null default '',
    file_name text, file_mime text, links_json text, updated_by text not null default 'x',
    updated_at bigint not null default 0, rev bigint not null,
    deleted boolean not null default false, primary key (user_id, id));
`);

// Each test has a vault of its own.
let owner = "";
let made = 0;
beforeEach(async () => {
  clearVaultIndex();
  made += 1;
  owner = `ana-${made}`;
  await db.query(`insert into vault_state values ($1, 0)`, [owner]);
});

const reserve = async () =>
  Number(
    (
      await db.query<{ revision: number }>(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [owner],
      )
    ).rows[0]!.revision,
  );
const write = (id: string, rev: number, deleted = false) =>
  db.query(
    `insert into vault_doc (user_id, id, title, rev, deleted) values ($1, $2, $2, $3, $4)
     on conflict (user_id, id) do update set rev = excluded.rev, deleted = excluded.deleted`,
    [owner, id, rev, deleted],
  );
const titles = async (now?: number) =>
  (await vaultIndex(sql, owner, now))!.documents.map((doc) => doc.title).sort();

test("a note read about before it was written is found once it is", async () => {
  await write("una", await reserve());
  const slow = await reserve();
  const before = await vaultIndex(sql, owner);
  assert.deepEqual(
    before!.documents.map((doc) => doc.id),
    ["una"],
  );
  await write("lenta", slow);
  const now = await vaultIndex(sql, owner);
  assert.deepEqual(now!.documents.map((doc) => doc.id).sort(), ["lenta", "una"]);
  assert.notEqual(now!.version, before!.version, "what is kept by version is made again");
});

test("also when a later change was already read, and for a deletion and a folder", async () => {
  await write("una", await reserve());
  await titles();
  const first = await reserve();
  const second = await reserve();
  await write("dos", second);
  assert.deepEqual(await titles(), ["dos", "una"]);
  await write("una", first, true);
  assert.deepEqual(await titles(), ["dos"]);
  const folder = await reserve();
  await titles();
  await db.query(
    `insert into vault_portfolio (user_id, id, name, rev) values ($1, 'f', 'Carpeta', $2)`,
    [owner, folder],
  );
  assert.equal((await vaultIndex(sql, owner))!.portfolios.length, 1);
});

test("nothing changed: the same version and the same lists", async () => {
  await write("una", await reserve());
  const first = await vaultIndex(sql, owner);
  const again = await vaultIndex(sql, owner);
  assert.equal(again!.version, first!.version);
  assert.equal(again!.documents, first!.documents);
  // Another replica, which read it all at once, says the same version.
  clearVaultIndex();
  assert.equal((await vaultIndex(sql, owner))!.version, first!.version);
});

test("a minute after the last change it only asks for the revision", async () => {
  await write("una", await reserve());
  const at = Date.now();
  await titles(at);
  await titles(at + 61_000);
  let asked = 0;
  const counting = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    asked += 1;
    return sql(strings, ...values);
  }) as unknown as Sql;
  await vaultIndex(counting, owner, at + 62_000);
  assert.equal(asked, 1);
});
