/**
 * The components of applications and what the right button offers, against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/app-parts.e2e.mjs
 *
 * E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  destination,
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
/** A red square of 4 × 4. */
const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4o6EBRwzEcQDzAxLBI9OCRQAAAABJRU5ErkJggg==";

for (const engine of engines) {
  describe(`componentes de aplicaciones (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let table;
    let app;
    const errors = [];
    const mcp = async (name, args) => {
      const answer = await mcpTool(ana, name, args);
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      return answer.data;
    };
    const view = () => page.locator('[data-ui="app-view"]').last();
    const canvas = () => view().locator('[data-ui="app-canvas"]');
    const card = (name) => view().locator("[data-widget]").filter({ hasText: name });
    const shot = async (name) => {
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
    };
    /** How many rows the figure of a made page counts. */
    const rows = (count) =>
      until(
        async () => new RegExp(`Filas\\s+${count}\\s`).test(await view().innerText()),
        `${count} filas`,
        FAST,
      );
    const design = async () =>
      JSON.parse((await query(`select layout from data_meta where doc_id = $1`, [app]))[0].layout);
    const items = async (at = 0) => (await design()).pages[at].items;
    const menu = () => page.getByRole("menu").first();
    const choose = async (name) => {
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const right = async (target, position) => {
      await target.hover(position ? { position } : {});
      // Scrolling to it closes a menu.
      await page.waitForTimeout(200);
      await target.click({ button: "right", ...(position ? { position } : {}) });
      await menu().waitFor();
    };
    const dialog = () => page.getByRole("dialog");
    const save = () => dialog().getByRole("button", { name: "Guardar" }).click();

    before(async () => {
      ana = await destination(await member("e2eparts-ana"));
      await apiKey(ana);
      const id = (await made(ana, "/tables", { title: `Obras ${stamp}`, portfolioId: ana.dest }))
        .table.id;
      for (const field of [
        { name: "Fase", type: "select", choices: ["Oferta", "Visita", "Firma"] },
        { name: "Zona", type: "select", choices: ["Norte", "Sur"] },
        { name: "Fecha", type: "date" },
        { name: "Importe", type: "number" },
      ])
        await made(ana, `/tables/${id}/fields`, field);
      const rows = await query(`select id, name from data_field where doc_id = $1`, [id]);
      const of = Object.fromEntries(rows.map((row) => [row.name, row.id]));
      table = { id, of };
      // Phases: 60, 30 and 10 rows. Months: January 40 rows and February 60.
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         select $1, $2, gen_random_uuid()::text, n, jsonb_build_object(
           $3::text, case when n <= 60 then 'Oferta' when n <= 90 then 'Visita' else 'Firma' end,
           $4::text, (array['Norte','Sur'])[1 + n % 2],
           $5::text, case when n <= 40 then '2026-01-10' else '2026-02-10' end,
           $6::text, case when n > 90 then -10 else 10 end), 1, 1, $1
         from generate_series(1, 100) n`,
        [ana.userId, id, of.Fase, of.Zona, of.Fecha, of.Importe],
      );
      app = (await mcp("create_app", { title: `Tablero ${stamp}`, folder: ana.dest })).id;
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (one) => one.type() === "error" && errors.push(one.text()));
    });
    after(() => browser?.close());

    test("los gráficos nuevos dicen lo que hay en la tabla", async () => {
      const chart = (kind, x, y, more) => ({
        table: table.id,
        kind,
        title: kind,
        x,
        y,
        w: 16,
        h: 18,
        group_by: "Fase",
        ...more,
      });
      const saved = await mcp("save_app_page", {
        app,
        page: "Inicio",
        canvas: '{"background":"none"}',
        cards: JSON.stringify([
          chart("kpi", 0, 0, { group_by: "Fecha", goal: 120 }),
          chart("gauge", 16, 0, { group_by: "", goal: 200 }),
          chart("funnel", 32, 0),
          chart("waterfall", 0, 18, { value: "Importe", calculate: "sum" }),
          chart("treemap", 16, 18),
          chart("full", 32, 18, { split_by: "Zona" }),
        ]),
      });
      assert.ok(saved);
      const bad = async (content, says) => {
        const answer = await mcpTool(ana, "save_app_card", {
          app,
          page: "Inicio",
          content: JSON.stringify({ table: table.id, ...content }),
        });
        assert.equal(answer.error, true);
        assert.match(JSON.stringify(answer.data), says);
      };
      await bad({ kind: "gauge" }, /goal/);
      await bad({ kind: "full", group_by: "Fase" }, /split_by/);
      await bad({ kind: "kpi", group_by: "Fase" }, /fecha/);
      await bad({ type: "image" }, /Grafito/);
      await openDocument(page, app);
      // February has 60 rows and January 40: half more. Of the goal, a half.
      const kpi = card("kpi");
      await kpi.getByText("60", { exact: true }).waitFor();
      assert.match(await kpi.innerText(), /▲ 50\s?%/);
      assert.match(await kpi.innerText(), /120 · 50\s?%/);
      await view()
        .getByRole("img", { name: /^gauge: 100 · 50\s?%$/ })
        .waitFor();
      const steps = card("funnel").locator("li");
      assert.deepEqual(
        await steps.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label"))),
        ["Oferta: 60 (100 %)", "Visita: 30 (50 %)", "Firma: 10 (17 %)"].map((text) =>
          text.replace(" %", "\u00a0%"),
        ),
      );
      const said = (name) =>
        card(name)
          .locator("g[role=img]")
          .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
      assert.deepEqual(await said("waterfall"), [
        "Oferta: 600",
        "Visita: 300",
        "Firma: -100",
        "Total: 800",
      ]);
      assert.match((await said("treemap"))[0], /^Oferta: 60 \(60\s?%\)$/);
      assert.equal((await said("full")).length, 3);
      await card("full").locator("g[role=img]").first().hover();
      await page.getByRole("status").getByText("50 % · 30").first().waitFor();
      await shot("parts-charts");
    });

    test("se eligen a mano, con su meta", async () => {
      await view().getByRole("button", { name: "Diseñar" }).click();
      const tools = view().getByRole("toolbar", { name: "Añadir a la página" });
      await tools.getByRole("button", { name: "Gráfico" }).click();
      await shot("parts-gallery");
      await dialog().getByRole("button", { name: "Medidor" }).click();
      const done = dialog().getByRole("button", { name: "Guardar" });
      assert.equal(await done.isDisabled(), true);
      await dialog().getByLabel("Meta", { exact: true }).fill("400");
      await dialog().getByLabel("Calcular").selectOption("count");
      await dialog()
        .getByRole("img", { name: /25\s?%/ })
        .waitFor();
      await dialog().getByLabel("Título").fill("A mano");
      await done.click();
      await until(async () => (await items()).at(-1).widget?.goal === 400, "guardado", FAST);

      // A slicer, a picture and a shape.
      await tools.getByRole("button", { name: "Segmentación" }).click();
      await dialog().getByLabel("Columna").selectOption({ label: "Zona" });
      await dialog().getByLabel("Aspecto").selectOption("buttons");
      await save();
      await tools.getByRole("button", { name: "Imagen" }).click();
      await dialog()
        .getByLabel("Archivo de imagen")
        .setInputFiles({
          name: "logo.png",
          mimeType: "image/png",
          buffer: Buffer.from(PICTURE, "base64"),
        });
      await dialog().getByLabel("Qué se ve").fill("Logotipo");
      await dialog().getByRole("img", { name: "Logotipo" }).waitFor();
      await save();
      await tools.getByRole("button", { name: "Forma" }).click();
      await dialog().getByRole("button", { name: "Verde azulado" }).click();
      await dialog().getByLabel("Texto (opcional)").fill("Resumen del año");
      await save();
      await until(async () => (await items()).length === 10, "los tres", FAST);
      const [slicer, image, shape] = (await items()).slice(-3);
      assert.deepEqual([slicer.type, slicer.look], ["slicer", "buttons"]);
      assert.match(image.src, /^data:image\/(webp|png);base64,/);
      assert.deepEqual([shape.color, shape.text], [3, "Resumen del año"]);
      await view().getByRole("button", { name: "Listo" }).click();

      // The slicer filters every card of the page, without asking the server.
      let asked = 0;
      const count = (request) => (asked += Number(request.url().includes("_serverFn")));
      page.on("request", count);
      const zones = view().getByRole("group", { name: "Zona" });
      await zones.getByRole("button", { name: "Norte" }).click();
      await card("gauge")
        .getByRole("img", { name: /^gauge: 50 / })
        .waitFor();
      assert.equal(asked, 0);
      page.off("request", count);
      await view()
        .getByRole("img", { name: "Logotipo" })
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await shot("parts-others");
      await view().getByRole("button", { name: "Limpiar «Zona»" }).click();
      await card("gauge")
        .getByRole("img", { name: /^gauge: 100 / })
        .waitFor();
      const read = await mcp("read_app", { app });
      const [one, two, three] = read.pages[0].cards.slice(-3);
      assert.deepEqual([one.column, one.look], ["Zona", "buttons"]);
      assert.deepEqual([two.alt, two.src], ["Logotipo", undefined]);
      assert.deepEqual([three.shape, three.color], ["box", 3]);
    });

    test("clic derecho sobre un componente", async () => {
      // Seeing it, without designing.
      await right(card("funnel"));
      const names = await menu().getByRole("menuitem").allInnerTexts();
      assert.deepEqual(names.slice(0, 2), ["Ver como tabla", "Exportar CSV"]);
      assert.ok(names.includes("Diseñar") && !names.includes("Quitar"));
      await shot("parts-menu-view");
      await choose("Ver como tabla");
      await card("funnel").locator("table").waitFor();
      await right(card("funnel"));
      await choose("Ver como gráfico");
      await right(card("treemap"));
      await choose("Diseñar");
      await view().getByRole("button", { name: "Listo" }).waitFor();

      const funnel = canvas().getByRole("button", { name: "Mover «funnel»" });
      const before = await items();
      const was = before.find((one) => one.widget?.title === "funnel");
      await right(funnel);
      await shot("parts-menu");
      await choose("Duplicar");
      await until(async () => (await items()).length === 11, "duplicado", FAST);
      const twin = (await items()).at(-1);
      assert.notEqual(twin.id, was.id);
      assert.equal(twin.widget.title, "funnel");
      assert.equal(twin.spot.y, was.spot.y + 2);
      await right(canvas().getByRole("button", { name: "Mover «funnel»" }).last(), {
        x: 60,
        y: 200,
      });
      await choose("Enviar al fondo");
      await until(async () => (await items())[0].id === twin.id, "al fondo", FAST);
      await right(funnel.last());
      await choose("Quitar");
      await until(async () => (await items()).length === 10, "quitado", FAST);
      assert.ok(!(await items()).some((one) => one.id === was.id));

      // With the keyboard: copied, pasted, removed and undone.
      const shape = canvas().getByRole("button", { name: "Mover «Resumen del año»" });
      await shape.focus();
      await page.keyboard.press("Control+c");
      await page.keyboard.press("Control+v");
      await until(async () => (await items()).length === 11, "pegado", FAST);
      await shape.last().focus();
      await page.keyboard.press("Delete");
      await until(async () => (await items()).length === 10, "borrado", FAST);
      await view().getByRole("button", { name: "Listo" }).focus();
      await page.keyboard.press("Control+z");
      await until(async () => (await items()).length === 11, "deshecho", FAST);
      await view().getByRole("button", { name: "Deshacer" }).click();
      await until(async () => (await items()).length === 10, "como estaba", FAST);
    });

    test("clic derecho en el lienzo y en las páginas", async () => {
      const box = await canvas().boundingBox();
      const last = Math.max(...(await items()).map((one) => one.spot.y + one.spot.h));
      // Under everything there is.
      const empty = { x: box.width / 2, y: last * 16 + 24 };
      await canvas().evaluate((node) => node.scrollIntoView({ block: "end" }));
      await right(canvas(), empty);
      await page.getByRole("menuitem", { name: "Añadir", exact: true }).hover();
      await page.getByRole("menuitem", { name: "Forma", exact: true }).waitFor();
      await shot("parts-menu-canvas");
      await page.getByRole("menuitem", { name: "Forma", exact: true }).click();
      await dialog().getByLabel("Forma").selectOption("line");
      await save();
      await until(async () => (await items()).at(-1).shape === "line", "una línea", FAST);
      const { spot } = (await items()).at(-1);
      assert.ok(
        Math.abs(spot.x - 24) <= 1 && Math.abs(spot.y - last - 1) <= 1,
        JSON.stringify(spot),
      );
      await right(canvas(), { x: 30, y: empty.y + 100 });
      await choose("Fondo del lienzo…");
      await dialog().getByRole("button", { name: "Verde azulado", exact: true }).click();
      await save();
      await until(async () => (await design()).pages[0].canvas.color === "green", "verde", FAST);

      const pages = view().getByRole("navigation", { name: "Páginas" });
      await right(pages.getByRole("button", { name: "Inicio" }));
      await choose("Duplicar");
      await pages.getByRole("button", { name: "Inicio (copia)" }).waitFor();
      await until(async () => (await design()).pages.length === 2, "dos páginas", FAST);
      const now = await design();
      const ids = now.pages.flatMap((one) => one.items.map((item) => item.id));
      assert.equal(new Set(ids).size, ids.length);
      await right(pages.getByRole("button", { name: "Inicio (copia)" }));
      await choose("Subir la página");
      await until(async () => (await design()).pages[1].name === "Inicio", "antes", FAST);
      await right(canvas().getByRole("button", { name: "Mover «Logotipo»" }));
      await page.getByRole("menuitem", { name: "Llevar a la página" }).hover();
      await page.getByRole("menuitem", { name: "Inicio", exact: true }).click();
      await until(
        async () => (await items(1)).filter((one) => one.type === "image").length === 2,
        "en la otra página",
        FAST,
      );
      await right(pages.getByRole("button", { name: "Inicio (copia)" }));
      await choose("Borrar la página");
      await dialog().getByRole("button", { name: "Borrar" }).click();
      await until(async () => (await design()).pages.length === 1, "borrada", FAST);
      // Where one writes, the menu is the browser's.
      await view().getByLabel("Nombre de la página").click({ button: "right" });
      assert.equal(await page.getByRole("menu").count(), 0);
      await view().getByRole("button", { name: "Listo" }).click();
    });

    test("por MCP: el panel entero y una aplicación, a partir de la tabla", async () => {
      const kinds = (made) => made.charts.map((chart) => chart.kind);
      const wrong = await mcpTool(ana, "create_table_dashboard", {
        table: table.id,
        charts: JSON.stringify([{ kind: "number" }, { kind: "columns", group_by: "Nada" }]),
      });
      assert.equal(wrong.error, true);
      assert.match(JSON.stringify(wrong.data), /«Nada»/);
      assert.equal((await mcp("list_table_charts", { table: table.id })).charts.length, 0);
      const said = await mcp("create_table_dashboard", {
        table: table.id,
        charts: JSON.stringify([
          { kind: "number", value: "Importe", title: "Total" },
          { kind: "columns", group_by: "Zona", value: "Importe", width: 2 },
        ]),
      });
      assert.deepEqual(kinds(said), ["number", "columns"]);
      const own = await mcp("create_table_dashboard", { table: table.id, replace: true });
      assert.deepEqual(kinds(own), ["number", "number", "line", "columns", "donut", "pivot"]);

      const made = await mcp("create_app_from_tables", { tables: JSON.stringify([table.id]) });
      assert.equal(made.title, `Obras ${stamp}`);
      const read = await mcp("read_app", { app: made.id });
      assert.equal(read.pages.length, 1);
      const types = read.pages[0].cards.map((one) => one.type);
      assert.deepEqual(types.slice(0, 4), ["search", "reset", "slicer", "slicer"]);
      assert.equal(types.at(-1), "list");
      app = made.id;
    });

    test("buscador, selector, período, tarjetas, enlace y limpiar filtros", async () => {
      await page.reload();
      await openDocument(page, app);
      await rows(100);
      await shot("parts-made");
      const search = view().getByRole("search").getByRole("searchbox");
      await search.fill("FIRMA norte");
      await rows(5);
      await shot("parts-found");
      const clear = view().getByRole("button", { name: "Limpiar filtros" });
      await clear.click();
      await rows(100);
      assert.equal(await search.inputValue(), "");
      assert.equal(await clear.isDisabled(), true);
      const phase = view().getByRole("combobox", { name: "Fase" });
      await phase.selectOption("Visita");
      await rows(30);
      await phase.selectOption("");
      await rows(100);
      const dates = view().getByRole("group", { name: "Fecha" });
      await dates.getByRole("button", { name: "Hoy" }).click();
      await until(
        async () => !/Filas\s+100\s/.test(await view().innerText()),
        "hoy, ninguna",
        FAST,
      );
      await clear.click();
      await rows(100);

      // Those put by hand.
      await view().getByRole("button", { name: "Diseñar" }).click();
      const tools = view().getByRole("toolbar", { name: "Añadir a la página" });
      const before = (await items()).length;
      await tools.getByRole("button", { name: "Tarjetas" }).click();
      await dialog().getByLabel("Título").fill("Fichas");
      await save();
      await tools.getByRole("button", { name: "Selector" }).click();
      await dialog().getByLabel("Columna").selectOption({ label: "Zona" });
      await dialog().getByLabel("Aspecto").selectOption("tabs");
      await save();
      await tools.getByRole("button", { name: "Enlace" }).click();
      const address = dialog().getByLabel("Dirección web");
      await address.fill("javascript:alert(1)");
      assert.equal(await dialog().getByRole("button", { name: "Guardar" }).isDisabled(), true);
      await address.fill("ejemplo.org/obras");
      await dialog().getByLabel("Título").fill("La web");
      await save();
      await until(async () => (await items()).length === before + 3, "los tres", FAST);
      const [cards, tabs, web] = (await items()).slice(-3);
      assert.deepEqual([cards.type, cards.look], ["list", "cards"]);
      assert.deepEqual([tabs.type, tabs.look], ["slicer", "tabs"]);
      assert.deepEqual([web.type, web.url], ["web", "https://ejemplo.org/obras"]);
      await view().getByRole("button", { name: "Listo" }).click();
      const link = view().getByRole("link", { name: "La web" });
      assert.equal(await link.getAttribute("target"), "_blank");
      const zones = view().getByRole("group", { name: "Zona" });
      await zones.getByRole("button", { name: "Norte" }).click();
      await zones.getByRole("button", { name: "Sur" }).click();
      await rows(50);
      assert.equal(await zones.getByRole("button", { pressed: true }).innerText(), "Sur");
      await view().locator('[data-ui="row-cards"]').getByText("Sur").first().waitFor();
      await view()
        .locator('[data-ui="row-cards"]')
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await shot("parts-cards");
    });

    test("en la aplicación: páginas hechas de las tablas elegidas", async () => {
      const empty = (await mcp("create_app", { title: `Vacía ${stamp}` })).id;
      await page.reload();
      await openDocument(page, empty);
      await view().getByRole("button", { name: "Crear páginas de tablas" }).click();
      await dialog().getByRole("button", { name: "Guardar" }).waitFor();
      assert.equal(await dialog().getByRole("button", { name: "Guardar" }).isDisabled(), true);
      await shot("parts-propose");
      await dialog().getByText(`Obras ${stamp}`).first().click();
      await save();
      await rows(100);
      await openDocument(page, app);
    });

    test("en un teléfono todo cabe, y no hubo errores", async () => {
      await page.setViewportSize({ width: 390, height: 800 });
      await until(
        () =>
          view().evaluate((node) =>
            [...node.querySelectorAll("[data-widget-scroll]")].every(
              (box) => box.scrollWidth <= box.clientWidth + 1,
            ),
          ),
        "nada más ancho que la pantalla",
        FAST,
      );
      await shot("parts-phone");
      assert.deepEqual(errors, []);
    });
  });
}
