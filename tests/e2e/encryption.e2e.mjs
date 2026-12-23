/**
 * Encrypted files against the local test stack (project grafito-e2e), with real MinIO, antivirus
 * and backups: turning it on with the recovery code, uploads in parts, ranges, WebDAV, a changed
 * object, the copies and a lost master key. It leaves encryption on, so the suites that run after
 * it test everything else on encrypted files. The stack must have been started with a
 * BACKUP_PASSWORD: the master key only goes into encrypted copies. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_COMPOSE="docker compose -p grafito-e2e -f docker-compose.test.yml" \
 *   node --test tests/e2e/encryption.e2e.mjs
 */
import { openAdmin } from "./vault-harness.mjs";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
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
/** Where the backup service keeps the encrypted copy of the files. */
const COPY = "/backups/encrypted/files";
const KEY_FILE = "/app/.data/secrets/files-master-key";
const login = `e2ecif-${stamp}`;
const userId = `e2ecif-${randomUUID()}`;
const token = `gft_${randomBytes(32).toString("base64url")}`;

const client = new pg.Client({ connectionString: DATABASE_URL });
const query = async (text, values = []) => (await client.query(text, values)).rows;
const inside = (service, command) =>
  execSync(`${compose} exec -T ${service} ${command}`, {
    encoding: "utf8",
    maxBuffer: 2 ** 28,
  }).trim();
