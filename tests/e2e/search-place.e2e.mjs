/**
 * A document opened from the search says where it lives (every folder from the Carpeta Personal
 * down to its own, in its heading, each one opening that folder) and shows the very passage that
 * was found: in a PDF, in a note and in what others share. Against the local test stack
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
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  base,
  dropTree,
  engines,
  jobEnds,
  member,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

/** Twelve tall pages: the words that are looked for are low on three of them. */
async function report() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = {
    3: "El cronozeta de verano empieza en junio",
    9: "El cronozeta de invierno empieza en enero",
    11: "La revisión zetafinal queda pendiente",
  };
  for (let number = 1; number <= 12; number += 1) {
    const page = doc.addPage([400, 1200]);
    page.drawText(`Hoja ${number}`, { x: 30, y: 1150, size: 14, font });
    if (lines[number]) page.drawText(lines[number], { x: 30, y: 300, size: 14, font });
  }
  return Buffer.from(await doc.save());
}

/** The current match of a PDF's search, once it is in sight and at rest. */
async function landed(win) {
  const mark = win.locator('[data-ui="pdf-find-current"]').first();
  const inSight = () =>
    mark.evaluate((element) => {
      const box = element.getBoundingClientRect();
      let scroller = element.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const view = scroller.getBoundingClientRect();
      return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
    });
  await mark.waitFor();
  await until(inSight, "the match is in sight");
  await win.page().waitForTimeout(600);
  assert.ok(await inSight(), "and it stays there");
  return Number(
    await mark.evaluate((element) => element.closest("[data-pdf-page]").dataset.pdfPage),
  );
}

const stamp = Date.now().toString(36);

for (const engine of engines) {
  describe(`dónde está lo que se encuentra (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let luis;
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
      await luis?.context?.close().catch(() => undefined);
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

    /** Search from the taskbar until `text` is among the passages, and pick that one. */
    const pick = async (page, words, text) => {
      await page.locator('[data-ui="taskbar-search"]').click();
      const dialog = page.locator('[data-ui="dialog"]');
      const passage = dialog.locator('[data-ui="search-passage"]').filter({ hasText: text });
      // The index follows a moment behind what was added: ask again until it has it.
      await until(async () => {
        await dialog.locator("input").fill("");
        await dialog.locator("input").fill(words);
        return passage
          .first()
          .waitFor({ timeout: 2500 })
          .then(() => true)
          .catch(() => false);
      }, `«${words}» found`);
      await passage.first().click();
    };

    test("a PDF opens at the passage picked, and its own search goes to each match", async () => {
      const { page } = ana;
      await page.goto(`${base}/`);
      await showFolder(page);
      const bytes = await report();
      await dropTree(page, ana.dest, {
        Obra: {
          folder: { "Plan.pdf": { file: [0, bytes.toString("base64"), "application/pdf"] } },
        },
      });
      await jobEnds(page);

      await pick(page, "cronozeta", "de invierno");
      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      const find = win.locator('[data-ui="pdf-find"]');
      assert.equal(await landed(win), 9);
      assert.equal(await find.locator("input").inputValue(), "cronozeta");
      await find.getByText("2 de 2").waitFor();
      await shot(page, "pdf");

      // Enter goes on to the other one, and a word without its accent to the page it is on.
      await find.locator("input").press("Enter");
      await find.getByText("1 de 2").waitFor();
      assert.equal(await landed(win), 3);
      await find.locator("input").fill("revision  zetafinal");
      await find.getByText("1 de 1").waitFor();
      assert.equal(await landed(win), 11);

      // The same document again, at the other passage, with its window already open.
      await pick(page, "cronozeta", "de verano");
      await find.getByText("1 de 2").waitFor();
      assert.equal(await landed(win), 3);
      assert.deepEqual(errors, []);
    });

    test("a note opens at the passage picked, read or written", async () => {
      const { page } = ana;
      const filler = (from) =>
        Array.from({ length: 60 }, (_, index) => `Párrafo ${from + index} de relleno.`).join(
          "\n\n",
        );
      await call("/notes", {
        title: `Acta larga ${stamp}`,
        content: `${filler(1)}\n\nEl **acuerdo** zetauno se aprueba.\n\n${filler(100)}\n\nEl acuerdo zetados se aplaza.\n\n${filler(200)}`,
        portfolioId: ana.dest,
      });
      await page.reload();
      let turned = null;
      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      const area = win.getByLabel("Contenido de la nota");
      for (const [mode, word] of [
        ["read", "zetados"],
        ["edit", "zetados"],
        ["edit", "zetauno"],
      ]) {
        await pick(page, "acuerdo", word);
        await win.waitFor();
        // Ctrl+E goes through reading, writing and both at once.
        for (let turn = 0; turn < 3 && (await area.count()) > 0 !== (mode === "edit"); turn += 1)
          await page.keyboard.press("Control+e");
        if (turned !== mode) {
          turned = mode;
          await pick(page, "acuerdo", word);
        }
        if (mode === "edit")
          await until(
            () =>
              area.evaluate(
                (field, sought) =>
                  field.scrollTop > 0 &&
                  field.value.slice(field.selectionStart, field.selectionEnd + 10).includes(sought),
                word,
              ),
            `${word} is selected and in sight`,
          );
        else
          await until(
            () =>
              win
                .locator("p", { hasText: word })
                .first()
                .evaluate((element) => {
                  const box = element.getBoundingClientRect();
                  return box.top > 0 && box.bottom < innerHeight;
                }),
            `${word} is in sight`,
          );
        await shot(page, `note-${mode}-${word}`);
      }
      assert.deepEqual(errors, []);
    });

    test("what others share opens at the passage too", async () => {
      luis = await member("e2eplace-luis");
      const share = randomUUID();
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, 'Destino', 'shared', 'read')`,
        [share, ana.userId, ana.dest],
      );
      await query(`insert into share_grant (share_id, user_id) values ($1, $2)`, [
        share,
        luis.userId,
      ]);
      Object.assign(luis, await signIn(browser, luis));
      const { page } = luis;
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await pick(page, "cronozeta", "de invierno");
      const win = page.locator('[data-ui="window"][data-kind="shared-doc"][data-focused="true"]');
      assert.equal(await landed(win), 9);
      await pick(page, "acuerdo", "zetados");
      const line = win.locator("p", { hasText: "zetados se aplaza" });
      await until(
        () =>
          line.first().evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.top > 0 && box.bottom < innerHeight;
          }),
        "the passage of a shared note is in sight",
      );
      assert.deepEqual(errors, []);
    });
  });
}
