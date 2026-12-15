/**
 * The desktop as a file explorer, in a real browser against the local test stack (project
 * grafito-e2e): tiles or a list, the order, the details panel of a folder (with its graph) only
 * beside a folder that holds something, an item's properties and no graph icon on the desktop.
 * Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/desktop-explorer.e2e.mjs
 *
 * Each run creates a fresh "e2edx-" member with a few folders and documents.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const icon = (page, key) => page.locator(`[data-desktop-icon="${key}"]`);
const icons = (page) =>
  page
    .locator("[data-desktop-icon]")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-desktop-icon")));

/**
 * «Proyectos» (with «Plano» inside, linked to «Acta»), an empty «Vacía», and at the top «Acta»
 * (the oldest), «Borrador» (the newest) and the spreadsheet «Cuentas» (the biggest).
 */
async function seed(who) {
  const day = 24 * 60 * 60 * 1000;
  const at = Date.now() - 10 * day;
  const folder = `${who.dest}-proyectos`;
  const empty = `${who.dest}-vacia`;
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     values ($1, $2, 'Proyectos', null, 1), ($1, $3, 'Vacía', null, 1)`,
    [who.userId, folder, empty],
  );
  const doc = (id, title, kind, portfolio, content, created, updated, file) =>
    query(
      `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime,
         file_key, file_size, created_at, updated_at, created_by, updated_by, rev)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $1, $1, 1)`,
      [
        who.userId,
        id,
        title,
        kind,
        portfolio,
        content,
        file?.name ?? null,
        file?.mime ?? null,
        // The app keeps a file only with its stored key.
        file ? `e2edx/${id}` : null,
        file?.size ?? null,
        created,
        updated,
      ],
    );
  const ids = {
    folder,
    empty,
    acta: `${who.dest}-acta`,
    borrador: `${who.dest}-borrador`,
    cuentas: `${who.dest}-cuentas`,
    plano: `${who.dest}-plano`,
  };
  await doc(ids.acta, "Acta", "markdown", null, "# Uno\n\nTexto.", at, at + day);
  await doc(ids.borrador, "Borrador", "markdown", null, "Hola", at + 2 * day, at + 5 * day);
  await doc(ids.cuentas, "Cuentas", "file", null, "", at + day, at + 2 * day, {
    name: "Cuentas.xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 48 * 1024,
  });
  await doc(ids.plano, "Plano", "markdown", folder, "Ver [[Acta]].", at, at);
  return ids;
}

for (const engine of engines) {
  describe(`escritorio como explorador (${engine})`, () => {
    let browser;
    let who;
    let ids;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2edx");
      ids = await seed(who);
      ({ page } = await signIn(browser, who));
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "Vista de escritorio" }).click();
      // The full-screen desktop; windows have their own suite.
      await page.getByRole("button", { name: "Sin ventanas" }).click();
    });

    after(async () => {
      await browser?.close();
    });

    test("el inicio no tiene grafo ni panel de detalles", async () => {
      await icon(page, "place:personal").waitFor();
      assert.equal(await icon(page, "place:graph").count(), 0);
      assert.equal(await page.locator('[data-ui="context"]').count(), 0);
      assert.equal(await page.locator('[data-ui="context-slot"]').count(), 0);
    });

    test("una carpeta con cosas trae sus detalles y su grafo; una vacía, ninguno", async () => {
      await icon(page, "place:personal").dblclick();
      const details = page.locator('[data-details="folder"]');
      await details.waitFor();
      assert.equal(
        await details.locator('[data-ui="details-title"]').innerText(),
        "Carpeta Personal",
      );
      assert.match(await details.innerText(), /3 carpetas, 3 notas, 1 archivos/);
      await details.locator('[data-ui="folder-graph"] canvas').first().waitFor();

      // A folder clicked: its own details, not opened.
      await icon(page, `port:${ids.folder}`).click();
      await until(
        async () =>
          (await details.locator('[data-ui="details-title"]').innerText()) === "Proyectos",
        "detalles de Proyectos",
      );
      assert.match(await details.innerText(), /0 carpetas, 1 notas, 0 archivos/);

      // A document clicked: its own panel.
      await icon(page, `doc:${ids.acta}`).click();
      await until(async () => (await details.count()) === 0, "panel del documento");
      await page.locator('[data-ui="context"]').waitFor();

      await icon(page, `port:${ids.empty}`).dblclick();
      await page.getByText("Este portafolio está vacío.").waitFor();
      assert.equal(await page.locator('[data-ui="context"]').count(), 0);
      await page.getByRole("button", { name: "Atrás" }).click();
      await details.waitFor();
    });

    test("el botón Detalles quita y devuelve el panel, y se recuerda", async () => {
      const toggle = page.locator('[data-ui="desktop-details"]');
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      await toggle.click();
      await until(
        async () => (await page.locator('[data-ui="context"]').count()) === 0,
        "sin panel",
      );
      assert.equal(await page.evaluate(() => localStorage.getItem("grafito.desktop.details")), "0");
      await toggle.click();
      await page.locator('[data-details="folder"]').waitFor();
    });

    test("ordenar por fecha, tamaño o tipo, siempre con las carpetas primero", async () => {
      const sortBy = async (by, direction) => {
        await page.locator('[data-ui="desktop-sort"]').click();
        await page.locator(`[data-sort="${by}"]`).click();
        if (direction) {
          await page.locator('[data-ui="desktop-sort"]').click();
          await page.locator(`[data-sort-direction="${direction}"]`).click();
        }
      };
      // Every member starts with a folder of their own.
      const folders = [`port:${who.dest}`, `port:${ids.folder}`, `port:${ids.empty}`];
      await sortBy("updated", "desc");
      assert.deepEqual(await icons(page), [
        ...folders,
        `doc:${ids.borrador}`,
        `doc:${ids.cuentas}`,
        `doc:${ids.acta}`,
      ]);
      await sortBy("size", "desc");
      assert.deepEqual((await icons(page))[3], `doc:${ids.cuentas}`);
      await sortBy("name", "asc");
      assert.deepEqual(await icons(page), [
        ...folders,
        `doc:${ids.acta}`,
        `doc:${ids.borrador}`,
        `doc:${ids.cuentas}`,
      ]);
      assert.equal(
        await page.evaluate(() => localStorage.getItem("grafito.desktop.sort")),
        "name:asc",
      );
    });

    test("la vista de lista: columnas, orden por encabezado y doble clic que abre", async () => {
      await page.locator('[data-ui="desktop-look-list"]').click();
      const list = page.locator('[data-ui="desktop-list"]');
      await list.waitFor();
      assert.equal(await page.locator('[data-ui="desktop-grid"]').count(), 0);
      const row = icon(page, `doc:${ids.cuentas}`);
      // The name without its extension; the type and the size beside it.
      assert.match(await row.innerText(), /Cuentas[\s\S]*Hoja de cálculo[\s\S]*48 KB/);
      assert.doesNotMatch(await row.innerText(), /\.xlsx/);

      await list.locator('[data-sort-column="updated"]').click();
      assert.equal(
        await list.locator('[data-sort-column="updated"]').getAttribute("aria-sort"),
        "descending",
      );
      assert.equal((await icons(page))[3], `doc:${ids.borrador}`);
      await list.locator('[data-sort-column="name"]').click();
      assert.equal((await icons(page))[3], `doc:${ids.acta}`);

      // Arrows move through the rows; Enter opens.
      await icon(page, `doc:${ids.acta}`).click();
      await page.keyboard.press("ArrowDown");
      assert.equal(
        await page
          .locator('[data-desktop-icon][aria-selected="true"]')
          .getAttribute("data-desktop-icon"),
        `doc:${ids.borrador}`,
      );
      await icon(page, `port:${ids.folder}`).dblclick();
      await icon(page, `doc:${ids.plano}`).waitFor();
      await page.getByRole("button", { name: "Atrás" }).click();
      await icon(page, `doc:${ids.cuentas}`).waitFor();

      // The browser keeps the choice; a reload starts on the start desktop.
      await page.reload();
      await icon(page, "place:personal").dblclick();
      await page.locator('[data-ui="desktop-list"]').waitFor();
      await page.locator('[data-ui="desktop-look-tiles"]').click();
      await page.locator('[data-ui="desktop-grid"]').waitFor();
    });

    test("clic derecho, Propiedades: el nombre completo con su extensión", async () => {
      await icon(page, `doc:${ids.cuentas}`).waitFor();
      assert.doesNotMatch(await icon(page, `doc:${ids.cuentas}`).innerText(), /xlsx/);
      await icon(page, `doc:${ids.cuentas}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Propiedades" }).click();
      const props = page.locator('[data-ui="properties"]');
      await props.waitFor();
      const text = await props.innerText();
      assert.match(text, /Cuentas\.xlsx/);
      assert.match(text, /Hoja de cálculo \(\.xlsx\)/);
      assert.match(text, /Carpeta Personal/);
      assert.match(text, /48 KB \(49[.,]152 bytes\)/);
      await page.keyboard.press("Escape");
      await until(async () => (await props.count()) === 0, "propiedades cerradas");

      await icon(page, `port:${ids.folder}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Propiedades" }).click();
      await props.waitFor();
      assert.match(await props.innerText(), /Proyectos[\s\S]*Carpeta[\s\S]*0 carpetas, 1 notas/);
      await page.keyboard.press("Escape");
    });

    test("con ventanas, el panel sigue a la ventana de carpeta enfocada", async () => {
      await page.getByRole("button", { name: "Usar ventanas" }).click();
      await icon(page, "place:personal").dblclick();
      const folderWindow = page.locator('[data-ui="window"][aria-label="Carpeta Personal"]');
      await folderWindow.waitFor();
      await page.locator('[data-details="folder"]').waitFor();
      await folderWindow.locator(`[data-desktop-icon="doc:${ids.acta}"]`).dblclick();
      await page.locator('[data-ui="window"][aria-label="Acta"]').waitFor();
      // A document in front: its links, not the folder.
      await until(
        async () => (await page.locator('[data-details="folder"]').count()) === 0,
        "panel del documento",
      );
      await folderWindow.locator('[data-ui="window-title"] h2').click({ position: { x: 5, y: 5 } });
      // Acta is still picked in the folder, as in a file explorer; the background clears it.
      await folderWindow
        .locator('[data-ui="desktop-grid"]')
        .click({ position: { x: 500, y: 300 } });
      await page.locator('[data-details="folder"]').waitFor();
    });
  });
}