const api = (path, init = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  });
const post = async (path, body) => {
  const response = await api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const dav = (method, name, init = {}) =>
  fetch(`${base}/dav/Personal/${encodeURIComponent(name)}`, {
    method,
    ...init,
    headers: {
      authorization: `Basic ${Buffer.from(`${login}:${token}`).toString("base64")}`,
      ...init.headers,
    },
  });
const sealedRow = async (key) =>
  (await query(`select * from blob_crypto where storage_key = $1`, [key]))[0];
const object = async (key) => {
  const response = await s3.fetch(`${S3}/${key}`);
  return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
};
const marked = (size) =>
  Buffer.concat([Buffer.from("TEXTO-EN-CLARO "), randomBytes(size)]).subarray(0, size);

let browser;
let page;
let code = "";

async function openSecurity() {
  await openAdmin(page, "Seguridad", "Cifrado");
  const form = page.locator('[data-ui="file-encryption"]');
  await form.waitFor();
  return form;
}

describe("encrypted files", () => {
  /** Uploaded in parts: key, document id and contents. */
  const big = { id: `e2ecif-${randomUUID()}`, plain: marked(8 * 1024 * 1024 * 2 + 12_345) };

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
    // The test stack may have it on from another run: start from the question again.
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
    // The suites after this one need the key in place, whatever failed here.
    if (code) inside("app", `sh -c "[ -s ${KEY_FILE} ] || mv ${KEY_FILE}.e2e ${KEY_FILE}"`);
    await client.end();
  });

  test("it is turned on only with the recovery code typed back", async () => {
    assert.equal((await dav("PUT", "antes.txt", { body: "antes" })).status, 201);
    const form = await openSecurity();
    await form.getByText("Desactivado.").waitFor();
    await form.getByRole("button", { name: "Activar…" }).click();
    code = (await form.locator('[data-ui="recovery-code"]').textContent()).trim();
    assert.match(code, /^grafito-mk1(-[0-9a-f]{8}){9}$/);
    const box = form.getByLabel("Escribe el código de recuperación");
    const confirm = form.getByRole("button", { name: "Activar el cifrado" });
    await box.fill(code.slice(0, -2));
    await confirm.click();
    await form.getByText(/no es válido/).waitFor();
    await box.fill(code.toUpperCase());
    await confirm.click();
    await form.getByText(/^Activado: /).waitFor();
    assert.equal(await form.locator('[data-ui="recovery-code"]').count(), 0);
    assert.equal(await form.getByRole("button", { name: /Activar/ }).count(), 0);
    const notes = await query(
      `select message from app_log where actor = $1 and area = 'Seguridad' order by at`,
      [login],
    );
    assert.deepEqual(
      notes.map((row) => row.message),
      ["Muestra el código de recuperación de los archivos.", "Activa el cifrado de los archivos."],
    );
    assert.ok(!JSON.stringify(notes).includes(code.slice(12, 28)));
    // What was there before opens the same.
    assert.equal(await (await dav("GET", "antes.txt")).text(), "antes");
  });

  test("an upload in parts, out of order and repeated, is stored encrypted", async () => {
    const name = `grande-${stamp}.bin`;
    const started = await post("/api/files/uploads", {
      name,
      mime: "application/octet-stream",
      size: big.plain.byteLength,
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const { key, uploadId, partSize } = started.body;
    big.key = key;
    const send = async (part, bytes) => {
      const at = new URLSearchParams({ key, uploadId, part: String(part) });
      const response = await api(`/api/files/uploads/part?${at}`, { method: "PUT", body: bytes });
      assert.equal(response.status, 200);
      return { part, etag: (await response.json()).etag };
    };
    const piece = (part) => big.plain.subarray((part - 1) * partSize, part * partSize);
    await send(2, marked(partSize));
    const parts = await Promise.all([3, 1, 2].map((part) => send(part, piece(part))));
    const done = await post("/api/files/uploads/complete", {
      key,
      uploadId,
      parts,
      doc: {
        id: big.id,
        title: name,
        name,
        mime: "application/octet-stream",
        createdAt: stamp,
        actor: login,
      },
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.size, big.plain.byteLength);
    const row = await sealedRow(key);
    assert.equal(row.sha256, createHash("sha256").update(big.plain).digest("hex"));
    assert.equal(await object(key), null);
    const stored = await object(row.location);
    assert.ok(stored.byteLength > big.plain.byteLength);
    assert.ok(!stored.includes("TEXTO-EN-CLARO"));
    assert.ok(!stored.includes(big.plain.subarray(5000, 5032)));
  });

  test("it is downloaded whole and by ranges like any other", async () => {
    const whole = await api(`/api/files/${big.id}`);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("content-length"), String(big.plain.byteLength));
    assert.ok(Buffer.from(await whole.arrayBuffer()).equals(big.plain));
    const size = big.plain.byteLength;
    for (const [range, from, to] of [
      ["bytes=0-99", 0, 100],
      ["bytes=8388600-8388700", 8_388_600, 8_388_701],
      ["bytes=-500", size - 500, size],
    ]) {
      const part = await api(`/api/files/${big.id}`, { headers: { range } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get("content-range"), `bytes ${from}-${to - 1}/${size}`);
      assert.ok(Buffer.from(await part.arrayBuffer()).equals(big.plain.subarray(from, to)));
    }
  });

  test("WebDAV writes, reads and replaces them, and a virus does not get in", async () => {
    for (const body of ["TEXTO-EN-CLARO uno", "TEXTO-EN-CLARO dos"]) {
      assert.ok((await dav("PUT", "dav.txt", { body })).ok);
      const read = await dav("GET", "dav.txt");
      assert.equal(await read.text(), body);
    }
    const [doc] = await query(
      `select file_key from vault_doc where user_id = $1 and file_name = 'dav.txt'`,
      [userId],
    );
    const row = await sealedRow(doc.file_key);
    assert.ok(!(await object(row.location)).includes("TEXTO-EN-CLARO"));
    const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"];
    const answer = await dav("PUT", "virus.txt", { body: eicar.join("") });
    assert.equal(answer.status, 422);
  });

  test("an object changed in the storage is not opened", async () => {
    const row = await sealedRow(big.key);
    const good = await object(row.location);
    const put = (body) => s3.fetch(`${S3}/${row.location}`, { method: "PUT", body });
    try {
      const bad = Buffer.from(good);
      bad[100] ^= 1;
      await put(bad);
      const refused = await api(`/api/files/${big.id}`);
      assert.equal(refused.status, 503);
      // Damage near the end: the download is cut, never finished as if it were whole.
      bad[100] ^= 1;
      bad[bad.byteLength - 100] ^= 1;
      await put(bad);
      await assert.rejects(async () => {
        const response = await api(`/api/files/${big.id}`);
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      });
    } finally {
      await put(good);
    }
    const again = await api(`/api/files/${big.id}`);
    assert.ok(Buffer.from(await again.arrayBuffer()).equals(big.plain));
  });

  test("the copies hold the files and their master key, and restore them", async () => {
    // What a copy that was interrupted leaves: rclone's own name for a file still being written.
    const { location: whole } = await sealedRow(big.key);
    const partial = `${whole}.e2ecafe1.partial`;
    const cut = () =>
      inside(
        "backup",
        `sh -c "mkdir -p $(dirname ${COPY}/${partial}) && echo cut > ${COPY}/${partial}.bin"`,
      );
    cut();
    inside("backup", "grafito-backup now");
    assert.equal(inside("backup", `find ${COPY} -name "*.e2ecafe1.partial.bin"`).trim(), "");
    cut();
    // The exit code also counts files other suites name without storing them.
    const { stdout, stderr } = spawnSync(`${compose} exec -T backup grafito-backup check`, {
      shell: true,
      encoding: "utf8",
    });
    // Another run may have left files whose key no copy ever had: this one's has to be there.
    const [{ value: master }] = await query(
      `select value from app_setting where key = 'file_encryption_key_id'`,
    );
    const said = `${stdout}${stderr}`.match(/files: their master key is (.*)/)?.[1];
    assert.match(said ?? "", /in the copy/);
    assert.ok(!said.includes(master), said);
    const row = await sealedRow(big.key);
    assert.ok(!stdout.includes(row.location));
    assert.ok(inside("backup", "grafito-backup secrets").includes(`files-master-key=${code}`));
    await s3.fetch(`${S3}/${row.location}`, { method: "DELETE" });
    assert.notEqual((await api(`/api/files/${big.id}`)).status, 200);
    inside("backup", "grafito-backup restore-files");
    const back = await api(`/api/files/${big.id}`);
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(big.plain));
    assert.equal((await s3.fetch(`${S3}/${partial}`)).status, 404, "not restored as a file");
  });

  test("without the master key nothing opens or enters, and the code brings it back", async () => {
    // The copies took minutes without a turn for the event loop: let it drop the closed sockets.
    await new Promise((resolve) => setTimeout(resolve, 200));
    inside("app", `mv ${KEY_FILE} ${KEY_FILE}.e2e`);
    assert.equal((await api(`/api/files/${big.id}`)).status, 503);
    const start = await post("/api/files/uploads", { name: "x.txt", mime: "text/plain", size: 3 });
    assert.equal(start.status, 503);
    const before = await query(`select count(*)::int as n from blob_crypto`);
    assert.ok(!(await dav("PUT", "sin-clave.txt", { body: "abc" })).ok);
    assert.deepEqual(await query(`select count(*)::int as n from blob_crypto`), before);
    const form = await openSecurity();
    await form.getByText(/Falta la clave maestra/).waitFor();
    await form.getByLabel("Escribe el código de recuperación").fill(code);
    await form.getByRole("button", { name: "Recuperar la clave" }).click();
    await form.getByText(/^Activado: /).waitFor();
    const back = await api(`/api/files/${big.id}`);
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(big.plain));
    inside("app", `rm -f ${KEY_FILE}.e2e`);
  });
});
