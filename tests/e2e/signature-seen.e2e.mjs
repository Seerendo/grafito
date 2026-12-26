/**
 * What is stamped is seen: the pixels of the page after signing and after opening it
 * again, in a real browser against the local test stack (project grafito-e2e). Not
 * part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/signature-seen.e2e.mjs
 *
 * E2E_PDF signs that PDF instead of a made one; E2E_SHOTS keeps the pictures and the PDF as
 * it is downloaded.
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openDocument,
  PASSWORD,
  pdf,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const shots = process.env.E2E_SHOTS;
/** The app's own icon: grey strokes on an almost black, opaque square. */
const ICON = await readFile(new URL("../../public/icon-180.png", import.meta.url));
const FRONT = '[data-ui="window"][data-focused="true"]';
/** Where the rectangle goes, as fractions of the page. */
const SPOT = { x: 0.2, y: 0.12 };

for (const engine of engines) {
  describe(`la firma se ve (${engine})`, () => {
    let browser;
    let owner;
    let page;
    let copyId;

    before(async () => {
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
      owner = await member("e2eseen");
      page = (await signIn(browser, owner)).page;
    });
    after(() => browser?.close());

    const front = async () => {
      const win = page
        .locator(FRONT)
        .filter({ has: page.locator('[data-ui="pdf-signatures"][data-state="ready"]') });
      await win.locator('div[data-page="1"]:not([data-text-layer]) canvas').waitFor();
      return win;
    };
    const status = (win) => win.locator('[data-ui="pdf-signatures"]');

    async function upload(name, bytes) {
      const response = await fetch(`${base}/dav/Personal/Destino/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: {
          authorization: `Basic ${Buffer.from(`${owner.email.split("@")[0]}:${PASSWORD}`).toString("base64")}`,
          "content-type": "application/pdf",
        },
        body: bytes,
      });
      assert.equal(response.status, 201, await response.text());
      const [row] = await query(
        `select id from vault_doc where user_id = $1 and file_name = $2 and not deleted`,
        [owner.userId, name],
      );
      await page.reload();
      await openDocument(page, row.id);
      return row.id;
    }

    async function draw(win) {
      await win.getByRole("button", { name: "Añadir espacio de firma" }).click();
      const box = await win.locator('div[data-page="1"]:not([data-text-layer])').boundingBox();
      await page.mouse.click(box.x + box.width * SPOT.x, box.y + box.height * SPOT.y);
      await page.getByRole("radio").first().waitFor();
    }

    async function choose(win, buffer) {
      const chooser = page.waitForEvent("filechooser");
      await win
        .locator('[data-ui="pdf-sign"][data-status="pending"]')
        .getByRole("button", { name: "Firmar" })
        .click();
      await (await chooser).setFiles({ name: "firma.png", mimeType: "image/png", buffer });
    }

    /** Share of dark pixels in a part of the drawn page, given as fractions of it. */
    const dark = (win, part) =>
      win.locator('div[data-page="1"]:not([data-text-layer]) canvas').evaluate((canvas, area) => {
        const x = Math.round(area.x * canvas.width);
        const y = Math.round(area.y * canvas.height);
        const w = Math.round(area.w * canvas.width);
        const h = Math.round(area.h * canvas.height);
        const { data } = canvas.getContext("2d").getImageData(x, y, w, h);
        let count = 0;
        for (let at = 0; at < data.length; at += 4)
          if (data[at] < 90 && data[at + 1] < 90 && data[at + 2] < 90) count += 1;
        return count / (w * h);
      }, part);

    /** The square the icon fills, centred in its rectangle, and the rectangle's two empty sides. */
    async function areas() {
      const [row] = await query(
        `select box_x, box_y, box_w, box_h from doc_signature where doc_id = $1 and status = 'signed'`,
        [copyId],
      );
      const [x, y, w, h] = [row.box_x, row.box_y, row.box_w, row.box_h].map(Number);
      const sheet = await page
        .locator(FRONT)
        .locator('div[data-page="1"]:not([data-text-layer]) canvas')
        .evaluate((canvas) => canvas.width / canvas.height);
      const side = h / sheet;
      assert.ok(side < w, "the rectangle is wider than the icon");
      const left = x + (w - side) / 2;
      const inner = { x: left + side * 0.05, y: y + h * 0.05, w: side * 0.9, h: h * 0.9 };
      return { inner, beside: { x, y, w: (left - x) * 0.9, h } };
    }

    async function seen(when) {
      const win = await front();
      const { inner, beside } = await areas();
      await until(async () => (await dark(win, inner)) > 0.9, `la marca se ve ${when}`, 20_000);
      assert.ok((await dark(win, beside)) < 0.05, `nothing beside it ${when}`);
      if (shots) await page.screenshot({ path: `${shots}/firma-${when.replace(/ /g, "-")}.png` });
    }

    test("un PNG de fondo oscuro se ve en su recuadro, también al reabrir", async () => {
      const bytes = process.env.E2E_PDF
        ? await readFile(process.env.E2E_PDF)
        : Buffer.from(await pdf("Una página"), "base64");
      const original = await upload("Marca.pdf", bytes);
      await draw(await front());
      await page.getByRole("radio", { name: /Tú/ }).click();
      await page.getByRole("button", { name: "Asignar" }).click();
      const [copy] = await until(async () => {
        const rows = await query(
          `select doc_id from doc_signature_document where source_doc_id = $1`,
          [original],
        );
        return rows.length ? rows : null;
      }, "la copia");
      copyId = copy.doc_id;
      const win = await front();
      await win.locator('[data-ui="pdf-sign"][data-status="pending"]').waitFor();
      await status(win).getByText("Sin firmas · 1 pendiente", { exact: true }).waitFor();
      await choose(win, ICON);
      await win.locator('[data-ui="pdf-sign"][data-status="signed"]').waitFor();
      await status(win).getByText("1 firmada", { exact: true }).waitFor();
      await seen("al firmar");
      await page.reload();
      await openDocument(page, copyId);
      await seen("al reabrir");
      if (shots) {
        const file = await page.evaluate(async (id) => {
          const token = localStorage.getItem("grafito-auth.bearer-token");
          const response = await fetch(`/api/files/${id}?download=1`, {
            headers: { authorization: `Bearer ${token}` },
          });
          return [...new Uint8Array(await response.arrayBuffer())];
        }, copyId);
        await writeFile(`${shots}/firmado.pdf`, Buffer.from(file));
      }
    });

    test("a quien ya firmó no se le puede dar otro recuadro, tampoco desde el original", async () => {
      const [source] = await query(
        `select source_doc_id from doc_signature_document where doc_id = $1`,
        [copyId],
      );
      for (const id of [copyId, source.source_doc_id]) {
        await page.reload();
        await openDocument(page, id);
        const win = await front();
        await draw(win);
        const me = page.getByRole("radio", { name: /Tú/ });
        assert.equal(await me.isDisabled(), true);
        await me.getByText("Ya firmó").waitFor();
        assert.equal(await page.getByRole("button", { name: "Asignar" }).isDisabled(), true);
        await page.getByRole("button", { name: "Cancelar", exact: true }).click();
      }
    });

    test("una imagen en blanco no firma, y su error se va al cancelar", async () => {
      await upload("Blanca.pdf", Buffer.from(await pdf("Otra página"), "base64"));
      await draw(await front());
      await page.getByRole("radio", { name: /Tú/ }).click();
      await page.getByRole("button", { name: "Asignar" }).click();
      const win = await front();
      await win.locator('[data-ui="pdf-sign"][data-status="pending"]').waitFor();
      const blank = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 40;
        return canvas.toDataURL("image/png").split(",")[1];
      });
      await choose(win, Buffer.from(blank, "base64"));
      const problem = win.getByText("Esa imagen está en blanco: no se vería en la página.");
      await problem.waitFor();
      assert.equal(await win.locator('[data-ui="pdf-sign"][data-status="signed"]').count(), 0);
      await win.getByRole("button", { name: "Añadir espacio de firma" }).click();
      await problem.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await win.getByRole("button", { name: "Añadir espacio de firma" }).waitFor();
    });
  });
}
