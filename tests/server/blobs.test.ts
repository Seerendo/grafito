import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";

/** Files encrypted by the only door to the storage, with the bytes in Postgres (SEC-06, SEC-12). */

const dir = mkdtempSync(join(tmpdir(), "grafito-blobs-"));
process.env.GRAFITO_SECRETS_DIR = dir;
for (const name of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"])
  delete process.env[name];
const blobs = await import("../../src/server/blobs.ts");
const { confirmRecoveryCode, fileEncryptionState, offerRecoveryCode, startExisting } =
  await import("../../src/server/file-encryption.ts");
const { MasterKeyMissing } = await import("../../src/server/file-crypto/file-keys.ts");
const { InvalidRecoveryCode, recoveryCode } =
  await import("../../src/server/file-crypto/master-key-file.ts");

const db = new PGlite();
/** Set to make one statement fail, as a database that goes away would. */
let failing = "";
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
  const text = strings.reduce((all, part, index) => `${all}$${index}${part}`);
  if (failing && text.includes(failing)) throw new Error("sin conexión");
  return (await db.query(text, values)).rows;
}) as unknown as Sql;
sql.query = (async (text: string, values: unknown[] = []) =>
  (await db.query(text, values)).rows) as Sql["query"];

const migration = (name: string) =>
  readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
await db.exec(`
  create table app_setting (key text primary key, value text);
  create table vault_doc (file_key text);
  create table vault_doc_version (file_key text);
  create table mail_attachment (storage_key text);
  create table chat_file (storage_key text);
  create table work_file (storage_key text);
  create table api_token (id text);
  create table file_blob (key text primary key, data bytea not null default ''::bytea,
    created_at timestamptz not null default now());
`);
await db.exec(migration("0060_access_and_deletions.sql"));
await db.exec(migration("0061_file_encryption.sql"));
await db.exec(migration("0062_encrypt_existing_files.sql"));
after(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

const row = async (key: string) =>
  (
    await db.query<{ location: string; sealed_key: string; sha256: string; size: number }>(
      "select * from blob_crypto where storage_key = $1",
      [key],
    )
  ).rows[0];
const stored = async () =>
  (await db.query<{ key: string; data: Uint8Array }>("select key, data from file_blob")).rows;
const bytesOf = async (body: ReadableStream<Uint8Array> | Uint8Array) =>
  Buffer.from(await new Response(body as BodyInit).arrayBuffer());
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const marked = (size: number) =>
  Buffer.concat([Buffer.from("TEXTO-EN-CLARO"), randomBytes(size)]).subarray(0, size);

const before = marked(5000);
let code = "";

test("apagado, los archivos se guardan como siempre", async () => {
  await blobs.putBlob(sql, "vault/ana/antes", before, "text/plain");
  assert.ok(Buffer.from((await stored())[0]!.data).equals(before));
  assert.equal(await row("vault/ana/antes"), undefined);
  assert.equal((await fileEncryptionState(sql)).state, "off");
});

test("solo se activa con el código correcto, y ya no se vuelve a mostrar", async () => {
  code = (await offerRecoveryCode(sql))!;
  assert.equal(await offerRecoveryCode(sql), code);
  // Showing the code changes nothing yet.
  await blobs.putBlob(sql, "vault/ana/todavia", before, "text/plain");
  assert.equal(await row("vault/ana/todavia"), undefined);
  await assert.rejects(confirmRecoveryCode(sql, code.slice(0, -1)), InvalidRecoveryCode);
  assert.equal(await confirmRecoveryCode(sql, recoveryCode(randomBytes(32))), false);
  assert.equal((await fileEncryptionState(sql)).state, "off");
  assert.equal(await confirmRecoveryCode(sql, ` ${code.toUpperCase()} `), true);
  assert.equal((await fileEncryptionState(sql)).state, "on");
  assert.equal(await offerRecoveryCode(sql), null);
});

test("lo nuevo queda cifrado y se lee igual, entero y por rangos", async () => {
  const key = "vault/ana/uno";
  for (const size of [0, 1, 65_480, 200_000, blobs.PART_SIZE + 10]) {
    const plain = marked(size);
    await blobs.putBlob(sql, key, plain, "text/plain");
    const saved = (await row(key))!;
    assert.equal(saved.sha256, sha(plain));
    const objects = (await stored()).filter((item) => item.key.startsWith(`${key}`));
    // Replacing leaves only the new object.
    assert.deepEqual(
      objects.map((item) => item.key),
      [saved.location],
    );
    assert.ok(!Buffer.from(objects[0]!.data).includes("TEXTO-EN-CLARO"));
    assert.equal(await blobs.blobSize(sql, key), size);
    assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(plain));
    const whole = (await blobs.getBlob(sql, key))!;
    assert.equal(whole.status, 200);
    assert.equal(whole.headers["content-length"], String(size));
    assert.ok((await bytesOf(whole.body)).equals(plain));
    if (size < 2) continue;
    for (const [range, from, to] of [
      ["bytes=0-0", 0, 1],
      ["bytes=100-", 100, size],
      ["bytes=-70000", Math.max(0, size - 70_000), size],
      [`bytes=65470-999999999`, 65_470, size],
    ] as const) {
      const part = (await blobs.getBlob(sql, key, range))!;
      assert.equal(part.status, 206);
      assert.equal(part.headers["content-range"], `bytes ${from}-${to - 1}/${size}`);
      assert.equal(part.headers["content-length"], String(to - from));
      assert.ok((await bytesOf(part.body)).equals(plain.subarray(from, to)), `${size} ${range}`);
    }
    const past = (await blobs.getBlob(sql, key, `bytes=${size}-`))!;
    assert.equal(past.status, 416);
    assert.equal(past.headers["content-range"], `bytes */${size}`);
    for (const odd of ["bytes=0-1,5-6", "bytes=5-2", "bytes=-", "lines=1-2"])
      assert.equal((await blobs.getBlob(sql, key, odd))!.status, 200);
  }
});

