/**
 * The rows of a table: from a card of the board, the gallery or the calendar to its row, and
 * several rows chosen at once to change, copy, duplicate, export or delete them. Against the
 * local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/table-rows.e2e.mjs
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  base,
  copiedWithoutHttps,
  engines,
  made,
  member,
  openDocument,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const SHOTS = process.env.E2E_SHOTS;

for (const engine of engines) {
  describe(`filas de las tablas (${engine})`, () => {
    let browser;
    let ana;
    let luis;
    let page;
    let id;
    let win;
    const row = (name) => win.locator("tr[data-row]").filter({ hasText: name });
    const box = (name) => row(name).getByRole("checkbox", { name: "Elegir fila" });
    const bar = () => win.locator('[data-ui="table-selection"]');
    const chosen = (text) => bar().getByRole("status").getByText(text, { exact: true }).waitFor();
    const mode = (name) => win.getByTitle(name, { exact: true }).click();
    const item = (label) => page.getByRole("menuitem", { name: label, exact: true });
    const stored = async (field) => {
      const [{ id: fieldId }] = await query(
        `select id from data_field where doc_id = $1 and name = $2`,
        [id, field],
      );
      const rows = await query(
        `select cells from data_row where doc_id = $1 and not deleted order by position`,
        [id],
      );
      return rows.map(
        ({ cells }) => (typeof cells === "string" ? JSON.parse(cells) : cells)[fieldId],
      );
    };
    const find = async (text) => {
      await win.getByPlaceholder("Buscar en la tabla").fill(text);
      await page.waitForTimeout(150);
    };

    before(async () => {
      ana = await member("e2erow-ana");
      luis = await member("e2erow-luis");
      await apiKey(ana);
      id = (await made(ana, "/tables", { title: `Tareas ${stamp}` })).table.id;
      for (const field of [
        { name: "Tarea" },
        { name: "Estado", type: "select", choices: ["Pendiente", "Hecha"] },
        { name: "Día", type: "date" },
        { name: "Horas", type: "number" },
        { name: "Código", type: "identifier" },
      ])
        await made(ana, `/tables/${id}/fields`, field);
      const ids = Object.fromEntries(
        (await query(`select id, name from data_field where doc_id = $1`, [id])).map((field) => [
          field.name,
          field.id,
        ]),
      );
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         select $1, $2, gen_random_uuid()::text, n, jsonb_build_object(
           $3::text, 'Tarea ' || lpad(n::text, 3, '0'),
           $4::text, (array['Hecha','Pendiente'])[1 + n % 2],
           $5::text, n - 1, $6::text, 'C-' || lpad(n::text, 3, '0'))
           || case when n < 3 then jsonb_build_object($7::text, $8::text) else '{}' end, 1, 1, $1
         from generate_series(1, 200) n`,
        [
          ana.userId,
          id,
          ids.Tarea,
          ids.Estado,
          ids.Horas,
          ids.Código,
          ids.Día,
          new Date().toISOString().slice(0, 10),
        ],
      );
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      let context;
      ({ page, context } = await signIn(browser, ana, { unprotected: true }));
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => assert.fail(error.message));
      win = await openDocument(page, id);
      await row("Tarea 001").waitFor();
    });
    after(() => browser?.close());

    test("doble clic en el tablero, la galería y el calendario lleva a la fila", async () => {
      const lands = async (name) => {
        await win.locator("tr[data-row][data-lit]").filter({ hasText: name }).waitFor();
        const place = await row(name).evaluate((element) => {
          const at = element.getBoundingClientRect();
          const view = element.closest(".overflow-auto").getBoundingClientRect();
          return at.top >= view.top && at.bottom <= view.bottom;
        });
        assert.ok(place, `${name} in sight`);
        assert.equal(
          await win.getByTitle("Tabla", { exact: true }).getAttribute("aria-pressed"),
          "true",
        );
      };
      await mode("Tablero");
      await win.locator("article").filter({ hasText: "Tarea 160" }).dblclick();
      await lands("Tarea 160");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/rows-lit.png` });
      await mode("Galería");
      await win.locator("article").filter({ hasText: "Tarea 099" }).dblclick();
      await lands("Tarea 099");
      await mode("Calendario");
      await win.locator("li[data-row]").filter({ hasText: "Tarea 002" }).dblclick();
      await lands("Tarea 002");
      // And with the keyboard.
      await mode("Galería");
      await win.locator("article").filter({ hasText: "Tarea 120" }).focus();
      await page.keyboard.press("Enter");
      await lands("Tarea 120");
      // The light goes out by itself.
      await win.locator("tr[data-lit]").waitFor({ state: "detached" });
    });

    test("se eligen varias con las casillas, con Mayús y con Ctrl", async () => {
      await find("Tarea 00");
      await box("Tarea 002").click();
      await chosen("1 elegida");
      await box("Tarea 006").click({ modifiers: ["Shift"] });
      await chosen("5 elegidas");
      await row("Tarea 009")
        .getByText("Tarea 009")
        .click({ modifiers: ["Control"] });
      await chosen("6 elegidas");
      assert.equal(await win.locator("td input[type=text]").count(), 0, "it does not edit");
      await row("Tarea 003")
        .getByText("Tarea 003")
        .click({ modifiers: ["Control"] });
      await chosen("5 elegidas");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/rows-chosen.png` });
      await box("Tarea 009").focus();
      await page.keyboard.press("Escape");
      await bar().waitFor({ state: "detached" });
    });

    test("un valor para todas, a la vez y con su historial", async () => {
      await box("Tarea 001").click();
      await box("Tarea 003").click({ modifiers: ["Shift"] });
      await bar().getByRole("button", { name: "Cambiar un valor" }).click();
      const dialog = page.getByRole("dialog", { name: "Cambiar un valor" });
      // An identifier is of one row.
      assert.deepEqual(await dialog.locator("select option").allInnerTexts(), [
        "Tarea",
        "Estado",
        "Día",
        "Horas",
      ]);
      await dialog.locator("select").selectOption({ label: "Horas" });
      await dialog.locator('[data-ui="set-value"] td').click();
      await dialog.locator('[data-ui="set-value"] input').fill("77");
      await page.keyboard.press("Enter");
      await dialog.locator('[data-ui="set-value"]').getByText("77").waitFor();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(
        async () => {
          const hours = await stored("Horas");
          return hours.slice(0, 3).every((value) => value === 77) && hours[3] === 3;
        },
        "guardadas",
        10_000,
      );
      // An option, chosen in the same list as in the table.
      await bar().getByRole("button", { name: "Cambiar un valor" }).click();
      await dialog.locator("select").selectOption({ label: "Estado" });
      await dialog.locator('[data-ui="set-value"] td').click();
      await page.getByRole("option", { name: "Hecha" }).click();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/rows-value.png` });
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(
        async () => (await stored("Estado")).slice(0, 3).every((value) => value === "Hecha"),
        "el estado",
        10_000,
      );
      const [{ n }] = await query(
        `select count(*)::int as n from data_row_history where doc_id = $1 and kind = 'update'`,
        [id],
      );
      assert.equal(n, 5, "one line for each row that did change");
    });

    test("se copian, se exportan y se duplican solo las elegidas", async () => {
      await chosen("3 elegidas");
      await bar().getByRole("button", { name: "Copiar" }).click();
      await win.getByText("Copiadas 3 filas.", { exact: false }).waitFor();
      const text = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(text.split("\n").length, 3);
      assert.match(text, /^Tarea 001\tHecha\t[^\t]+\t77\tC-001$/m);
      const copy = () => bar().getByRole("button", { name: "Copiar" }).click();
      assert.equal(await copiedWithoutHttps(page, copy), text, "also without HTTPS");
      const saving = page.waitForEvent("download");
      await bar().getByRole("button", { name: "Exportar CSV" }).click();
      const csv = await readFile(await (await saving).path(), "utf8");
      assert.equal(csv.trim().split(/\r?\n/).length, 4);
      await bar().getByRole("button", { name: "Duplicar" }).click();
      await until(async () => (await stored("Tarea")).length === 203, "duplicadas", 10_000);
      assert.deepEqual((await stored("Tarea")).slice(-3), ["Tarea 001", "Tarea 002", "Tarea 003"]);
      assert.deepEqual((await stored("Código")).slice(-3), [undefined, undefined, undefined]);
      await chosen("3 elegidas");
    });

    test("el menú de una fila es de esa, o de todas si está elegida", async () => {
      await row("Tarea 005").getByText("Tarea 005").click({ button: "right" });
      await item("Borrar 1 fila").waitFor();
      await chosen("1 elegida");
      await page.keyboard.press("Escape");
      await box("Tarea 008").click({ modifiers: ["Shift"] });
      await row("Tarea 007").getByText("Tarea 007").click({ button: "right" });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/rows-menu.png` });
      await item("Borrar 4 filas").click();
      await page.getByRole("dialog").getByRole("button", { name: "Borrar" }).click();
      await until(async () => (await stored("Tarea")).length === 199, "borradas", 10_000);
      await bar().waitFor({ state: "detached" });
    });

    test("en el tablero, una tarjeta de las elegidas se lleva a las demás", async () => {
      await find("Tarea 01");
      await mode("Tablero");
      const lane = (name) =>
        win.locator("section").filter({ has: page.getByText(name, { exact: true }) });
      const card = (name) => win.locator("article").filter({ hasText: name });
      await card("Tarea 011").click({ modifiers: ["Control"] });
      await card("Tarea 013").click({ modifiers: ["Control"] });
      await chosen("2 elegidas");
      await card("Tarea 013").dragTo(lane("Hecha").last());
      await until(
        async () => {
          const [names, states] = [await stored("Tarea"), await stored("Estado")];
          return ["Tarea 011", "Tarea 013"].every(
            (name) => states[names.indexOf(name)] === "Hecha",
          );
        },
        "las dos",
        10_000,
      );
      await page.keyboard.press("Escape");
      await mode("Tabla");
    });

    test("quien solo lee elige para copiar y exportar, y no cambia nada", async () => {
      const share = randomUUID();
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'document', $3, 'Tareas', 'shared', 'read')`,
        [share, ana.userId, id],
      );
      await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
        share,
        luis.userId,
        Date.now(),
      ]);
      const { page: his } = await signIn(browser, luis, { unprotected: true });
      his.setDefaultTimeout(10_000);
      await his.goto(`${base}/shared/${share}`);
      await his.locator("tr[data-row]").first().getByRole("checkbox").first().click();
      const tools = his.locator('[data-ui="table-selection"]');
      await tools.getByRole("button", { name: "Copiar" }).waitFor();
      for (const name of ["Cambiar un valor", "Duplicar", "Borrar 1 fila"])
        assert.equal(await tools.getByRole("button", { name }).count(), 0, name);
      await his.context().close();
    });
  });
}
