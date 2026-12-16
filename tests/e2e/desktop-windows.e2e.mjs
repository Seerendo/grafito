/**
 * The desktop with floating windows in a real browser against the local test stack (project
 * grafito-e2e): folders, documents, shares and the trash in windows that move, resize,
 * minimize, maximize and come back after a reload, and the taskbar. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/desktop-windows.e2e.mjs
 *
 * Each run creates a fresh "e2edw-" member with a folder, two notes and a folder another
 * member shares with them.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  engines,
  folderMenu,
  member,
  pickNew,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const icon = (scope, key) => scope.locator(`[data-desktop-icon="${key}"]`);
const windows = (page) => page.locator('[data-ui="window"]');
const windowOf = (page, title) => page.locator(`[data-ui="window"][aria-label="${title}"]`);
/** The editor shows in a window (its mode bar is there in every mode). */
const editor = (win) => win.locator('[data-ui="modebar"]');
/** Bring a window to the front from its taskbar button (other windows may cover its title). */
async function raise(win) {
  if ((await win.getAttribute("data-focused")) === "true") return;
  const id = await win.getAttribute("data-window");
  await win.page().locator(`[data-window-tab="${id}"]`).click();
  await until(async () => (await win.getAttribute("data-focused")) === "true", "ventana al frente");
}
const frame = (locator) =>
  locator.evaluate((element) => ({
    x: element.offsetLeft,
    y: element.offsetTop,
    width: element.offsetWidth,
    height: element.offsetHeight,
  }));

async function seed(who) {
  const at = Date.now();
  const ids = {
    folder: `${who.dest}-proyectos`,
    acta: `${who.dest}-acta`,
    borrador: `${who.dest}-borrador`,
  };
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     values ($1, $2, 'Proyectos', null, 1)`,
    [who.userId, ids.folder],
  );
  for (const [id, title, folder, content] of [
    [ids.acta, "Acta", ids.folder, "# Acta\n\nTexto del acta."],
    [ids.borrador, "Borrador", null, "Sin terminar."],
  ]) {
    await query(
      `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
         updated_at, created_by, updated_by, rev)
       values ($1, $2, $3, 'markdown', $4, $5, $6, $6, $1, $1, 1)`,
      [who.userId, id, title, folder, content, at],
    );
  }
  // Another member shares the folder «Compartida» with a note inside.
  const owner = await member("e2edws");
  const shared = `${owner.dest}-compartida`;
  const note = `${owner.dest}-nota`;
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     values ($1, $2, 'Compartida', null, 1)`,
    [owner.userId, shared],
  );
  await query(
    `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
       updated_at, created_by, updated_by, rev)
     values ($1, $2, 'Nota compartida', 'markdown', $3, 'Texto que llega compartido.', $4, $4,
       $1, $1, 1)`,
    [owner.userId, note, shared, at],
  );
  const shareId = `${owner.dest}-share`;
  await query(
    `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
     values ($1, $2, 'portfolio', $3, 'Compartida', 'shared', 'read')`,
    [shareId, owner.userId, shared],
  );
  await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
    shareId,
    who.userId,
    at,
  ]);
  return { ...ids, shareId, note };
}

