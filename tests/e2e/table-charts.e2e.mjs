/**
 * Every chart of a table's dashboard, and the table exported to PDF with the charts and columns
 * that are chosen, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/table-charts.e2e.mjs
 *
 * E2E_SHOTS: a folder for screenshots and the PDFs.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  apiKey,
  engines,
  made,
  mcpTool,
  member,
  openDocument,
  playwright,
  query,
  signIn,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
const ROWS = 3000;

for (const engine of engines) {
  describe(`gráficos y PDF de una tabla (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let grid;
    let table;
    const card = (name) => grid.locator("[data-widget]").filter({ hasText: name });
    const chart = async (args) => {
      const answer = await mcpTool(ana, "save_table_chart", { table, ...args });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
    };
    /** Export with what is ticked, and read it. */
    const exported = async (name) => {
      const waiting = page.waitForEvent("download", { timeout: 60_000 });
      await page.locator('[data-ui="table-pdf"]').getByRole("button", { name: "Exportar" }).click();
      const file = await waiting;
      const path = process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS}/${name}.pdf` : null;
      if (path) await file.saveAs(path);
      const data = new Uint8Array(await readFile(path ?? (await file.path())));
      const pdf = await getDocument({ data }).promise;
      const pages = [];
      for (let index = 1; index <= pdf.numPages; index += 1) {
        const sheet = await pdf.getPage(index);
        const { items } = await sheet.getTextContent();
        pages.push({ text: items.map((item) => item.str).join("|"), view: sheet.view });
      }
      return { file: file.suggestedFilename(), pages };
    };

    before(async () => {
      ana = await member("e2echa-ana");
      await apiKey(ana);
      table = (await made(ana, "/tables", { title: `Ventas ${stamp}` })).table.id;
      for (const field of [
        { name: "Producto" },
        { name: "Zona", type: "select", choices: ["Norte", "Sur", "Este", "Oeste"] },
        { name: "Fecha", type: "date" },
        { name: "Unidades", type: "number" },
        { name: "Importe", type: "number" },
      ])
        await made(ana, `/tables/${table}/fields`, field);
      const ids = Object.fromEntries(
        (
          await query(`select id, name from data_field where owner_id = $1 and doc_id = $2`, [
            ana.userId,
            table,
          ])
        ).map((row) => [row.name, row.id]),
      );
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         select $1, $2, gen_random_uuid()::text, n, jsonb_build_object(
           $3::text, 'Producto ' || (n % 12),
           $4::text, (array['Norte','Sur','Este','Oeste'])[1 + (n / 7) % 4],
           $5::text, to_char(date '2026-01-01' + (n % 360), 'YYYY-MM-DD'),
           $6::text, n % 50, $7::text, (n % 50) * 12 + n % 97), 1, 1, $1
         from generate_series(1, ${ROWS}) n`,
        [ana.userId, table, ids.Producto, ids.Zona, ids.Fecha, ids.Unidades, ids.Importe],
      );
      await made(ana, `/tables/${table}/rows`, {
        cells: { Producto: "Матрёшка ñandú", Zona: "Sur", Unidades: 5 },
      });
      await chart({
        title: "Por producto",
        kind: "columns",
        group_by: "Producto",
        split_by: "Zona",
        value: "Importe",
        width: 2,
      });
      await chart({ title: "En el año", kind: "area", group_by: "Fecha", value: "Importe" });
      await chart({ title: "Reparto", kind: "donut", group_by: "Zona", value: "Importe" });
      await chart({
        title: "Cruce",
        kind: "heat",
        group_by: "Producto",
        split_by: "Zona",
        value: "Unidades",
        calculate: "avg",
      });
      await chart({ title: "Relación", kind: "scatter", group_by: "Unidades", value: "Importe" });
      await chart({ title: "Filas", kind: "number" });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      await page.setViewportSize({ width: 1500, height: 1000 });
      page.setDefaultTimeout(FAST);
      page.on("pageerror", (error) => assert.fail(error.message));
      await openDocument(page, table);
      grid = page.locator('[data-ui="table-view"]');
      await grid.getByRole("button", { name: "Panel", exact: true }).click();
    });
    after(() => browser?.close());

    test("cada gráfico dice lo suyo al señalarlo, y se ve como tabla", async () => {
      const tip = page.getByRole("status");
      const point = async (where) => {
        await where.hover();
        await tip.getByText(/\d/).first().waitFor();
      };
      await point(card("Por producto").getByRole("img", { name: /^Producto 3: / }));
      assert.match(await tip.innerText(), /Producto 3[\s\S]*Norte/);
      await point(card("En el año").locator("svg[role=img]"));
      await point(card("Reparto").locator("svg[role=img] path").first());
      assert.match(await tip.innerText(), /%/);
      assert.equal(await card("Reparto").getByRole("listitem").count(), 4 + 0);
      assert.equal(await card("Cruce").locator("tbody td").count(), 13 * 4);
      // Of 3,000 rows no more than 2,000 points are drawn, and it says so.
      await card("Relación").getByText("Se ven 2000 de 3000 puntos").waitFor();
      const dots = card("Relación").locator("svg[role=img]");
      const box = await dots.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tip.getByText(/Producto/).waitFor();
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/charts.png` });
      await card("Reparto").getByRole("button", { name: "Ver como tabla" }).click();
      assert.equal(await card("Reparto").locator("tbody tr").count(), 4);
      await card("Reparto").getByRole("button", { name: "Ver como tabla" }).click();
      await page.emulateMedia({ colorScheme: "light" });
    });

    test("el editor propone lo que cada gráfico necesita", async () => {
      await grid.getByRole("button", { name: "Añadir resumen" }).click();
      const dialog = page.getByRole("dialog");
      // First they are chosen by what they look like, with nothing of the table in them.
      const gallery = dialog.locator('[data-ui="chart-gallery"]');
      assert.equal(await gallery.getByRole("button").count(), 15);
      assert.equal(await gallery.getByRole("button").first().locator("svg rect").count(), 16);
      assert.doesNotMatch(await gallery.innerText(), /Producto|Norte|Importe/);
      assert.equal(await dialog.getByLabel("Agrupar por").count(), 0);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/gallery-charts.png` });
      const change = async (name) => {
        await dialog.getByRole("button", { name: "Cambiar de gráfico" }).click();
        await dialog.getByRole("button", { name, exact: true }).click();
      };
      await dialog.getByRole("button", { name: "Dispersión" }).click();
      assert.equal(await dialog.getByLabel("Calcular").count(), 0);
      assert.notEqual(
        await dialog.getByLabel("Eje horizontal").inputValue(),
        await dialog.getByLabel("Eje vertical").inputValue(),
      );
      await dialog.locator("svg[role=img] circle").first().waitFor();
      await change("Mapa de calor");
      await dialog.getByLabel("Agrupar por").selectOption({ label: "Zona" });
      await dialog.getByLabel("Columnas").selectOption({ label: "Ninguna" });
      await dialog.getByText("Elige qué va en las columnas del mapa.").waitFor();
      await change("Área");
      await dialog.locator("svg[role=img]").waitFor();
      await dialog.getByRole("button", { name: "Cancelar" }).click();
    });

    test("el PDF lleva los gráficos y las columnas elegidos", async () => {
      await grid.getByRole("button", { name: "Exportar PDF" }).click();
      const dialog = page.locator('[data-ui="table-pdf"]');
      // Only the charts to begin with.
      let made = await exported("panel");
      assert.equal(made.file, `Ventas ${stamp}.pdf`);
      assert.ok(made.pages.length <= 3, `${made.pages.length} pages`);
      assert.match(made.pages[0].text, new RegExp(`Ventas ${stamp}`));
      assert.doesNotMatch(made.pages.map((one) => one.text).join(), /Producto/);

      await grid.getByRole("button", { name: "Exportar PDF" }).click();
      const charts = dialog.getByRole("group", { name: "Gráficos del panel" });
      await charts.getByRole("button", { name: "Quitar todos" }).click();
      const columns = dialog.getByRole("group", { name: "Columnas de la tabla" });
      await columns.getByLabel("Producto").check();
      await columns.getByLabel("Importe").check();
      await dialog.getByLabel("Hoja").selectOption({ label: "Horizontal" });
      const start = Date.now();
      made = await exported("filas");
      const all = made.pages.map((one) => one.text).join("|");
      assert.ok(made.pages[0].view[2] > made.pages[0].view[3], "landscape");
      assert.equal(all.match(/Producto \d/g).length, ROWS);
      assert.doesNotMatch(all, /Norte|Unidades/);
      // The heading is on every page, and an alphabet the fonts lack is drawn.
      assert.ok(made.pages.every((one) => /Importe/.test(one.text)));
      assert.doesNotMatch(all, /ñandú/);
      assert.ok(Date.now() - start < 30_000);
    });
  });
}
