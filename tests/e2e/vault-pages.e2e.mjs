/**
 * The desktop on a phone and the sample documentation in real browser engines against the local
 * test stack (project grafito-e2e): everything fits and opens with one tap, and sample
 * documentation the person deleted does not come back (reload, another browser, or a browser
 * that still held it and edited it). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chromium,firefox \
 *   node --test tests/e2e/vault-pages.e2e.mjs
 *
 * Each run creates fresh "e2evp-" members, so the first open is a brand-new vault.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const { openDocument, showFolder } = await import("./vault-harness.mjs");
const engines = (process.env.E2E_BROWSERS ?? "chromium,firefox").split(",");
const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Paginas-2026";
const WAIT = 60_000;

function database() {
  return new pg.Client({
    connectionString:
      process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito",
  });
}

async function member(prefix) {
  const login = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const id = `e2evp-${randomUUID()}`;
  const client = database();
  await client.connect();
  try {
    await client.query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, false, now(), now())`,
      [id, login, `${login}@grafito.app`],
    );
    await client.query(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $2, $3, now(), now())`,
      [randomUUID(), id, await hashPassword(PASSWORD)],
    );
    await client.query(
      `insert into app_user_role (user_id, role_id, login_name) values ($1, 'miembro', $2)`,
      [id, login],
    );
  } finally {
    await client.end();
  }
  return { id, login };
}

async function samples(userId) {
  const client = database();
  await client.connect();
  try {
    const rows = await client.query(
      `select count(*) filter (where not deleted)::int as live, count(*) filter (where deleted)::int as gone
       from vault_doc where user_id = $1 and id like 'n-%'`,
      [userId],
    );
    return rows.rows[0];
  } finally {
    await client.end();
  }
}

async function until(check, label, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const tokens = new Map();

/**
 * A signed-in tab, or on a phone with its touch screen (`phone`).
 */
