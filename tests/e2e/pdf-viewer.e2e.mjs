/**
 * The PDF viewer's own zoom and internal links in a real browser against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/pdf-viewer.e2e.mjs
 *
 * The PDF is generated here with pdf-lib: a table of contents on page 1 whose entries jump with
 * an explicit destination, a named destination and a GoTo action, a web link, and an outline.
 * Each run creates a fresh "e2epdf-" member.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { base, dropTree, engines, jobEnds, member, playwright, signIn } from "./vault-harness.mjs";

const WIDTH = 400;
const HEIGHT = 600;

/** Where each table-of-contents entry lands: its page and the PDF y it names (null: page top). */
const TARGETS = {
  explicit: { page: 3, y: 400 },
  named: { page: 5, y: null },
  action: { page: 2, y: 300 },
};

async function linkedPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [];
  for (let index = 0; index < 5; index += 1) {
    const page = doc.addPage([WIDTH, HEIGHT]);
    page.drawText(index === 0 ? "Indice" : `Capitulo ${index + 1}`, {
      x: 40,
      y: HEIGHT - 60,
      size: 20,
      font,
    });
    pages.push(page);
  }
  const { context } = doc;
  const first = pages[0];
  const entries = [
    ["Ir al capitulo 3 (destino explicito)", 500],
    ["Ir al capitulo 5 (destino con nombre)", 460],
    ["Ir al capitulo 2 (accion GoTo)", 420],
    ["Sitio web", 380],
  ];
  for (const [text, y] of entries) first.drawText(text, { x: 40, y, size: 14, font });
  pages[2].drawText("Seccion 3.1", { x: 40, y: TARGETS.explicit.y - 14, size: 14, font });
  pages[1].drawText("Seccion 2.4", { x: 40, y: TARGETS.action.y - 14, size: 14, font });

  const link = (y, extra) =>
    context.register(
      context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [36, y - 4, 330, y + 16],
        Border: [0, 0, 0],
        ...extra,
      }),
    );
  const explicit = context.obj([pages[2].ref, PDFName.of("XYZ"), 0, TARGETS.explicit.y, null]);
  const annots = context.obj([
    link(500, { Dest: explicit }),
    link(460, { Dest: PDFName.of("cap-5") }),
    link(420, {
      A: context.obj({
        S: "GoTo",
        D: context.obj([pages[1].ref, PDFName.of("FitH"), TARGETS.action.y]),
      }),
    }),
    link(380, {
      A: context.obj({ S: "URI", URI: PDFString.of("https://example.com/grafito") }),
    }),
  ]);
  first.node.set(PDFName.of("Annots"), annots);

  // The named destination lives in the catalog's Dests name tree.
  const dests = context.obj({
    Names: context.obj([PDFString.of("cap-5"), context.obj([pages[4].ref, PDFName.of("Fit")])]),
  });
  doc.catalog.set(PDFName.of("Names"), context.obj({ Dests: dests }));

  // An outline with one entry that goes to page 4.
  const outlineRef = context.nextRef();
  const itemRef = context.nextRef();
  context.assign(
    itemRef,
    context.obj({
      Title: PDFHexString.fromText("Capitulo 4"),
      Parent: outlineRef,
      Dest: context.obj([pages[3].ref, PDFName.of("Fit")]),
    }),
  );
  context.assign(
    outlineRef,
    context.obj({ Type: "Outlines", First: itemRef, Last: itemRef, Count: 1 }),
  );
  doc.catalog.set(PDFName.of("Outlines"), outlineRef);
  return Buffer.from(await doc.save()).toString("base64");
}

async function openByTitle(page, title) {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(title);
  await page
    .getByRole("option", { name: new RegExp(title) })
    .first()
    .click();
}

/**
 * Where a PDF point of a page sits relative to the viewer's scroll area, in CSS pixels; the
 * jump puts it 8 px below the top.
 */
async function offsetOf(page, number, pdfY) {
  return page.evaluate(
    ({ number, pdfY, height }) => {
      const scroller = document.querySelector('[data-ui="pdf"] .overflow-auto');
      const element = scroller.querySelector(`[data-pdf-page="${number}"]`);
      const view = scroller.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const scale = box.height / height;
      return box.top - view.top + (pdfY === null ? 0 : (height - pdfY) * scale);
    },
    { number, pdfY, height: HEIGHT },
  );
}

