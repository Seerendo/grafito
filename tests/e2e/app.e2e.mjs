/**
 * Applications on the data of tables: designed by hand and over MCP, gone through and filtered,
 * shared and copied, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/app.e2e.mjs
 *
 * E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  base,
  destination,
  engines,
  iconOf,
  made,
  mcpTool,
  member,
  openDocument,
  pickNew,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
/** As many as a table holds. */
const ROWS = 20_000;

for (const engine of engines) {
  describe(`aplicaciones (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let sales;
    let goals;
    let secret;
    let app;
    const shareId = `e2eapp-${stamp}`;
    const mcp = async (name, args) => {
      const answer = await mcpTool(ana, name, args);
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      return answer.data;
    };
    const table = async (title, fields, folder) => {
      const id = (await made(ana, "/tables", { title, ...(folder ? { portfolioId: folder } : {}) }))
        .table.id;
      for (const field of fields) await made(ana, `/tables/${id}/fields`, field);
      const rows = await query(
        `select id, name from data_field where owner_id = $1 and doc_id = $2`,
        [ana.userId, id],
      );
      return { id, title, of: Object.fromEntries(rows.map((row) => [row.name, row.id])) };
    };
    const zones = { name: "Zona", type: "select", choices: ["Norte", "Sur", "Este", "Oeste"] };
    const view = (where = page) => where.locator('[data-ui="app-view"]').last();
    const card = (name, where = page) =>
      view(where).locator("[data-widget]").filter({ hasText: name });
    const shot = async (name, where = page) => {
      if (process.env.E2E_SHOTS)
        await where.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
    };
    const design = async (docId = app) =>
      JSON.parse(
        (await query(`select layout from data_meta where doc_id = $1`, [docId]))[0].layout,
      );

    before(async () => {
      ana = await destination(await member("e2eapp-ana"));
      await apiKey(ana);
      sales = await table(
        `Ventas ${stamp}`,
        [
          { name: "Producto" },
          zones,
          { name: "Fecha", type: "date" },
          { name: "Importe", type: "number" },
          { name: "Notas" },
        ],
        ana.dest,
      );
      goals = await table(
        `Metas ${stamp}`,
        [{ name: "Mes" }, zones, { name: "Meta", type: "number" }],
        ana.dest,
      );
      // Outside the folder that is shared.
      secret = await table(`Nóminas ${stamp}`, [{ name: "Sueldo", type: "number" }]);
      const { of } = sales;
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         select $1, $2, gen_random_uuid()::text, n, jsonb_build_object(
           $3::text, 'Producto ' || (n % 12),
           $4::text, (array['Norte','Sur','Este','Oeste'])[1 + (n / 7) % 4],
           $5::text, to_char(date '2026-01-01' + (n % 360), 'YYYY-MM-DD'),
           $6::text, n % 100, $7::text, repeat('nota larga ', 30)), 1, 1, $1
         from generate_series(1, ${ROWS}) n`,
        [ana.userId, sales.id, of.Producto, of.Zona, of.Fecha, of.Importe, of.Notas],
      );
      for (const [index, zone] of zones.choices.entries())
        await made(ana, `/tables/${goals.id}/rows`, {
          cells: { Mes: "enero", Zona: zone, Meta: (index + 1) * 1000 },
        });
      await made(ana, `/tables/${secret.id}/rows`, { cells: { Sueldo: 918273645 } });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      await page.setViewportSize({ width: 1500, height: 950 });
      page.setDefaultTimeout(FAST);
      page.on("pageerror", (error) => assert.fail(error.message));
    });
    after(() => browser?.close());

    test("se crea y se diseña a mano", async () => {
      const folder = await showFolder(page, ana.dest);
      const box = await folder.locator('[data-ui="desktop-grid"]').boundingBox();
      await folder
        .locator('[data-ui="desktop-grid"]')
        .click({ button: "right", position: { x: box.width - 40, y: box.height - 40 } });
      await pickNew(page, "Aplicación");
      await view().getByRole("button", { name: "Empezar" }).click();
      const [doc] = await until(
        async () => {
          const rows = await query(
            `select id from vault_doc where user_id = $1 and file_name ilike '%.aplicacion' and not deleted
             order by created_at desc limit 1`,
            [ana.userId],
          );
          return rows.length ? rows : null;
        },
        "la aplicación",
        FAST,
      );
      app = doc.id;
      const tools = view().getByRole("toolbar", { name: "Añadir a la página" });
      // Several tables at once, before anything uses them.
      await tools.getByRole("button", { name: "Elegir tablas" }).click();
      const picking = page.getByRole("dialog", { name: "Tablas de la aplicación" });
      for (const { title } of [sales, goals])
        await picking.getByRole("checkbox", { name: title }).check();
      await shot("app-tables");
      await picking.getByRole("button", { name: "Guardar" }).click();
      const chosen = tools.getByRole("group", { name: "Tablas de la aplicación" });
      await chosen.getByText(sales.title).waitFor();
      await chosen.getByText(goals.title).waitFor();
      await until(async () => (await design()).tables.length === 2, "las dos tablas", FAST);

      await tools.getByRole("button", { name: "Gráfico" }).click();
      let dialog = page.getByRole("dialog");
      // Another table, and back, without choosing the chart again.
      assert.equal(await dialog.locator("select").first().inputValue(), sales.id);
      await dialog.getByRole("button", { name: "Columnas", exact: true }).click();
      await dialog.locator("select").first().selectOption(goals.id);
      await dialog
        .getByLabel("De la columna")
        .locator("option", { hasText: "Meta" })
        .waitFor({ state: "attached" });
      await dialog.locator("select").first().selectOption(sales.id);
      await dialog
        .getByLabel("De la columna")
        .locator("option", { hasText: "Importe" })
        .waitFor({ state: "attached" });
      await dialog.getByLabel("Agrupar por").selectOption({ label: "Zona" });
      await dialog.getByRole("img", { name: /^Norte/ }).waitFor();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await card("Suma de Importe · Zona")
        .getByRole("img", { name: /^Norte/ })
        .waitFor();

      await tools.getByRole("button", { name: "Lista" }).click();
      dialog = page.getByRole("dialog");
      await dialog.getByLabel("Notas").uncheck();
      await dialog.getByLabel("Título").fill("Detalle");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await card("Detalle").getByText("50 de 20000 filas").waitFor();

      await tools.getByRole("button", { name: "Texto" }).click();
      dialog = page.getByRole("dialog");
      // Nothing to know by heart: a bar of buttons, and the text as it will look.
      assert.doesNotMatch(await dialog.innerText(), /[#*]/);
      const bar = dialog.getByRole("toolbar", { name: "Formato del texto" });
      const press = (name) => bar.getByRole("button", { name, exact: true }).click();
      await bar.getByLabel("Estilo").selectOption("h1");
      await page.keyboard.type("Resumen");
      await page.keyboard.press("Enter");
      await bar.getByLabel("Estilo").selectOption("p");
      await page.keyboard.type("Con ");
      await press("Negrita");
      await page.keyboard.type("todo");
      await press("Negrita");
      await page.keyboard.type(" el ");
      await press("Color del texto");
      await press("Naranja");
      await page.keyboard.type("año 2 * 3 * 4");
      await page.keyboard.press("Enter");
      await press("Lista con puntos");
      await page.keyboard.type("uno");
      await page.keyboard.press("Enter");
      await page.keyboard.type("dos");
      await shot("app-text");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await view().getByRole("heading", { name: "Resumen" }).waitFor();
      await view().locator("strong", { hasText: "todo" }).waitFor();

      await tools.getByRole("button", { name: "Filtro", exact: true }).click();
      await page.getByRole("dialog").getByLabel("Columna").selectOption({ label: "Zona" });
      await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();

      const name = view().getByLabel("Nombre de la página");
      await name.fill("Inicio");
      await name.press("Enter");
      await view().getByRole("button", { name: "Añadir página" }).click();
      await view().getByRole("button", { name: "Página 2" }).waitFor();
      assert.ok(await tools.getByRole("button", { name: "Botón" }).isEnabled());
      await tools.getByRole("button", { name: "Botón" }).click();
      await page.getByRole("dialog").getByLabel("Página").selectOption({ label: "Inicio" });
      await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
      await shot("app-design");
      await view().getByRole("button", { name: "Listo" }).click();
      await card("Inicio").getByRole("button", { name: "Inicio" }).click();
      await view().getByRole("heading", { name: "Resumen" }).waitFor();
      const saved = await until(
        async () => {
          const now = await design();
          return now.pages.length === 2 && now.pages[1].items.length === 1 ? now : null;
        },
        "guardada",
        FAST,
      );
      assert.equal(saved.pages[0].name, "Inicio");
      assert.deepEqual(
        saved.pages[0].items.map((item) => item.type),
        ["chart", "list", "text"],
      );
      const { blocks } = saved.pages[0].items[2];
      assert.deepEqual(
        blocks.map((block) => block.style),
        ["h1", "p", "ul", "ul"],
      );
      assert.deepEqual(blocks[1].runs, [
        { text: "Con " },
        { text: "todo", bold: true },
        { text: " el " },
        { text: "año 2 * 3 * 4", color: 2 },
      ]);
    });

    test("en el lienzo todo se arrastra a donde se quiera", async () => {
      await view().getByRole("button", { name: "Diseñar" }).click();
      const spots = async () =>
        Object.fromEntries((await design()).pages[0].items.map((item) => [item.type, item.spot]));
      const first = await spots();
      // Nothing new covers what there was.
      assert.deepEqual([first.chart.x, first.chart.y, first.list.x], [0, 0, 24]);
      const canvas = view().locator('[data-ui="app-canvas"]');
      const text = canvas.getByRole("button", { name: "Mover «Resumen»" });
      const pull = async (from, dx, dy) => {
        const box = await from.boundingBox();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        return { drop: () => page.mouse.up() };
      };
      // Away from the edges, where dragging goes on scrolling.
      await text.evaluate((node) => node.scrollIntoView({ block: "center" }));
      const column = (await canvas.boundingBox()).width / 48;
      await (await pull(text, column * 7, -32)).drop();
      await until(
        async () => {
          const { text: now } = await spots();
          return now.x === first.text.x + 7 && now.y === first.text.y - 2 && now.w === first.text.w;
        },
        "movido",
        FAST,
      );
      // Its size, by a corner; the opposite one stays.
      await (await pull(card("Resumen").locator('[data-side="1,1"]'), column * -4, 48)).drop();
      await until(
        async () => {
          const { text: now } = await spots();
          return (
            now.w === first.text.w - 4 && now.h === first.text.h + 3 && now.x === first.text.x + 7
          );
        },
        "con otro tamaño",
        FAST,
      );
      // Escape leaves it where it was; the arrows move it; and it can be undone.
      const placed = (await spots()).text;
      const held = await pull(text, 0, -100);
      await page.keyboard.press("Escape");
      await held.drop();
      await text.press("ArrowLeft");
      await until(async () => (await spots()).text.x === placed.x - 1, "con las flechas", FAST);
      assert.equal((await spots()).text.y, placed.y);
      await view().getByRole("button", { name: "Deshacer" }).click();
      await until(async () => (await spots()).text.x === placed.x, "deshecho", FAST);
      await text.hover();
      await canvas.getByRole("button", { name: "Enviar al fondo" }).last().click();
      await until(
        async () => (await design()).pages[0].items[0].type === "text",
        "detrás de los demás",
        FAST,
      );

      // A component dragged from the grid is left where it was let go.
      const tile = view().getByRole("button", { name: "Botón", exact: true });
      await tile.scrollIntoViewIfNeeded();
      const [from, into] = [await tile.boundingBox(), await canvas.boundingBox()];
      await page.mouse.move(from.x + 30, from.y + 20);
      await page.mouse.down();
      await page.mouse.move(into.x + column * 20, into.y + 160, { steps: 6 });
      await shot("app-drag");
      await page.mouse.up();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Página").selectOption({ label: "Página 2" });
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(async () => (await spots()).link?.x === 20, "donde se soltó", FAST);
      assert.equal((await spots()).link.y, 10);
      await canvas.getByRole("button", { name: "Mover «Página 2»" }).hover();
      await canvas.getByRole("button", { name: "Quitar «Página 2»" }).click();
      await until(async () => !(await spots()).link, "quitado", FAST);

      // The background, and the page without a canvas and with it again.
      const tools = view().getByRole("toolbar", { name: "Añadir a la página" });
      await tools.getByRole("button", { name: "Lienzo" }).click();
      await dialog.getByRole("button", { name: "Azul", exact: true }).click();
      await dialog.getByRole("button", { name: "Cuadrícula" }).click();
      await shot("app-canvas-editor");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await until(async () => (await design()).pages[0].canvas?.color === "blue", "azul", FAST);
      await shot("app-canvas");
      await tools.getByRole("button", { name: "Lienzo" }).click();
      await dialog.getByRole("button", { name: "Quitar" }).click();
      await canvas.waitFor({ state: "detached" });
      await view().getByRole("button", { name: "Deshacer" }).click();
      await canvas.waitFor();
      assert.deepEqual((await spots()).text, placed);
      await view().getByRole("button", { name: "Listo" }).click();
      await shot("app-canvas-view");
    });

    test("un agente la lee y añade páginas con otra tabla", async () => {
      const read = await mcp("read_app", { app });
      assert.deepEqual(
        read.tables.map((one) => one.title).sort(),
        [goals.title, sales.title].sort(),
      );
      assert.deepEqual(read.pages[0].canvas, { background: "blue", pattern: "squares" });
      const [said, sold] = read.pages[0].cards;
      assert.match(said.text, /^# Resumen\nCon \*\*todo\*\* el año 2 \\\* 3 \\\* 4\n- uno\n- dos$/);
      assert.equal(sold.table, sales.title);
      assert.deepEqual(read.pages[0].filters, [{ table: sales.title, column: "Zona" }]);
      assert.deepEqual(read.pages[0].cards[2].columns, ["Producto", "Zona", "Fecha", "Importe"]);
      const saved = await mcp("save_app_page", {
        app,
        page: "Objetivos",
        cards: JSON.stringify([
          { type: "chart", table: goals.id, kind: "number", value: "Meta", title: "Meta total" },
          { type: "chart", table: sales.id, kind: "number", value: "Importe", title: "Vendido" },
          {
            table: sales.id,
            kind: "area",
            group_by: "Fecha",
            value: "Importe",
            title: "Año",
            width: 4,
          },
          { type: "list", table: goals.id, columns: "Zona, Meta", title: "Metas" },
          { type: "button", page: "Inicio" },
        ]),
        filters: JSON.stringify([
          { table: sales.id, column: "Zona" },
          { table: sales.id, column: "Fecha" },
        ]),
      });
      assert.deepEqual(saved.pages, ["Inicio", "Página 2", "Objetivos"]);
      const bad = async (args, says) => {
        const answer = await mcpTool(ana, "save_app_page", { app, page: "Objetivos", ...args });
        assert.equal(answer.error, true);
        assert.match(JSON.stringify(answer.data), says);
      };
      await bad({ cards: '[{"type":"chart","table":"Nada de nada"}]' }, /./);
      await bad({ cards: JSON.stringify([{ table: sales.id, group_by: "Color" }]) }, /Color/);
      await bad({ cards: "no" }, /JSON/);
      assert.equal((await design()).pages[2].items.length, 5);
      assert.deepEqual(
        (await mcp("save_app_page", { app, page: "Objetivos", position: 2 })).pages,
        ["Inicio", "Objetivos", "Página 2"],
      );
      // One component alone: moved, changed, added and taken away; the others stay as they were.
      const alone = async (card, content, more = {}) =>
        (
          await mcp("save_app_card", {
            app,
            page: "Inicio",
            card,
            content: JSON.stringify(content),
            ...more,
          })
        ).card;
      const moved = await alone(sold.id, { y: 40, h: 24 });
      assert.deepEqual([moved.x, moved.y, moved.w, moved.h], [sold.x, 40, sold.w, 24]);
      assert.equal(moved.group_by, "Zona");
      assert.equal((await alone(sold.id, { kind: "bars", y: sold.y, h: sold.h })).kind, "bars");
      const colored = () =>
        design().then(
          (now) => now.pages.find((one) => one.name === "Inicio").items[0].blocks[1].runs,
        );
      assert.equal((await alone(said.id, { text: said.text })).text, said.text);
      assert.equal((await colored())[3].color, 2);
      const added = await alone("", { type: "text", text: "De un *agente*", x: 40, y: 90 });
      assert.deepEqual([added.x, added.w], [0, 48]);
      const less = await mcp("remove_app_card", { app, page: "Inicio", card: added.id });
      assert.deepEqual(less.pages[0], "Inicio");
      const wrong = await mcpTool(ana, "save_app_card", { app, page: "Inicio", card: "Nada" });
      assert.match(JSON.stringify(wrong.data), /read_app/);
      await bad({ canvas: '{"background":"fucsia"}' }, /background/);
      assert.equal(
        (await mcp("set_app_tables", { app, tables: JSON.stringify([secret.id]) })).tables.length,
        3,
      );
      assert.deepEqual((await mcp("remove_app_page", { app, page: "Página 2" })).pages, [
        "Inicio",
        "Objetivos",
      ]);
      const made = await mcp("create_app", { title: `Otra ${stamp}` });
      assert.deepEqual((await mcp("read_app", { app: made.id })).pages, []);
      const { cards } = await mcp("save_app_page", {
        app: made.id,
        page: "Una",
        canvas: '{"background":"green"}',
        cards: JSON.stringify([
          { type: "text", text: "Hola", x: 10, y: 5, w: 20, h: 6 },
          { type: "text", text: "Adiós" },
        ]),
      })
        .then(() => mcp("read_app", { app: made.id }))
        .then((now) => now.pages[0]);
      assert.deepEqual([cards[0].x, cards[0].y, cards[0].w, cards[0].h], [10, 5, 20, 6]);
      // There is room for it above.
      assert.equal(cards[1].y, 0);
    });

    test("se navega y se filtra sin pedir nada más al servidor", async (context) => {
      const asked = [];
      page.on("response", async (response) => {
        if (!response.url().includes("_serverFn")) return;
        const body = await response.body().catch(() => Buffer.alloc(0));
        asked.push({ size: body.length, text: body.toString("utf8") });
      });
      await page.reload();
      let start = Date.now();
      await openDocument(page, app);
      await card("Detalle").getByText("50 de 20000 filas").waitFor();
      context.diagnostic(`first page: ${Date.now() - start} ms, with opening its folder`);
      // How long the page is held up, at most, by one piece of work.
      const longest = () =>
        page.evaluate(() => {
          const most = window.__long ?? 0;
          window.__long = 0;
          return Math.round(most);
        });
      await page.evaluate(() => {
        new PerformanceObserver((list) => {
          for (const one of list.getEntries())
            window.__long = Math.max(window.__long ?? 0, one.duration);
        }).observe({ type: "longtask" });
      });
      start = Date.now();
      await view().getByRole("button", { name: "Objetivos" }).click();
      await card("Vendido").getByText(/\d/).first().waitFor();
      context.diagnostic(`open: ${Date.now() - start} ms, longest task ${await longest()} ms`);
      await card("Meta total").getByText("10.000").waitFor();
      await page.waitForTimeout(500);
      const rows = asked.filter((one) => one.text.includes("Norte"));
      context.diagnostic(
        `rows sent: ${rows.map((one) => Math.round(one.size / 1024)).join(", ")} KB`,
      );
      // The long column that no card shows does not travel.
      assert.ok(rows.length >= 1);
      assert.ok(!rows.some((one) => one.text.includes("nota larga")));
      const before = asked.length;
      const total = await card("Vendido").innerText();

      const filters = view().getByRole("group", { name: "Filtros de la página" });
      await filters.getByRole("button", { name: "Zona", exact: true }).click();
      start = Date.now();
      await page.getByRole("dialog", { name: "Zona" }).getByLabel("Norte").check();
      // The table of goals has a column called the same: it is filtered too.
      await card("Meta total").getByText("1000", { exact: true }).waitFor();
      context.diagnostic(`filter: ${Date.now() - start} ms, longest task ${await longest()} ms`);
      await card("Metas")
        .getByText("1 filas")
        .or(card("Metas").getByText("1 fila"))
        .first()
        .waitFor();
      assert.notEqual(await card("Vendido").innerText(), total);
      await page.keyboard.press("Escape");
      await filters.getByLabel("Fecha: Desde").fill("2026-06-01");
      await filters.getByLabel("Fecha: Hasta").fill("2026-06-30");
      const [june] = await query(
        `select sum((cells->>$3)::int)::int as total from data_row
         where doc_id = $1 and cells->>$2 = 'Norte' and cells->>$4 between '2026-06-01' and '2026-06-30'`,
        [sales.id, sales.of.Zona, sales.of.Importe, sales.of.Fecha],
      );
      const said = new Intl.NumberFormat("es").format(june.total);
      await card("Vendido").getByText(said, { exact: true }).waitFor();
      await shot("app-filtered");
      await filters.getByRole("button", { name: "Limpiar filtros" }).click();
      await until(async () => (await card("Vendido").innerText()) === total, "sin filtros", FAST);
      const after = asked.slice(before).filter((one) => one.text.includes("Norte"));
      assert.equal(after.length, 0);

      // Back in the first page, sorting and seeing more rows of the list.
      await card("Inicio").getByRole("button", { name: "Inicio" }).click();
      const list = card("Detalle");
      await list.getByRole("button", { name: "Importe" }).click();
      await list.getByRole("button", { name: "Importe" }).click();
      await until(
        async () => /99$/.test((await list.locator("tbody tr").first().innerText()).trim()),
        "de mayor a menor",
        FAST,
      );
      await list.getByRole("button", { name: "Ver más" }).click();
      assert.equal(await list.locator("tbody tr").count(), 150);
    });

    test("en un teléfono las páginas van arriba y nada se sale", async () => {
      await page.setViewportSize({ width: 390, height: 800 });
      await view().getByRole("button", { name: "Objetivos" }).click();
      await card("Vendido").waitFor();
      // The drawings measure their card again once it is narrow.
      await until(
        () =>
          view().evaluate((node) =>
            [...node.querySelectorAll("[data-widget-scroll]")].every(
              (box) => box.scrollWidth <= box.clientWidth + 1,
            ),
          ),
        "nada más ancho que la pantalla",
        2000,
      );
      const nav = await view().getByRole("navigation", { name: "Páginas" }).boundingBox();
      assert.ok(nav.height < 80);
      await shot("app-phone");
      // What was put freely goes one under another, as it is read, and nothing covers anything.
      await view().getByRole("button", { name: "Inicio" }).first().click();
      const cards = view().locator('[data-ui="app-canvas"] > [data-widget]');
      await until(
        async () => {
          const boxes = [];
          for (const one of await cards.all()) boxes.push(await one.boundingBox());
          return (
            boxes.length === 3 &&
            boxes.every((box) => box.width > 300 && box.x >= 0 && box.x + box.width <= 390) &&
            boxes.slice(1).every((box, at) => box.y >= boxes[at].y + boxes[at].height)
          );
        },
        "una debajo de otra",
        FAST,
      );
      await shot("app-canvas-phone");
      await page.setViewportSize({ width: 1500, height: 950 });
    });

    test("al imprimir, el lienzo cabe en la hoja y nada se mueve de sitio", async () => {
      await page.evaluate(() => {
        const own = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
        Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
          configurable: true,
          get() {
            const inside = own.get.call(this);
            if (inside && this.dataset.ui === "print-frame")
              inside.print = () => (window.printed = true);
            return inside;
          },
        });
      });
      await page.locator('[data-ui="print"]:visible').last().click();
      await until(() => page.evaluate(() => window.printed), "la hoja", FAST);
      const sheet = page.frameLocator('[data-ui="print-frame"]');
      const place = (where) =>
        where.locator('[data-ui="app-canvas"]').evaluate((canvas) => {
          const all = canvas.getBoundingClientRect();
          return [...canvas.querySelectorAll("[data-widget]")].map((node) => {
            const box = node.getBoundingClientRect();
            return [
              (box.left - all.left) / all.width,
              (box.right - all.left) / all.width,
              (box.top - all.top) / all.height,
            ].map((part) => Math.round(part * 50));
          });
        });
      const printed = await place(sheet);
      assert.equal(printed.length, 3);
      assert.deepEqual(printed, await place(view()));
      if (process.env.E2E_SHOTS) {
        await page.evaluate(() => {
          document.querySelector('[data-ui="print-frame"]').style.cssText =
            "position:fixed;left:0;top:0;width:720px;height:940px;z-index:9999;background:#fff";
        });
        await shot("app-print");
      }
      await page.evaluate(() => document.querySelector('[data-ui="print-frame"]').remove());
    });

    test("quien la tiene compartida solo ve las tablas que también le comparten", async () => {
      await mcp("save_app_page", {
        app,
        page: "Reservada",
        cards: JSON.stringify([
          { type: "chart", table: secret.id, kind: "number", value: "Sueldo", title: "Sueldos" },
          { type: "chart", table: goals.id, kind: "number", value: "Meta", title: "Meta total" },
        ]),
      });
      const leo = await member("e2eapp-leo");
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [shareId, ana.userId, ana.dest, `Compartido ${stamp}`],
      );
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'read', $3)`,
        [shareId, leo.userId, Date.now()],
      );
      const other = (await signIn(browser, leo)).page;
      other.setDefaultTimeout(FAST);
      await other.setViewportSize({ width: 1400, height: 900 });
      const leaked = [];
      other.on("response", async (response) => {
        const body = await response.body().catch(() => Buffer.alloc(0));
        const found = body.toString("utf8").match(/.{0,60}(918273645|Nóminas).{0,60}/);
        if (found) leaked.push(`${response.url().slice(0, 120)}: ${found[0]}`);
      });
      await other.goto(`${base}/shared/${shareId}`);
      await other.getByText("Aplicación", { exact: true }).last().dblclick();
      await view(other).getByRole("button", { name: "Reservada" }).click();
      await card("Meta total", other).getByText("10.000").waitFor();
      await view(other).getByText("No puedes ver esta tabla, o ya no está.").waitFor();
      assert.equal(await view(other).getByRole("button", { name: "Diseñar" }).count(), 0);
      await shot("app-shared", other);
      assert.deepEqual(leaked, []);
      await other.context().close();
    });

    test("no se guarda encima de lo que cambió otra persona", async () => {
      await view().getByRole("button", { name: "Diseñar" }).click();
      const { rev } = await design();
      await mcp("save_app_page", { app, page: "De un agente", cards: "[]" });
      assert.equal((await design()).rev, rev + 1);
      await view().getByRole("button", { name: "Añadir página" }).click();
      await view().getByRole("alert").getByText("Otra persona la cambió").waitFor();
      await view().getByRole("button", { name: "De un agente" }).waitFor();
      await view().getByRole("button", { name: "Añadir página" }).click();
      await until(async () => (await design()).pages.length === 5, "guardada", FAST);
      await view().getByRole("button", { name: "Borrar la página" }).click();
      await until(async () => (await design()).pages.length === 4, "borrada", FAST);
      await view().getByRole("button", { name: "Listo" }).click();
    });

    test("la copia de la carpeta usa las tablas copiadas", async () => {
      await (await iconOf(page, `port:${ana.dest}`)).click();
      await page.keyboard.press("Control+c");
      await page.keyboard.press("Control+v");
      const copy = await until(
        async () => {
          const rows = await query(
            `select d.id, m.layout from vault_doc d join data_meta m on m.doc_id = d.id
             where d.user_id = $1 and d.file_name ilike '%.aplicacion' and not d.deleted
               and d.id <> $2 and m.layout like '%Inicio%'`,
            [ana.userId, app],
          );
          return rows[0] ?? null;
        },
        "la copia",
        20_000,
      );
      const copied = JSON.parse(copy.layout);
      const used = copied.pages[0].items.find((item) => item.type === "chart").tableId;
      assert.ok(copied.tables.some((one) => one.tableId === used));
      assert.ok(!copied.tables.some((one) => one.tableId === sales.id));
      assert.notEqual(used, sales.id);
      const [there] = await query(`select title from vault_doc where id = $1 and not deleted`, [
        used,
      ]);
      assert.equal(there.title, sales.title);
      assert.match(copy.layout, new RegExp(secret.id));
    });
  });
}
