/**
 * The columns of a table: several values in a cell (options, people), the width a column is
 * dragged to, and columns changed and tables linked over MCP, in a real browser and by MCP,
 * against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/table-columns.e2e.mjs
 *
 * Each run creates fresh "e2ecol-" members. E2E_SHOTS: a folder for screenshots.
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

async function tokenOf(who) {
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [
      randomUUID(),
      who.userId,
      token.slice(0, 10),
      createHash("sha256").update(token).digest("hex"),
    ],
  );
  return token;
}

async function call(who, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${who.api}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, data: text ? JSON.parse(text) : null };
}

let nextId = 1;
/** Call an MCP tool; returns { error, data } with the tool's JSON answer. */
async function tool(who, name, args = {}) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${who.api}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  assert.equal(response.status, 200, `${name} answered ${response.status}`);
  const answer = await response.json();
  assert.ok(answer.result, `${name}: ${JSON.stringify(answer.error)}`);
  return { error: answer.result.isError, data: JSON.parse(answer.result.content[0].text) };
}

for (const engine of engines) {
  describe(`columnas de una tabla (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let luis;
    let table;
    const errors = [];

    const made = async (path, body) => {
      const answer = await call(ana, "POST", `/api/v1${path}`, body);
      assert.equal(answer.status, 201, `${path}: ${answer.text}`);
      return answer.data;
    };
    const shot = (page, name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/col-${name}.png` })
        : null;
    const grid = (page) => page.locator('[data-ui="table-view"]');
    const head = (page, name) => grid(page).locator("thead th").filter({ hasText: name });
    const td = async (page, name, row = 0) => {
      const titles = await grid(page).locator("thead th").allTextContents();
      const column = titles.findIndex((title) => title.includes(name));
      assert.ok(column >= 0, `${name} in ${titles}`);
      return grid(page).locator("tbody tr").nth(row).locator("td").nth(column);
    };
    const field = async (docId, name) => {
      const [row] = await query(
        `select id, type, options, width from data_field where owner_id = $1 and doc_id = $2 and name = $3`,
        [ana.userId, docId, name],
      );
      return row ? { ...row, options: JSON.parse(row.options) } : null;
    };
    const stored = async (name, docId = table) => {
      const [row] = await query(
        `select r.cells -> f.id as value from data_row r join data_field f
           on f.owner_id = r.owner_id and f.doc_id = r.doc_id and f.name = $3
         where r.owner_id = $1 and r.doc_id = $2 and not r.deleted order by r.position limit 1`,
        [ana.userId, docId, name],
      );
      return row?.value ?? null;
    };

    before(async () => {
      [ana, luis] = [await member("e2ecol-ana"), await member("e2ecol-luis")];
      ana.api = await tokenOf(ana);
      luis.name = `Luis Mora ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [luis.name, luis.userId]);
      ana.name = `Ana Ruiz ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [ana.name, ana.userId]);

      table = (await made("/tables", { title: `Tareas ${stamp}` })).table.id;
      await made(`/tables/${table}/fields`, { name: "Tarea" });
      await made(`/tables/${table}/fields`, {
        name: "Etiquetas",
        type: "select",
        choices: ["Urgente", "Cliente", "Interno"],
        multiple: true,
      });
      await made(`/tables/${table}/fields`, { name: "Personas", type: "user" });
      await made(`/tables/${table}/rows`, { cells: { Tarea: "Primera" } });

      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      Object.assign(ana, await signIn(browser, ana));
      await ana.page.setViewportSize({ width: 1440, height: 900 });
      ana.page.setDefaultTimeout(15_000);
      ana.page.on("pageerror", (error) => errors.push(error.message));
      await openDocument(ana.page, table);
      await grid(ana.page).waitFor();
    });
    after(async () => {
      await ana?.context?.close().catch(() => undefined);
      await browser?.close();
    });

    test("a cell of a multiple selection keeps several options", async () => {
      const { page } = ana;
      await (await td(page, "Etiquetas")).click();
      const list = page.locator('[role="listbox"][data-ui="popover"]');
      await list.getByRole("option", { name: "Urgente" }).click();
      await list.getByRole("option", { name: "Interno" }).click();
      // The list stays open while choosing.
      assert.equal(await list.getAttribute("aria-multiselectable"), "true");
      await shot(page, "multi-select");
      await list.getByRole("button", { name: "Listo" }).click();
      await until(
        async () => JSON.stringify(await stored("Etiquetas")) === '["Urgente","Interno"]',
        "both options are saved",
        10_000,
      );
      assert.match(await (await td(page, "Etiquetas")).innerText(), /Urgente\s+Interno/);
      // The filter finds a row by any of its options.
      await head(page, "Etiquetas").getByRole("button").first().click();
      const menu = page.locator('[data-ui="popover"]:not([role="listbox"])');
      await menu.locator("label").filter({ hasText: "Filtrar" }).getByRole("button").click();
      await page
        .locator('[role="listbox"][data-ui="popover"]')
        .getByRole("option", { name: "Interno", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await until(async () => (await grid(page).locator("tbody tr").count()) === 1, "one row");
      await grid(page).getByRole("button", { name: "Quitar filtros" }).first().click();
    });

    test("a column of people becomes a column of one person, and keeps the first", async () => {
      const { page } = ana;
      const rowId = (
        await query(`select id from data_row where owner_id = $1 and doc_id = $2`, [
          ana.userId,
          table,
        ])
      )[0].id;
      const set = await call(ana, "PATCH", `/api/v1/tables/${table}/rows/${rowId}`, {
        cells: { Personas: [ana.name, luis.name] },
      });
      assert.equal(set.status, 200, set.text);
      assert.equal((await stored("Personas")).length, 2);
      await page.reload();
      await grid(page).waitFor();
      await head(page, "Personas").getByRole("button").first().click();
      const menu = page.locator('[data-ui="popover"]:not([role="listbox"])');
      const several = menu.locator('[data-ui="field-multiple"]');
      assert.equal(await several.isChecked(), true);
      await several.uncheck();
      await until(async () => (await stored("Personas"))?.length === 1, "only one person", 10_000);
      assert.deepEqual(await stored("Personas"), [{ userId: ana.userId }]);
      assert.equal((await field(table, "Personas")).options.multiple, false);
      await page.keyboard.press("Escape");
    });

    test("a column is widened by dragging the edge of its heading, and keeps its width", async () => {
      const { page } = ana;
      const edge = head(page, "Etiquetas").locator('[data-ui="column-resize"]');
      const before = (await head(page, "Etiquetas").boundingBox()).width;
      const box = await edge.boundingBox();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y, { steps: 5 });
      await page.mouse.move(x + 150, y, { steps: 5 });
      await page.mouse.up();
      await until(
        async () => (await field(table, "Etiquetas")).width !== null,
        "width saved",
        10_000,
      );
      const saved = Number((await field(table, "Etiquetas")).width);
      assert.ok(Math.abs(saved - (before + 150)) <= 3, `${before} + 150 ≈ ${saved}`);
      // Only the width changed: the column still holds several options.
      assert.equal((await field(table, "Etiquetas")).options.multiple, true);
      assert.deepEqual(await stored("Etiquetas"), ["Urgente", "Interno"]);
      await shot(page, "width");
      await page.reload();
      await grid(page).waitFor();
      const after = (await head(page, "Etiquetas").boundingBox()).width;
      assert.ok(Math.abs(after - saved) <= 2, `after reload ${after} ≈ ${saved}`);
      // The keyboard narrows it, and a double click gives back the usual width.
      await edge.focus();
      await page.keyboard.press("ArrowLeft");
      await until(
        async () => Number((await field(table, "Etiquetas")).width) === saved - 10,
        "ten pixels narrower",
        10_000,
      );
      await edge.dblclick();
      await until(
        async () => (await field(table, "Etiquetas")).width === null,
        "usual width",
        10_000,
      );
    });

    test("MCP adds, changes and deletes columns of every type", async () => {
      const add = (args) => tool(ana, "add_table_column", { table, ...args });
      // A multiple selection, by its Spanish name.
      let answer = await add({
        name: "Fases",
        type: "selección múltiple",
        choices: "Diseño, Obra, Entrega",
      });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.deepEqual(answer.data.column, {
        id: answer.data.column.id,
        name: "Fases",
        type: "select",
        multiple: true,
        choices: ["Diseño", "Obra", "Entrega"],
      });
      for (const [name, type] of [
        ["Responsables", "usuarios"],
        ["Entrega", "date"],
        ["Hora", "time"],
        ["Hecho", "checkbox"],
        ["Código", "identifier"],
        ["Importe", "number"],
        ["Documentos", "link"],
        ["Anexos", "file"],
      ]) {
        answer = await add({ name, type });
        assert.equal(answer.error, false, `${name}: ${JSON.stringify(answer.data)}`);
      }
      answer = await add({ name: "Doble", type: "formula", formula: "{Importe} * 2", width: 300 });
      assert.equal(answer.data.column.formula, "{Importe} * 2");
      assert.equal(answer.data.column.width, 300);
      // What it refuses, and says why.
      answer = await add({ name: "fases", type: "text" });
      assert.equal(answer.error, true);
      assert.match(answer.data.error, /Ya hay una columna «Fases»/);
      answer = await add({ name: "Color", type: "color" });
      assert.equal(answer.error, true);
      assert.ok(answer.data.types.includes("select"));
      answer = await add({ name: "Sin tabla", type: "relation" });
      assert.match(answer.data.error, /related_table/);

      // Cells are written to the new columns by MCP, several values separated by commas.
      const [{ id: rowId }] = await query(
        `select id from data_row where owner_id = $1 and doc_id = $2`,
        [ana.userId, table],
      );
      for (const [column, value] of [
        ["Fases", "Diseño, Entrega"],
        ["Responsables", `${ana.name}, ${luis.name}`],
        ["Importe", "21"],
      ]) {
        answer = await tool(ana, "set_table_cell", { table, row_id: rowId, column, value });
        assert.equal(answer.error, false, `${column}: ${JSON.stringify(answer.data)}`);
      }
      assert.deepEqual(await stored("Fases"), ["Diseño", "Entrega"]);
      assert.equal((await stored("Responsables")).length, 2);

      // A change of name and of one value or several keeps the first; a new type converts.
      answer = await tool(ana, "update_table_column", {
        table,
        column: "fases",
        new_name: "Fase",
        multiple: "no",
      });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.equal(answer.data.column.multiple, false);
      assert.equal(await stored("Fase"), "Diseño");
      answer = await tool(ana, "update_table_column", { table, column: "Importe", type: "text" });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.equal(await stored("Importe"), "21");
      answer = await tool(ana, "update_table_column", { table, column: "Fase", choices: "A, B" });
      assert.deepEqual(answer.data.column.choices, ["A", "B"]);
      assert.equal(answer.data.column.name, "Fase");

      answer = await tool(ana, "list_table_columns", { table });
      const listed = Object.fromEntries(answer.data.columns.map((column) => [column.name, column]));
      assert.equal(listed.Responsables.type, "user");
      assert.equal(listed.Responsables.multiple, true);
      assert.equal(listed.Entrega.type, "date");
      assert.equal(listed.Doble.type, "formula");

      // Deleting asks for the name back.
      answer = await tool(ana, "delete_table_column", { table, column: "Hora", confirm: "sí" });
      assert.equal(answer.error, true);
      assert.ok(await field(table, "Hora"));
      answer = await tool(ana, "delete_table_column", { table, column: "Hora", confirm: "hora" });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.equal(await field(table, "Hora"), null);

      // The table shows them.
      const { page } = ana;
      await page.reload();
      await grid(page).waitFor();
      await head(page, "Responsables").waitFor();
      await shot(page, "mcp-columns");
      assert.match(await (await td(page, "Fase")).innerText(), /Diseño/);
      assert.deepEqual(errors, []);
    });

    test("MCP links two tables and chooses the column of the other one that is shown", async () => {
      const clients = (await made("/tables", { title: `Clientes ${stamp}` })).table.id;
      await made(`/tables/${clients}/fields`, { name: "Nombre" });
      await made(`/tables/${clients}/fields`, { name: "Ciudad" });
      for (const [name, city] of [
        ["Acme", "Quito"],
        ["Bolt", "Cuenca"],
      ])
        await made(`/tables/${clients}/rows`, { cells: { Nombre: name, Ciudad: city } });

      let answer = await tool(ana, "link_tables", {
        table,
        related_table: `Clientes ${stamp}`,
        column: "Tarea",
      });
      assert.equal(answer.error, true);
      assert.match(answer.data.error, /otro tipo/);

      answer = await tool(ana, "link_tables", {
        table,
        related_table: clients,
        column: "Cliente",
        shown_column: "ciudad",
        multiple: "no",
      });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.deepEqual(answer.data.column.related_table, {
        id: clients,
        title: `Clientes ${stamp}`,
      });
      assert.equal(answer.data.column.shown_column, "Ciudad");
      assert.equal(answer.data.column.multiple, false);
      const saved = await field(table, "Cliente");
      assert.equal(saved.type, "relation");
      assert.equal(saved.options.tableId, clients);

      // A cell is written by what the shown column says.
      const [{ id: rowId }] = await query(
        `select id from data_row where owner_id = $1 and doc_id = $2`,
        [ana.userId, table],
      );
      answer = await tool(ana, "set_table_cell", {
        table,
        row_id: rowId,
        column: "Cliente",
        value: "Cuenca",
      });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      assert.equal((await stored("Cliente")).length, 1);
      answer = await tool(ana, "query_table", { table });
      assert.equal(answer.data.rows[0].Cliente, "Cuenca");

      // Linking again with another shown column changes what every cell says.
      answer = await tool(ana, "link_tables", {
        table,
        related_table: clients,
        column: "Cliente",
        shown_column: "Nombre",
      });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      answer = await tool(ana, "query_table", { table });
      assert.equal(answer.data.rows[0].Cliente, "Bolt");
      answer = await tool(ana, "link_tables", {
        table,
        related_table: clients,
        shown_column: "Color",
      });
      assert.equal(answer.error, true);
      assert.deepEqual(answer.data.columns, ["Nombre", "Ciudad"]);

      const { page } = ana;
      await page.reload();
      await grid(page).waitFor();
      await until(async () => /^Bolt$/.test(await (await td(page, "Cliente")).innerText()), "Bolt");
      await shot(page, "linked");
      assert.deepEqual(errors, []);
    });
  });
}
