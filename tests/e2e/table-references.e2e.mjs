/**
 * Columns of a table that point elsewhere (a row of another table and the column of it that is
 * shown, a user, a calendar event), in a real browser, by REST and by MCP, against the local test
 * stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/table-references.e2e.mjs
 *
 * Each run creates fresh "e2eref-" members. E2E_SHOTS: a folder for screenshots.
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

for (const engine of engines) {
  describe(`columnas que señalan a otra parte (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let luis;
    let catalog; // products: Clave, Nombre, Precio
    let orders; // the table under test
    const calendarId = `e2eref-cal-${stamp}`;
    const eventId = `e2eref-ev-${stamp}`;
    const seriesId = `e2eref-se-${stamp}`;
    const eventTitle = `Entrega secreta ${stamp}`;
    const errors = [];

    const made = async (path, body) => {
      const answer = await call(ana, "POST", `/api/v1${path}`, body);
      assert.equal(answer.status, 201, `${path}: ${answer.text}`);
      return answer.data;
    };
    const shot = (page, name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/ref-${name}.png` })
        : null;
    const grid = (page) => page.locator('[data-ui="table-view"]');
    const head = (page, name) => grid(page).locator("thead th").filter({ hasText: name });
    const td = async (page, name, row = 0) => {
      const titles = await grid(page).locator("thead th").allTextContents();
      const column = titles.findIndex((title) => title.includes(name));
      assert.ok(column >= 0, `${name} in ${titles}`);
      return grid(page).locator("tbody tr").nth(row).locator("td").nth(column);
    };
    /** Add a column with the + button, name it and give it its type. */
    const addColumn = async (page, name, type) => {
      await grid(page).getByRole("button", { name: "Nueva columna", exact: true }).click();
      const menu = page.locator('[data-ui="popover"]:not([role="listbox"])');
      if (!(await menu.isVisible().catch(() => false)))
        await head(page, /Columna \d/)
          .getByRole("button")
          .click();
      await menu.getByLabel("Nombre").fill(name);
      await menu.getByLabel("Nombre").press("Tab");
      await head(page, name).waitFor();
      await pickIn(page, menu, "Tipo", type);
      return menu;
    };
    const pickIn = async (page, menu, label, option) => {
      await menu.locator("label").filter({ hasText: label }).getByRole("button").click();
      const list = page.locator('[role="listbox"][data-ui="popover"]');
      await list.getByRole("option", { name: option, exact: true }).click();
    };
    const stored = async (name) => {
      const [row] = await query(
        `select r.cells -> f.id as value from data_row r join data_field f
           on f.owner_id = r.owner_id and f.doc_id = r.doc_id and f.name = $3
         where r.owner_id = $1 and r.doc_id = $2 and not r.deleted order by r.position limit 1`,
        [ana.userId, orders, name],
      );
      return row?.value ?? null;
    };

    before(async () => {
      [ana, luis] = [await member("e2eref-ana"), await member("e2eref-luis")];
      ana.api = await tokenOf(ana);
      luis.api = await tokenOf(luis);
      luis.login = luis.email.split("@")[0];
      luis.name = `Luis Peña ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [luis.name, luis.userId]);

      const now = Date.now();
      await query(
        `insert into calendar (id, owner_id, name, created_at) values ($1, $2, 'Reparto', $3)`,
        [calendarId, ana.userId, now],
      );
      const start = new Date();
      start.setDate(start.getDate() + 2);
      start.setHours(10, 0, 0, 0);
      const day = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
      ana.day = day;
      for (const [id, title, rule] of [
        [eventId, eventTitle, null],
        [seriesId, `Ronda ${stamp}`, "FREQ=DAILY;COUNT=5"],
      ])
        await query(
          `insert into calendar_event (id, calendar_id, kind, title, all_day, start_at, end_at,
             last_at, start_date, end_date, time_zone, rule, spans, created_by, created_at, updated_at)
           values ($1, $2, 'event', $3, false, $4::bigint, $4::bigint + 3600000,
             $4::bigint + 864000000, $5, $5, 'UTC', $6, $6::text is not null, $7, $8, $8)`,
          [id, calendarId, title, start.getTime(), day, rule, ana.userId, now],
        );

      catalog = (await made("/tables", { title: `Productos ${stamp}` })).table.id;
      const fields = [];
      for (const [name, type] of [
        ["Clave", "text"],
        ["Producto", "text"],
        ["Precio", "number"],
      ])
        fields.push((await made(`/tables/${catalog}/fields`, { name, type })).field.id);
      ana.catalogFields = fields;
      // More rows than the first page of any list.
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at)
         select $1, $2, 'fila-' || i, i, jsonb_build_object($3::text, 'K' || i, $4::text,
           'Artículo ' || i, $5::text, i), $6, $6 from generate_series(1, 300) i`,
        [ana.userId, catalog, ...fields, now],
      );
      orders = (await made("/tables", { title: `Pedidos ${stamp}` })).table.id;
      await made(`/tables/${orders}/fields`, { name: "Pedido" });
      await made(`/tables/${orders}/rows`, { cells: { Pedido: "Uno" } });

      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const who of [ana, luis]) {
        Object.assign(who, await signIn(browser, who));
        await who.page.setViewportSize({ width: 1440, height: 900 });
        who.page.setDefaultTimeout(15_000);
        who.page.on("pageerror", (error) => errors.push(error.message));
      }
      await openDocument(ana.page, orders);
      await grid(ana.page).waitFor();
    });
    after(async () => {
      for (const who of [ana, luis]) await who?.context?.close().catch(() => undefined);
      await query(`delete from calendar where id = $1`, [calendarId]);
      await browser?.close();
    });

    test("a relation shows the column that is chosen, and finds any row of the catalog", async () => {
      const { page } = ana;
      const menu = await addColumn(page, "Artículo", "Relación");
      await pickIn(page, menu, "Tabla relacionada", `Productos ${stamp}`);
      await menu.getByText("Columna que se muestra").waitFor();
      await shot(page, "menu");
      await page.keyboard.press("Escape");

      // Without choosing, the first text column.
      await (await td(page, "Artículo")).click();
      const picker = page.locator('[data-ui="popover"]:not([role="listbox"])');
      await picker.getByLabel("Buscar filas").fill("K290");
      await picker.getByRole("button", { name: "K290", exact: true }).click();
      await picker.getByRole("button", { name: "Listo" }).click();
      await until(async () => (await stored("Artículo"))?.length === 1, "the row is saved", 10_000);
      assert.deepEqual(await stored("Artículo"), [{ tableId: catalog, rowId: "fila-290" }]);
      assert.match(await (await td(page, "Artículo")).innerText(), /^K290$/);

      // Choosing one changes what every cell says, and what is searched.
      await head(page, "Artículo").getByRole("button").first().click();
      await pickIn(page, menu, "Columna que se muestra", "Producto");
      await until(
        async () => /^Artículo 290$/.test(await (await td(page, "Artículo")).innerText()),
        "the product's name",
        10_000,
      );
      await page.keyboard.press("Escape");
      await (await td(page, "Artículo")).click();
      await picker.getByLabel("Buscar filas").fill("articulo 299");
      await picker.getByRole("button", { name: "Artículo 299" }).click();
      await shot(page, "relation");
      await picker.getByRole("button", { name: "Listo" }).click();
      await until(async () => (await stored("Artículo"))?.length === 2, "two rows", 10_000);
      assert.match(await (await td(page, "Artículo")).innerText(), /Artículo 290\s+Artículo 299/);
    });

    test("a user is found by name, kept by id, and only the name is seen", async () => {
      const { page } = ana;
      await addColumn(page, "Encargado", "Usuario de Grafito");
      await page.keyboard.press("Escape");
      const answers = [];
      page.on("response", (response) => {
        if (/_serverFn|_server/.test(response.url()))
          void response
            .text()
            .then((text) => answers.push(text))
            .catch(() => undefined);
      });
      await (await td(page, "Encargado")).click();
      const picker = page.locator('[data-ui="popover"]:not([role="listbox"])');
      const search = picker.getByLabel("Buscar usuarios");
      await search.waitFor();
      await page.waitForTimeout(600);
      assert.equal(await picker.getByRole("listitem").count(), 0, "nobody is listed unasked");
      await search.fill(luis.login);
      await picker.getByText("Nada coincide.").waitFor();
      await search.fill(`luis peña ${stamp}`);
      await picker.getByRole("button", { name: luis.name }).click();
      await shot(page, "user");
      await picker.getByRole("button", { name: "Listo" }).click();
      await until(async () => (await stored("Encargado"))?.length === 1, "saved", 10_000);
      assert.deepEqual(await stored("Encargado"), [{ userId: luis.userId }]);
      assert.equal((await (await td(page, "Encargado")).innerText()).trim(), luis.name);
      assert.ok(
        answers.some((text) => text.includes(luis.name)),
        "the answers were read",
      );
      assert.ok(
        !answers.some((text) => text.includes(luis.email) || text.includes(luis.login)),
        "neither login nor email",
      );
      // The name follows the person.
      luis.name = `Luis Nuevo ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [luis.name, luis.userId]);
      const { data, text } = await call(ana, "GET", `/api/v1/tables/${orders}`);
      assert.deepEqual(data.table.rows[0].cells.Encargado, [
        { userId: luis.userId, label: luis.name },
      ]);
      assert.ok(!text.includes(luis.email) && !text.includes(luis.login));
    });

    test("an event is found, says when it is, and opens the calendar on its day", async () => {
      const { page } = ana;
      await addColumn(page, "Entrega", "Evento");
      await page.keyboard.press("Escape");
      await (await td(page, "Entrega")).click();
      const picker = page.locator('[data-ui="popover"]:not([role="listbox"])');
      // The next ones are offered before anything is written.
      await picker.getByRole("button", { name: new RegExp(eventTitle) }).waitFor();
      await shot(page, "event");
      await picker.getByLabel("Buscar eventos").fill("entrega secreta");
      await picker.getByRole("button", { name: new RegExp(eventTitle) }).click();
      await picker.getByRole("button", { name: "Listo" }).click();
      await until(async () => (await stored("Entrega"))?.length === 1, "saved", 10_000);
      assert.deepEqual(await stored("Entrega"), [{ eventId, occurrence: null }]);
      const cell = await td(page, "Entrega");
      assert.match(await cell.innerText(), new RegExp(`${eventTitle} · .*10:00`));
      await shot(page, "table");
      await cell.getByRole("button", { name: new RegExp(eventTitle) }).click();
      await page
        .locator(`[data-ui="calendar"] [data-event="${eventTitle}"]`)
        .first()
        .waitFor({ timeout: 20_000 });
      await page
        .locator('[data-ui="window"][data-kind="calendar"]')
        .getByRole("button", { name: "Cerrar" })
        .first()
        .click();
    });

    test("REST writes them by name and by id, and says what it does not find", async () => {
      const row = await made(`/tables/${orders}/rows`, {
        cells: {
          Pedido: "Dos",
          Artículo: "artículo 250",
          Encargado: luis.name.toLowerCase(),
          Entrega: seriesId,
        },
      });
      const { cells } = row.row;
      assert.deepEqual(cells.Artículo, [
        { tableId: catalog, rowId: "fila-250", label: "Artículo 250" },
      ]);
      assert.equal(cells.Encargado[0].userId, luis.userId);
      assert.equal(cells.Entrega[0].label, `Ronda ${stamp}`);
      for (const bad of [{ Encargado: "Nadie Así" }, { Artículo: "Artículo 9999" }])
        assert.equal(
          (await call(ana, "POST", `/api/v1/tables/${orders}/rows`, { cells: bad })).status,
          400,
          JSON.stringify(bad),
        );
      const { data } = await call(
        ana,
        "GET",
        `/api/v1/tables/${orders}/rows/${row.row.id}/history`,
      );
      assert.match(JSON.stringify(data), /Artículo 250/);
      // A day of a series that was changed is that changed day; one taken out says nothing.
      const id = `${eventId}-dia`;
      await query(
        `insert into calendar_event (id, calendar_id, kind, title, all_day, start_at, end_at,
           last_at, start_date, end_date, time_zone, series_id, occurrence, created_by, created_at, updated_at)
         select $1, calendar_id, kind, 'Ronda movida', all_day, start_at + 7200000, end_at + 7200000,
           end_at + 7200000, start_date, end_date, time_zone, id, start_date, created_by, created_at, updated_at
         from calendar_event where id = $2`,
        [id, seriesId],
      );
      await query(`update calendar_event set excluded = $1 where id = $2`, [ana.day, seriesId]);
      const label = async () =>
        (await call(ana, "GET", `/api/v1/tables/${orders}`)).data.table.rows[1].cells.Entrega[0]
          .label;
      assert.equal(await label(), "Ronda movida");
      await query(`delete from calendar_event where id = $1`, [id]);
      assert.equal(await label(), "");
    });

    test("sharing the table shares neither the event nor the other table", async () => {
      const shareId = randomUUID();
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'document', $3, $4, 'shared', 'edit')`,
        [shareId, ana.userId, orders, `Pedidos ${stamp}`],
      );
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'edit', $3)`,
        [shareId, luis.userId, Date.now()],
      );
      const { page } = luis;
      const seen = [];
      page.on("response", (response) =>
        response
          .text()
          .then((text) => seen.push(text))
          .catch(() => undefined),
      );
      await page.goto(`${base}/shared/${shareId}`);
      await grid(page).waitFor();
      await until(
        async () => (await (await td(page, "Encargado")).innerText()).includes(luis.name),
        "the user's name",
        15_000,
      );
      assert.equal((await (await td(page, "Entrega")).innerText()).trim(), "(no disponible)");
      assert.doesNotMatch(await (await td(page, "Artículo")).innerText(), /Artículo/);
      await shot(page, "shared");
      assert.ok(
        !seen.some((text) => text.includes(eventTitle) || text.includes("Artículo 290")),
        "nothing of the event or the catalog reached the browser",
      );
      const ask = await call(luis, "POST", "/api/mcp", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "query_table", arguments: { table: orders } },
      });
      assert.match(ask.text, new RegExp(luis.name));
      assert.ok(!ask.text.includes(eventTitle) && !ask.text.includes("Artículo 290"), ask.text);

      // With the calendar shared too, the event is there.
      await query(
        `insert into calendar_user_grant (calendar_id, user_id, access, granted_at) values ($1, $2, 'read', $3)`,
        [calendarId, luis.userId, Date.now()],
      );
      await page.reload();
      await grid(page).waitFor();
      await until(
        async () => (await (await td(page, "Entrega")).innerText()).includes(eventTitle),
        "the event once its calendar is shared",
        15_000,
      );
    });

    test("they are filled in the form too, never in the public one", async () => {
      const { page } = ana;
      await grid(page).getByRole("button", { name: "Formulario" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Rellenar" }).click();
      await dialog.getByLabel("Pedido").fill("Tres");
      const field = (name) => dialog.getByRole("group", { name });
      await field("Artículo").getByLabel("Buscar filas").fill("articulo 123");
      await field("Artículo").getByRole("button", { name: "Artículo 123" }).click();
      await field("Encargado").getByLabel("Buscar usuarios").fill(`luis nuevo ${stamp}`);
      await field("Encargado").getByRole("button", { name: luis.name }).click();
      await field("Entrega").getByLabel("Buscar eventos").fill("secreta");
      await field("Entrega")
        .getByRole("button", { name: new RegExp(eventTitle) })
        .click();
      await shot(page, "form");
      await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
      await dialog.getByText("Enviado. Gracias.").waitFor();
      await page.keyboard.press("Escape");
      const added = grid(page).locator("tbody tr").filter({ hasText: "Tres" });
      await until(
        async () => {
          const text = await added.innerText();
          return ["Artículo 123", luis.name, eventTitle].every((name) => text.includes(name));
        },
        "the row of the form",
        10_000,
      );
      // Its public link asks for the text alone.
      const { data } = await call(ana, "GET", `/api/v1/tables/${orders}`);
      const fields = data.table.fields.map((item) => ({ id: item.id, required: false }));
      const token = `e2eref-${stamp}-${randomUUID()}`;
      assert.equal(fields.length, 4);
      await query(
        `insert into data_form (owner_id, doc_id, title, description, fields, public_token, enabled)
         values ($1, $2, 'F', '', $3, $4, true)`,
        [ana.userId, orders, JSON.stringify(fields), token],
      );
      await page.goto(`${base}/f/${token}`);
      await page.getByText("Pedido").first().waitFor();
      const shown = await page.locator("body").innerText();
      for (const name of ["Artículo", "Encargado", "Entrega"])
        assert.ok(!shown.includes(name), name);
    });

    test("no page error in the whole run", () => assert.deepEqual(errors, []));
  });
}
