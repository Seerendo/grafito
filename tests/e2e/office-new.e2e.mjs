/**
 * New Office files in a real browser against the local test stack (project grafito-e2e) with the
 * collabora service. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/office-new.e2e.mjs
 *
 * Each run creates two fresh "e2eof-" members: one in Spanish uses the folder's "Nuevo archivo de
 * Office" button, one in English (locale cookie) uses the right-click menu. For each kind it
 * checks the file name, that Collabora opens it without a repair prompt and shows the language's
 * defaults (text language, sheet name), then types a word, saves with Ctrl+S,
 * and waits for the new version and the indexed text.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";
const { pickNew } = await import("./vault-harness.mjs");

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

const LANGS = {
  es: {
    folder: "Carpeta Personal",
    group: "Nuevo",
    kinds: [
      {
        item: "Documento (.docx)",
        name: "Documento.docx",
        word: "ornitorrinco",
        shows: /Español \(España\)/,
      },
      {
        item: "Hoja de cálculo (.xlsx)",
        name: "Hoja de cálculo.xlsx",
        word: "equidna",
        shows: /^Hoja1$/,
      },
      {
        item: "Presentación (.pptx)",
        name: "Presentación.pptx",
        word: "quokka",
      },
    ],
  },
  en: {
    folder: "Personal Folder",
    group: "New",
    kinds: [
      {
        item: "Document (.docx)",
        name: "Document.docx",
        word: "platypus",
        shows: /English \(USA\)/,
      },
      {
        item: "Spreadsheet (.xlsx)",
        name: "Spreadsheet.xlsx",
        word: "echidna",
        shows: /^Sheet1$/,
      },
      {
        item: "Presentation (.pptx)",
        name: "Presentation.pptx",
        word: "wombat",
      },
    ],
  },
};

/** A fresh member signed in on its own page, with the interface in `lang`. */
async function member(browser, lang) {
  const login = `e2eof-${lang}-${Date.now()}`;
  const userId = `e2eof-${randomUUID()}`;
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
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await context.addCookies([{ name: "grafito-locale", value: lang, url: base }]);
  const page = await context.newPage();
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
  await page.locator('[data-ui="taskbar"]').waitFor();
  return { page, userId };
}

/** Collabora has opened the new file as is; types `word`, saves and waits for version and index. */
async function editAndSave(page, userId, kind) {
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
  const canvas = frame.locator("#document-canvas, canvas.leaflet-canvas-container, canvas").first();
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
  // The blank file's language defaults: the text language in the status bar, the sheet tab's
  // name. (A slide's title placeholder is drawn on the canvas, so there is nothing to find.)
  if (kind.shows)
    await frame.getByText(kind.shows).first().waitFor({ state: "attached", timeout: 30_000 });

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
  // Written right after the file itself.
  await until(async () => {
    const versions = await query(
      `select count(*)::int as n from vault_doc_version where user_id = $1 and doc_id = $2`,
      [userId, created.id],
    );
    return versions[0].n >= 2;
  }, "the blank baseline and the saved version");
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
}

/**
 * A new Office file from the right-click menu of the Carpeta Personal's window (opened from the
 * start menu, named in the person's language), on its background.
 */
async function newFrom(page, { folder, group }, item) {
  await page.locator('[data-ui="start"]').click();
  await page.locator('[data-ui="start-menu"]').getByRole("menuitem", { name: folder }).click();
  const win = page.locator('[data-ui="window"][data-kind="folder"][data-focused="true"]');
  const grid = win.locator('[data-ui="desktop-grid"]');
  const box = await grid.boundingBox();
  await grid.click({ button: "right", position: { x: box.width - 40, y: box.height - 40 } });
  await pickNew(page, item, group);
}

describe("New Office files", () => {
  let browser;
  const people = {};
  before(async () => {
    browser = await playwright.chromium.launch({ channel: process.env.E2E_CHANNEL ?? "chrome" });
    people.es = await member(browser, "es");
    people.en = await member(browser, "en");
  });
  after(async () => {
    await browser?.close();
  });

  for (const kind of LANGS.es.kinds) {
    test(`es, folder window menu: ${kind.name} opens, saves and is indexed`, async () => {
      const { page, userId } = people.es;
      await newFrom(page, LANGS.es, kind.item);
      await editAndSave(page, userId, kind);
    });
  }

  test("on a phone nothing of Grafito covers the button that starts editing", async () => {
    const { page } = people.es;
    const context = await browser.newContext({
      storageState: await page.context().storageState(),
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      const phone = await context.newPage();
      phone.setDefaultTimeout(60_000);
      await phone.goto(`${base}/`);
      await phone.locator('[data-ui="taskbar"]').waitFor();
      await newFrom(phone, LANGS.es, LANGS.es.kinds[0].item);
      const edit = phone
        .frameLocator('iframe[title="Editor de Office"]')
        .locator("#mobile-edit-button");
      await edit.waitFor();
      const details = phone.locator('[data-ui="window-details-open"]');
      const [one, other] = [await edit.boundingBox(), await details.boundingBox()];
      const apart =
        one.x + one.width <= other.x ||
        other.x + other.width <= one.x ||
        one.y + one.height <= other.y ||
        other.y + other.height <= one.y;
      assert.ok(apart, `${JSON.stringify(one)} and ${JSON.stringify(other)} overlap`);
      await edit.click();
      await edit.waitFor({ state: "hidden" });
      await details.click();
      await phone.locator('[data-ui="window-details-over"]').waitFor();
    } finally {
      await context.close();
    }
  });

  for (const kind of LANGS.en.kinds) {
    test(`en, right-click menu: ${kind.name} opens, saves and is indexed`, async () => {
      const { page, userId } = people.en;
      await newFrom(page, LANGS.en, kind.item);
      await editAndSave(page, userId, kind);
    });
  }
});
