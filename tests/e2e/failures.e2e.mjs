/**
 * What does not arrive or is left without focus must not take the rest away: a window whose code
 * is gone after an update, the image dialog of a drawing, and counts of one. In a real browser
 * against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/failures.e2e.mjs
 *
 * Each run creates a fresh "e2efail-" member.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  dismissJobs,
  dropTree,
  engines,
  folderMenu,
  jobEnds,
  member,
  openPlace,
  pickNew,
  playwright,
  query,
  signIn,
} from "./vault-harness.mjs";

const FAST = 10_000;

for (const engine of engines) {
  describe(`fallos contenidos en ${engine}`, { concurrency: false }, () => {
    let browser;
    let who;
    const opened = [];

    const enter = async (setup) => {
      const session = await signIn(browser, who);
      opened.push(session.context);
      session.page.setDefaultTimeout(FAST);
      if (setup) {
        await setup(session);
        await session.page.reload();
        await session.page.locator('[data-ui="taskbar"]').waitFor();
      }
      return session.page;
    };

    before(async () => {
      who = await member("e2efail");
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
    });

    after(async () => {
      for (const context of opened) await context.close().catch(() => undefined);
      await browser?.close();
    });

    test("una ventana cuyo código ya no está falla sola y se recupera recargando", async () => {
      const gone = /\/assets\/CallsScreen-[^/]+\.js/;
      const page = await enter(({ context }) =>
        context.route(gone, (route) => route.fulfill({ status: 404, body: "" })),
      );
      const other = await openPlace(page, "Papelera");
      const win = await openPlace(page, "Videollamadas");
      const failure = win.locator('[data-ui="failure"]');
      await failure.getByText("No se pudo cargar esta parte").waitFor();
      assert.equal(await page.getByText("Failed to fetch").count(), 0);
      assert.ok(await page.locator('[data-ui="taskbar"]').isVisible());
      assert.equal(await other.count(), 1, "the other window stays");

      // Without the server, reloading would lose the desktop: it stays, and says so.
      await page.evaluate(() => (window.__same = true));
      await page.route("**/api/health", (route) => route.abort());
      const reload = failure.getByRole("button", { name: "Recargar la página" });
      await reload.click();
      await failure.getByText("El servidor no responde").waitFor();
      assert.equal(await page.evaluate(() => window.__same), true, "it did not reload");

      await page.unroute("**/api/health");
      await page.context().unroute(gone);
      await Promise.all([page.waitForEvent("load"), reload.click()]);
      await page.locator('[data-ui="taskbar"]').waitFor();
      const again = await openPlace(page, "Videollamadas");
      await again.getByRole("button", { name: "Nueva videollamada" }).waitFor();
    });

    test("Escape cierra Exportar imagen tras cancelar el guardado y tras copiar", async () => {
      const page = await enter(async ({ context }) => {
        if (engine !== "firefox")
          await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await context.addInitScript(() => {
          window.showSaveFilePicker = async () => {
            window.__asked = (window.__asked ?? 0) + 1;
            throw new DOMException("The user aborted a request.", "AbortError");
          };
        });
      });
      await folderMenu(page);
      await pickNew(page, "Dibujo");
      const canvas = page.locator('[data-ui="drawing"] canvas.interactive');
      await canvas.waitFor();
      const box = await canvas.boundingBox();
      await canvas.click({ position: { x: 600, y: 400 } });
      await page.keyboard.press("5");
      await page.mouse.move(box.x + 300, box.y + 250);
      await page.mouse.down();
      await page.mouse.move(box.x + 420, box.y + 330, { steps: 5 });
      await page.mouse.up();
      // The arrow is chosen after it is drawn: its properties are the ones that were in English.
      await page.getByText("Tipo de flecha").first().waitFor();
      assert.equal(await page.getByText("Arrow type").count(), 0);

      const dialog = page.locator(".excalidraw-modal-container .Modal");
      const open = async () => {
        await canvas.click({ position: { x: 600, y: 400 } });
        await page.keyboard.press("Control+Shift+E");
        await dialog.waitFor();
      };
      const lost = () => page.waitForFunction(() => !document.activeElement?.closest(".Modal"));

      await open();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });

      await open();
      await dialog.getByRole("button", { name: "Exportar a PNG" }).click();
      await page.waitForFunction(() => window.__asked === 1);
      // The dialog of the system, that is not here, may take the focus with it.
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });

      await open();
      await dialog.getByRole("button", { name: "Copiar PNG al portapapeles" }).click();
      await lost();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.locator('[data-ui="drawing"]').count(), 1, "the drawing stays open");
    });

    test("una búsqueda sin respuesta no se da por vacía, y la siguiente se hace", async () => {
      const page = await enter();
      const failed = "No se pudo buscar. Comprueba la conexión y vuelve a intentarlo.";
      const calendar = await openPlace(page, "Calendario");
      await calendar.getByRole("button", { name: "Buscar eventos" }).click();
      const events = page.locator('[data-ui="calendar-search"]');
      await events.waitFor();

      await page.route("**/_serverFn/**", (route) => route.abort());
      await events.getByLabel("Buscar eventos").fill("reunión");
      await events.getByText(failed).waitFor();
      assert.equal(await events.getByText("No hay eventos.").count(), 0);
      await page.unroute("**/_serverFn/**");
      await events.getByLabel("Buscar eventos").fill("reunión de");
      await events.getByText("No hay eventos.").waitFor();
      assert.equal(await events.getByText(failed).count(), 0);
      await page.keyboard.press("Escape");
      await calendar.locator('[data-ui="window-close"]').click();

      const chat = await openPlace(page, "Chat");
      const words = chat.getByPlaceholder("Buscar en el chat");
      const hits = chat.locator('[data-ui="chat-hits"]');
      await words.click();
      await page.route("**/_serverFn/**", (route) => route.abort());
      await words.fill("presupuesto");
      await hits.getByText(failed).waitFor();
      await page.unroute("**/_serverFn/**");
      await words.fill("presupuesto de");
      await hits.getByText("Ningún mensaje dice eso.").waitFor();
      assert.equal(await hits.getByText(failed).count(), 0);
    });

    test("lo que no se pudo leer se dice, y se vuelve a pedir", async () => {
      who = await member("e2efail");
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [who.userId]);
      const page = await enter();
      const said = page.getByText("No se pudo leer. Comprueba la conexión y vuelve a intentarlo.");
      const again = page
        .locator('[data-ui="not-read"]')
        .getByRole("button", { name: "Reintentar" });
      // The first time it is read is when it is opened.
      await page.route("**/_serverFn/**", (route) => route.abort());
      const shared = await openPlace(page, "Compartidos conmigo");
      await said.waitFor();
      await page.unroute("**/_serverFn/**");
      await again.click();
      await shared.getByText("Nadie ha compartido nada contigo todavía.").waitFor();
      await shared.locator('[data-ui="window-close"]').click();

      const admin = await openPlace(page, "Administración");
      await admin.getByRole("button", { name: "Seguridad", exact: true }).first().click();
      const clean = admin.getByRole("button", { name: "Limpieza automática", exact: true }).first();
      await clean.waitFor();
      await page.route("**/_serverFn/**", (route) => route.abort());
      await clean.click();
      await said.first().waitFor();
      assert.equal(await said.count(), 2);
      await page.unroute("**/_serverFn/**");
      await again.first().click();
      const form = admin.locator('[data-ui="retention"]');
      await form.waitFor();
      await again.click();
      await said.waitFor({ state: "detached" });

      // What would go is not known: nothing is offered to be confirmed.
      await form.getByLabel("Unidad").selectOption("years");
      await page.route("**/_serverFn/**", (route) => route.abort());
      await form.getByRole("button", { name: "Guardar", exact: true }).click();
      await form.getByText("No se pudo calcular qué se eliminaría.").waitFor();
      assert.equal(await form.locator('[data-ui="retention-confirm"]').count(), 0);
      await page.unroute("**/_serverFn/**");
    });

    test("uno se dice en singular: carga, grafo y tabla", async () => {
      who = await member("e2efail");
      const page = await enter();
      await dropTree(page, who.dest, {
        Una: { folder: { "solo.txt": { file: [5, "aG9sYQo=", "text/plain"] } } },
      });
      await page.getByText("1 de 1 archivo · 1 de 1 carpeta", { exact: true }).waitFor();

      await jobEnds(page);
      await dismissJobs(page);
      await page.keyboard.press("Control+g");
      await page
        .locator('[data-ui="window"][data-focused="true"]')
        .getByText("1 documento · 0 vínculos", { exact: true })
        .waitFor();

      await folderMenu(page);
      await pickNew(page, "Tabla");
      const table = page.locator('[data-ui="table-view"]');
      await table.waitFor();
      await table.getByRole("button", { name: "Nueva fila" }).click();
      await table.getByText("1 fila", { exact: true }).waitFor();
      await table.getByPlaceholder("Buscar en la tabla").fill("nada de esto");
      await table.getByText("0 de 1 fila", { exact: true }).waitFor();
    });
  });
}
