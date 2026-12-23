/**
 * Moving the columns of a table, and moving and resizing the charts of its dashboard, by hand and
 * over MCP, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/table-move.e2e.mjs
 *
 * E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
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
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;

for (const engine of engines) {
  describe(`mover columnas y gráficos (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let grid;
    let table;
    const columns = async () =>
      (
        await query(
          `select name from data_field where owner_id = $1 and doc_id = $2 order by position`,
          [ana.userId, table],
        )
      )
        .map((row) => row.name)
        .join(",");
    const widgets = async () =>
      JSON.parse(
        (
          await query(`select layout from data_meta where owner_id = $1 and doc_id = $2`, [
            ana.userId,
            table,
          ])
        )[0]?.layout ?? "{}",
      ).widgets ?? [];
    const titles = async () => (await widgets()).map((widget) => widget.title).join(",");
    const shown = () => grid.locator("thead th[data-field]").allInnerTexts();
    const card = (name) => grid.locator("[data-widget]").filter({ hasText: name });
    /** From the middle of one thing to a point of another, as a hand does. */
    const drag = async (from, to, at) => {
      const [a, b] = [await from.boundingBox(), await to.boundingBox()];
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2, { steps: 2 });
      await page.mouse.move(b.x + b.width * at, b.y + b.height / 2, { steps: 6 });
      await page.mouse.up();
    };

    before(async () => {
      ana = await member("e2emov-ana");
      await apiKey(ana);
      table = (await made(ana, "/tables", { title: `Orden ${stamp}` })).table.id;
      await made(ana, `/tables/${table}/fields`, {
        name: "Zona",
        type: "select",
        choices: ["Norte", "Sur", "Este"],
      });
      await made(ana, `/tables/${table}/fields`, { name: "Importe", type: "number" });
      await made(ana, `/tables/${table}/fields`, { name: "Fecha", type: "date" });
      await made(ana, `/tables/${table}/fields`, { name: "Nota" });
      for (let row = 1; row <= 12; row += 1)
        await made(ana, `/tables/${table}/rows`, {
          cells: {
            Zona: ["Norte", "Sur", "Este"][row % 3],
            Importe: row * 100,
            Fecha: `2026-${String(row).padStart(2, "0")}-05`,
          },
        });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      await page.setViewportSize({ width: 1500, height: 900 });
      page.setDefaultTimeout(FAST);
      page.on("pageerror", (error) => assert.fail(error.message));
      await openDocument(page, table);
      grid = page.locator('[data-ui="table-view"]');
      await grid.locator("thead th[data-field]").nth(3).waitFor();
    });
    after(() => browser?.close());

    test("una columna se arrastra; con el teclado, Alt y las flechas", async () => {
      const head = (name) =>
        grid.locator("thead th[data-field]").filter({ hasText: name }).getByRole("button").first();
      await drag(head("Nota"), head("Zona"), 0.2);
      await until(
        async () => (await columns()) === "Nota,Zona,Importe,Fecha",
        "al principio",
        FAST,
      );
      assert.match((await shown())[0], /Nota/);
      // The click that ends the drag does not open the menu; a plain one does.
      const menu = page.getByRole("button", { name: "Borrar la columna" });
      assert.equal(await menu.count(), 0);
      await head("Nota").click();
      await menu.waitFor();
      assert.equal(await page.getByRole("button", { name: /^Mover a la/ }).count(), 0);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await head("Nota").press("Alt+ArrowRight");
      await until(async () => (await columns()) === "Zona,Nota,Importe,Fecha", "un sitio", FAST);
      // Escape while dragging leaves it.
      const [a, b] = [await head("Zona").boundingBox(), await head("Fecha").boundingBox()];
      await page.mouse.move(a.x + 20, a.y + 10);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width - 5, b.y + 10, { steps: 4 });
      // What is held follows the pointer.
      await page.locator('[data-ui="column-held"]').getByText("Zona").waitFor();
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert.match((await shown())[0], /Zona/);
    });

    test("con el dedo: primero se deja encima, y si no, la tabla se desplaza", async () => {
      const finger = await page.context().newCDPSession(page);
      const touch = (type, x, y) =>
        finger.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: type === "touchEnd" ? [] : [{ x, y }],
        });
      await finger.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      const at = async (name, part) => {
        const box = await grid
          .locator("thead th[data-field]")
          .filter({ hasText: name })
          .boundingBox();
        return [box.x + box.width * part, box.y + box.height / 2];
      };
      const slide = async (wait) => {
        const [[x, y], [to]] = [await at("Nota", 0.5), await at("Fecha", 0.8)];
        await touch("touchStart", x, y);
        await new Promise((resolve) => setTimeout(resolve, wait));
        for (let step = 1; step <= 6; step += 1)
          await touch("touchMove", x + ((to - x) * step) / 6, y);
        await touch("touchEnd");
      };
      await slide(0);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await columns(), "Zona,Nota,Importe,Fecha", "sin esperar no se mueve");
      await slide(600);
      await until(async () => (await columns()) === "Zona,Importe,Fecha,Nota", "movida", FAST);
      await finger.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await finger.detach();
    });

    test("por MCP: columnas y gráficos, su orden y su tamaño", async () => {
      let answer = await mcpTool(ana, "move_table_column", {
        table,
        column: "nota",
        after: "Fecha",
      });
      assert.deepEqual(answer.data.columns, ["Zona", "Importe", "Fecha", "Nota"]);
      answer = await mcpTool(ana, "move_table_column", { table, column: "Nota", position: 1 });
      assert.equal(answer.data.columns[0], "Nota");
      answer = await mcpTool(ana, "move_table_column", { table, column: "Nada", position: 1 });
      assert.equal(answer.error, true);

      for (const chart of [
        { title: "Uno", kind: "bars", group_by: "Zona", value: "Importe" },
        { title: "Dos", kind: "line", group_by: "Fecha", value: "Importe", width: 2, height: 5 },
        { title: "Tres", kind: "number", value: "Importe" },
      ]) {
        answer = await mcpTool(ana, "save_table_chart", { table, ...chart });
        assert.equal(answer.error, false, JSON.stringify(answer.data));
      }
      assert.equal(answer.data.chart.calculate, "sum");
      answer = await mcpTool(ana, "save_table_chart", {
        table,
        title: "Mal",
        kind: "line",
        group_by: "Zona",
      });
      assert.match(answer.data.error, /fecha/);
      answer = await mcpTool(ana, "save_table_chart", { table, chart: "Uno", width: 3 });
      assert.equal(answer.data.chart.width, 3);
      assert.equal(answer.data.chart.group_by, "Zona");
      answer = await mcpTool(ana, "move_table_chart", { table, chart: "Tres", position: 1 });
      assert.deepEqual(
        answer.data.charts.map((chart) => chart.title),
        ["Tres", "Uno", "Dos"],
      );
      answer = await mcpTool(ana, "list_table_charts", { table });
      assert.deepEqual(
        answer.data.charts.map((chart) => [chart.title, chart.width, chart.height]),
        [
          ["Tres", 1, "auto"],
          ["Uno", 3, "auto"],
          ["Dos", 2, 5],
        ],
      );
      await mcpTool(ana, "save_table_chart", { table, title: "Sobra", kind: "number" });
      await mcpTool(ana, "remove_table_chart", { table, chart: "Sobra" });
      assert.equal(await titles(), "Tres,Uno,Dos");
    });

    test("un gráfico se arrastra y cambia de tamaño, también con las flechas", async () => {
      await page.reload();
      await openDocument(page, table);
      await grid.getByRole("button", { name: "Panel", exact: true }).click();
      await card("Dos").locator("svg[role=img]").waitFor();
      // As tall as it was told: 5 steps of 64.
      assert.equal((await card("Dos").boundingBox()).height, 320);
      await drag(card("Dos").locator('[data-ui="widget-grip"]'), card("Tres"), 0.2);
      await until(async () => (await titles()) === "Dos,Tres,Uno", "arrastrado", FAST);
      await card("Dos").locator('[data-ui="widget-grip"]').press("ArrowRight");
      await until(async () => (await titles()) === "Tres,Dos,Uno", "con la flecha", FAST);

      const size = async (name) => {
        const widget = (await widgets()).find((item) => item.title === name);
        return [widget.wide, widget.tall].join();
      };
      const corner = card("Tres").locator('[data-ui="widget-size"]');
      const [box, whole] = [await corner.boundingBox(), await card("Tres").boundingBox()];
      await page.mouse.move(box.x + 10, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(box.x + 10 + whole.width, box.y + 10, { steps: 5 });
      await page.mouse.move(box.x + 10 + whole.width, whole.y + 256, { steps: 5 });
      await page.mouse.up();
      await until(async () => (await size("Tres")) === "2,4", "dos columnas y cuatro pasos", FAST);
      await corner.press("ArrowLeft");
      await until(async () => (await size("Tres")) === "1,4", "con la flecha", FAST);
      await corner.dblclick();
      await until(async () => (await size("Tres")) === ",", "el tamaño de siempre", FAST);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/move-wide.png` });
    });

    test("en un teléfono van uno debajo de otro y nada se sale", async () => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.reload();
      await openDocument(page, table);
      await card("Uno").waitFor();
      const boxes = [];
      for (const name of ["Tres", "Dos", "Uno"]) boxes.push(await card(name).boundingBox());
      for (const box of boxes) {
        assert.equal(box.x, boxes[0].x);
        assert.ok(box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
      }
      assert.ok(boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y);
      const scroller = grid.locator('[data-ui="table-dashboard"]');
      assert.ok(await scroller.evaluate((node) => node.scrollWidth <= node.clientWidth));
      // Its width for wide windows is kept.
      assert.equal((await widgets()).find((item) => item.title === "Uno").wide, 3);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/move-phone.png` });
    });
  });
}
