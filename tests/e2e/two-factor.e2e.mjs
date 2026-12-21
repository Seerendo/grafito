/**
 * The second factor against a running server: the password alone opens nothing (browser, API or
 * WebDAV), the code or a recovery code completes it, and an administrator can remove it.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 DATABASE_URL=postgres://… \
 *     node --test tests/e2e/two-factor.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const PASSWORD = "Prueba-Factor-2026";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const stamp = Date.now();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}`);
    await pause(400);
  }
}

async function member(name, role = "miembro") {
  const login = `e2e2fa-${name}-${stamp}`;
  const id = `e2e2fa-${randomUUID()}`;
  await query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, false, now(), now())`,
    [id, login, `${login}@grafito.app`],
  );
  await query(
    `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, await hashPassword(PASSWORD)],
  );
  await query(`insert into app_user_role (user_id, role_id, login_name) values ($1, $2, $3)`, [
    id,
    role,
    login,
  ]);
  return { id, login };
}

/** RFC 6238, as an authenticator app computes it. */
function totp(secret, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, ""))
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac.at(-1) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Sign-in and codes are rate limited: wait for the window instead of failing. */
async function auth(path, body, headers = {}) {
  for (let n = 0; ; n += 1) {
    const response = await fetch(`${base}/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base, ...headers },
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => null);
    const limited = response.status === 429 && answer?.code !== "ACCOUNT_TEMPORARILY_LOCKED";
    if (!limited || n > 20) return { response, body: answer };
    await pause(4000);
  }
}

const signIn = (person, password = PASSWORD) =>
  auth("sign-in/email", { email: `${person.login}@grafito.app`, password });
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const sessions = async (person) =>
  (await query(`select count(*)::int as n from session where "userId" = $1`, [person.id]))[0].n;
const audited = (person, action, outcome) =>
  query(
    `select detail, ip, actor_name from audit_event
     where actor_id = $1 and action = $2 and outcome = $3 order by at`,
    [person.id, action, outcome],
  );
const dav = (user, password) =>
  fetch(`${base}/dav/`, {
    method: "PROPFIND",
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
      depth: "0",
    },
  });

async function enable(person) {
  const token = (await signIn(person)).response.headers.get("set-auth-token");
  assert.ok(token);
  const started = await auth("two-factor/enable", { password: PASSWORD }, bearer(token));
  assert.equal(started.response.status, 200, JSON.stringify(started.body));
  const secret = new URL(started.body.totpURI).searchParams.get("secret");
  const done = await auth("two-factor/verify-totp", { code: totp(secret) }, bearer(token));
  assert.equal(done.response.status, 200, JSON.stringify(done.body));
  return {
    secret,
    codes: started.body.backupCodes,
    token: done.response.headers.get("set-auth-token"),
  };
}

describe("second factor", () => {
  let person;
  let factor;
  before(async () => {
    person = await member("ana");
  });
  after(async () => {
    await query(`delete from app_admin where user_id like 'e2e2fa-%'`);
    await query(`delete from "user" where id like 'e2e2fa-%'`);
  });

  test("the wrong password does not start it, and without a right code it stays off", async () => {
    const token = (await signIn(person)).response.headers.get("set-auth-token");
    const refused = await auth("two-factor/enable", { password: "no-es-esta" }, bearer(token));
    assert.equal(refused.response.status, 400);
    await auth("two-factor/enable", { password: PASSWORD }, bearer(token));
    const wrong = await auth("two-factor/verify-totp", { code: "000000" }, bearer(token));
    assert.equal(wrong.response.status, 401);
    assert.ok((await signIn(person)).response.headers.get("set-auth-token"));
  });

  test("turning it on closes the sessions opened without it and keeps this one", async () => {
    assert.ok((await sessions(person)) >= 2);
    factor = await enable(person);
    assert.equal(factor.codes.length, 10);
    assert.equal(await sessions(person), 1);
    const me = await fetch(`${base}/api/auth/get-session`, { headers: bearer(factor.token) });
    assert.equal((await me.json()).user.twoFactorEnabled, true);
    await until(
      async () =>
        (await audited(person, "password", "ok")).some((row) => /Activa/.test(row.detail)),
      "the audit",
    );
    const [row] = await query(
      `select secret, "backupCodes" as codes from "twoFactor" where "userId" = $1`,
      [person.id],
    );
    assert.ok(!row.secret.includes(factor.secret), "the secret is not kept plain");
    assert.ok(!row.codes.includes(factor.codes[0]), "nor the recovery codes");
  });

  test("the password alone opens nothing; the code completes it without cookies", async () => {
    const before = await sessions(person);
    const signIns = (await audited(person, "sign_in", "ok")).length;
    const { response, body } = await signIn(person);
    assert.equal(body.twoFactorRedirect, true);
    assert.equal(body.token, undefined);
    assert.equal(response.headers.get("set-auth-token"), null);
    assert.equal(await sessions(person), before);
    const pending = { "x-two-factor-pending": response.headers.get("x-two-factor-pending") };
    assert.ok(pending["x-two-factor-pending"]);
    await pause(800);
    assert.equal((await audited(person, "sign_in", "ok")).length, signIns, "not a sign-in yet");

    const wrong = await auth("two-factor/verify-totp", { code: "000000" }, pending);
    assert.equal(wrong.response.status, 401);
    const [refused] = await until(async () => {
      const rows = await audited(person, "sign_in", "denied");
      return rows.length && rows;
    }, "the refused code");
    assert.match(refused.detail, /segundo factor/);
    assert.equal(refused.actor_name, person.login);

    const forged = `${pending["x-two-factor-pending"].slice(0, -6)}AAAAAA`;
    const other = await auth(
      "two-factor/verify-totp",
      { code: totp(factor.secret) },
      { "x-two-factor-pending": forged },
    );
    assert.equal(other.response.status, 401, "a changed pending sign-in is refused");

    const right = await auth("two-factor/verify-totp", { code: totp(factor.secret) }, pending);
    assert.equal(right.response.status, 200, JSON.stringify(right.body));
    assert.ok(right.response.headers.get("set-auth-token"));
    await until(
      async () => (await audited(person, "sign_in", "ok")).length === signIns + 1,
      "one sign-in written down",
    );
    const again = await auth("two-factor/verify-totp", { code: totp(factor.secret) }, pending);
    assert.equal(again.response.status, 401, "a pending sign-in is used once");
  });

  test("five wrong codes spend the pending sign-in", async () => {
    const { response } = await signIn(person);
    const pending = { "x-two-factor-pending": response.headers.get("x-two-factor-pending") };
    for (let n = 0; n < 5; n += 1)
      await auth("two-factor/verify-totp", { code: "000000" }, pending);
    const late = await auth("two-factor/verify-totp", { code: totp(factor.secret) }, pending);
    assert.notEqual(late.response.status, 200);
  });

  test("a recovery code gets in once", async () => {
    const use = async () => {
      const { response } = await signIn(person);
      return auth(
        "two-factor/verify-backup-code",
        { code: factor.codes[0] },
        { "x-two-factor-pending": response.headers.get("x-two-factor-pending") },
      );
    };
    assert.equal((await use()).response.status, 200);
    assert.notEqual((await use()).response.status, 200);
  });

  test("WebDAV refuses the password and takes a personal token", async () => {
    const other = await member("dav");
    assert.equal((await dav(other.login, PASSWORD)).status, 207);
    assert.equal((await dav(person.login, PASSWORD)).status, 401);
    const token = `gft_${randomBytes(32).toString("base64url")}`;
    await query(
      `insert into api_token (id, user_id, name, prefix, token_hash, surfaces, read_only)
       values ($1, $2, 'e2e', $3, $4, 'webdav', false)`,
      [
        randomUUID(),
        person.id,
        token.slice(0, 10),
        createHash("sha256").update(token).digest("hex"),
      ],
    );
    assert.equal((await dav(person.login, token)).status, 207);
  });

  test("a temporary password still works with it, once", async () => {
    const temporary = await member("temporal");
    const own = await enable(temporary);
    await query(
      `insert into app_temp_access (user_id, expires_at, used_at, note_id, password_hash, created_at)
       values ($1, $2, null, null, 'x', $3)`,
      [temporary.id, Date.now() + 3_600_000, Date.now()],
    );
    const { response, body } = await signIn(temporary);
    assert.equal(body.twoFactorRedirect, true, JSON.stringify(body));
    const done = await auth(
      "two-factor/verify-totp",
      { code: totp(own.secret) },
      { "x-two-factor-pending": response.headers.get("x-two-factor-pending") },
    );
    assert.equal(done.response.status, 200, JSON.stringify(done.body));
    assert.equal((await signIn(temporary)).response.status, 403);
  });

  describe("in the browser", () => {
    let browser;
    let page;
    let user;
    let admin;
    let secret;
    const enter = async (target, who) => {
      await target.goto(`${base}/login`);
      await target.getByLabel("Usuario", { exact: true }).fill(who.login);
      await target.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
      await target.getByRole("button", { name: "Entrar", exact: true }).click();
    };
    before(async () => {
      user = await member("bea");
      admin = await member("admin", "admin");
      // Without an initial administrator the page asks to install instead of to sign in.
      const boss = await member("jefe", "admin");
      await query(
        `insert into app_admin (user_id) select $1 where not exists (select 1 from app_admin)`,
        [boss.id],
      );
      browser = await playwright.chromium.launch({ channel: "chrome" });
      page = await browser.newPage({ locale: "es-ES", viewport: { width: 1280, height: 900 } });
    });
    after(async () => browser?.close());

    test("it is turned on from the account, with the QR and the recovery codes", async () => {
      await pause(10_000);
      await enter(page, user);
      await page.locator('[data-ui="taskbar"]').waitFor();
      await page.goto(`${base}/account?section=password`);
      const password = page.getByRole("button", { name: "Contraseña", exact: true });
      if (await password.count()) await password.first().click();
      const section = page.locator('[data-ui="second-factor"]');
      await section.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
      await section.getByRole("button", { name: "Activar", exact: true }).click();
      await section.getByAltText(/Código QR/).waitFor();
      assert.equal(await section.locator('[data-ui="recovery-codes"] li').count(), 10);
      if (process.env.E2E_SHOT_2FA)
        await page.screenshot({ path: `${process.env.E2E_SHOT_2FA}-activar.png` });
      secret = (await section.locator("p.font-mono").innerText()).trim();
      await section.getByLabel("Código de la app").fill(totp(secret));
      await section.getByRole("button", { name: "Confirmar" }).click();
      await section.getByText("Activado", { exact: true }).waitFor();
      await page.reload();
      await page.locator('[data-ui="second-factor"]').getByText("Activado").waitFor();
    });

    test("the password can be changed without losing the session", async () => {
      await page.getByLabel("Contraseña actual").fill(PASSWORD);
      await page.getByLabel("Nueva contraseña").fill(`${PASSWORD}-2`);
      await page.getByRole("button", { name: "Cambiar contraseña" }).click();
      await page.getByText("Contraseña actualizada").waitFor();
      await page.reload();
      await page.locator('[data-ui="second-factor"]').waitFor();
      await query(`update account set password = $2 where "userId" = $1`, [
        user.id,
        await hashPassword(PASSWORD),
      ]);
    });

    test("signing in asks for the code", async () => {
      await pause(10_000);
      const context = await browser.newContext({ locale: "es-ES" });
      const other = await context.newPage();
      await enter(other, user);
      const code = other.getByLabel("Código de la app o de recuperación");
      await code.fill("000000");
      await other.getByRole("button", { name: "Entrar", exact: true }).click();
      await other.getByText("El código no es correcto.").waitFor();
      if (process.env.E2E_SHOT_2FA)
        await other.screenshot({ path: `${process.env.E2E_SHOT_2FA}-entrar.png` });
      await code.fill(totp(secret));
      await other.getByRole("button", { name: "Entrar", exact: true }).click();
      await other.locator('[data-ui="taskbar"]').waitFor();
      await context.close();
    });

    test("an administrator removes it for whoever lost the app", async () => {
      await pause(10_000);
      const context = await browser.newContext({ locale: "es-ES" });
      const board = await context.newPage();
      await enter(board, admin);
      await board.locator('[data-ui="taskbar"]').waitFor();
      await board.goto(`${base}/admin`);
      await board.getByRole("button", { name: "Usuarios y permisos" }).first().click();
      await board.getByRole("button", { name: "Usuarios", exact: true }).first().click();
      await board.getByPlaceholder("Buscar usuario").fill(user.login);
      await board.getByText(user.login).first().click();
      await board.getByRole("button", { name: "Quitar segundo factor" }).click();
      await until(
        async () =>
          (
            await query(
              `select 1 from "user" u where id = $1 and not "twoFactorEnabled"
                 and not exists (select 1 from "twoFactor" f where f."userId" = u.id)`,
              [user.id],
            )
          ).length === 1,
        "the second factor to go",
      );
      await context.close();
      assert.ok((await signIn(user)).response.headers.get("set-auth-token"));
      assert.equal(
        (
          await query(
            `select 1 from audit_event where actor_id = $1 and detail like 'Quita el segundo factor de%'`,
            [admin.id],
          )
        ).length,
        1,
      );
    });
  });
});
