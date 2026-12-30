/**
 * Inventario in the browser: turned on by an administrator, set up by whoever keeps it, moved by
 * two at once, and off and on again with things inside.
 *
 * Against the test stack: node --test tests/e2e/stock.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openAdmin,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

describe("stock", { timeout: 300_000 }, () => {
  const mark = Date.now().toString(36);
  const [org, roleId] = [`e2estock-${mark}`, `e2estock-${mark}`];
  const errors = [];
  let browser;
  let boss;
  let ada;
  let leo;
  let start;
  const pages = {};

  const rowOf = (page, name) => page.locator('[data-ui="stock-items"] li', { hasText: name });
  const tab = (page, name) =>
    page
      .getByRole("navigation", { name: "Inventario" })
      .getByRole("button", { name, exact: true })
      .click();
  const total = async () =>
    Number(
      (
        await query(
          `select coalesce(sum(l.quantity), 0) as n from stock_level l
           join stock_item i on i.id = l.item_id where i.org_id = $1`,
          [org],
        )
      )[0].n,
    );
  /** Fills in a movement of the item that is open, without sending it. */
  const write = async (page, kind, quantity) => {
    await page
      .locator('[data-ui="stock-item"]')
      .getByRole("button", { name: "Movimiento", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Bomba de agua" });
    await dialog.getByLabel("Movimiento", { exact: true }).selectOption({ label: kind });
    await dialog
      .getByLabel(kind === "Recuento" ? "Cantidad contada" : "Cantidad", { exact: true })
      .fill(quantity);
    return dialog;
  };
  const moved = async (page, kind, quantity) => {
    const dialog = await write(page, kind, quantity);
    await dialog.getByRole("button", { name: "Registrar" }).click();
    await dialog.waitFor({ state: "detached" });
  };

  before(async () => {
    start = await query("select enabled from app_plugin where id = 'inventario'");
    await query("update app_plugin set enabled = false where id = 'inventario'");
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    [boss, ada, leo] = [
      await member("e2estock-jefa"),
      await member("e2estock-ada"),
      await member("e2estock-leo"),
    ];
    await query("update app_user_role set role_id = 'admin' where user_id = $1", [boss.userId]);
    await query("insert into app_role (id, name, fixed) values ($1, $1, false)", [roleId]);
    await query(
      `insert into app_role_permission (role_id, permission_key)
       select $1, permission_key from app_role_permission where role_id = 'miembro'
       union select $1, key from app_permission where key like 'stock.%'`,
      [roleId],
    );
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    for (const user of [ada, leo]) {
      await query("update app_user_role set role_id = $2 where user_id = $1", [
        user.userId,
        roleId,
      ]);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        user.userId,
      ]);
    }
    for (const [name, user] of Object.entries({ boss, ada, leo })) {
      pages[name] = (await signIn(browser, user)).page;
      pages[name].on("pageerror", (error) => errors.push(error.message));
    }
  });
  after(async () => {
    await query("update app_plugin set enabled = $1 where id = 'inventario'", [start[0].enabled]);
    await query("delete from stock_item where org_id = $1", [org]);
    await query("delete from stock_place where org_id = $1", [org]);
    await query("delete from app_org where id = $1", [org]);
    await query("update app_user_role set role_id = 'miembro' where role_id = $1", [roleId]);
    await query("delete from app_role where id = $1", [roleId]);
    await browser?.close();
  });

  const inStart = async (page) => {
    await page.goto(`${base}/`);
    await page.locator('[data-ui="start"]').click();
    const menu = page.locator('[data-ui="start-menu"]');
    await menu.waitFor();
    const names = (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
    await page.keyboard.press("Escape");
    return names.includes("Inventario");
  };
  const flip = async (on) => {
    await openAdmin(pages.boss, "Extensiones");
    const row = pages.boss.locator('[data-extension="inventario"]');
    await row.getByRole("switch").click();
    await until(
      async () =>
        (await query("select enabled from app_plugin where id = 'inventario'"))[0].enabled === on,
      `inventario ${on}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 5_500));
  };

  test("nobody has it until it is turned on", async () => {
    assert.equal(await inStart(pages.ada), false);
    await flip(true);
    assert.equal(await inStart(pages.ada), true);
  });

  test("a warehouse, an item and what comes in and goes out", async () => {
    const page = pages.ada;
    await page.goto(`${base}/stock`);
    await page.getByText("Todavía no hay artículos.").waitFor();
    await tab(page, "Almacenes");
    for (const name of ["Central", "Furgoneta"]) {
      await page.getByRole("button", { name: "Nuevo almacén" }).click();
      const dialog = page.getByRole("dialog", { name: "Nuevo almacén" });
      await dialog.getByLabel("Nombre").fill(name);
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.locator('[data-ui="stock-places"]').getByText(name).waitFor();
    }
    await tab(page, "Existencias");
    await page.getByRole("button", { name: "Nuevo artículo" }).click();
    const dialog = page.getByRole("dialog", { name: "Nuevo artículo" });
    await dialog.getByLabel("Código").fill("BM-1");
    await dialog.getByLabel("Nombre").fill("Bomba de agua");
    await dialog.getByLabel("Unidad").fill("ud");
    await dialog.getByLabel("Mínimo").fill("cinco");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await dialog.getByText("Escribe una cantidad, con tres decimales como mucho.").waitFor();
    await dialog.getByLabel("Mínimo").fill("5");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await rowOf(page, "Bomba de agua").getByText("Bajo mínimo").waitFor();
    await rowOf(page, "Bomba de agua").getByRole("button").click();

    await moved(page, "Entrada", "10,5");
    await moved(page, "Traslado", "2");
    const levels = page.locator('[data-ui="stock-levels"]');
    await levels.getByText("Furgoneta").waitFor();
    await levels.getByText("8,5 ud").waitFor();
    assert.equal(await page.locator('[data-ui="stock-moves"] li').count(), 2);
    const dialogOut = await write(page, "Salida", "100");
    await dialogOut.getByRole("button", { name: "Registrar" }).click();
    await dialogOut.getByText("No hay tantas existencias en ese almacén.").waitFor();
    await dialogOut.getByRole("button", { name: "Cancelar" }).click();
    assert.equal(await total(), 10.5);
  });

  test("two take the same at once: one does, and the other one is told", async () => {
    const [{ id }] = await query("select id from stock_item where org_id = $1", [org]);
    const dialogs = [];
    for (const page of [pages.ada, pages.leo]) {
      await page.goto(`${base}/stock?place=${id}`);
      await page.locator('[data-ui="stock-levels"]').waitFor();
      const dialog = await write(page, "Salida", "8,5");
      await dialog.getByLabel("Desde", { exact: true }).selectOption({ label: "Central · 8,5 ud" });
      dialogs.push(dialog);
    }
    await Promise.all(
      dialogs.map((dialog) => dialog.getByRole("button", { name: "Registrar" }).click()),
    );
    await until(async () => (await total()) === 2, "one of the two");
    const refused = "No hay tantas existencias en ese almacén.";
    await until(
      async () =>
        (await Promise.all(dialogs.map((dialog) => dialog.getByText(refused).count()))).reduce(
          (sum, one) => sum + one,
          0,
        ) === 1,
      "the other is told",
    );
    assert.equal(await total(), 2);
  });

  test("the bell says it is low, and opens it", async () => {
    const rows = await query(
      `select user_id from notice where kind = 'stock-low' and user_id in ($1, $2)`,
      [ada.userId, leo.userId],
    );
    assert.equal(rows.length, 1, "whoever did not move it");
    const page = rows[0].user_id === ada.userId ? pages.ada : pages.leo;
    await page.goto(`${base}/`);
    await page.locator('[data-ui="taskbar"]').waitFor();
    await page.locator('[data-ui="bell"]').click();
    await page.getByText("«Bomba de agua» está por debajo de su mínimo").first().click();
    await page.locator('[data-ui="stock-item"]').getByText("BM-1").waitFor();
  });

  test("off, its window is not there; on again, everything is as it was", async () => {
    const was = await query("select id, quantity from stock_move where org_id = $1 order by seq", [
      org,
    ]);
    await flip(false);
    assert.equal(await inStart(pages.ada), false);
    await pages.ada.goto(`${base}/stock`);
    await pages.ada
      .locator('[data-ui="window"][data-focused="true"]')
      .getByText("Esta parte de Grafito está desactivada.")
      .first()
      .waitFor();
    await flip(true);
    await pages.ada.goto(`${base}/`);
    await pages.ada.goto(`${base}/stock`);
    await rowOf(pages.ada, "Bomba de agua").getByText("2 ud").waitFor();
    await tab(pages.ada, "Movimientos");
    await until(
      async () => (await pages.ada.locator('[data-ui="stock-moves"] li').count()) === was.length,
      "every movement",
    );
    assert.deepEqual(
      await query("select id, quantity from stock_move where org_id = $1 order by seq", [org]),
      was,
    );
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