test("los de antes se siguen leyendo, y al reemplazarlos quedan cifrados", async () => {
  const key = "vault/ana/antes";
  assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(before));
  const next = marked(300);
  await blobs.putBlob(sql, key, next, "text/plain");
  assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(next));
  assert.ok(!(await stored()).some((item) => item.key === key));
});

test("una subida por partes queda cifrada con su tamaño y su SHA-256", async () => {
  const key = "vault/ana/partes";
  const parts = [marked(70_000), marked(12), marked(3000)];
  const upload = await blobs.startUpload(sql, key, "text/plain");
  const sent = [];
  for (const [index, bytes] of parts.entries())
    sent.push({
      part: index + 1,
      etag: await blobs.uploadPart(sql, key, upload, index + 1, bytes),
    });
  const plain = Buffer.concat(parts);
  assert.equal(await blobs.finishUpload(sql, key, upload, sent), plain.byteLength);
  assert.equal((await row(key))!.sha256, sha(plain));
  assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(plain));
  assert.equal((await db.query("select 1 from blob_upload_part")).rows.length, 0);
});

test("una subida incompleta o cancelada no deja nada", async () => {
  const key = "vault/ana/cortada";
  const upload = await blobs.startUpload(sql, key, "text/plain");
  await blobs.uploadPart(sql, key, upload, 1, marked(100));
  const etag = await blobs.uploadPart(sql, key, upload, 2, marked(100));
  // The storage holds two parts and the browser names one; then, one that never came.
  await assert.rejects(blobs.finishUpload(sql, key, upload, [{ part: 1, etag }]));
  await assert.rejects(blobs.finishUpload(sql, key, upload, [{ part: 3, etag }]));
  assert.equal(await blobs.getBlob(sql, key), null);
  const other = await blobs.startUpload(sql, key, "text/plain");
  await blobs.uploadPart(sql, key, other, 1, marked(100));
  await blobs.abortUpload(sql, key, other);
  await db.exec("update blob_upload set created_at = now() - interval '8 days'");
  await blobs.retryBlobDeletions(sql);
  assert.equal((await db.query("select 1 from blob_upload")).rows.length, 0);
  assert.ok(!(await stored()).some((item) => item.key.startsWith(key)));
});

