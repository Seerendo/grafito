/**
 * Folders and what is done with them: the dashed area while files are dragged from the computer,
 * the colour of a folder, and a very long name in a dialog. In a real browser against the local
 * test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/folders.e2e.mjs
 *
 * Each run creates a fresh "e2efold-" member. E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  engines,
  iconOf,
  member,
  openPlace,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

for (const engine of engines) {
  describe(`carpetas (${engine})`, { concurrency: false }, () => {
    const errors = [];
    const disk = mkdtempSync(join(tmpdir(), "grafito-e2e-"));
    let browser;
    let who;
    let page;
    let cdp;

    before(async () => {
      who = await member("e2efold");
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      Object.assign(who, await signIn(browser, who));
      ({ page } = who);
      page.setDefaultTimeout(15_000);
      page.on("pageerror", (error) => errors.push(error.message));
      cdp = await page.context().newCDPSession(page);
    });
    after(async () => {
      await browser?.close();
      rmSync(disk, { recursive: true, force: true });
    });

    const shot = async (name) => {
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
    };
    /** Files dragged from the computer, as the browser itself hands them to the page. */
    const drag = async (type, [x, y], name) => {
      const path = join(disk, name);
      writeFileSync(path, "hola");
      await cdp.send("Input.dispatchDragEvent", {
        type,
        x,
        y,
        data: { items: [], files: [path], dragOperationsMask: 1 },
      });
    };
    const over = async (point, name = "a.txt") => {
      await drag("dragEnter", point, name);
      await drag("dragOver", point, name);
    };
    const at = async (locator, dx, dy) => {
      const box = await locator.boundingBox();
      return [box.x + (dx < 0 ? box.width + dx : dx), box.y + (dy < 0 ? box.height + dy : dy)];
    };
    const zone = () => page.locator('[data-ui="drop-zone"]');
    const says = async (text) => {
      await zone().waitFor();
      assert.equal(await zone().innerText(), text);
    };
    const landed = (title, folder) =>
      until(async () => {
        const [row] = await query(
          `select portfolio_id from vault_doc where user_id = $1 and title like $2 and not deleted`,
          [who.userId, `${title}%`],
        );
        return row !== undefined && row.portfolio_id === folder;
      }, `${title} in ${folder}`);

    test("the desktop shows a dashed area and where the files go", async () => {
      const desk = page.locator('[data-ui="desktop"] [data-ui="desktop-grid"]').first();
      const point = await at(desk, -300, 200);
      await over(point, "escritorio.txt");
      await says("Soltar para agregar a Carpeta Personal");
      assert.equal(await zone().evaluate((node) => getComputedStyle(node).borderStyle), "dashed");
      await shot("drop-desktop");
      await drag("drop", point, "escritorio.txt");
      await zone().waitFor({ state: "hidden" });
      await landed("escritorio", null);
    });

    test("so does the window of a folder, and an icon in it names itself", async () => {
      const win = await showFolder(page);
      const icon = win.locator(`[data-desktop-icon="port:${who.dest}"]`);
      await over(await at(icon, 20, 20));
      await says("Soltar para agregar a Destino");
      await shot("drop-icon");
      await icon.dblclick();
      await win.getByText("Destino", { exact: true }).first().waitFor();
      const grid = win.locator('[data-ui="desktop-grid"]');
      await until(async () => (await grid.getAttribute("data-drop-into")) === "Destino", "inside");
      await over(await at(grid, 200, 150));
      await says("Soltar para agregar a Destino");
      const [area, box] = [await zone().boundingBox(), await win.boundingBox()];
      assert.ok(area.x >= box.x && area.x + area.width <= box.x + box.width + 1, "in its window");
      await shot("drop-window");
      // On the bar of the window too: all of it is that folder.
      const bar = await at(win.locator('[data-ui="window-content"]'), 250, 12);
      await over(bar, "barra.txt");
      await says("Soltar para agregar a Destino");
      await drag("drop", bar, "barra.txt");
      await landed("barra", who.dest);
      await win.getByRole("button", { name: "Lista", exact: true }).click();
      const list = win.locator('[data-ui="desktop-list"]');
      await over(await at(list, 200, 150), "lista.txt");
      await says("Soltar para agregar a Destino");
      await drag("drop", await at(list, 200, 150), "lista.txt");
      await landed("lista", who.dest);
      await win.getByRole("button", { name: "Mosaico", exact: true }).click();
    });

    test("it goes when the files leave the window", async () => {
      const win = await openPlace(page, "Carpeta Personal");
      await over(await at(win, 200, 200));
      await zone().waitFor();
      await cdp.send("Input.dispatchDragEvent", {
        type: "dragCancel",
        x: 0,
        y: 0,
        data: { items: [], files: [], dragOperationsMask: 1 },
      });
      await zone().waitFor({ state: "hidden" });
    });

    test("a folder takes a colour from its menu, and keeps it everywhere", async () => {
      const icon = await iconOf(page, `port:${who.dest}`);
      await icon.click({ button: "right" });
      const colors = page.getByRole("group", { name: "Color" });
      await colors.waitFor();
      assert.equal(await colors.innerText(), "", "colours, without words");
      assert.equal(await colors.getByRole("menuitemradio").count(), 8);
      await colors.getByRole("menuitemradio", { name: "Ámbar", checked: true }).waitFor();
      await colors.getByRole("menuitemradio", { name: "Violeta" }).hover();
      await shot("colour-menu");
      await colors.getByRole("menuitemradio", { name: "Violeta" }).click();
      await icon.locator("svg.fill-violet-400\\/90").waitFor();
      await until(
        async () =>
          (await query(`select color from vault_portfolio where id = $1`, [who.dest]))[0].color ===
          "violet",
        "on the server",
      );
      await shot("colour-folder");
      const other = await signIn(browser, who);
      const there = await iconOf(other.page, `port:${who.dest}`);
      await there.locator("svg.fill-violet-400\\/90").waitFor();
      await other.context.close();
    });

    test("with the keyboard, and back to the first", async () => {
      const icon = await iconOf(page, `port:${who.dest}`);
      await icon.click({ button: "right" });
      const dot = (name) => page.getByRole("menuitemradio", { name });
      await dot("Violeta").focus();
      await page.keyboard.press("ArrowLeft");
      assert.ok(await dot("Rosa").evaluate((node) => node === document.activeElement));
      await dot("Ámbar").focus();
      await page.keyboard.press("Enter");
      await icon.locator("svg.fill-amber-400\\/90").waitFor();
    });

    test("a very long name does not widen the share dialog", async () => {
      const name = `LEY_ORGANICA_DE_LA_FUNCION_LEGISLATIVA_${"ACTUALIZADA_".repeat(9)}2026`;
      const [state] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [who.userId],
      );
      await query(
        `update vault_doc set title = $2, rev = $3 where user_id = $1 and title like $4`,
        [who.userId, name, Number(state.revision), "barra%"],
      );
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      const [{ id }] = await query(`select id from vault_doc where user_id = $1 and title = $2`, [
        who.userId,
        name,
      ]);
      const icon = await iconOf(page, `doc:${id}`);
      await until(async () => (await icon.innerText()).includes("LEY_"), "the new name");
      await icon.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Compartir…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      for (const [width, height] of [
        [1280, 860],
        [375, 812],
      ]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(300);
        const size = await dialog.evaluate((node) => [node.scrollWidth, node.clientWidth]);
        assert.ok(size[0] <= size[1], `${width}: ${size}`);
        await shot(`share-long-${width}`);
      }
      assert.deepEqual(errors, []);
    });
  });
}
