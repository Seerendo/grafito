/**
 * The desktop view in a real browser against the local test stack (project grafito-e2e): the
 * vault as icons instead of the tree, folders opened in place, the right panel for a picked
 * document, the keyboard, the marquee, moving by drag and the way back from the trash.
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
import { engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const icon = (page, key) => page.locator(`[data-desktop-icon="${key}"]`);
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

/** Another member shares a folder «Compartida» (a subfolder and a note inside) with `who`. */
async function shareWith(who) {
  const owner = await member("e2edks");
  const at = Date.now();
  const folder = `${owner.dest}-compartida`;
  const sub = `${owner.dest}-interna`;
  const note = `${owner.dest}-nota`;
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     values ($1, $2, 'Compartida', null, 1), ($1, $3, 'Interna', $2, 1)`,
    [owner.userId, folder, sub],
  );
  await query(
    `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
       updated_at, created_by, updated_by, rev)
     values ($1, $2, 'Nota compartida', 'markdown', $3, 'Texto que llega compartido.', $4, $4,
       $1, $1, 1)`,
    [owner.userId, note, folder, at],
  );
  const shareId = `${owner.dest}-share`;
  await query(
    `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
     values ($1, $2, 'portfolio', $3, 'Compartida', 'shared', 'read')`,
    [shareId, owner.userId, folder],
  );
  await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
    shareId,
    who.userId,
    at,
  ]);
  return { shareId, sub, note };
}

for (const engine of engines) {
  describe(`escritorio (${engine})`, () => {
    let browser;
    let who;
    let ids;
    let shared;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2edk");
      ids = await seed(who);
      shared = await shareWith(who);
      ({ page } = await signIn(browser, who));
    });

    after(async () => {
      await browser?.close();
    });

    test("el botón cambia a íconos, sin árbol, y el navegador lo recuerda", async () => {
      await page.getByRole("button", { name: "Vista de escritorio" }).click();
      await icon(page, "place:personal").waitFor();
      assert.equal(await page.locator('[data-ui="sidebar"]').count(), 0);
      const start = await icons(page);
      for (const key of ["place:personal", "place:shared", "place:trash"]) {
        assert.ok(start.includes(key), `${key} en el escritorio: ${start.join(", ")}`);
      }
      await page.reload();
      await icon(page, "place:personal").waitFor();
      assert.equal(await page.locator('[data-ui="sidebar"]').count(), 0);
      assert.equal(
        await page.getByRole("button", { name: "Vista de árbol" }).getAttribute("aria-pressed"),
        "true",
      );
    });

    test("la Carpeta Personal: carpetas primero, clic elige y llena el panel, doble clic abre", async () => {
      await icon(page, "place:personal").dblclick();
      await icon(page, `doc:${ids.acta}`).waitFor();
      assert.deepEqual(await icons(page), [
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
      const context = page.locator('[data-ui="context"]');
      assert.match(await context.innerText(), /Sin documento abierto/);

      await icon(page, `doc:${ids.acta}`).click();
      assert.deepEqual(await selected(page), [`doc:${ids.acta}`]);
      // The outline of the picked note, without opening it.
      await until(async () => /Dos/.test(await context.innerText()), "el esquema de Acta");
      assert.equal(await page.getByLabel("Título del documento").count(), 0);

      await icon(page, `doc:${ids.acta}`).dblclick();
      const title = page.getByLabel("Título del documento");
      await title.waitFor();
      assert.equal(await title.inputValue(), "Acta");
      assert.equal(await page.locator('[data-ui="desktop"]').count(), 0);

      // Closing the document comes back to the same folder.
      await page.getByLabel("Cerrar documento").click();
      await icon(page, `doc:${ids.acta}`).waitFor();
    });

    test("las carpetas se abren en el sitio, con ruta, atrás y Esc que no sale", async () => {
      await icon(page, `port:${ids.folder}`).dblclick();
      await icon(page, `doc:${ids.informe}`).waitFor();
      assert.deepEqual(await icons(page), [`port:${ids.sub}`, `doc:${ids.informe}`]);
      const path = page.getByRole("navigation", { name: "Ruta" });
      assert.match(await path.innerText(), /Escritorio[\s\S]*Carpeta Personal[\s\S]*Proyectos/);

      await icon(page, `doc:${ids.informe}`).click();
      await page.keyboard.press("Escape");
      assert.deepEqual(await selected(page), []);
      // Esc dropped the selection only: still inside «Proyectos».
      await icon(page, `doc:${ids.informe}`).waitFor();

      await icon(page, `port:${ids.sub}`).dblclick();
      await until(async () => (await icons(page)).length === 0, "la carpeta 2026 vacía");
      await page.getByText("Este portafolio está vacío.").waitFor();
      await path.getByRole("button", { name: "Proyectos" }).click();
      await icon(page, `doc:${ids.informe}`).waitFor();
      await page.getByRole("button", { name: "Atrás" }).click();
      await icon(page, `doc:${ids.acta}`).waitFor();
    });

    test("el teclado: flechas, Mayús, Ctrl+A, Intro abre y Supr pide borrar", async () => {
      await icon(page, `port:${who.dest}`).click();
      await page.keyboard.press("ArrowRight");
      assert.deepEqual(await selected(page), [`port:${ids.folder}`]);
      await page.keyboard.press("Shift+ArrowRight");
      assert.deepEqual(await selected(page), [`port:${ids.folder}`, `doc:${ids.acta}`]);
      await page.keyboard.press("Control+a");
      assert.equal((await selected(page)).length, 5);
      await page.keyboard.press("Home");
      assert.deepEqual(await selected(page), [`port:${who.dest}`]);

      await icon(page, `doc:${ids.borrador}`).click();
      await page.keyboard.press("Delete");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /Borrador|Eliminar/);
      // Esc closes the dialog, as in the tree view, and keeps the document.
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await icon(page, `doc:${ids.borrador}`).waitFor();

      await icon(page, `port:${ids.folder}`).click();
      await page.keyboard.press("Enter");
      await icon(page, `doc:${ids.informe}`).waitFor();
      await page.getByRole("button", { name: "Atrás" }).click();
      await icon(page, `doc:${ids.acta}`).waitFor();
    });

    test("el clic derecho trae el menú del directorio", async () => {
      await icon(page, `doc:${ids.acta}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Renombrar" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Renombrar" }).waitFor({ state: "detached" });
    });

    test("un marco elige varios íconos y arrastrar a una carpeta los mueve", async () => {
      const grid = page.locator('[data-ui="desktop-grid"]');
      const box = await grid.boundingBox();
      const acta = await icon(page, `doc:${ids.acta}`).boundingBox();
      const borrador = await icon(page, `doc:${ids.borrador}`).boundingBox();
      // From the empty space below the icons up over «Acta» and «Borrador».
      await page.mouse.move(borrador.x + borrador.width - 5, box.y + box.height - 10);
      await page.mouse.down();
      await page.mouse.move(acta.x + 5, acta.y + 5, { steps: 8 });
      await page.mouse.up();
      assert.deepEqual(
        (await selected(page)).sort(),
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
      await until(
        async () => !(await icons(page)).includes(`doc:${ids.acta}`),
        "Acta fuera de la raíz",
      );
      await icon(page, `port:${ids.folder}`).dblclick();
      await icon(page, `doc:${ids.acta}`).waitFor();
      await icon(page, `doc:${ids.borrador}`).waitFor();
    });

    test("lo compartido: la carpeta como íconos, el documento se abre y se vuelve", async () => {
      await page
        .getByRole("navigation", { name: "Ruta" })
        .getByRole("button", { name: "Escritorio" })
        .click();
      await icon(page, "place:shared").dblclick();
      const share = icon(page, `share:${shared.shareId}`);
      await share.waitFor();
      assert.match(await share.innerText(), /Compartida[\s\S]*De /);
      await share.dblclick();
      await icon(page, `doc:${shared.note}`).waitFor();
      assert.deepEqual(await icons(page), [`port:${shared.sub}`, `doc:${shared.note}`]);
      assert.match(
        await page.getByRole("navigation", { name: "Ruta" }).innerText(),
        /Compartidos conmigo[\s\S]*Compartida/,
      );

      await icon(page, `doc:${shared.note}`).dblclick();
      await page.getByText("Texto que llega compartido.").waitFor();
      await page.locator('[data-ui="desktop-back"]').click();
      await icon(page, `doc:${shared.note}`).waitFor();

      await page.getByRole("button", { name: "Atrás" }).click();
      await share.waitFor();
      await page.getByRole("button", { name: "Atrás" }).click();
      await icon(page, "place:personal").waitFor();
    });

    test("la papelera se abre desde el escritorio y vuelve", async () => {
      await icon(page, "place:trash").dblclick();
      await page.locator('[data-ui="desktop-back"]').click();
      await icon(page, "place:personal").waitFor();
    });

    test("un ícono arrastrado a un hueco se queda allí, se guarda y otra pestaña lo ve", async () => {
      await icon(page, "place:personal").dblclick();
      const cuentas = icon(page, `doc:${ids.cuentas}`);
      await cuentas.waitFor();
      const before = await cuentas.getAttribute("data-cell");
      const grid = await page.locator('[data-ui="desktop-grid"]').boundingBox();
      const box = await cuentas.boundingBox();
      // Grab it by its middle and let go over the cell (4, 2).
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(grid.x + 112 * 4 + 56, grid.y + 136 * 2 + 60, { steps: 12 });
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

      // Another tab of the same person, and a reload, keep it there.
      const other = await page.context().newPage();
      await other.goto(page.url());
      await icon(other, "place:personal").dblclick();
      await until(
        async () => (await icon(other, `doc:${ids.cuentas}`).getAttribute("data-cell")) === "4,2",
        "la otra pestaña con Cuentas en 4,2",
      );

      // Arranging automatically forgets the layout, in both tabs.
      await page.locator('[data-ui="desktop-autoarrange"]').click();
      await until(
        async () => (await cuentas.getAttribute("data-cell")) === before,
        "orden automático",
      );
      await until(
        async () => (await icon(other, `doc:${ids.cuentas}`).getAttribute("data-cell")) === before,
        "la otra pestaña ordenada",
      );
      await until(
        async () =>
          (await query(`select 1 from desktop_layout where user_id = $1`, [who.userId])).length ===
          0,
        "sin diseño guardado",
      );
      await page.locator('[data-ui="desktop-autoarrange"]').waitFor({ state: "detached" });

      // A background preset reaches the other tab and stays after a reload.
      await page.locator('[data-ui="desktop-wallpaper"]').click();
      await page.locator('[data-wallpaper-preset="bosque"]').click();
      await until(
        async () =>
          (await other.locator('[data-ui="desktop"]').getAttribute("data-wallpaper")) === "preset",
        "el fondo en la otra pestaña",
      );
      await other.reload();
      await other.locator('[data-ui="desktop"][data-wallpaper="preset"]').waitFor();
      assert.equal(
        (
          await query(`select desktop_wallpaper from app_profile where user_id = $1`, [who.userId])
        )[0].desktop_wallpaper,
        "preset:bosque",
      );
      await other.close();
    });

    test("una imagen del vault como fondo, y sin fondo otra vez", async () => {
      // A 1×1 PNG uploaded into the Carpeta Personal.
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
      await page
        .locator('[data-ui="desktop"] input[type="file"][multiple]')
        .first()
        .setInputFiles({ name: "Paisaje.png", mimeType: "image/png", buffer: png });
      const id = await until(async () => {
        const rows = await query(
          `select id from vault_doc where user_id = $1 and file_name = 'Paisaje.png'
             and file_key is not null and not coalesce(deleted, false)`,
          [who.userId],
        );
        return rows[0]?.id;
      }, "Paisaje.png subido");
      await page.locator('[data-ui="desktop-wallpaper"]').click();
      const picker = page.getByRole("dialog", { name: "Fondo del escritorio" });
      await picker.getByLabel("Imagen del vault").selectOption(id);
      const desktop = page.locator('[data-ui="desktop"]');
      await until(
        async () => (await desktop.getAttribute("data-wallpaper")) === "image",
        "la imagen de fondo",
      );
      assert.match(await desktop.evaluate((element) => element.style.backgroundImage), /^url\(/);
      await page.locator('[data-ui="desktop-wallpaper"]').click();
      await page.getByRole("button", { name: "Sin fondo" }).click();
      await until(async () => (await desktop.getAttribute("data-wallpaper")) === null, "sin fondo");
    });

    test("volver a la vista de árbol trae el directorio", async () => {
      await page.getByRole("button", { name: "Vista de árbol" }).click();
      await page.locator('[data-ui="sidebar"]').waitFor();
      assert.equal(await page.locator('[data-ui="desktop"]').count(), 0);
    });
  });
}