test("si la base falla al guardar, el archivo anterior sigue entero", async () => {
  const key = "vault/ana/estable";
  const plain = marked(1000);
  await blobs.putBlob(sql, key, plain, "text/plain");
  failing = "insert into blob_crypto";
  await assert.rejects(blobs.putBlob(sql, key, marked(50), "text/plain"));
  failing = "";
  assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(plain));
  assert.equal((await stored()).filter((item) => item.key.startsWith(key)).length, 1);
});

test("un objeto cambiado en el almacén no se abre", async () => {
  const key = "vault/ana/danado";
  const other = "vault/ana/otro";
  await blobs.putBlob(sql, key, marked(200_000), "text/plain");
  await blobs.putBlob(sql, other, marked(200_000), "text/plain");
  const { location } = (await row(key))!;
  const good = (await stored()).find((item) => item.key === location)!.data;
  const put = (data: Uint8Array) =>
    db.query("update file_blob set data = $1 where key = $2", [data, location]);
  const flip = (at: number) => {
    const bad = Buffer.from(good);
    bad[at]! ^= 1;
    return bad;
  };
  await put(flip(10));
  await assert.rejects(blobs.getBlob(sql, key));
  // Damage further in cuts the answer instead of finishing it.
  await put(flip(150_000));
  const late = (await blobs.getBlob(sql, key))!;
  await assert.rejects(bytesOf(late.body));
  await put(Buffer.from(good).subarray(0, good.byteLength - 1));
  await assert.rejects(blobs.readBlob(sql, key));
  // Another file's object, and another file's row.
  const swapped = (await row(other))!;
  await put((await stored()).find((item) => item.key === swapped.location)!.data);
  await assert.rejects(blobs.readBlob(sql, key));
  await put(Buffer.from(good));
  await db.query("update blob_crypto set sealed_key = $1 where storage_key = $2", [
    swapped.sealed_key,
    key,
  ]);
  await assert.rejects(blobs.readBlob(sql, key));
});

test("borrar quita los bytes y la clave", async () => {
  const key = "vault/ana/uno";
  await blobs.deleteBlob(sql, key);
  assert.equal(await row(key), undefined);
  assert.equal(await blobs.getBlob(sql, key), null);
  assert.ok(!(await stored()).some((item) => item.key.startsWith(key)));
});

test("sin la clave maestra no se abre ni se guarda nada, y el código la devuelve", async () => {
  const key = "vault/ana/partes";
  const file = join(dir, "files-master-key");
  renameSync(file, `${file}.aparte`);
  await assert.rejects(blobs.readBlob(sql, key), MasterKeyMissing);
  await assert.rejects(
    blobs.putBlob(sql, "vault/ana/claro", marked(10), "text/plain"),
    MasterKeyMissing,
  );
  await assert.rejects(blobs.startUpload(sql, "vault/ana/claro", "text/plain"), MasterKeyMissing);
  assert.ok(!(await stored()).some((item) => item.key.includes("claro")));
  assert.equal((await fileEncryptionState(sql)).state, "missing");
  // Never replaced by a new one.
  assert.equal(await offerRecoveryCode(sql), null);
  assert.equal(await confirmRecoveryCode(sql, recoveryCode(randomBytes(32))), false);
  assert.equal(await confirmRecoveryCode(sql, code), true);
  assert.equal((await fileEncryptionState(sql)).state, "on");
  assert.equal((await blobs.readBlob(sql, key))!.byteLength, 73_012);
});