for (const engine of engines) {
  describe(`escritorio con ventanas (${engine})`, () => {
    let browser;
    let who;
    let ids;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2edw");
      ids = await seed(who);
      ({ page } = await signIn(browser, who));
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    after(async () => {
      await browser?.close();
    });

    test("el escritorio con ventanas: íconos de inicio y barra de tareas, sin ventanas aún", async () => {
      await page.locator('[data-ui="taskbar"]').waitFor();
      // Always windows: no switch for them, and no bar on top.
      assert.equal(await page.getByRole("button", { name: "Sin ventanas" }).count(), 0);
      assert.equal(await page.locator('[data-ui="topbar"]').count(), 0);
      await icon(page, "place:personal").waitFor();
      assert.equal(await windows(page).count(), 0);
    });

    test("una carpeta se abre en una ventana y navega dentro con su botón atrás", async () => {
      await icon(page, "place:personal").dblclick();
      const win = windowOf(page, "Carpeta Personal");
      await win.waitFor();
      // A new window fills the desktop.
      assert.equal(
        await win.locator('[data-ui="window-maximize"]').getAttribute("aria-label"),
        "Restaurar",
      );
      assert.equal(await page.locator("[data-window-tab]").count(), 1);
      assert.equal(
        await page.locator("[data-window-tab]").first().getAttribute("aria-pressed"),
        "true",
      );
      await icon(win, `port:${ids.folder}`).dblclick();
      const inside = windowOf(page, "Proyectos");
      await icon(inside, `doc:${ids.acta}`).waitFor();
      await inside.getByRole("button", { name: "Atrás" }).click();
      await icon(windowOf(page, "Carpeta Personal"), `doc:${ids.borrador}`).waitFor();
    });

    test("cada documento abre su ventana; solo la enfocada edita", async () => {
      const folder = windowOf(page, "Carpeta Personal");
      await icon(folder, `doc:${ids.borrador}`).dblclick();
      const borrador = windowOf(page, "Borrador");
      await editor(borrador).waitFor();
      await raise(folder);
      await icon(folder, `port:${ids.folder}`).dblclick();
      await icon(windowOf(page, "Proyectos"), `doc:${ids.acta}`).dblclick();
      const acta = windowOf(page, "Acta");
      await editor(acta).waitFor();
      assert.equal(await editor(borrador).count(), 0);
      // The other document waits for a click, and gets the editor back with it.
      await borrador.getByText("Haz clic para seguir con este documento.").waitFor();
      await raise(borrador);
      await editor(borrador).waitFor();
      assert.equal(await editor(acta).count(), 0);
      assert.equal(await borrador.getAttribute("data-focused"), "true");
      // Opening it again does not make a second window.
      await raise(windowOf(page, "Proyectos"));
      await windowOf(page, "Proyectos").getByRole("button", { name: "Atrás" }).click();
      await icon(folder, `doc:${ids.borrador}`).dblclick();
      assert.equal(await windowOf(page, "Borrador").count(), 1);
      assert.equal(await windows(page).count(), 3);
    });

    test("mover, redimensionar, maximizar y restaurar", async () => {
      const win = windowOf(page, "Borrador");
      await raise(win);
      if (
        (await win.locator('[data-ui="window-maximize"]').getAttribute("aria-label")) ===
        "Restaurar"
      )
        await win.locator('[data-ui="window-maximize"]').click();
      const before = await frame(win);
      const title = await win.locator('[data-ui="window-title"]').boundingBox();
      await page.mouse.move(title.x + 60, title.y + 20);
      await page.mouse.down();
      await page.mouse.move(title.x + 160, title.y + 80, { steps: 8 });
      await page.mouse.up();
      const moved = await frame(win);
      assert.equal(moved.x - before.x, 100);
      assert.equal(moved.y - before.y, 60);

      const grip = await win.locator('[data-ui="window-resize"]').boundingBox();
      await page.mouse.move(grip.x + 8, grip.y + 8);
      await page.mouse.down();
      await page.mouse.move(grip.x - 92, grip.y - 42, { steps: 8 });
      await page.mouse.up();
      const resized = await frame(win);
      assert.equal(resized.width, moved.width - 100);
      assert.equal(resized.height, moved.height - 50);

      await win.locator('[data-ui="window-maximize"]').click();
      const surface = await page.locator('[data-ui="desktop"]').boundingBox();
      const max = await win.boundingBox();
      assert.ok(
        Math.abs(max.width - surface.width) <= 2 && Math.abs(max.height - surface.height) <= 2,
      );
      await win.locator('[data-ui="window-title"] h2').dblclick();
      assert.deepEqual(await frame(win), resized);
    });

    test("minimizar, la barra de tareas y mostrar el escritorio", async () => {
      const win = windowOf(page, "Borrador");
      const id = await win.getAttribute("data-window");
      const tab = page.locator(`[data-window-tab="${id}"]`);
      await raise(win);
      await win.locator('[data-ui="window-minimize"]').click();
      await win.waitFor({ state: "hidden" });
      assert.equal(await tab.getAttribute("aria-pressed"), "false");
      await tab.click();
      await win.waitFor();
      assert.equal(await tab.getAttribute("aria-pressed"), "true");
      // A click on the button of the window in front minimizes it.
      await tab.click();
      await win.waitFor({ state: "hidden" });
      await tab.click();
      await win.waitFor();

      await page.locator('[data-ui="show-desktop"]').click();
      await until(
        async () => (await page.locator('[data-ui="window"]:visible').count()) === 0,
        "todas minimizadas",
      );
      await page.locator('[data-ui="show-desktop"]').click();
      await until(
        async () => (await page.locator('[data-ui="window"]:visible').count()) === 3,
        "todas de vuelta",
      );
    });

    test("al recargar vuelven las mismas ventanas, en su sitio", async () => {
      const win = windowOf(page, "Borrador");
      const before = await frame(win);
      await page.waitForTimeout(600);
      await page.reload();
      await windowOf(page, "Borrador").waitFor();
      assert.equal(await windows(page).count(), 3);
      assert.deepEqual(await frame(windowOf(page, "Borrador")), before);
      await windowOf(page, "Acta").waitFor();
      await windowOf(page, "Carpeta Personal").waitFor();
    });

    test("cerrar la ventana de un documento lo cierra", async () => {
      const win = windowOf(page, "Borrador");
      await raise(win);
      await editor(win).waitFor();
      await win.locator('[data-ui="window-close"]').click();
      await win.waitFor({ state: "detached" });
      assert.equal(await windows(page).count(), 2);
      assert.equal(await page.locator("[data-window-tab]").count(), 2);
    });

    test("lo compartido y la papelera también van en ventanas", async () => {
      await page.locator('[data-ui="show-desktop"]').click();
      await icon(page, "place:shared").dblclick();
      const shares = windowOf(page, "Compartidos conmigo");
      await icon(shares, `share:${ids.shareId}`).dblclick();
      const folder = windowOf(page, "Compartida");
      await icon(folder, `doc:${ids.note}`).dblclick();
      const note = windowOf(page, "Nota compartida");
      await note.getByText("Texto que llega compartido.").waitFor();
      await page.locator('[data-ui="show-desktop"]').click();
      await icon(page, "place:trash").dblclick();
      await windowOf(page, "Papelera").waitFor();
    });

    test("los botones de la barra se cierran con su ✕ y tienen menú con clic derecho", async () => {
      const trash = windowOf(page, "Papelera");
      const id = await trash.getAttribute("data-window");
      const tab = page.locator(`[data-window-tab="${id}"]`);
      await tab.click({ button: "right" });
      const menu = page.locator('[data-ui="tab-menu"]');
      await menu.getByRole("menuitem", { name: "Minimizar" }).click();
      await menu.waitFor({ state: "detached" });
      await trash.waitFor({ state: "hidden" });
      await tab.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Mostrar" }).click();
      await trash.waitFor();
      // The ✕ beside the title closes the window.
      await tab.hover();
      await tab.locator("..").locator('[data-ui="tab-close"]').click();
      await trash.waitFor({ state: "detached" });
      assert.equal(await tab.count(), 0);
      // «Cerrar todas» leaves an empty taskbar.
      await page.locator("[data-window-tab]").first().click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Cerrar todas" }).click();
      await until(async () => (await windows(page).count()) === 0, "sin ventanas");
      assert.equal(await page.locator("[data-window-tab]").count(), 0);
    });

    test("un portafolio se abre en una ventana nueva desde su clic derecho", async () => {
      await icon(page, "place:personal").dblclick();
      const personal = windowOf(page, "Carpeta Personal");
      await icon(personal, `port:${ids.folder}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Abrir en una ventana nueva" }).click();
      const inside = windowOf(page, "Proyectos");
      await icon(inside, `doc:${ids.acta}`).waitFor();
      // The Carpeta Personal stays open in its own window, and a second time opens another.
      await personal.waitFor({ state: "attached" });
      assert.equal(await windows(page).count(), 2);
      await page
        .locator(`[data-window-tab="${await personal.getAttribute("data-window")}"]`)
        .click();
      await icon(personal, `port:${ids.folder}`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Abrir en una ventana nueva" }).click();
      await until(async () => (await windows(page).count()) === 3, "otra ventana");
      assert.equal(await windowOf(page, "Proyectos").count(), 2);
    });

    const closeAll = async () => {
      if ((await page.locator("[data-window-tab]").count()) === 0) return;
      await page.locator("[data-window-tab]").first().click({ button: "right" });
      await page
        .locator('[data-ui="tab-menu"]')
        .getByRole("menuitem", { name: "Cerrar todas" })
        .click();
      await until(async () => (await windows(page).count()) === 0, "sin ventanas");
    };
    const order = () =>
      page
        .locator("[data-window-tab]")
        .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-window-tab")));

    test("correo, cuenta y administración van en ventanas, con la barra de tareas a la vista", async () => {
      await closeAll();
      for (const [path, kind] of [
        ["/account", "account"],
        ["/mail", "mail"],
      ]) {
        await page.goto(new URL(path, page.url()).href);
        await page.locator(`[data-ui="window"][data-kind="${kind}"]`).waitFor();
        await page.locator('[data-ui="taskbar"]').waitFor();
      }
      assert.equal(await page.locator("[data-window-tab]").count(), 2);
      // Opening the account again from its menu does not make another window.
      await page.locator('button[aria-label="Cuenta"][aria-haspopup="menu"]').click();
      await page.getByRole("menuitem", { name: "Cuenta" }).click();
      await until(
        async () =>
          (await page
            .locator('[data-ui="window"][data-kind="account"]')
            .getAttribute("data-focused")) === "true",
        "la cuenta al frente",
      );
      assert.equal(await page.locator("[data-window-tab]").count(), 2);
    });

    test("la apariencia está en la cuenta y la sigue en otro navegador", async () => {
      const account = page.locator('[data-ui="window"][data-kind="account"]');
      await account.getByRole("button", { name: "Apariencia" }).first().click();
      const themes = account.locator('[data-ui="themes"]');
      await themes.waitFor();
      const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? "");
      const before = await theme();
      const others = themes.locator(
        'button[aria-pressed="false"], [role="radio"][aria-checked="false"]',
      );
      await others.first().click();
      await until(async () => (await theme()) !== before, "otro tema");
      const picked = await theme();
      await until(
        async () =>
          (await query(`select theme from app_profile where user_id = $1`, [who.userId]))[0]
            ?.theme === picked,
        "guardado en la cuenta",
      );
      const other = await signIn(browser, who);
      await until(
        async () =>
          (await other.page.evaluate(() => document.documentElement.dataset.theme ?? "")) ===
          picked,
        "el mismo tema en el otro",
      );
      await other.context.close();
    });

    test("la Carpeta Personal no se abre dos veces desde el escritorio", async () => {
      await closeAll();
      await icon(page, "place:personal").dblclick();
      const win = windowOf(page, "Carpeta Personal");
      await icon(win, `port:${ids.folder}`).dblclick();
      await windowOf(page, "Proyectos").waitFor();
      await page.locator('[data-ui="show-desktop"]').click();
      await icon(page, "place:personal").dblclick();
      await win.waitFor();
      assert.equal(await page.locator("[data-window-tab]").count(), 1);
      // Asked for, a second one does open.
      await page.locator('[data-ui="show-desktop"]').click();
      await icon(page, "place:personal").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Abrir en una ventana nueva" }).click();
      await until(async () => (await windows(page).count()) === 2, "una segunda");
    });

    test("los botones de la barra cambian de orden al arrastrarlos, y se recuerda", async () => {
      await closeAll();
      for (const place of ["place:personal", "place:shared", "place:trash"]) {
        await icon(page, place).dblclick();
        await page.locator('[data-ui="window"][data-focused="true"]').waitFor();
        await page.locator('[data-ui="show-desktop"]').click();
        await until(
          async () => (await page.locator('[data-ui="window"]:visible').count()) === 0,
          "minimizadas",
        );
      }
      const [a, b, c] = await order();
      const from = await page.locator(`[data-window-tab="${a}"]`).boundingBox();
      const to = await page.locator(`[data-window-tab="${c}"]`).boundingBox();
      await page.mouse.move(from.x + 20, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width - 8, to.y + to.height / 2, { steps: 15 });
      await page.mouse.up();
      assert.deepEqual(await order(), [b, c, a]);
      // Dragging is not a click: nothing was shown.
      assert.equal(await page.locator('[data-ui="window"]:visible').count(), 0);
      await page.waitForTimeout(600);
      await page.reload();
      await page.locator(`[data-window-tab="${a}"]`).waitFor();
      assert.deepEqual(await order(), [b, c, a]);
    });

    test("arrastrar el título de una maximizada la baja; se redimensiona por cualquier borde", async () => {
      await page.locator("[data-window-tab]").first().click();
      const win = page.locator('[data-ui="window"][data-focused="true"]');
      await win.waitFor();
      assert.equal(await win.getAttribute("data-maximized"), "true");
      await page.waitForTimeout(400);
      const title = await win.locator('[data-ui="window-title"]').boundingBox();
      await page.mouse.move(title.x + 300, title.y + 18);
      await page.mouse.down();
      await page.mouse.move(title.x + 340, title.y + 130, { steps: 10 });
      await page.mouse.up();
      assert.notEqual(await win.getAttribute("data-maximized"), "true");
      const before = await frame(win);
      assert.ok(before.y > 60 && before.width < title.width);
      // The pointer still holds the title bar.
      const box = await win.boundingBox();
      assert.ok(title.x + 340 > box.x && title.x + 340 < box.x + box.width);

      const edge = await win.locator('[data-edge="w"]').boundingBox();
      await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
      await page.mouse.down();
      await page.mouse.move(edge.x + edge.width / 2 + 60, edge.y + edge.height / 2, { steps: 6 });
      await page.mouse.up();
      const after = await frame(win);
      assert.equal(after.width, before.width - 60);
      assert.equal(after.x, before.x + 60);
      assert.equal(after.height, before.height);
    });

    test("actualizar una ventana y el escritorio traen lo nuevo del servidor", async () => {
      await closeAll();
      await icon(page, "place:personal").dblclick();
      const win = windowOf(page, "Carpeta Personal");
      await icon(win, `doc:${ids.borrador}`).waitFor();
      const add = async (suffix) => {
        const id = `${who.dest}-${suffix}`;
        const [{ revision }] = await query(
          `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
          [who.userId],
        );
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, $4)`,
          [who.userId, id, suffix, Number(revision)],
        );
        return icon(win, `port:${id}`);
      };
      const first = await add("llegada-uno");
      await win.locator('[data-ui="window-refresh"]').click();
      await first.waitFor({ timeout: 8000 });
      const second = await add("llegada-dos");
      await page.locator('[data-ui="show-desktop"]').click();
      const desktop = await page.locator('[data-ui="desktop"]').boundingBox();
      await page.mouse.click(desktop.x + desktop.width - 60, desktop.y + desktop.height - 60, {
        button: "right",
      });
      await page.getByRole("menuitem", { name: "Actualizar", exact: true }).click();
      await page.locator("[data-window-tab]").first().click();
      await second.waitFor({ timeout: 8000 });
    });

    test("el escritorio y las carpetas crean desde «Nuevo»; F2 renombra y cierra el diálogo", async () => {
      const win = windowOf(page, "Carpeta Personal");
      await folderMenu(page, win);
      assert.equal(await page.getByRole("menuitem", { name: "Nota", exact: true }).count(), 0);
      await pickNew(page, "Tabla");
      const doc = page.locator('[data-ui="window"][data-kind="document"]');
      await doc.waitFor();
      const made = await until(
        async () =>
          (
            await query(
              `select id from vault_doc where user_id = $1 and file_name like '%.tabla' and not deleted`,
              [who.userId],
            )
          )[0]?.id,
        "la tabla en el servidor",
      );
      await doc.locator('[data-ui="window-close"]').click();
      await doc.waitFor({ state: "detached" });
      for (const name of ["Presupuesto", "Presupuesto final"]) {
        await icon(win, `doc:${made}`).click();
        await page.keyboard.press("F2");
        const field = page.getByRole("dialog").getByLabel("Nombre", { exact: true });
        await field.fill(name);
        await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
        await field.waitFor({ state: "detached" });
        await icon(win, `doc:${made}`).getByText(name, { exact: false }).waitFor();
      }
    });

    test("al soltar un archivo el aviso de subida desaparece", async () => {
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File(["hola"], "nota-soltada.txt", { type: "text/plain" }));
        const grid = document.querySelector('[data-ui="window"] [data-ui="desktop-grid"]');
        const send = (type, target) =>
          target.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
          );
        // It comes in over the taskbar, then goes to the folder, where it is dropped.
        send("dragenter", document.querySelector('[data-ui="taskbar"]'));
        send("dragover", document.querySelector('[data-ui="taskbar"]'));
        send("dragenter", grid);
        send("dragover", grid);
        send("drop", grid);
      });
      await windowOf(page, "Carpeta Personal").getByText("nota-soltada").first().waitFor();
      await page.waitForTimeout(600);
      assert.equal(await page.getByText(/^Suelta/).count(), 0);
    });

    test("al cerrar sesión y volver a entrar siguen las mismas ventanas", async () => {
      const tabs = await order();
      assert.ok(tabs.length > 0);
      await page.waitForTimeout(600);
      const session = await page.evaluate(() => localStorage.getItem("grafito-auth.bearer-token"));
      await page.evaluate(() => localStorage.removeItem("grafito-auth.bearer-token"));
      const kept = await page.evaluate(
        (id) => localStorage.getItem(`grafito.windows:${id}`),
        who.userId,
      );
      assert.ok(kept && JSON.parse(kept).windows.length === tabs.length, "guardadas");
      await page.evaluate(
        (value) => localStorage.setItem("grafito-auth.bearer-token", value),
        session,
      );
      await page.reload();
      await page.locator(`[data-window-tab="${tabs[0]}"]`).waitFor();
      assert.deepEqual(await order(), tabs);
    });
  });
}
