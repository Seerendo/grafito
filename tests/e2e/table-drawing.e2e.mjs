/**
 * Date cells of a table and version restore of an Excalidraw drawing, in a real browser against
 * the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/table-drawing.e2e.mjs
 *
 * Each run creates a fresh "e2etd-" member.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  folderMenu,
  openDocument,
  pickNew,
  member,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

/**
 * The number of elements in the drawing the document points to now, read through the app: the
 * stored object may be encrypted and kept under another name.
 */
async function storedElements(token, docId) {
  const response = await fetch(`${base}/api/files/${docId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.ok(response.ok, `read drawing ${docId}: ${response.status}`);
  const scene = await response.json();
  return (scene.elements ?? []).filter((element) => !element.isDeleted).length;
}

/** Pixels of Excalidraw's static canvas that differ from its background: what the drawing shows. */
async function ink(page) {
  return page.locator('[data-ui="drawing"] canvas.static').evaluate((canvas) => {
    const context = canvas.getContext("2d");
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const [r, g, b, a] = data;
    let drawn = 0;
    for (let at = 0; at < data.length; at += 4) {
      const off = Math.abs(data[at] - r) + Math.abs(data[at + 1] - g) + Math.abs(data[at + 2] - b);
      if (off > 60 || Math.abs(data[at + 3] - a) > 60) drawn += 1;
    }
    return drawn;
  });
}

/** The newest document of the member whose file name ends with `suffix`. */
async function newest(who, suffix) {
  return until(async () => {
    const rows = await query(
      `select id, file_key from vault_doc where user_id = $1 and not deleted and file_name like $2
        order by created_at desc limit 1`,
      [who.userId, `%${suffix}`],
    );
    return rows[0];
  }, `a new ${suffix} document`);
}

/** The stored value of one cell. */
async function cell(who, docId, rowId, fieldId) {
  const rows = await query(
    `select cells -> $4 as value from data_row where owner_id = $1 and doc_id = $2 and id = $3`,
    [who.userId, docId, rowId, fieldId],
  );
  return rows[0]?.value ?? null;
}

for (const engine of engines) {
  describe(`tablas y dibujos en ${engine}`, { concurrency: false }, () => {
    let browser;
    let who;
    const opened = [];

    before(async () => {
      who = await member("e2etd");
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
    });

    after(async () => {
      for (const context of opened) await context.close().catch(() => undefined);
      await browser?.close();
    });

    test("la celda de fecha no se cierra al hacer clic y guarda la fecha elegida", async () => {
      const session = await signIn(browser, who);
      opened.push(session.context);
      const { page } = session;
      await folderMenu(page);
      await pickNew(page, "Tabla");
      await page.locator('[data-ui="table-view"]').waitFor();
      const doc = await newest(who, ".tabla");

      // A date column and one empty row, written as the server stores them.
      const fieldId = "e2etd-fecha";
      const rowId = "e2etd-row";
      const now = Date.now();
      await query(
        `insert into data_field (owner_id, doc_id, id, name, type, options, position)
         values ($1, $2, $3, 'Fecha', 'date', '{}', 100)`,
        [who.userId, doc.id, fieldId],
      );
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at)
         values ($1, $2, $3, 1, '{}', $4, $4)`,
        [who.userId, doc.id, rowId, now],
      );
      await page.reload();
      await page.locator('[data-ui="table-view"]').waitFor();
      const header = page.locator('[data-ui="table-view"] thead th');
      await header.filter({ hasText: "Fecha" }).first().waitFor();
      const titles = await header.allTextContents();
      const column = titles.findIndex((title) => title.includes("Fecha"));
      assert.ok(column >= 0, `a Fecha column in ${titles}`);
      const row = page.locator('[data-ui="table-view"] tbody tr').first();
      const td = () => row.locator("td").nth(column);
      const editor = td().locator('input[type="date"]');

      // Clicking the cell opens the date editor; clicking inside it and beside it keeps it open.
      await td().click();
      await editor.waitFor();
      await editor.click();
      await editor.click({ position: { x: 4, y: 4 } });
      const box = await td().boundingBox();
      await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
      assert.ok(await editor.isVisible(), "the editor stays open after clicks inside the cell");

      // A pick in the browser's date picker (a change with no key held) is saved at once.
      await editor.fill("2026-12-25");
      await editor.waitFor({ state: "detached" });
      await until(
        async () => (await cell(who, doc.id, rowId, fieldId)) === "2026-12-25",
        "the picked date saved",
      );
      assert.match(await td().innerText(), /25/);

      // A partly typed date keeps the previous value.
      await td().click();
      await editor.waitFor();
      await editor.focus();
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Enter");
      await editor.waitFor({ state: "detached" });
      assert.equal(await cell(who, doc.id, rowId, fieldId), "2026-12-25", "partial date ignored");

      // Escape leaves the value as it was.
      await td().click();
      await editor.waitFor();
      await page.keyboard.press("Escape");
      await editor.waitFor({ state: "detached" });
      assert.equal(await cell(who, doc.id, rowId, fieldId), "2026-12-25");

      // A click elsewhere on the page closes the editor without losing the value.
      await td().click();
      await editor.waitFor();
      await page.locator('[data-ui="table-view"] thead').click({ position: { x: 5, y: 5 } });
      await editor.waitFor({ state: "detached" });
      assert.equal(await cell(who, doc.id, rowId, fieldId), "2026-12-25");
    });

    test("dos personas en el mismo dibujo: queda lo de las dos", async () => {
      const session = await signIn(browser, who);
      opened.push(session.context);
      const { page, token } = session;
      const board = (on) => on.locator('[data-ui="drawing"] canvas.interactive');
      const draws = async (on, tool, x, y) => {
        const frame = await board(on).boundingBox();
        await on.locator(`label:has([data-testid="toolbar-${tool}"])`).click();
        await on.mouse.move(frame.x + frame.width * x, frame.y + frame.height * y);
        await on.mouse.down();
        await on.mouse.move(frame.x + frame.width * (x + 0.1), frame.y + frame.height * (y + 0.1), {
          steps: 6,
        });
        await on.mouse.up();
        await on.keyboard.press("Escape");
      };
      await folderMenu(page);
      await pickNew(page, "Dibujo");
      await board(page).waitFor();
      const doc = await newest(who, ".excalidraw");
      await draws(page, "rectangle", 0.35, 0.3);
      await until(async () => (await storedElements(token, doc.id)) === 1, "the first");
      const other = await session.context.newPage();
      await other.goto(`${base}/`);
      await other.locator('[data-ui="taskbar"]').waitFor();
      await openDocument(other, doc.id);
      await board(other).waitFor();
      await draws(other, "ellipse", 0.6, 0.3);
      await until(async () => (await storedElements(token, doc.id)) === 2, "the other's");
      await draws(page, "diamond", 0.35, 0.6);
      await until(async () => (await storedElements(token, doc.id)) === 3, "all of them");
      // What the first one erases goes, also for the other.
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Delete");
      await until(async () => (await storedElements(token, doc.id)) === 0, "erased");
      await draws(other, "rectangle", 0.6, 0.6);
      await until(async () => (await storedElements(token, doc.id)) === 1, "only the new one");
      await page.waitForTimeout(3_000);
      assert.equal(await storedElements(token, doc.id), 1);
      await page.locator('[data-ui="drawing"]').getByText("No se pudo guardar").waitFor({
        state: "detached",
      });
    });

    test("restaurar una versión del dibujo muestra ese dibujo y no vuelve el anterior", async () => {
      const session = await signIn(browser, who);
      opened.push(session.context);
      const { page, token } = session;
      await folderMenu(page);
      await pickNew(page, "Dibujo");
      const canvas = page.locator('[data-ui="drawing"] canvas.interactive');
      await canvas.waitFor();
      const doc = await newest(who, ".excalidraw");
      assert.equal(await ink(page), 0, "a new drawing is empty");

      // A rectangle, saved by the autosave.
      const frame = await canvas.boundingBox();
      await page.locator('label:has([data-testid="toolbar-rectangle"])').click();
      await page.mouse.move(frame.x + frame.width * 0.3, frame.y + frame.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(frame.x + frame.width * 0.5, frame.y + frame.height * 0.5, {
        steps: 6,
      });
      await page.mouse.up();
      await page.keyboard.press("Escape");
      await until(async () => (await storedElements(token, doc.id)) === 1, "the rectangle saved");
      assert.ok((await ink(page)) > 50, "the rectangle shows");

      // Restore the original, empty version.
      await page.getByRole("button", { name: "Más acciones" }).click();
      await page.getByRole("button", { name: "Historial" }).click();
      const history = page.getByRole("dialog", { name: "Historial" });
      const versions = history.locator("li button");
      await versions.nth(1).waitFor();
      await versions.last().click();
      await history.getByRole("button", { name: "Restaurar esta versión" }).click();
      await history.waitFor({ state: "detached" });

      // The canvas shows the restored drawing at once, without reopening it.
      await page.locator('[data-ui="drawing"] canvas.static').waitFor();
      await until(async () => (await ink(page)) === 0, "the restored, empty drawing shows", 15_000);
      assert.equal(await storedElements(token, doc.id), 0, "the restored file is current");

      // No autosave of the old scene lands afterwards, and a new edit is saved on the restored one.
      await page.waitForTimeout(5_000);
      assert.equal(await storedElements(token, doc.id), 0, "no old scene saved after the restore");
      assert.equal(await ink(page), 0);
      const after = await canvas.boundingBox();
      await page.locator('label:has([data-testid="toolbar-ellipse"])').click();
      await page.mouse.move(after.x + after.width * 0.6, after.y + after.height * 0.6);
      await page.mouse.down();
      await page.mouse.move(after.x + after.width * 0.7, after.y + after.height * 0.7, {
        steps: 6,
      });
      await page.mouse.up();
      await page.keyboard.press("Escape");
      await until(
        async () => (await storedElements(token, doc.id)) === 1,
        "the new ellipse saved alone",
      );
    });
  });
}