test("los de antes se cifran al pedirlo, con la misma clave y el original unos días más", async () => {
  const { encryptExisting } = await import("../../src/server/blob-migration.ts");
  const raw = await import("../../src/server/blob-store.ts");
  const sizes = { "vault/eva/a": 0, "vault/eva/b": 10, "vault/eva/c": blobs.PART_SIZE };
  const plain = new Map<string, Buffer>();
  for (const [key, size] of Object.entries({ ...sizes, "vault/eva/d": blobs.PART_SIZE + 3 })) {
    plain.set(key, marked(size));
    await raw.putRaw(sql, key, plain.get(key)!, "text/plain");
  }
  await db.exec(`insert into vault_doc values ('vault/eva/a'), ('vault/eva/b'), ('vault/eva/perdido');
    insert into vault_doc_version values ('vault/eva/c'), ('vault/eva/b');
    insert into mail_attachment values ('vault/eva/d')`);
  // Nothing until it is asked for.
  assert.equal(await encryptExisting(sql), 0);
  assert.equal(await row("vault/eva/b"), undefined);
  assert.equal(await startExisting(sql), true);
  assert.equal(await encryptExisting(sql), 4);
  for (const [key, bytes] of plain) {
    const saved = (await row(key))!;
    assert.equal(saved.sha256, sha(bytes));
    assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(bytes), key);
    const objects = await stored();
    assert.ok(objects.some((item) => item.key === key && Buffer.from(item.data).equals(bytes)));
    assert.ok(
      !objects.some(
        (i) => i.key === saved.location && bytes.length > 0 && Buffer.from(i.data).equals(bytes),
      ),
    );
  }
  const state = await fileEncryptionState(sql);
  assert.deepEqual([state.existing, state.failed, state.originals], [true, 1, 4]);
  // The lost one waits before it is tried again, and does not stop the others.
  assert.equal(await encryptExisting(sql), 0);
  await blobs.retryBlobDeletions(sql);
  assert.equal((await fileEncryptionState(sql)).originals, 4);
});

test("el original solo se borra pasado el plazo y si el cifrado se abre", async () => {
  const past = (key: string) =>
    db.query("update blob_deletion set next_at = now() where key = $1", [key]);
  const has = async (key: string) => (await stored()).some((item) => item.key === key);
  const { location } = (await row("vault/eva/b"))!;
  const good = (await stored()).find((item) => item.key === location)!.data;
  const put = (data: Uint8Array) =>
    db.query("update file_blob set data = $1 where key = $2", [data, location]);
  await put(Buffer.alloc(good.byteLength));
  await past("vault/eva/b");
  await blobs.retryBlobDeletions(sql);
  assert.ok(await has("vault/eva/b"));
  await put(good);
  await past("vault/eva/b");
  await blobs.retryBlobDeletions(sql);
  assert.ok(!(await has("vault/eva/b")));
  assert.equal((await blobs.readBlob(sql, "vault/eva/b"))!.byteLength, 10);
  // Deleting the document does not leave its original waiting.
  await blobs.deleteBlob(sql, "vault/eva/d");
  assert.ok(!(await stored()).some((item) => item.key.startsWith("vault/eva/d")));
  // A database restored from before encryption keeps the plain original.
  await db.exec("delete from blob_crypto where storage_key = 'vault/eva/a'");
  await past("vault/eva/a");
  await blobs.retryBlobDeletions(sql);
  assert.ok(await has("vault/eva/a"));
});

test("cortada o con el archivo borrado a mitad, no queda nada a medias", async () => {
  const raw = await import("../../src/server/blob-store.ts");
  const key = "vault/eva/corte";
  const plain = marked(70_000);
  await raw.putRaw(sql, key, plain, "text/plain");
  await db.query("insert into vault_doc values ($1)", [key]);
  failing = "with saved as";
  await assert.rejects(blobs.encryptStored(sql, key));
  failing = "";
  const of = async () => (await stored()).filter((item) => item.key.startsWith(key));
  assert.deepEqual(
    (await of()).map((item) => item.key),
    [key],
  );
  assert.ok(Buffer.from((await blobs.readBlob(sql, key))!).equals(plain));
  // Deleted while it was being encrypted: it must not come back.
  await db.query("delete from vault_doc where file_key = $1", [key]);
  assert.equal(await blobs.encryptStored(sql, key), false);
  assert.equal(await row(key), undefined);
  assert.deepEqual(
    (await of()).map((item) => item.key),
    [key],
  );
});