async function open(browser, who, { phone = false } = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    hasTouch: phone,
    isMobile: phone,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT);
  if (!tokens.has(who.login)) {
    await page.goto(`${base}/login`);
    const result = await page.evaluate(
      async ({ email, password }) => {
        const response = await fetch("/api/auth/sign-in/email", {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        return { status: response.status, token: response.headers.get("set-auth-token") ?? "" };
      },
      { email: `${who.login}@grafito.app`, password: PASSWORD },
    );
    assert.equal(result.status, 200, "sign-in");
    tokens.set(who.login, result.token);
  }
  // Navigating away from a page that is still hydrating breaks WebKit's next page: with a token
  // already in hand, go straight to the vault.
  await context.addInitScript((value) => {
    localStorage.setItem("grafito-auth.bearer-token", value);
  }, tokens.get(who.login));
  await page.goto(`${base}/`);
  return { context, page };
}

/** On the desktop: the sample folder «Documentación» in a window of the Carpeta Personal. */
async function documentation(page) {
  const win = await showFolder(page, null);
  return win.locator("[data-desktop-icon^='port:']").filter({ hasText: "Documentación" });
}

/** The id of one of this person's sample notes. */
async function sampleId(userId, title) {
  const client = database();
  await client.connect();
  try {
    const rows = await client.query(
      `select id from vault_doc where user_id = $1 and title = $2 and id like 'n-%'`,
      [userId, title],
    );
    return rows.rows[0].id;
  } finally {
    await client.end();
  }
}

async function deleteSamples(page) {
  await (await documentation(page)).click({ button: "right" });
  await page.getByText("Eliminar", { exact: true }).first().click();
  await page.getByRole("button", { name: "Eliminar portafolio" }).click();
}

for (const engine of engines) {
  describe(`desktop on a phone and sample documentation (${engine})`, () => {
    let browser;
    before(async () => {
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
    });
    after(async () => {
      await browser?.close();
    });

    test("a phone shows the same desktop, one window at a time", async () => {
      const who = await member("e2evp-phone");
      const { context, page } = await open(browser, who, { phone: true });
      const fits = async (what) =>
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          `${what} fits`,
        );
      await page.locator('[data-desktop-icon="place:personal"]').waitFor();
      await fits("desktop");
      // With a finger, one tap opens.
      const go = (icon) => icon.tap();
      await go(page.locator('[data-desktop-icon="place:personal"]'));
      const win = page.locator('[data-ui="window"][data-focused="true"]');
      await win.waitFor();
      const surface = await page.locator('[data-ui="desktop"]').boundingBox();
      const box = await win.boundingBox();
      assert.ok(Math.abs(box.width - surface.width) <= 2, "the window takes the whole width");
      await go(win.locator("[data-desktop-icon^='port:']").filter({ hasText: "Documentación" }));
      await go(win.locator("[data-desktop-icon^='port:']").filter({ hasText: "Inicio" }));
      await go(win.locator("[data-desktop-icon^='doc:']").filter({ hasText: "Bienvenida" }));
      await page
        .locator('[data-ui="window"][data-kind="document"]')
        .getByText("Bienvenida")
        .first()
        .waitFor();
      await fits("document");
      // Holding the finger on an icon opens its menu; «Nuevo» unfolds inside it.
      await page.locator('[data-ui="show-desktop"]').tap();
      for (const path of ["/account", "/mail"]) {
        await page.goto(`${base}${path}`);
        await page.locator(`[data-ui="window"][data-kind="${path.slice(1)}"]`).waitFor();
        await fits(path);
      }
      await context.close();
    });

    test("deleted sample documentation does not come back", async () => {
      const who = await member("e2evp-seed");
      const first = await open(browser, who);
      await until(async () => (await samples(who.id)).live === 13, "sample pushed");

      // A second browser that already holds the sample, then goes offline.
      const stale = await open(browser, who);
      const welcome = await sampleId(who.id, "Bienvenida");
      // Bienvenida open before going offline: the browser holds it.
      await openDocument(stale.page, welcome);
      await stale.page.waitForTimeout(1500);
      await stale.context.setOffline(true);

      await deleteSamples(first.page);
      await until(async () => (await samples(who.id)).live === 0, "sample deleted");
      await first.page.reload();
      await first.page.waitForTimeout(3000);
      assert.equal((await samples(who.id)).live, 0, "reload does not bring it back");
      assert.equal(await (await documentation(first.page)).count(), 0);

      const fresh = await open(browser, who);
      await fresh.page.waitForTimeout(3000);
      assert.equal((await samples(who.id)).live, 0, "a new browser does not bring it back");
      assert.equal(await (await documentation(fresh.page)).count(), 0);

      // The offline browser edits a sample note, then comes back online.
      const note = stale.page.locator('[data-ui="window"][aria-label="Bienvenida"]');
      await note.getByRole("button", { name: "Editar" }).click();
      await stale.page.keyboard.press("Control+End");
      await stale.page.keyboard.type(" editado sin conexión");
      await stale.page.waitForTimeout(2000);
      await stale.context.setOffline(false);
      await stale.page.evaluate(() => window.dispatchEvent(new Event("online")));
      await until(async () => (await note.count()) === 0, "the stale browser drops the note");
      assert.equal((await samples(who.id)).live, 0, "the edit does not bring it back");

      // Asking for it explicitly does bring it back.
      await fresh.page
        .getByRole("button", { name: /^Buscar/ })
        .first()
        .click();
      await fresh.page.getByText("Restaurar notas de ejemplo").click();
      await fresh.page
        .getByRole("button", { name: "Restaurar", exact: true })
        .and(fresh.page.locator(':not([data-ui="window-maximize"])'))
        .click();
      await until(async () => (await samples(who.id)).live === 13, "sample restored on request");
      for (const session of [first, fresh, stale]) await session.context.close();
    });
  });
}
