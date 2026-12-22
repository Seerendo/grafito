/**
 * Documents on a small screen, the pages beside a PDF, and printing. The print dialog of the
 * browser is replaced: what is checked is the sheet that would go to it.
 *
 *   E2E_PLAYWRIGHT=file:///…/playwright/index.mjs E2E_BROWSERS=chrome \
 *   node --test tests/e2e/view-and-print.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  base,
  dismissJobs,
  docx,
  dropTree,
  engines,
  jobEnds,
  made,
  member,
  openDocument,
  pdf,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const MAIL = Buffer.from(
  [
    "From: Ana <ana@example.test>",
    "To: Luis <luis@example.test>",
    "Subject: Hola",
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Cuerpo del correo</p>",
  ].join("\r\n"),
).toString("base64");

for (const engine of engines) {
  describe(`ver e imprimir en ${engine}`, { concurrency: false }, () => {
    let browser;
    let ana;
    let luis;
    let page;
    const docs = {};
    const small = { width: 390, height: 760 };
    const wide = { width: 1366, height: 768 };

    const ready = async (who) => {
      // The chat is not opened here, and its handler does not outlive the frames of the sheets.
      const session = await signIn(browser, who, { unprotected: true });
      session.page.setDefaultTimeout(20_000);
      await session.page.addInitScript(() => {
        const own = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
        Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
          configurable: true,
          get() {
            const view = own.get.call(this);
            if (view && this.dataset.ui === "print-frame")
              view.print = () => {
                window.printed = (window.printed ?? 0) + 1;
              };
            return view;
          },
        });
      });
      await session.page.goto(`${base}/`);
      return session.page;
    };
    const show = async (key, size = wide) => {
      await page.setViewportSize(size);
      await page.goto(`${base}/`);
      return openDocument(page, docs[key]);
    };
    /** Prints with `start` and gives the frame of the sheet. */
    const printed = async (on, start) => {
      const before = await on.evaluate(() => window.printed ?? 0);
      await start();
      await until(
        async () => (await on.evaluate(() => window.printed ?? 0)) > before,
        "the print dialog",
        30_000,
      );
      return on.frameLocator('[data-ui="print-frame"]');
    };
    const press = () => page.locator('[data-ui="print"]:visible').last().click();
    const topOf = async (locator) => (await locator.boundingBox()).y;

    before(async () => {
      // Playwright rejects inside itself when a frame goes away while it loads, as sheets do.
      const listeners = process.listeners("unhandledRejection");
      process.removeAllListeners("unhandledRejection");
      process.on("unhandledRejection", (error, promise) => {
        if (/_eventBelongsToStaleFrame/.test(error?.stack ?? "")) return;
        for (const listener of listeners) listener(error, promise);
      });
      ana = await member("e2eview-ana");
      luis = await member("e2eview-luis");
      await apiKey(ana);
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = await ready(ana);
      const text =
        "# Acuerdos\n\n- [x] hecho\n- [ ] falta\n\n```mermaid\nflowchart LR\n A --> B\n```\n";
      await made(ana, "/notes", { title: `Acta ${stamp}`, content: text, portfolioId: ana.dest });
      await showFolder(page);
      await dropTree(page, ana.dest, {
        A: {
          folder: {
            "Contrato largo de arrendamiento.pdf": {
              file: [0, await pdf("Contrato", 12), "application/pdf"],
            },
            "Carta.docx": {
              file: [
                0,
                docx(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              ],
            },
            "Foto.png": { file: [0, PIXEL, "image/png"] },
            "Correo.eml": { file: [0, MAIL, "message/rfc822"] },
          },
        },
      });
      await jobEnds(page);
      await dismissJobs(page);
      for (const row of await query(
        `select id, title from vault_doc where user_id = $1 and not deleted`,
        [ana.userId],
      ))
        docs[row.title.split(" ")[0]] = row.id;
      docs.Ventas = (await made(ana, "/tables", { title: `Ventas ${stamp}` })).table.id;
      await made(ana, `/tables/${docs.Ventas}/fields`, { name: "Producto" });
      await made(ana, `/tables/${docs.Ventas}/rows`, { cells: { Producto: "Cemento" } });
    });
    after(() => browser?.close());

    test("en el móvil el documento empieza arriba, y nada se sale", async () => {
      for (const [key, inside, most] of [
        ["Contrato", '[data-pdf-page="1"]', 140],
        ["Foto", "img[alt='Foto']", 760],
        ["Correo", '[data-ui="eml-view"]', 110],
        ["Acta", "h1:has-text('Acuerdos'), h2:has-text('Acuerdos')", 200],
      ]) {
        const win = await show(key, small);
        const place = win.locator(inside).first();
        await place.waitFor();
        const top = await topOf(place);
        assert.ok(top <= most, `${key}: ${top}`);
        for (const button of await win.getByRole("button").all()) {
          const box = await button.boundingBox();
          if (box) assert.ok(box.x >= 0 && box.x + box.width <= small.width, `${key} ${box.x}`);
        }
      }
      // What the heading has no room for is in its menu.
      await page.getByRole("button", { name: "Más acciones" }).last().click();
      await page.getByRole("button", { name: "Fijar documento" }).last().click();
      await until(
        async () =>
          (await query(`select pinned from vault_doc where id = $1`, [docs.Acta]))[0].pinned,
        "the pin",
        20_000,
      );
    });

    test("las páginas del PDF van al lado: siguen la lectura y llevan a la suya", async () => {
      const win = await show("Contrato");
      const pages = win.locator('[data-ui="pdf-pages"]');
      await pages.locator('[data-pdf-thumb="1"][aria-current="page"]').waitFor();
      await pages.locator('[data-pdf-thumb="9"]').scrollIntoViewIfNeeded();
      await pages.locator('[data-pdf-thumb="9"]').click();
      await pages.locator('[data-pdf-thumb="9"][aria-current="page"]').waitFor();
      await win.locator('[data-ui="pdf-page"]').getByText("9 / 12").waitFor();
      await win.locator('[data-pdf-page="12"]').scrollIntoViewIfNeeded();
      await pages.locator('[data-pdf-thumb="12"][aria-current="page"]').waitFor();
      // Closed, it stays closed for the next PDF of this browser.
      await win.getByRole("button", { name: "Páginas" }).click();
      await pages.waitFor({ state: "detached" });
      const again = await show("Contrato");
      await again.locator('[data-pdf-page="1"] canvas').waitFor();
      assert.equal(await again.locator('[data-ui="pdf-pages"]').count(), 0);
      await again.getByRole("button", { name: "Páginas" }).click();

      // On a phone they open over the PDF and go away with the page picked.
      const phone = await show("Contrato", small);
      await phone.locator('[data-pdf-page="1"] canvas').waitFor();
      assert.equal(await phone.locator('[data-ui="pdf-pages"]').count(), 0);
      await phone.getByRole("button", { name: "Páginas" }).click();
      await phone.locator('[data-pdf-thumb="3"]').click();
      await phone.locator('[data-ui="pdf-pages"]').waitFor({ state: "detached" });
      await phone.locator('[data-ui="pdf-page"]').getByText("3 / 12").waitFor();
      // And there is a button to search, without a keyboard.
      await phone.getByRole("button", { name: "Buscar en el PDF" }).click();
      await phone.getByRole("textbox", { name: "Buscar en el PDF" }).waitFor();
    });

    test("se imprime el documento solo: PDF, nota, imagen y correo", async () => {
      await show("Contrato");
      await page.locator('[data-ui="print"]').last().waitFor();
      let sheet = await printed(page, press);
      assert.equal(await sheet.locator("img").count(), 12);
      assert.ok(
        await sheet
          .locator("img")
          .last()
          .evaluate((image) => image.naturalWidth > 800),
        "drawn for paper",
      );

      const win = await show("Acta");
      await win.getByText("Acuerdos").first().waitFor();
      sheet = await printed(page, () => page.keyboard.press("Control+p"));
      const text = await sheet.locator("body").evaluate((body) => body.textContent);
      assert.match(text, new RegExp(`Acta ${stamp}[\\s\\S]*Acuerdos[\\s\\S]*hecho`));
      assert.equal(await sheet.locator("svg").count(), 1, "the diagram");
      const paint = await sheet.locator(".pdf-sheet").evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.backgroundColor, style.color];
      });
      assert.deepEqual(paint, ["rgb(255, 255, 255)", "rgb(28, 20, 14)"]);

      await show("Foto");
      sheet = await printed(page, press);
      assert.equal(await sheet.locator("img").count(), 1);

      await show("Correo");
      sheet = await printed(page, press);
      const mail = await sheet
        .locator("body")
        .evaluate((body) =>
          [body, ...[...body.querySelectorAll("*")].flatMap((one) => one.shadowRoot ?? [])]
            .map((one) => one.textContent)
            .join(" "),
        );
      assert.match(mail, /Hola[\s\S]*Cuerpo del correo/);
    });

    test("una tabla se imprime con las columnas elegidas, y Office con su editor", async () => {
      const win = await show("Ventas");
      await win.getByText("Cemento").first().waitFor();
      await press();
      const dialog = page.locator('[data-ui="table-pdf"]');
      const sheet = await printed(page, () =>
        dialog.getByRole("button", { name: "Imprimir" }).click(),
      );
      assert.equal(await sheet.locator("img").count(), 1);

      await show("Carta");
      const button = page.locator('[data-ui="print"]:visible').last();
      await button.waitFor({ timeout: 60_000 });
      const made = page.waitForResponse(
        (response) => /pdf/.test(response.headers()["content-type"] ?? ""),
        { timeout: 40_000 },
      );
      await button.click();
      assert.equal((await made).status(), 200);
    });

    test("lo compartido se imprime, salvo si su clasificación no lo deja salir", async () => {
      const share = `e2eview-${randomUUID()}`;
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, 'Destino', 'shared', 'read')`,
        [share, ana.userId, ana.dest],
      );
      await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
        share,
        luis.userId,
        Date.now(),
      ]);
      const his = await ready(luis);
      await his.goto(`${base}/shared/${share}`);
      const note = his.getByRole("navigation").getByText(`Acta ${stamp}`).first();
      await note.click();
      await his.getByText("Acuerdos").first().waitFor();
      const sheet = await printed(his, () => his.locator('[data-ui="print"]').click());
      assert.match(await sheet.locator("body").evaluate((body) => body.textContent), /Acuerdos/);

      await query(
        `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, 'restricted')`,
        [ana.userId, ana.dest],
      );
      await query(`update vault_state set revision = revision + 1 where user_id = $1`, [
        ana.userId,
      ]);
      await until(
        async () => {
          await his.reload();
          await his.waitForTimeout(1500);
          if (process.env.E2E_SHOTS)
            await his.screenshot({ path: `${process.env.E2E_SHOTS}/kept.png` });
          await his.getByRole("navigation").getByText(`Acta ${stamp}`).first().click();
          await his.getByText("Acuerdos").first().waitFor();
          return (await his.locator('[data-ui="print"]').count()) === 0;
        },
        "no print button",
        40_000,
      );
    });
  });
}
