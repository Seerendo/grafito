/**
 * A note saved as PDF, in a real browser against the local test stack (project grafito-e2e): the
 * note has headings, a table, code, a quote, math and a Mermaid diagram, and the download is a
 * PDF with at least one page, with no error shown. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/note-pdf.e2e.mjs
 *
 * Each run creates a fresh "e2epdf" member.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { engines, member, openDocument, playwright, query, signIn } from "./vault-harness.mjs";

const NOTE = [
  "# Informe",
  "",
  "Texto **en negrita**, _en cursiva_ y `código`.",
  "",
  "- [ ] una tarea",
  "- un punto",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "> una cita",
  "",
  "$$x^2 + y^2$$",
  "",
  "```mermaid",
  "graph TD; A-->B;",
  "```",
  "",
].join("\n");

for (const engine of engines) {
  describe(`nota en PDF (${engine})`, () => {
    let browser;
    let who;
    let docId;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2epdf");
      const revision = Number(
        (
          await query(
            `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
            [who.userId],
          )
        )[0].revision,
      );
      docId = `e2epdf-n-${randomUUID().slice(0, 12)}`;
      await query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at, updated_at, rev)
         values ($1, $2, 'Informe PDF', 'markdown', $3, $4, $5, $5, $6)`,
        [who.userId, docId, who.dest, NOTE, Date.now(), revision],
      );
    });
    after(async () => {
      await browser?.close();
    });

    test("Descargar PDF baja un PDF y no muestra error", async () => {
      const { page, context } = await signIn(browser, who);
      const win = await openDocument(page, docId);
      await win.getByRole("button", { name: "Más acciones" }).click();
      const download = page.waitForEvent("download");
      await page.getByText("Descargar PDF", { exact: true }).click();
      const file = await download;
      assert.equal(file.suggestedFilename(), "Informe PDF.pdf");
      const bytes = await readFile(await file.path());
      assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
      const pdf = await PDFDocument.load(bytes);
      assert.ok(pdf.getPageCount() >= 1);
      assert.equal(await page.getByText("No se pudo crear el PDF.").count(), 0, "no error toast");
      await context.close();
    });
  });
}
