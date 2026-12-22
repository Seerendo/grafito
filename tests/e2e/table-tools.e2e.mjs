/**
 * What a table offers over its cells: the lists of its last rows and columns stay on the screen,
 * the form takes every kind of column, and its data is summed up in dashboards. In a real browser
 * against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/table-tools.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openDocument,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

for (const engine of engines) {
  describe(`herramientas de una tabla (${engine})`, () => {
    let browser;
    let ana;
    let page;
    let grid;
    let table;

    const made = async (path, body) => {
      const answer = await fetch(`${base}/api/v1${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${ana.api}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(answer.status, 201, `${path}: ${await answer.clone().text()}`);
      return answer.json();
    };

    before(async () => {
      ana = await member("e2etool-ana");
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
      await query(`update "user" set name = $1 where id = $2`, [`Ana Ruiz ${stamp}`, ana.userId]);
      table = (await made("/tables", { title: `Ventas ${stamp}` })).table.id;
      await made(`/tables/${table}/fields`, {
        name: "Zona",
        type: "select",
        choices: ["Norte", "Sur"],
      });
      await made(`/tables/${table}/fields`, { name: "Importe", type: "number" });
      await made(`/tables/${table}/fields`, {
        name: "Etiquetas",
        type: "select",
        multiple: true,
        choices: ["Uno", "Dos", "Tres"],
      });
      await made(`/tables/${table}/fields`, { name: "Nota" });
      await made(`/tables/${table}/fields`, { name: "Personas", type: "user" });
      for (let row = 1; row <= 40; row += 1)
        await made(`/tables/${table}/rows`, {
          cells: { Zona: row % 4 ? "Norte" : "Sur", Importe: row },
        });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      page.setDefaultTimeout(15_000);
      await openDocument(page, table);
      grid = page.locator('[data-ui="table-view"]');
      await grid.getByText("Importe").waitFor();
    });
    after(() => browser?.close());

    /** Whether what is open is whole inside the window. */
    const whole = async (label) => {
      const panel = page.locator("[data-ui=popover]").last();
      await panel.waitFor();
      let box;
      const { width, height } = page.viewportSize();
      await until(
        async () => {
          box = await panel.boundingBox();
          return (
            box &&
            box.height > 40 &&
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= width &&
            box.y + box.height <= height
          );
        },
        `${label} dentro de la pantalla`,
        4000,
      );
      return panel;
    };

    test("en la última fila y columna los desplegables no se cortan", async () => {
      await grid.locator("table").evaluate((element) => {
        element.parentElement.scrollTop = element.parentElement.scrollHeight;
        element.parentElement.scrollLeft = element.parentElement.scrollWidth;
      });
      const last = grid.locator("tbody tr:not([aria-hidden])").last();
      // Only the rows on the screen exist: until the scroll is drawn, the last one is another.
      await last.getByText("40", { exact: true }).waitFor();
      await last.getByText("Elegir usuario…").click();
      const people = await whole("la búsqueda de usuarios");
      await people.getByRole("textbox").fill(stamp);
      await people.getByText(`Ana Ruiz ${stamp}`).click();
      await whole("la búsqueda con resultados");
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/edge.png` });
      await people.getByRole("button", { name: "Listo" }).click();
      await last.getByText(`Ana Ruiz ${stamp}`).waitFor();

      await last.locator("td").nth(3).click();
      const choices = await whole("las opciones");
      await choices.getByRole("option", { name: "Dos" }).click();
      await choices.getByRole("button", { name: "Listo" }).click();
      await last.getByText("Dos").waitFor();

      await grid.locator("thead").getByText("Personas").click();
      const column = await whole("el menú de la columna");
      await column.getByRole("textbox").first().waitFor();
      await page.keyboard.press("Escape");
      await column.waitFor({ state: "detached" });
    });

    test("el panel resume las filas, se guarda y sigue los filtros", async () => {
      const saved = async () =>
        JSON.parse(
          (
            await query(`select layout from data_meta where owner_id = $1 and doc_id = $2`, [
              ana.userId,
              table,
            ])
          )[0]?.layout ?? "{}",
        ).widgets ?? [];
      await grid.getByRole("button", { name: "Panel", exact: true }).click();
      await grid.getByRole("button", { name: "Añadir resumen" }).click();
      const dialog = page.getByRole("dialog");
      // It proposes the sum of the first number by the first selection: 40 rows, 1 to 40.
      await dialog.getByLabel("Columnas").selectOption({ label: "Etiquetas" });
      const total = dialog.locator("tfoot td").last();
      await until(async () => (await total.textContent()) === "820", "la suma total", 5000);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/dash-edit.png` });
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(async () => (await saved()).length === 1, "el resumen guardado", 5000);

      await grid.getByRole("button", { name: "Añadir resumen" }).click();
      await dialog.getByRole("button", { name: "Barras" }).click();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await grid.getByRole("button", { name: "Añadir resumen" }).click();
      await dialog.getByRole("button", { name: "Número" }).click();
      await dialog.getByLabel("Calcular").selectOption({ label: "Promedio" });
      await dialog.getByLabel("Título").fill("Media");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(async () => (await saved()).length === 3, "los tres resúmenes", 5000);

      const board = grid.locator('[data-ui="table-dashboard"]');
      const bars = board.getByRole("region").nth(1);
      // Sur: 4 + 8 + … + 40.
      await bars.getByRole("listitem", { name: "Sur: 220" }).hover();
      await page.getByRole("status").getByText("220").waitFor();
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/dash.png` });
      // Pointing at the chart while it is edited does not change the size of the dialog.
      await bars.getByRole("button", { name: "Editar resumen" }).click();
      const chart = dialog.locator("ul:has(li[tabindex])");
      const size = () =>
        dialog.evaluate((box) =>
          [box.offsetHeight, box.clientWidth, box.scrollHeight, box.scrollWidth].join(),
        );
      const before = await size();
      const at = await chart.boundingBox();
      for (let step = 1; step < 10; step += 1) {
        await page.mouse.move(at.x + (at.width * step) / 10, at.y + (at.height * step) / 10);
        await page.getByRole("status").getByText(/\d/).first().waitFor();
        assert.equal(await size(), before);
      }
      await dialog.getByRole("button", { name: "Cancelar" }).click();

      // The views have their tabs: the right-click menu does not repeat them.
      await board.click({ button: "right", position: { x: 5, y: 5 } });
      await page.getByRole("menuitem", { name: "Exportar CSV" }).waitFor();
      assert.equal(await page.getByRole("menuitem", { name: "Calendario" }).count(), 0);
      await page.keyboard.press("Escape");
      const average = board.getByRole("region", { name: "Media" });
      await average.getByText("20,5").waitFor();
      await grid.getByLabel("Buscar en la tabla").fill("Sur");
      await average.getByText("22", { exact: true }).waitFor();
      await grid.getByLabel("Buscar en la tabla").fill("");

      // Changing the view does not touch it, and it is there when the table is opened again.
      await grid.getByRole("button", { name: "Tabla", exact: true }).click();
      await grid.getByRole("button", { name: "Panel", exact: true }).click();
      await page.reload();
      await openDocument(page, table);
      await board.getByRole("region", { name: "Media" }).getByText("20,5").waitFor();
      assert.equal((await saved()).length, 3);
      await grid.getByRole("button", { name: "Tabla", exact: true }).click();
    });

    test("el formulario admite varios valores y pide lo obligatorio", async () => {
      await grid.getByRole("button", { name: "Formulario" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("li", { hasText: "Nota" }).getByLabel("Obligatoria").check();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(
        async () =>
          (
            await query(`select 1 from data_form where owner_id = $1 and doc_id = $2`, [
              ana.userId,
              table,
            ])
          ).length,
        "el formulario guardado",
        5000,
      );
      await dialog.getByRole("button", { name: "Rellenar" }).click();
      const tags = dialog.getByRole("group", { name: "Etiquetas" });
      await tags.getByRole("checkbox", { name: "Uno" }).check();
      await tags.getByRole("checkbox", { name: "Tres" }).check();
      await dialog.getByRole("button", { name: "Enviar" }).click();
      await dialog.getByText("Falta «Nota».").waitFor();
      await dialog.getByLabel(/^Nota/).fill("Del formulario");
      await dialog.getByRole("button", { name: "Enviar" }).click();
      await dialog.getByText("Enviado. Gracias.").waitFor();
      const [row] = await query(
        `select cells::text as cells from data_row where owner_id = $1 and doc_id = $2 and cells::text like '%Del formulario%'`,
        [ana.userId, table],
      );
      assert.match(row.cells, /\["Uno", ?"Tres"\]/);
    });
  });
}
