import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { eraseBlob, retryDeletions } from "../../src/server/blob-deletions.ts";

/** A file the storage did not delete must be asked for again until it is gone (SEC-14). */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;

await db.exec(`
  create table blob_deletion (
    key text primary key, requested_at timestamptz not null default now(),
    next_at timestamptz not null default now(), attempts integer not null default 0,
    done_at timestamptz
  );
  create table vault_doc (file_key text);
  create table vault_doc_version (file_key text);
  create table mail_attachment (storage_key text);
  create table chat_file (storage_key text);
  create table work_file (storage_key text);
  create table blob_crypto (storage_key text, location text);
`);
after(() => db.close());

const due = () => db.exec("update blob_deletion set next_at = now()");
const down = () => Promise.reject(new Error("sin conexión"));

test("con el almacén caído queda pendiente y se borra cuando vuelve", async () => {
  assert.equal(await eraseBlob(sql, "vault/a/1", down), false);
  const asked: string[] = [];
  const up = async (key: string) => {
    asked.push(key);
    return true;
  };
  // Not at once: each failure waits longer.
  assert.deepEqual(await retryDeletions(sql, up), { deleted: 0, pending: 1 });
  await due();
  assert.deepEqual(await retryDeletions(sql, down), { deleted: 0, pending: 1 });
  await due();
  assert.deepEqual(await retryDeletions(sql, up), { deleted: 1, pending: 0 });
  assert.deepEqual(asked, ["vault/a/1"]);
  const { rows } = await db.query("select done_at is not null as done from blob_deletion");
  assert.deepEqual(rows, [{ done: true }]);
});

test("una respuesta de error tampoco cuenta como borrado", async () => {
  assert.equal(await eraseBlob(sql, "vault/a/2", async () => false), false);
  await due();
  assert.deepEqual(await retryDeletions(sql, async () => true), { deleted: 1, pending: 0 });
});

test("un archivo que un documento vuelve a nombrar no se borra", async () => {
  await eraseBlob(sql, "vault/a/3", down);
  await due();
  await db.exec("insert into vault_doc values ('vault/a/3')");
  assert.deepEqual(await retryDeletions(sql, () => assert.fail("no debía borrarse")), {
    deleted: 0,
    pending: 0,
  });
});

test("un archivo de un mensaje del chat tampoco", async () => {
  await eraseBlob(sql, "chat/a/1", down);
  await due();
  await db.exec("insert into chat_file values ('chat/a/1')");
  assert.deepEqual(await retryDeletions(sql, () => assert.fail("no debía borrarse")), {
    deleted: 0,
    pending: 0,
  });
});

test("un archivo de un paquete de trabajo tampoco", async () => {
  await eraseBlob(sql, "work/a/1", down);
  await due();
  await db.exec("insert into work_file values ('work/a/1')");
  assert.deepEqual(await retryDeletions(sql, () => assert.fail("no debía borrarse")), {
    deleted: 0,
    pending: 0,
  });
});

test("una cola larga se vacía de una vez, y con el almacén caído no se recorre entera", async () => {
  await db.exec(`
    delete from blob_deletion;
    insert into blob_deletion (key) select 'vault/b/' || n from generate_series(1, 650) n;
  `);
  let asked = 0;
  const failing = async () => {
    asked += 1;
    return false;
  };
  assert.deepEqual(await retryDeletions(sql, failing), { deleted: 0, pending: 650 });
  assert.equal(asked, 3);
  await due();
  assert.deepEqual(await retryDeletions(sql, async () => true), { deleted: 650, pending: 0 });
});
