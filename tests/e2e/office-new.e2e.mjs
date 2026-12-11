/**
 * New Office files in a real browser against the local test stack (project grafito-e2e) with the
 * collabora service. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/office-new.e2e.mjs
 *
 * Each run creates a fresh "e2eof-" member. For each kind it creates the blank file from the
 * folder's "Nuevo archivo de Office" button, checks that Collabora opens it without a repair
 * prompt, types a word, saves with Ctrl+S, and waits for the new version and the indexed text.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const PASSWORD = "Prueba-Office-2026";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";

async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function until(check, label, ms = 90_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const KINDS = [
  { item: "Documento (.docx)", name: "Documento.docx", word: "ornitorrinco" },
  { item: "Hoja de cálculo (.xlsx)", name: "Hoja de cálculo.xlsx", word: "equidna" },
  { item: "Presentación (.pptx)", name: "Presentación.pptx", word: "quokka" },
];

describe("New Office files", () => {
  let browser;
  let page;
  let userId;
  before(async () => {
    const login = `e2eof-${Date.now()}`;
    userId = `e2eof-${randomUUID()}`;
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
      `insert into app_user_role (user_id, role_id, login_name) values ($1, 'miembro', $2)`,
      [userId, login],
    );
    browser = await playwright.chromium.launch({ channel: process.env.E2E_CHANNEL ?? "chrome" });
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.goto(`${base}/login`);
    const token = await page.evaluate(
      async ({ email, password }) =>
        (
          await fetch("/api/auth/sign-in/email", {
            method: "POST",
            credentials: "omit",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, password }),
          })
        ).headers.get("set-auth-token"),
      { email: `${login}@grafito.app`, password: PASSWORD },
    );
    await context.addInitScript((value) => {
      localStorage.setItem("grafito-auth.bearer-token", value);
    }, token);
    await page.goto(`${base}/`);
    await page.locator('[data-ui="sidebar"]').waitFor();
  });
  after(async () => {
    await browser?.close();
  });

  for (const kind of KINDS) {
    test(`${kind.name} is created, opens in the editor, saves and is indexed`, async () => {
      await page.getByRole("button", { name: "Carpeta Personal" }).first().click();
      await page.getByRole("button", { name: "Nuevo archivo de Office" }).first().click();
      await page.getByRole("menuitem", { name: kind.item }).click();

      const created = await until(
        async () =>
          (
            await query(
              `select id, file_key from vault_doc where user_id = $1 and file_name = $2 and not deleted`,
              [userId, kind.name],
            )
          )[0],
        `${kind.name} on the server`,
      );

      const frame = page.frameLocator('iframe[name^="office-"]');
      const canvas = frame
        .locator("#document-canvas, canvas.leaflet-canvas-container, canvas")
        .first();
      await canvas.waitFor({ timeout: 120_000 });
      await page.waitForTimeout(3000);
      // A damaged package makes LibreOffice offer a repair; a blank file must open as is.
      // (The File menu's hidden "Reparar" entry is always in the page, so count visible ones.)
      const prompts = await frame
        .getByText(/repar|repair|corrupt|dañad/i)
        .evaluateAll((els) => els.filter((el) => el.checkVisibility()).length);
      assert.equal(prompts, 0, "no repair prompt");
      // Collabora's first-run tour covers the page for a new user.
      const skip = frame.getByRole("button", { name: /Omitir|Skip/ });
      if (await skip.isVisible().catch(() => false)) await skip.click();

      const box = await canvas.boundingBox();
      if (kind.name.endsWith(".pptx")) {
        // A click on the title placeholder of the slide starts typing in it.
        await canvas.click({ position: { x: box.width * 0.4, y: box.height * 0.48 } });
      } else {
        await canvas.click({ position: { x: Math.min(300, box.width / 2), y: 200 } });
      }
      await page.keyboard.type(kind.word, { delay: 40 });
      if (kind.name.endsWith(".xlsx")) await page.keyboard.press("Enter");
      if (kind.name.endsWith(".pptx")) await page.keyboard.press("Escape");
      await page.waitForTimeout(1000);
      await page.keyboard.press("Control+s");

      await until(async () => {
        const now = (
          await query(`select file_key from vault_doc where user_id = $1 and id = $2`, [
            userId,
            created.id,
          ])
        )[0]?.file_key;
        return now && now !== created.file_key;
      }, `${kind.name}: a saved version`);
      const versions = await query(
        `select count(*)::int as n from vault_doc_version where user_id = $1 and doc_id = $2`,
        [userId, created.id],
      );
      assert.ok(versions[0].n >= 2, "the blank baseline and the saved version");
      await until(
        async () =>
          (
            await query(`select 1 from doc_index where user_id = $1 and body ilike $2`, [
              userId,
              `%${kind.word}%`,
            ])
          ).length > 0,
        `${kind.name}: the typed word in the index`,
      );
    });
  }
});
