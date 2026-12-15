/**
 * The desktop view in a real browser against the local test stack (project grafito-e2e): the
 * vault as icons in maximized windows over a desktop with a taskbar, the details inside each
 * window, the keyboard, the marquee, moving by drag, saved icon cells and the start menu.
 * Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/desktop.e2e.mjs
 *
 * Each run creates a fresh "e2edk-" member with a few folders and documents.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  engines,
  member,
  openDocument,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const icon = (page, key) => page.locator(`[data-desktop-icon="${key}"]`);
const folderWindow = (page) => page.locator('[data-ui="window"][data-kind="folder"]');
/** The icons inside `scope` (a page or a window), in order. */
const icons = (page) =>
  page
    .locator("[data-desktop-icon]")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-desktop-icon")));
const selected = (page) =>
  page
    .locator('[data-desktop-icon][aria-selected="true"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-desktop-icon")));

/** A folder «Proyectos» (with «2026» inside and a Word file), and three documents at the top. */
async function seed(who) {
  const at = Date.now();
  const folder = `${who.dest}-proyectos`;
  const sub = `${who.dest}-2026`;
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     values ($1, $2, 'Proyectos', null, 1), ($1, $3, '2026', $2, 1)`,
    [who.userId, folder, sub],
  );
  const doc = (id, title, kind, portfolio, content, file) =>
    query(
      `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime,
         file_key, file_size,
         created_at, updated_at, created_by, updated_by, rev)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $10, $11, $9, $9, $1, $1, 1)`,
      [
        who.userId,
        id,
        title,
        kind,
        portfolio,
        content,
        file?.name ?? null,
        file?.mime ?? null,
        at,
        // The app keeps a file only with its stored key.
        file ? `e2edk/${id}` : null,
        file ? 10 : null,
      ],
    );
  const ids = {
    folder,
    sub,
    acta: `${who.dest}-acta`,
    borrador: `${who.dest}-borrador`,
    cuentas: `${who.dest}-cuentas`,
    informe: `${who.dest}-informe`,
  };
  await doc(ids.acta, "Acta", "markdown", null, "# Uno\n\n## Dos\n\nTexto del acta.");
  await doc(ids.borrador, "Borrador", "markdown", null, "Sin terminar.");
  await doc(ids.cuentas, "Cuentas", "file", null, "", {
    name: "Cuentas.xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await doc(ids.informe, "Informe", "file", folder, "", {
    name: "Informe.docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  return ids;
}

for (const engine of engines) {
  describe(`escritorio (${engine})`, () => {
    let browser;
    let who;
    let ids;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2edk");
      ids = await seed(who);
      ({ page } = await signIn(browser, who));
    });

    after(async () => {
      await browser?.close();
    });

    test("el vault es un escritorio con barra de tareas, sin árbol ni interruptor", async () => {
      await icon(page, "place:personal").waitFor();
      assert.equal(await page.getByRole("button", { name: "Vista de árbol" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Vista de escritorio" }).count(), 0);
      assert.equal(await page.locator('[data-ui="sidebar"]').count(), 0);
      // The search and the mark live in the taskbar; there is no bar on top.
      assert.equal(await page.locator('[data-ui="topbar"]').count(), 0);
      await page.locator('[data-ui="taskbar-search"]').waitFor();
      await page.locator('[data-ui="start"]').waitFor();
      const start = await icons(page);
      for (const key of ["place:personal", "place:shared", "place:trash"]) {
        assert.ok(start.includes(key), `${key} en el escritorio: ${start.join(", ")}`);
      }
      assert.ok(!start.includes("place:graph"), "sin ícono de grafo");
      await page.reload();
      await icon(page, "place:personal").waitFor();
      assert.equal(await page.locator('[data-ui="sidebar"]').count(), 0);
      assert.equal(await page.locator('[data-ui="topbar"]').count(), 0);
    });

    test("la Carpeta Personal se abre maximizada, con sus detalles dentro", async () => {
      await icon(page, "place:personal").dblclick();
      const win = folderWindow(page);
      await win.waitFor();
      await icon(page, `doc:${ids.acta}`).waitFor();
      assert.equal(
        await win.locator('[data-ui="window-maximize"]').getAttribute("aria-label"),
        "Restaurar",
      );
      assert.deepEqual(await icons(win), [
        `port:${who.dest}`,
        `port:${ids.folder}`,
        `doc:${ids.acta}`,
        `doc:${ids.borrador}`,
        `doc:${ids.cuentas}`,
      ]);
      // Each kind of file has its own icon.
      assert.equal(
        await icon(page, `doc:${ids.cuentas}`).locator("svg.lucide-file-spreadsheet").count(),
        1,
      );
      // The details sit inside the window, not beside the desktop.
      const details = win.locator('[data-ui="window-details"] [data-ui="context"]');
      await details.waitFor();
      assert.match(await details.innerText(), /Carpeta Personal[\s\S]*Contiene/);
      assert.equal(await page.locator('[data-ui="context-slot"]').count(), 0);

      await icon(page, `doc:${ids.acta}`).click();
      assert.deepEqual(await selected(folderWindow(page)), [`doc:${ids.acta}`]);
      await until(async () => /Acta\.md/.test(await details.innerText()), "los datos de Acta");

      await icon(page, `doc:${ids.acta}`).dblclick();
      const doc = page.locator('[data-ui="window"][aria-label="Acta"]');
      await doc.locator('[data-ui="modebar"]').waitFor();
      // The document's own panel, inside its window: the outline of the note.
      await until(
        async () => /Dos/.test(await doc.locator('[data-ui="window-details"]').innerText()),
        "el esquema de Acta en su ventana",
      );
      await doc.locator('[data-ui="window-close"]').click();
      await doc.waitFor({ state: "detached" });
    });

    test("dentro de la ventana: carpetas, ruta, atrás y Esc que solo quita la selección", async () => {
      await icon(page, `port:${ids.folder}`).dblclick();
      await icon(page, `doc:${ids.informe}`).waitFor();
      assert.deepEqual(await icons(folderWindow(page)), [`port:${ids.sub}`, `doc:${ids.informe}`]);
      const path = folderWindow(page).getByRole("navigation", { name: "Ruta" });
      assert.match(await path.innerText(), /Carpeta Personal[\s\S]*Proyectos/);

      await icon(page, `doc:${ids.informe}`).click();
      await page.keyboard.press("Escape");
      assert.deepEqual(await selected(folderWindow(page)), []);
      await icon(page, `doc:${ids.informe}`).waitFor();
      await folderWindow(page).getByRole("button", { name: "Atrás" }).click();
      await icon(page, `doc:${ids.acta}`).waitFor();
    });

    test("el teclado: flechas, Mayús, Ctrl+A, Intro abre y Supr pide borrar", async () => {
      await icon(page, `port:${who.dest}`).click();
      await page.keyboard.press("ArrowRight");
      assert.deepEqual(await selected(folderWindow(page)), [`port:${ids.folder}`]);
      await page.keyboard.press("Shift+ArrowRight");
      assert.deepEqual(await selected(folderWindow(page)), [
        `port:${ids.folder}`,
        `doc:${ids.acta}`,
      ]);
      await page.keyboard.press("Control+a");
      assert.equal((await selected(folderWindow(page))).length, 5);
      await page.keyboard.press("Home");
      assert.deepEqual(await selected(folderWindow(page)), [`port:${who.dest}`]);

      await icon(page, `doc:${ids.borrador}`).click();
      await page.keyboard.press("Delete");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /Borrador|Eliminar/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await icon(page, `doc:${ids.borrador}`).waitFor();

      await icon(page, `port:${ids.folder}`).click();
      await page.keyboard.press("Enter");
      await icon(page, `doc:${ids.informe}`).waitFor();
      await folderWindow(page).getByRole("button", { name: "Atrás" }).click();
      await icon(page, `doc:${ids.acta}`).waitFor();
    });

    test("el clic derecho trae el menú del directorio", async () => {
      await icon(page, `doc:${ids.acta}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Renombrar" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Renombrar" }).waitFor({ state: "detached" });
    });

    test("un ícono arrastrado a un hueco se queda allí, se guarda y ordenar lo olvida", async () => {
      const cuentas = icon(page, `doc:${ids.cuentas}`);
      await cuentas.waitFor();
      const before = await cuentas.getAttribute("data-cell");
      const grid = await folderWindow(page).locator('[data-ui="desktop-grid"]').boundingBox();
      const box = await cuentas.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(grid.x + 100 * 4 + 50, grid.y + 120 * 2 + 60, { steps: 12 });
      await page.mouse.up();
      await until(
        async () => (await cuentas.getAttribute("data-cell")) === "4,2",
        "Cuentas en 4,2",
      );
      const saved = await until(async () => {
        const rows = await query(
          `select layout from desktop_layout where user_id = $1 and place = 'personal:root'`,
          [who.userId],
        );
        return rows[0] && JSON.parse(rows[0].layout);
      }, "el diseño guardado");
      assert.deepEqual(saved[`doc:${ids.cuentas}`], { col: 4, row: 2 });
      // No extra button shows up: choosing an order puts the icons back in rows.
      assert.equal(await folderWindow(page).locator('[data-ui="desktop-autoarrange"]').count(), 0);
      await folderWindow(page).locator('[data-ui="desktop-sort"]').click();
      await page.locator('[data-sort="name"]').click();
      await until(
        async () => (await cuentas.getAttribute("data-cell")) === before,
        "orden automático",
      );
      await until(
        async () =>
          (await query(`select 1 from desktop_layout where user_id = $1`, [who.userId])).length ===
          0,
        "sin diseño guardado",
      );
    });

    test("un marco elige varios íconos y arrastrar a una carpeta los mueve", async () => {
      const grid = folderWindow(page).locator('[data-ui="desktop-grid"]');
      const box = await grid.boundingBox();
      const acta = await icon(page, `doc:${ids.acta}`).boundingBox();
      const borrador = await icon(page, `doc:${ids.borrador}`).boundingBox();
      await page.mouse.move(borrador.x + borrador.width - 5, box.y + box.height - 10);
      await page.mouse.down();
      await page.mouse.move(acta.x + 5, acta.y + 5, { steps: 8 });
      await page.mouse.up();
      assert.deepEqual(
        (await selected(folderWindow(page))).sort(),
        [`doc:${ids.acta}`, `doc:${ids.borrador}`].sort(),
      );

      await icon(page, `doc:${ids.acta}`).dragTo(icon(page, `port:${ids.folder}`));
      await until(async () => {
        const rows = await query(
          `select id, portfolio_id from vault_doc where user_id = $1 and id = any($2)`,
          [who.userId, [ids.acta, ids.borrador]],
        );
        return rows.length === 2 && rows.every((row) => row.portfolio_id === ids.folder);
      }, "Acta y Borrador movidos a Proyectos");
      await icon(page, `port:${ids.folder}`).dblclick();
      await icon(page, `doc:${ids.acta}`).waitFor();
      await icon(page, `doc:${ids.borrador}`).waitFor();
    });

    test("el menú de inicio abre lugares, sin vista de árbol", async () => {
      await page.locator('[data-ui="start"]').click();
      const menu = page.locator('[data-ui="start-menu"]');
      assert.equal(await menu.getByRole("menuitem", { name: "Vista de árbol" }).count(), 0);
      await menu.getByRole("menuitem", { name: "Papelera" }).click();
      await page.locator('[data-ui="window"][data-kind="trash"]').waitFor();
      await menu.waitFor({ state: "detached" });
    });

    test("el menú largo de una carpeta cabe entero y no tapa la barra de tareas", async () => {
      const win = await openPlace(page, "Carpeta Personal");
      await win.locator(`[data-desktop-icon="port:${ids.folder}"]`).click({ button: "right" });
      const menu = page.getByRole("menu").filter({ hasText: "Espacio y permisos" });
      await menu.getByRole("menuitem", { name: "Propiedades" }).waitFor();
      await until(
        () =>
          menu.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const bar = document.querySelector('[data-ui="taskbar"]').getBoundingClientRect();
            return (
              box.top >= 0 && box.bottom <= bar.top && element.scrollHeight <= element.clientHeight
            );
          }),
        "menú entero, sobre la barra",
      );
      await page.keyboard.press("Escape");
      await page.mouse.click(700, 500);
      await menu.waitFor({ state: "detached" });
    });

    test("una nota minimizada vuelve a abrirse con doble clic en su ícono", async () => {
      const doc = await openDocument(page, ids.acta);
      await doc.getByRole("button", { name: "Minimizar", exact: true }).first().click();
      await doc.waitFor({ state: "detached" }).catch(() => undefined);
      await openDocument(page, ids.acta);
    });
  });
}
