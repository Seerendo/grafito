/**
 * Encrypting the files stored before encryption was on, against the local test stack (project
 * grafito-e2e) with real MinIO and backups: the app killed half way, the plain originals kept
 * some days, and a restored copy. Run encryption.e2e.mjs before. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_COMPOSE="docker compose -p grafito-e2e -f docker-compose.test.yml" \
 *   node --test tests/e2e/encryption-existing.e2e.mjs
 */
import { openAdmin } from "./vault-harness.mjs";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { AwsClient } from "aws4fetch";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const compose =
  process.env.E2E_COMPOSE ?? "docker compose -p grafito-e2e -f docker-compose.test.yml";
const PASSWORD = "Prueba-Cifrado-2026";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const stamp = Date.now();
const S3 = "http://127.0.0.1:19000/grafito";
const s3 = new AwsClient({
  accessKeyId: "grafito",
  secretAccessKey: "grafito-secret",
  service: "s3",
  region: "us-east-1",
});
const login = `e2eant-${stamp}`;
const userId = `e2eant-${randomUUID()}`;
const token = `gft_${randomBytes(32).toString("base64url")}`;

const client = new pg.Client({ connectionString: DATABASE_URL });
const query = async (text, values = []) => (await client.query(text, values)).rows;
const inside = (service, command) =>
  execSync(`${compose} exec -T ${service} ${command}`, {
    encoding: "utf8",
    // With many files the copies say a lot.
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
const dav = (method, name, init = {}) =>
  fetch(`${base}/dav/Personal/${encodeURIComponent(name)}`, {
    method,
    ...init,
    headers: {
      authorization: `Basic ${Buffer.from(`${login}:${token}`).toString("base64")}`,
      ...init.headers,
    },
  });
const object = async (key) => {
  const response = await s3.fetch(`${S3}/${key}`);
  return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
};
const marked = (size) =>
  Buffer.concat([Buffer.from("TEXTO-EN-CLARO "), randomBytes(size)]).subarray(0, size);

let browser;
let page;
let keyId;

const turnOn = () =>
  query(
    `insert into app_setting (key, value) values ('file_encryption_key_id', $1)
     on conflict (key) do nothing`,
    [keyId],
  );

async function openSecurity() {
  await openAdmin(page, "Seguridad", "Cifrado");
  const form = page.locator('[data-ui="file-encryption"]');
  await form.waitFor();
  return form;
}

async function until(what, check, seconds = 180) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    assert.ok(Date.now() < end, `timeout: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Every storage key of this user, with versions and trash. */
const keysOf = () =>
  query(
    `select file_key as key from vault_doc where user_id = $1 and file_key is not null
     union select file_key from vault_doc_version where user_id = $1 and file_key is not null`,
    [userId],
  ).then((rows) => rows.map((row) => row.key));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const doneOf = async (keys) =>
  await query(`select storage_key, location, sha256 from blob_crypto where storage_key = any($1)`, [
    keys,
  ]);
const due = (keys) =>
  query(
    `update blob_deletion set next_at = now() where key = any($1) and done_at is null returning key`,
    [keys],
  );

describe("files from before encryption", () => {
  const files = new Map();
  /** Storage key to the SHA-256 of its plain object. */
  const originals = new Map();

  before(async () => {
    await client.connect();
    await query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, false, now(), now())`,
      [userId, login, `${login}@grafito.app`],
    );
    await query(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $2, $3, now(), now())`,
      [randomUUID(), userId, await hashPassword(PASSWORD)],
    );
    await query(
      `insert into app_user_role (user_id, role_id, login_name) values ($1, 'admin', $2)`,
      [userId, login],
    );
    await query(
      `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
      [randomUUID(), userId, token.slice(0, 10), createHash("sha256").update(token).digest("hex")],
    );
    // Back to when it was off, to store plain files; the key on disk stays.
    keyId = (await query(`select value from app_setting where key = 'file_encryption_key_id'`))[0]
      ?.value;
    assert.ok(keyId, "run encryption.e2e.mjs first");
    await query(`delete from app_setting where key like 'file_encryption_%'`);
    browser = await playwright.chromium.launch({ channel: "chrome" });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(`${base}/login`);
    const bearer = await page.evaluate(
      async ({ email, password }) => {
        const response = await fetch("/api/auth/sign-in/email", {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        return response.headers.get("set-auth-token") ?? "";
      },
      { email: `${login}@grafito.app`, password: PASSWORD },
    );
    assert.ok(bearer, "sign-in");
    await context.addInitScript(
      (value) => localStorage.setItem("grafito-auth.bearer-token", value),
      bearer,
    );
  });

  after(async () => {
    await browser?.close();
    // The suites after this one need it on, whatever failed here.
    if (keyId) await turnOn();
    await client.end();
  });

  test("stored plain, they open with encryption on and nothing is done by itself", async () => {
    for (let n = 0; n < 24; n += 1) files.set(`archivo-${n}.bin`, marked(3_000_000 + n));
    files.set("grande.bin", marked(20_000_000));
    files.set("uno.txt", marked(1));
    for (const [name, body] of files) assert.equal((await dav("PUT", name, { body })).status, 201);
    const next = marked(4000);
    assert.ok((await dav("PUT", "archivo-0.bin", { body: next })).ok);
    files.set("archivo-0.bin", next);
    assert.ok((await dav("DELETE", "archivo-1.bin")).ok);
    files.delete("archivo-1.bin");
    await turnOn();
    const keys = await keysOf();
    assert.ok(keys.length >= 26, String(keys.length));
    for (const key of keys) originals.set(key, sha(await object(key)));
    const form = await openSecurity();
    await form.getByRole("button", { name: "Cifrar los anteriores" }).waitFor();
    assert.equal((await doneOf(keys)).length, 0);
    assert.ok(
      Buffer.from(await (await dav("GET", "grande.bin")).arrayBuffer()).equals(
        files.get("grande.bin"),
      ),
    );
  });

  test("the app killed half way goes on where it was", async () => {
    const keys = [...originals.keys()];
    const form = page.locator('[data-ui="file-encryption"]');
    await form.getByRole("button", { name: "Cifrar los anteriores" }).click();
    await form.getByText("Cifrando los anteriores…").waitFor();
    await until("some encrypted", async () => (await doneOf(keys)).length >= 4);
    execSync(`${compose} kill app`, { stdio: "ignore" });
    const half = (await doneOf(keys)).length;
    assert.ok(half < keys.length, `${half} of ${keys.length}`);
    execSync(`${compose} start app`, { stdio: "ignore" });
    execSync(`${compose} restart gateway`, { stdio: "ignore" });
    await until("the app back", async () => (await fetch(`${base}/login`)).ok);
    // Meanwhile, plain and encrypted files open alike.
    for (const name of ["archivo-0.bin", "archivo-20.bin", "uno.txt"])
      assert.ok(
        Buffer.from(await (await dav("GET", name)).arrayBuffer()).equals(files.get(name)),
        name,
      );
    await until("all encrypted", async () => (await doneOf(keys)).length === keys.length, 400);
  });

  test("the same keys and contents, versions and trash too, and the originals still there", async () => {
    const keys = [...originals.keys()];
    assert.deepEqual((await keysOf()).sort(), [...keys].sort());
    for (const row of await doneOf(keys)) {
      assert.equal(row.sha256, originals.get(row.storage_key));
      assert.equal(sha(await object(row.storage_key)), row.sha256);
      const sealed = await object(row.location);
      assert.ok(!sealed.includes("TEXTO-EN-CLARO"));
    }
    for (const [name, plain] of files)
      assert.ok(Buffer.from(await (await dav("GET", name)).arrayBuffer()).equals(plain), name);
    const waits = await query(
      `select min(next_at - now()) > interval '6 days' as ok from blob_deletion
       where key = any($1) and done_at is null`,
      [keys],
    );
    assert.equal(waits[0].ok, true);
    const form = await openSecurity();
    await form.getByText(/^Originales sin cifrar por borrar: /).waitFor();
    assert.equal(await form.getByRole("button", { name: "Cifrar los anteriores" }).count(), 0);
    const notes = await query(`select message from app_log where actor = $1`, [login]);
    assert.equal(
      notes.filter((row) => row.message === "Empieza a cifrar los archivos anteriores.").length,
      1,
    );
  });

  test("an original goes once its time is up, only if the encrypted one opens", async () => {
    const keys = [...originals.keys()];
    const [bad] = await doneOf([keys[0]]);
    const good = await object(bad.location);
    const broken = Buffer.from(good);
    broken[broken.byteLength - 1] ^= 1;
    const put = (body) => s3.fetch(`${S3}/${bad.location}`, { method: "PUT", body });
    await put(broken);
    await due(keys);
    const pending = () =>
      query(`select key from blob_deletion where key = any($1) and done_at is null`, [keys]);
    await until("the others deleted", async () => (await pending()).length === 1);
    assert.deepEqual(await pending(), [{ key: bad.storage_key }]);
    assert.ok(await object(bad.storage_key));
    await put(good);
    await due(keys);
    await until("the last one deleted", async () => (await pending()).length === 0);
    for (const key of keys) assert.equal(await object(key), null);
    for (const [name, plain] of files)
      assert.ok(Buffer.from(await (await dav("GET", name)).arrayBuffer()).equals(plain), name);
  });

  test("restoring the files does not leave plain originals behind", async () => {
    const keys = [...originals.keys()];
    const [row] = await doneOf([keys[1]]);
    inside("backup", "grafito-backup now");
    // As a copy made before encrypting them would have it.
    const plain = files.get("uno.txt");
    await s3.fetch(`${S3}/${row.storage_key}`, { method: "PUT", body: plain });
    inside("backup", "grafito-backup now");
    await s3.fetch(`${S3}/${row.storage_key}`, { method: "DELETE" });
    await s3.fetch(`${S3}/${row.location}`, { method: "DELETE" });
    inside("backup", "grafito-backup restore-files");
    assert.ok(await object(row.location));
    // Every deletion done before is looked at again: on a stack with many files it takes a while.
    await until("the original gone again", async () => !(await object(row.storage_key)), 900);
    for (const [name, body] of files)
      assert.ok(Buffer.from(await (await dav("GET", name)).arrayBuffer()).equals(body), name);
  });
});
