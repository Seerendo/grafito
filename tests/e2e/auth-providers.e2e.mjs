/**
 * LDAP and OIDC SSO sign-in in a real browser against the local test stack started with the
 * auth-test profile (OpenLDAP and Keycloak with dev/auth-test/). Checks the Better Auth upgrade:
 * the SSO provider now goes through signIn.social and /callback/sso, and the old
 * /oauth2/callback/sso address still works. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/auth-providers.e2e.mjs
 *
 * It writes the ldap and sso rows of auth_provider and removes them, with the accounts it made.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";

const { member, signIn } = await import("./vault-harness.mjs");

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const WAIT = 60_000;

async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

const LDAP = {
  url: "ldap://openldap:389",
  bindDn: "cn=admin,dc=grafito,dc=test",
  bindPassword: "grafito-ldap",
  baseDn: "ou=people,dc=grafito,dc=test",
  userFilter: "(uid={{username}})",
  nameAttr: "cn",
  emailAttr: "mail",
  startTls: false,
  allowInsecureTls: false,
};
const SSO = {
  label: "Keycloak",
  issuer: "http://keycloak:8080/realms/grafito",
  clientId: "grafito",
  clientSecret: "grafito-sso-secret",
  scopes: "openid profile email",
};
const EMAILS = ["carla@empresa.test", "sofia@empresa.test"];

async function forgetAccounts() {
  await query(`delete from "user" where email = any($1)`, [EMAILS]);
}

describe("external sign-in after the Better Auth upgrade", () => {
  let browser;
  let saved = [];
  let installer = null;
  before(async () => {
    saved = await query(`select * from auth_provider where id in ('ldap', 'sso')`);
    await forgetAccounts();
    // A stack that was never installed shows «Primera vez» instead of the sign-in: lend it an
    // administrator with no password while this runs.
    if ((await query(`select 1 from app_admin limit 1`)).length === 0) {
      installer = `e2eauth-${Date.now()}`;
      await query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         values ($1, $1, $2, true, now(), now())`,
        [installer, `${installer}@grafito.app`],
      );
      await query(
        `insert into app_admin (user_id, must_change_password, login_name) values ($1, false, $1)`,
        [installer],
      );
    }
    for (const [id, config] of [
      ["ldap", LDAP],
      ["sso", SSO],
    ])
      await query(
        `insert into auth_provider (id, enabled, config, allowed_domains, updated_at)
         values ($1, true, $2, 'empresa.test', now())
         on conflict (id) do update set enabled = true, config = excluded.config,
           allowed_domains = excluded.allowed_domains, updated_at = now()`,
        [id, JSON.stringify(config)],
      );
    browser = await playwright.chromium.launch({ channel: process.env.E2E_CHANNEL ?? "chrome" });
  });
  after(async () => {
    await browser?.close();
    await forgetAccounts();
    // Its app_admin row goes with it.
    if (installer) await query(`delete from "user" where id = $1`, [installer]);
    await query(`delete from auth_provider where id in ('ldap', 'sso')`);
    for (const row of saved)
      await query(
        `insert into auth_provider (id, enabled, config, default_role, allowed_domains, updated_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [row.id, row.enabled, row.config, row.default_role, row.allowed_domains, row.updated_at],
      );
  });

  async function loginPage() {
    const page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(WAIT);
    // The provider list is read again every few seconds.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await page.goto(`${base}/login`);
      if (await page.getByRole("button", { name: /Keycloak/ }).count()) break;
      await page.waitForTimeout(2000);
    }
    return page;
  }

  test("LDAP: an administrator adds people from the directory before they sign in", async () => {
    const ROLE = "e2eauth-lector";
    await query(
      `insert into app_role (id, name, fixed) values ($1, $1, false) on conflict (id) do nothing`,
      [ROLE],
    );
    const admin = await member("e2eauth");
    await query(
      `insert into app_admin (user_id, must_change_password, login_name) values ($1, false, $1)`,
      [admin.userId],
    );
    const { context, page } = await signIn(browser, admin);
    try {
      await page.goto(`${base}/admin`);
      await page.getByRole("button", { name: "Usuarios y permisos" }).first().click();
      await page.getByRole("button", { name: "Usuarios", exact: true }).first().click();
      await page.getByRole("button", { name: "Desde el directorio" }).click();
      const dialog = page.locator('[data-ui="directory-dialog"]');
      await dialog.getByPlaceholder("Nombre, usuario o correo").fill("test");
      await dialog.getByRole("button", { name: "Buscar" }).click();
      // Both are in the directory; only carla's domain is allowed.
      await dialog.locator('[data-directory-person="carla"]').click();
      await dialog.locator('[data-directory-person="diego"]').click();
      await dialog.locator("select").selectOption(ROLE);
      await dialog.getByRole("button", { name: "Dar de alta a 2" }).click();
      const result = dialog.locator('[data-ui="directory-result"]');
      await result.getByText("Dados de alta: Carla Directorio").waitFor();
      await result.getByText("diego: Su dominio de correo no tiene acceso.").waitFor();
      await dialog
        .locator('[data-directory-person="carla"]')
        .getByText("Ya tiene cuenta")
        .waitFor();
    } finally {
      await context.close();
      await query(`delete from "user" where id = $1`, [admin.userId]);
    }
    const account = async () =>
      (
        await query(
          `select r.source, r.role_id, r.login_name, a."accountId" as dn
           from "user" u join app_user_role r on r.user_id = u.id
           join account a on a."userId" = u.id and a."providerId" = 'ldap'
           where u.email = $1`,
          ["carla@empresa.test"],
        )
      )[0];
    assert.deepEqual(await account(), {
      source: "ldap",
      role_id: ROLE,
      login_name: "carla",
      dn: "uid=carla,ou=people,dc=grafito,dc=test",
    });
    assert.equal((await query(`select 1 from "user" where email = 'diego@otro.test'`)).length, 0);
    // Her first sign-in finds the account made for her, with the role given.
    const login = await loginPage();
    await login.getByRole("tab", { name: "Directorio (LDAP)" }).click();
    await login.getByLabel("Usuario").fill("carla");
    await login.getByLabel("Contraseña").fill("Carla-Ldap-2026");
    await login.locator("form button[type=submit]").click();
    await login.waitForURL((url) => !url.pathname.startsWith("/login"));
    await login.context().close();
    assert.equal((await account()).role_id, ROLE);
    await forgetAccounts();
    await query(`delete from app_role where id = $1`, [ROLE]);
  });

  test("LDAP: carla signs in from the directory tab", async () => {
    const page = await loginPage();
    await page.getByRole("tab", { name: "Directorio (LDAP)" }).click();
    await page.getByLabel("Usuario").fill("carla");
    await page.getByLabel("Contraseña").fill("Carla-Ldap-2026");
    await page.locator("form button[type=submit]").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    const rows = await query(
      `select r.source from "user" u join app_user_role r on r.user_id = u.id where u.email = $1`,
      ["carla@empresa.test"],
    );
    assert.equal(rows[0]?.source, "ldap");
    await page.context().close();
  });

  test("SSO: sofia signs in through Keycloak and comes back signed in", async () => {
    const page = await loginPage();
    await page.getByRole("button", { name: /Keycloak/ }).click();
    await page.waitForURL(/127\.0\.0\.1:8180/);
    await page.locator("#username").fill("sofia");
    await page.locator("#password").fill("Sofia-Sso-2026");
    await page.locator("#kc-login").click();
    await page.waitForURL(
      (url) => url.host === new URL(base).host && !url.pathname.startsWith("/login"),
    );
    const rows = await query(
      `select r.source from "user" u join app_user_role r on r.user_id = u.id where u.email = $1`,
      ["sofia@empresa.test"],
    );
    assert.equal(rows[0]?.source, "sso");
    await page.context().close();
  });

  test("LDAP: saved from the administration, its password is sealed and still signs in", async () => {
    const admin = await member("e2eauth");
    await query(
      `insert into app_admin (user_id, must_change_password, login_name) values ($1, false, $1)`,
      [admin.userId],
    );
    const { context, page } = await signIn(browser, admin);
    try {
      await page.goto(`${base}/admin`);
      await page.getByRole("button", { name: "Autenticación", exact: true }).first().click();
      await page.getByRole("button", { name: "LDAP", exact: true }).first().click();
      const stored = async () =>
        JSON.parse((await query(`select config from auth_provider where id = 'ldap'`))[0].config);
      const field = page.getByLabel("Contraseña de la cuenta de servicio");
      await field.fill(LDAP.bindPassword);
      const save = page.locator("form", { has: field }).getByRole("button", { name: "Guardar" });
      await save.click();
      await page.getByText("Guardado. Ya se aplica en el ingreso.").waitFor();
      const first = await stored();
      assert.match(first.bindPassword, /^v1:/);
      assert.equal(first.url, LDAP.url);
      // Saved again with the field empty: the password stays.
      assert.equal(await field.inputValue(), "");
      await save.click();
      await page.waitForTimeout(3000);
      assert.match((await stored()).bindPassword, /^v1:/);
    } finally {
      await context.close();
      await query(`delete from "user" where id = $1`, [admin.userId]);
    }
    await forgetAccounts();
    const login = await loginPage();
    await login.getByRole("tab", { name: "Directorio (LDAP)" }).click();
    await login.getByLabel("Usuario").fill("carla");
    await login.getByLabel("Contraseña").fill("Carla-Ldap-2026");
    await login.locator("form button[type=submit]").click();
    await login.waitForURL((url) => !url.pathname.startsWith("/login"));
    await login.context().close();
  });

  test("SSO: the callback address of older setups reaches the new one", async () => {
    const response = await fetch(`${base}/api/auth/oauth2/callback/sso?error=access_denied`, {
      redirect: "manual",
    });
    // Handled by Better Auth's callback (a redirect back with the error), not a 404.
    assert.notEqual(response.status, 404);
    assert.ok([302, 303, 307].includes(response.status), String(response.status));
  });
});
