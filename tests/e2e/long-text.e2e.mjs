/**
 * A long file is searched and read to its end, against the local test stack (project
 * grafito-e2e). Not part of `npm test`. A PDF of 200 pages holds what is looked for on the last
 * one; another passes the million characters that are indexed.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome node --test tests/e2e/long-text.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  apiKey,
  dropTree,
  engines,
  jobEnds,
  mcpTool,
  member,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

/** Pages of some 3,200 characters, and a phrase of its own on the last. */
async function law(pages, last) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= pages; number += 1) {
    const page = doc.addPage();
    for (let line = 0; line < 40; line += 1)
      page.drawText(
        `Artículo ${number}.${line} de la ley que regula la función legislativa y sus comisiones`,
        { x: 50, y: 790 - line * 17, size: 10, font },
      );
    if (number === pages) page.drawText(last, { x: 50, y: 60, size: 10, font });
  }
  return Buffer.from(await doc.save()).toString("base64");
}

for (const engine of engines) {
  describe(`a long file (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    const ids = {};
    before(async () => {
      ana = await member("e2elong");
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      Object.assign(ana, await signIn(browser, ana));
      await ana.page.setViewportSize({ width: 1440, height: 900 });
      await dropTree(ana.page, ana.dest, {
        "Ley larga.pdf": {
          file: [0, await law(200, "El faro verde abre a las siete"), "application/pdf"],
        },
        "Ley enorme.pdf": {
          file: [0, await law(500, "El puente rojo cierra a las nueve"), "application/pdf"],
        },
      });
      await jobEnds(ana.page);
      await until(async () => {
        const rows = await query(
          `select d.id, d.file_name, c.chars from vault_doc d
           join content_index c on c.user_id = d.user_id and c.doc_id = d.id and c.ok
           where d.user_id = $1 and d.kind = 'file'`,
          [ana.userId],
        );
        for (const row of rows) ids[row.file_name] = { id: row.id, chars: row.chars };
        return rows.length === 2;
      }, "both indexed");
      await apiKey(ana);
    });
    after(async () => {
      await ana?.context?.close().catch(() => undefined);
      await browser?.close();
    });

    test("the search finds what is on page 200, and opens it there", async () => {
      assert.ok(ids["Ley larga.pdf"].chars > 500_000);
      const { page } = ana;
      await page.locator('[data-ui="taskbar-search"]').click();
      const dialog = page.locator('[data-ui="dialog"]');
      await dialog.locator("input").fill("faro verde");
      const passage = dialog.locator('[data-ui="search-passage"]').first();
      await passage.waitFor();
      assert.match(await passage.innerText(), /El faro verde abre a las siete/);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/long-found.png` });
      await passage.click();
      const mark = page.locator('[data-ui="pdf-find-current"]').first();
      await mark.waitFor({ timeout: 30_000 });
      assert.equal(
        await mark.evaluate((element) => element.closest("[data-pdf-page]").dataset.pdfPage),
        "200",
      );
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/long-opened.png` });
    });

    const read = async (id, offset) => {
      const { data } = await mcpTool(ana, "read_note", { id, offset: String(offset) });
      return data;
    };

    test("an assistant finds it and reads to the end", async () => {
      const { id, chars } = ids["Ley larga.pdf"];
      const found = JSON.stringify(await mcpTool(ana, "search_notes", { query: "faro verde" }));
      assert.ok(found.includes(id));
      const end = await read(id, chars - 500);
      assert.match(JSON.stringify(end), /El faro verde abre a las siete/);
      assert.equal(end.truncated, false);
    });

    test("past the million, the search does not reach and the assistant goes on", async () => {
      const { id, chars } = ids["Ley enorme.pdf"];
      assert.equal(chars, 1_000_000);
      const found = JSON.stringify(await mcpTool(ana, "search_notes", { query: "puente rojo" }));
      assert.ok(!found.includes(id));
      const started = Date.now();
      const { length } = await read(id, 1_000_000);
      console.log(`read past the index in ${Date.now() - started} ms`);
      assert.ok(length > 1_200_000);
      assert.match(JSON.stringify(await read(id, length - 500)), /El puente rojo cierra/);
    });
  });
}
