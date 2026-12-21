/**
 * A document opened from the search says where it lives: every folder from the Carpeta Personal
 * down to its own, in its heading, each one opening that folder. Against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/search-place.e2e.mjs
 *
 * Each run creates a fresh "e2eplace-" member. E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

for (const engine of engines) {
  describe(`dónde está lo que se encuentra (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    const errors = [];
    const names = [`Proyectos ${stamp}`, `Obra norte ${stamp}`, `Planos ${stamp}`];
    const title = `Informe zeta ${stamp}`;
    const shot = (page, name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/place-${name}.png` })
        : null;

    const call = async (path, body) => {
      const response = await fetch(`${base}/api/v1${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${ana.api}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      assert.equal(response.status, 201, `${path}: ${text}`);
      return JSON.parse(text);
    };

    before(async () => {
      ana = await member("e2eplace-ana");
      ana.api = `gft_${randomBytes(32).toString("base64url")}`;
      await query(
        `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
        [
          randomUUID(),
          ana.userId,
          ana.api.slice(0, 10),
          createHash("sha256").update(ana.api).digest("hex"),
        ],
      );
      let parentId = null;
      ana.folders = [];
      for (const name of names) {
        const made = await call("/portfolios", { name, parentId });
        parentId = made.portfolio.id;
        ana.folders.push(parentId);
      }
      await call("/notes", { title, content: "Lo que dice el informe.", portfolioId: parentId });

      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      Object.assign(ana, await signIn(browser, ana));
      await ana.page.setViewportSize({ width: 1440, height: 900 });
      ana.page.setDefaultTimeout(15_000);
      ana.page.on("pageerror", (error) => errors.push(error.message));
    });
    after(async () => {
      await ana?.context?.close().catch(() => undefined);
      await browser?.close();
    });

    test("the search shows the whole way, and the document keeps it in its heading", async () => {
      const { page } = ana;
      await page.locator('[data-ui="taskbar-search"]').click();
      const dialog = page.locator('[data-ui="dialog"]');
      await dialog.locator("input").fill("Informe zeta");
      const hit = dialog.getByRole("option").filter({ hasText: title }).first();
      await hit.waitFor();
      // The result says the way, not only the folder it is in.
      assert.match(await hit.innerText(), new RegExp(`Carpeta Personal › ${names.join(" › ")}`));
      await shot(page, "results");
      await hit.click();

      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await win.waitFor();
      const place = win.locator('[data-ui="document-place"]');
      await place.waitFor();
      assert.deepEqual(
        (await place.getByRole("button").allInnerTexts()).map((text) => text.trim()),
        ["Carpeta Personal", ...names],
      );
      await shot(page, "heading");

      // A step opens its folder, which holds the next one.
      await place.getByRole("button", { name: names[1], exact: true }).click();
      const folder = page.locator('[data-ui="window"][data-kind="folder"][data-focused="true"]');
      await folder.waitFor();
      await folder.locator(`[data-desktop-icon="port:${ana.folders[2]}"]`).waitFor();
      assert.deepEqual(errors, []);
    });
  });
}