async function settle(page) {
  await page.evaluate(
    () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))),
  );
}

/** The browser's zoom as the page sees it, and the viewer's own. */
async function zoomState(page) {
  return page.evaluate(() => {
    const first = document.querySelector('[data-pdf-page="1"]');
    return {
      dpr: window.devicePixelRatio,
      scale: window.visualViewport?.scale ?? 1,
      outer: window.outerWidth / window.innerWidth,
      label: document.querySelector('[data-ui="pdf-zoom"]')?.textContent ?? "",
      width: first?.getBoundingClientRect().width ?? 0,
    };
  });
}

for (const engine of engines) {
  describe(`PDF viewer (${engine})`, () => {
    let browser;
    let context;
    let page;
    let who;
    before(async () => {
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
      who = await member("e2epdf");
      ({ context, page } = await signIn(browser, who));
      await dropTree(page, who.dest, {
        "indice-enlazado.pdf": { file: [0, await linkedPdf(), "application/pdf"] },
      });
      assert.match(await jobEnds(page), /Archivos subidos\s*1/);
      await openByTitle(page, "indice-enlazado");
      await page.locator('[data-pdf-page="1"] canvas').waitFor();
      await page.locator('[data-ui="pdf-goto"]').nth(2).waitFor();
    });
    after(async () => {
      await context?.close();
      await browser?.close();
    });

    test("the linked table of contents jumps to each section", async () => {
      const goto = page.locator('[data-pdf-page="1"] [data-ui="pdf-goto"]');
      assert.equal(await goto.count(), 3, "three internal links on page 1");
      const cases = [
        ["explicit", 0],
        ["named", 1],
        ["action", 2],
      ];
      for (const [name, index] of cases) {
        const want = TARGETS[name];
        await page.evaluate(() => {
          document.querySelector('[data-ui="pdf"] .overflow-auto').scrollTop = 0;
        });
        await settle(page);
        await goto.nth(index).click();
        await settle(page);
        const offset = await offsetOf(page, want.page, want.y);
        assert.ok(
          Math.abs(offset - 8) <= 3,
          `${name}: page ${want.page} at y=${want.y} should be at the top, is ${offset}px`,
        );
      }

      // The web link opens in a new tab without access to this one.
      const uri = page.locator('[data-pdf-page="1"] [data-ui="pdf-uri"]');
      assert.equal(await uri.getAttribute("href"), "https://example.com/grafito");
      assert.equal(await uri.getAttribute("target"), "_blank");
      assert.match((await uri.getAttribute("rel")) ?? "", /noopener/);

      // The outline panel lists the PDF's bookmarks and follows them.
      await page.evaluate(() => {
        document.querySelector('[data-ui="pdf"] .overflow-auto').scrollTop = 0;
      });
      await page.locator('[data-ui="pdf-toolbar"]').getByRole("button", { name: "Índice" }).click();
      await page.locator('[data-ui="pdf-outline"]').getByText("Capitulo 4").click();
      await settle(page);
      assert.ok(Math.abs((await offsetOf(page, 4, null)) - 8) <= 3, "outline entry jumps");
      await page.locator('[data-ui="pdf-toolbar"]').getByRole("button", { name: "Índice" }).click();
    });

    test("Ctrl + wheel zooms the PDF, not the page", async () => {
      // Closing the outline panel widened the viewer: let the pages take the new width.
      await page.waitForTimeout(500);
      await settle(page);
      const before = await zoomState(page);
      assert.equal(before.label, "100%");
      // Record whether the wheel event reached the window cancelled (the browser zooms on it
      // otherwise).
      await page.evaluate(() => {
        window.__wheels = [];
        window.addEventListener("wheel", (event) => {
          window.__wheels.push({ ctrl: event.ctrlKey, prevented: event.defaultPrevented });
        });
      });
      const area = await page.locator('[data-ui="pdf"] .overflow-auto').boundingBox();
      await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -200);
      await page.mouse.wheel(0, -200);
      await page.keyboard.up("Control");
      await page.waitForFunction(() => {
        const label = document.querySelector('[data-ui="pdf-zoom"]')?.textContent ?? "";
        return label !== "100%";
      });
      await page.waitForTimeout(400);
      const zoomed = await zoomState(page);
      const wheels = await page.evaluate(() => window.__wheels);
      assert.ok(wheels.length >= 1, "the wheel reached the page");
      assert.ok(
        wheels.every((wheel) => wheel.ctrl && wheel.prevented),
        `every Ctrl + wheel was kept from the browser: ${JSON.stringify(wheels)}`,
      );
      assert.ok(parseInt(zoomed.label, 10) > 100, `zoom label grew: ${zoomed.label}`);
      assert.ok(zoomed.width > before.width * 1.2, `page grew: ${before.width} → ${zoomed.width}`);
      assert.equal(zoomed.dpr, before.dpr, "devicePixelRatio unchanged");
      assert.equal(zoomed.scale, before.scale, "visualViewport.scale unchanged");
      assert.equal(zoomed.outer, before.outer, "browser zoom unchanged");

      // The page in view is redrawn sharp for the new size (far pages wait until scrolled to).
      await page.waitForFunction(() => {
        const view = document
          .querySelector('[data-ui="pdf"] .overflow-auto')
          .getBoundingClientRect();
        const under = document.elementFromPoint(
          view.left + view.width / 2,
          view.top + view.height / 2,
        );
        const shown = under?.closest("[data-pdf-page]");
        const canvas = shown?.querySelector("canvas");
        return canvas && canvas.width >= shown.getBoundingClientRect().width * 0.99;
      });

      // Ctrl + «−» with the focus in the viewer steps the PDF's zoom back.
      await page.locator('[data-ui="pdf"]').focus();
      await page.keyboard.press("Control+Minus");
      await settle(page);
      const stepped = await zoomState(page);
      assert.ok(parseInt(stepped.label, 10) < parseInt(zoomed.label, 10), "Ctrl+− zooms out");
      assert.equal(stepped.dpr, before.dpr, "Ctrl+− leaves the browser's zoom");

      // Ctrl + wheel outside the viewer is left to the browser.
      const outside = await page.evaluate(() => {
        const target = document.querySelector("aside, nav") ?? document.body;
        const event = new WheelEvent("wheel", {
          deltaY: -100,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(outside, false, "Ctrl + wheel outside the viewer is not taken");

      // The reset button brings back the width that fits.
      await page
        .locator('[data-ui="pdf-toolbar"]')
        .getByRole("button", { name: "Ajustar al ancho" })
        .click();
      await settle(page);
      const reset = await zoomState(page);
      assert.equal(reset.label, "100%");
      assert.ok(
        Math.abs(reset.width - before.width) <= 1,
        `fit width again: ${before.width} → ${reset.width}`,
      );
    });
    test("a browser without the newest built-ins gets the legacy PDF.js and still shows the PDF", async () => {
      const workerOf = async (target) => {
        const seen = [];
        target.context().on("request", (request) => {
          if (/pdf\.worker/.test(request.url())) seen.push(request.url());
        });
        await target.goto(`${base}/`);
        await target.locator('[data-ui="taskbar"]').waitFor();
        await openByTitle(target, "indice-enlazado");
        await target.locator('[data-pdf-page="1"] canvas').waitFor();
        await target.locator('[data-pdf-page="2"]').waitFor();
        assert.equal(await target.locator('[data-ui="pdf-error"]').count(), 0);
        return seen;
      };
      const modern = await workerOf(page);
      const old = await signIn(browser, who);
      // As an Edge or Chrome a few versions behind: none of these built-ins.
      await old.context.addInitScript(() => {
        delete Map.prototype.getOrInsertComputed;
        delete Math.sumPrecise;
        delete Promise.try;
      });
      const legacy = await workerOf(old.page);
      assert.ok(modern.length > 0 && legacy.length > 0, "both loaded a PDF.js worker");
      assert.notEqual(legacy[0], modern[0], "the legacy build's worker, not the modern one");
      await old.context.close();
    });
  });
}
