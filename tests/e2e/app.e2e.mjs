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
      await tools.getByLabel("Datos de").selectOption(sales.id);

      await tools.getByRole("button", { name: "Gráfico" }).click();
      let dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Columnas" }).click();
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
      await dialog.locator("textarea").fill("# Resumen\nCon **todo** el año");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await view().getByRole("heading", { name: "Resumen" }).waitFor();
      await view().locator("strong", { hasText: "todo" }).waitFor();

      await tools.getByRole("button", { name: "Filtro" }).click();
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
    });

    test("un agente la lee y añade páginas con otra tabla", async () => {
      const read = await mcp("read_app", { app });
      assert.equal(read.pages[0].cards[0].table, sales.title);
      assert.deepEqual(read.pages[0].filters, [{ table: sales.title, column: "Zona" }]);
      assert.deepEqual(read.pages[0].cards[1].columns, ["Producto", "Zona", "Fecha", "Importe"]);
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
      assert.deepEqual((await mcp("remove_app_page", { app, page: "Página 2" })).pages, [
        "Inicio",
        "Objetivos",
      ]);
      const made = await mcp("create_app", { title: `Otra ${stamp}` });
      assert.deepEqual((await mcp("read_app", { app: made.id })).pages, []);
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
      await page.setViewportSize({ width: 1500, height: 950 });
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
      const used = JSON.parse(copy.layout).pages[0].items[0].tableId;
      assert.notEqual(used, sales.id);
      const [there] = await query(`select title from vault_doc where id = $1 and not deleted`, [
        used,
      ]);
      assert.equal(there.title, sales.title);
      assert.match(copy.layout, new RegExp(secret.id));
    });
  });
}
