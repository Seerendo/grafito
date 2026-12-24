/**
 * Working together in a workspace: moving things there from the Carpeta Personal, an application
 * made from a table somebody else owns, who has a document open, who may write in the channel,
 * and a table's columns that stay in sight. In a real browser against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/work-together.e2e.mjs
 *
 * Each run creates an organization with its workspace, whoever runs it (Jefa) and a member
 * (Luis) who may edit one of its folders. E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  docx,
  engines,
  folderMenu,
  iconOf,
  made,
  member,
  openPlace,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const run = Date.now().toString(36);

for (const engine of engines) {
  describe(`trabajar juntos (${engine})`, { concurrency: false }, () => {
    const org = `e2etog-${run}-${engine}`;
    const owner = `ws-${randomUUID()}`;
    const share = randomUUID();
    const id = (name) => `${org}-${name}`;
    const errors = [];
    let browser;
    let jefa;
    let luis;
    let project;
    let table;
    let app;

    const shot = (page, name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/together-${name}.png` })
        : null;
    const one = async (text, values) => (await query(text, values))[0];
    const doc = (user, docId) =>
      one(`select * from vault_doc where user_id = $1 and id = $2`, [user, docId]);
    const access = (name, level, inherit = false) =>
      query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
         values ($1, $2, $3, $4, $5)
         on conflict (owner_id, portfolio_id, user_id) do update set access = excluded.access`,
        [owner, id(name), luis.userId, level, inherit],
      );
    /** The workspace in a window of its own, in the folder these steps lead to. */
    const space = async (page, ...steps) => {
      const spaces = await openPlace(page, "Espacios de trabajo");
      await spaces.locator("[data-desktop-icon]", { hasText: org }).dblclick();
      const focused = page.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await focused.waitFor();
      const win = page.locator(`[data-window="${await focused.getAttribute("data-window")}"]`);
      for (const step of steps) {
        await win.locator("[data-desktop-icon]", { hasText: step }).first().dblclick();
        await win.locator('[aria-current="page"]', { hasText: step }).waitFor();
      }
      return win;
    };
    const openShared = async (page, title, ...steps) => {
      const win = await space(page, ...steps);
      await win.locator("[data-desktop-icon]", { hasText: title }).first().dblclick();
      const opened = page.locator(
        '[data-ui="window"][data-kind="shared-doc"][data-focused="true"]',
      );
      await opened.waitFor();
      return page.locator(`[data-window="${await opened.getAttribute("data-window")}"]`);
    };

    /** Its close button, also when another window is over it. */
    const closeWindow = async (win) => {
      await win.locator('button[aria-label^="Cerrar"]').first().dispatchEvent("click");
      await win.waitFor({ state: "detached" });
    };

    before(async () => {
      [jefa, luis] = [await member("e2etog-jefa"), await member("e2etog-luis")];
      for (const [who, name] of [
        [jefa, `Jefa Ruiz ${run}`],
        [luis, `Luis Mora ${run}`],
      ]) {
        who.name = name;
        await query(`update "user" set name = $1 where id = $2`, [name, who.userId]);
      }
      await query(`insert into app_org (id, name) values ($1, $1)`, [org]);
      for (const who of [jefa, luis])
        await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
          org,
          who.userId,
        ]);
      await query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         values ($1, $2, $3, false, now(), now())`,
        [owner, org, `${owner}@workspace.invalid`],
      );
      await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]);
      for (const [name, parent] of [
        ["Raiz", null],
        ["Obras", "Raiz"],
      ])
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
          [owner, id(name), name, parent && id(parent)],
        );
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, id("Raiz"), org],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'admin', $3)`,
        [share, jefa.userId, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [org, owner, id("Raiz"), share, Date.now()],
      );
      await access("Raiz", "read");
      await access("Obras", "edit");

      // Luis's own: a folder with another inside, a note and a table, and a loose note.
      await apiKey(luis);
      project = `${org}-proyecto`;
      for (const [folderId, name, parent] of [
        [project, "Proyecto", null],
        [`${project}-dentro`, "Dentro", project],
      ])
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev)
           values ($1, $2, $3, $4, (select revision from vault_state where user_id = $1))`,
          [luis.userId, folderId, name, parent],
        );
      table = (await made(luis, "/tables", { title: "Gastos", portfolioId: project })).table.id;
      for (let index = 1; index <= 14; index += 1)
        await made(luis, `/tables/${table}/fields`, { name: `Columna ${index}` });
      for (const value of ["Cemento", "Arena"])
        await made(luis, `/tables/${table}/rows`, {
          cells: { "Columna 1": value, "Columna 14": `Final ${value}` },
        });
      const note = (title, portfolioId) =>
        made(luis, "/notes", { title, content: "Texto", portfolioId });
      await note("Acta", `${project}-dentro`);
      await note("Suelta", null);
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access, public_token)
         values ($1, $2, 'portfolio', $3, 'Proyecto', 'public', 'read', $1)`,
        [randomUUID(), luis.userId, project],
      );

      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const who of [jefa, luis]) {
        Object.assign(who, await signIn(browser, who));
        who.page.setDefaultTimeout(8_000);
        who.page.on("pageerror", (error) => errors.push(error.message));
        await who.page.setViewportSize({ width: 1440, height: 900 });
      }
    });
    after(() => browser?.close());

    test("una carpeta pasa de la Carpeta Personal al espacio, donde se puede editar", async () => {
      const { page } = luis;
      await (await iconOf(page, `port:${project}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Mover a un espacio de trabajo…" }).click();
      const dialog = page.locator('[data-ui="to-workspace"]');
      const go = dialog.getByRole("button", { name: "Mover aquí" });
      await dialog.getByText("Aquí no puedes añadir nada").waitFor();
      assert.equal(await go.isDisabled(), true, "la raíz solo se lee");
      await dialog.getByRole("button", { name: "Obras" }).click();
      await shot(page, "move");
      await go.click();
      await dialog.waitFor({ state: "detached" });

      const folder = await one(
        `select * from vault_portfolio where user_id = $1 and name = 'Proyecto' and not deleted`,
        [owner],
      );
      assert.equal(folder.parent_id, id("Obras"));
      const moved = await doc(owner, table);
      assert.equal(moved.portfolio_id, folder.id);
      assert.equal(moved.uploaded_by, luis.userId);
      assert.equal((await doc(luis.userId, table)).deleted, true);
      const rows = await query(`select 1 from data_row where owner_id = $1 and doc_id = $2`, [
        owner,
        table,
      ]);
      assert.equal(rows.length, 2);
      // Its public link ended, and whoever brought it goes on editing it, inside too.
      assert.equal(
        (await query(`select 1 from share_item where target_id = $1`, [project])).length,
        0,
      );
      const levels = await query(
        `select access from workspace_effective_access where owner_id = $1 and user_id = $2
           and portfolio_id in (select id from vault_portfolio where user_id = $1 and name in ('Proyecto', 'Dentro'))`,
        [owner, luis.userId],
      );
      assert.deepEqual(
        levels.map((row) => row.access),
        ["edit", "edit"],
      );
      const win = await space(page, "Obras", "Proyecto", "Dentro");
      await win.locator("[data-desktop-icon]", { hasText: "Acta" }).waitFor();
    });

    test("una nota soltada en la ventana del espacio pregunta antes de mover", async () => {
      const { page } = luis;
      const suelta = await one(
        `select id from vault_doc where user_id = $1 and title = 'Suelta' and not deleted`,
        [luis.userId],
      );
      const there = await space(page, "Obras");
      const own = await showFolder(page);
      const icon = own.locator(`[data-desktop-icon="doc:${suelta.id}"]`);
      await icon.waitFor();
      const key = await there.getAttribute("data-window");
      // The windows overlap: the drop is made on the element, as the browser would hand it.
      const data = await page.evaluateHandle(() => new DataTransfer());
      await icon.dispatchEvent("dragstart", { dataTransfer: data });
      const grid = page.locator(`[data-window="${key}"] [data-ui="desktop-grid"]`);
      await grid.dispatchEvent("dragover", { dataTransfer: data });
      await grid.dispatchEvent("drop", { dataTransfer: data });
      const dialog = page.locator('[data-ui="to-workspace"]');
      await dialog.locator('[aria-current="page"]', { hasText: "Obras" }).waitFor();
      assert.equal((await doc(luis.userId, suelta.id)).deleted, false, "todavía es suya");
      await dialog.getByRole("button", { name: "Mover aquí" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal((await doc(owner, suelta.id)).portfolio_id, id("Obras"));
    });

    test("de una tabla que solo puede leer hace una aplicación suya", async () => {
      const folder = await one(
        `select id from vault_portfolio where user_id = $1 and name = 'Proyecto'`,
        [owner],
      );
      await query(
        `update workspace_access set access = 'read' where owner_id = $1 and user_id = $2 and portfolio_id = $3`,
        [owner, luis.userId, folder.id],
      );
      await query(`update vault_state set revision = revision + 1 where user_id = $1`, [owner]);
      const { page } = luis;
      await page.reload();
      const win = await openShared(page, "Gastos", "Obras", "Proyecto");
      await win.locator('[data-ui="table-view"]').getByText("Cemento").first().waitFor();
      assert.equal(await win.getByRole("button", { name: "Nueva fila" }).count(), 0);
      await win.getByRole("button", { name: "Crear una aplicación" }).click();
      const made = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await made.getByText("Arena", { exact: true }).waitFor();
      await shot(page, "app");
      app = await one(
        `select id from vault_doc
         where user_id = $1 and file_name like '%.aplicacion' and not deleted`,
        [luis.userId],
      );
      assert.ok(app, "la aplicación está en su Carpeta Personal");
    });

    test("sin acceso a la tabla, su aplicación deja de enseñarla", async () => {
      const was = await query(
        `delete from workspace_access where owner_id = $1 and user_id = $2 returning *`,
        [owner, luis.userId],
      );
      await query(`update vault_state set revision = revision + 1 where user_id = $1`, [owner]);
      const { page } = luis;
      await page.reload();
      await (await iconOf(page, `doc:${app.id}`)).dblclick();
      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await win.waitFor();
      await page.waitForTimeout(3000);
      assert.equal(await win.getByText("Arena", { exact: true }).count(), 0);
      for (const row of was)
        await query(
          `insert into workspace_access (owner_id, portfolio_id, user_id, access, inherit)
           values ($1, $2, $3, 'edit', $4)`,
          [row.owner_id, row.portfolio_id, row.user_id, row.inherit],
        );
      await query(`update vault_state set revision = revision + 1 where user_id = $1`, [owner]);
    });

    test("quien tiene abierto el documento se ve arriba, y se va al cerrarlo", async () => {
      // The windows that were open come back with the page.
      await luis.page.reload();
      const kept = luis.page.locator('[data-ui="window"][data-kind="shared-doc"]');
      await luis.page.locator('[data-ui="window"]').first().waitFor({ state: "attached" });
      await luis.page.waitForTimeout(1500);
      for (const key of await kept.evaluateAll((all) => all.map((one) => one.dataset.window)))
        await closeWindow(luis.page.locator(`[data-window="${key}"]`));
      const mine = await openShared(jefa.page, "Gastos", "Obras", "Proyecto");
      await mine.locator('[data-ui="table-view"]').waitFor();
      // Alone it shows nothing.
      await jefa.page.waitForTimeout(1000);
      await mine.locator('[data-ui="viewers"]').waitFor({ state: "detached" });
      const theirs = await openShared(luis.page, "Gastos", "Obras", "Proyecto");
      await mine.locator('[data-ui="viewers"]').click();
      const list = jefa.page.locator('[data-ui="viewers-list"]');
      await list.getByText(luis.name).waitFor();
      assert.equal(await list.getByText("Editando").count(), 2);
      await shot(jefa.page, "viewers");
      await theirs.locator('[data-ui="viewers"]').waitFor();
      await jefa.page.keyboard.press("Escape");
      await list.waitFor({ state: "detached" });
      await closeWindow(theirs);
      await mine.locator('[data-ui="viewers"]').waitFor({ state: "detached" });
    });

    test("en un documento de Office se ve igual, también en un teléfono", async () => {
      const { page } = jefa;
      await folderMenu(page, await space(page, "Obras"));
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("menuitem", { name: "Subir archivo", exact: true }).click(),
      ]);
      await chooser.setFiles({
        name: "Informe.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(docx(), "base64"),
      });
      const made = await until(
        () =>
          one(
            `select id, title from vault_doc
             where user_id = $1 and file_name like '%.docx' and file_key is not null and not deleted`,
            [owner],
          ),
        "el documento en el servidor",
      );
      const mine = page.locator('[data-ui="window"][data-kind="shared-doc"][data-focused="true"]');
      await openShared(page, made.title, "Obras");
      await luis.page.reload();
      await openShared(luis.page, made.title, "Obras");
      await mine.locator('[data-ui="viewers"]').click();
      const list = page.locator('[data-ui="viewers-list"]');
      await list.getByText(luis.name).waitFor();
      await shot(page, "office");
      await page.keyboard.press("Escape");
      await luis.page.setViewportSize({ width: 390, height: 844 });
      const button = luis.page.locator(
        '[data-ui="window"][data-kind="shared-doc"][data-focused="true"] [data-ui="viewers"]',
      );
      await button.waitFor();
      const box = await button.boundingBox();
      await shot(luis.page, "phone");
      assert.ok(box.x >= 0 && box.x + box.width <= 390, "cabe en el teléfono");
      await luis.page.setViewportSize({ width: 1440, height: 900 });
    });

    test("una columna fija se queda a la vista, y se guarda para todos", async () => {
      const { page } = jefa;
      const win = await openShared(page, "Gastos", "Obras", "Proyecto");
      const grid = win.locator('[data-ui="table-view"]');
      const head = (name) =>
        grid.locator("thead th").filter({ has: page.getByText(name, { exact: true }) });
      await head("Columna 2").getByRole("button").last().click();
      await page.getByRole("button", { name: "Fijar la columna" }).click();
      await grid.locator("thead th.pinned-cell").nth(1).waitFor();
      const left = async (cell) => (await cell.boundingBox()).x - (await grid.boundingBox()).x;
      const scroller = grid.locator("div.overflow-auto").first();
      await scroller.evaluate((node) => (node.scrollLeft = 900));
      await page.waitForTimeout(300);
      const pinned = await left(head("Columna 2"));
      assert.ok(pinned >= 0 && pinned < 80, `la columna fija está en ${pinned}`);
      assert.ok((await left(head("Columna 3"))) < 0, "las demás se desplazan");
      await shot(page, "frozen");
      const saved = await until(
        async () => {
          const row = await one(`select * from data_meta where owner_id = $1 and doc_id = $2`, [
            owner,
            table,
          ]);
          return /"frozen":\s*\["/.test(JSON.stringify(row).replaceAll("\\", "")) && row;
        },
        "se guarda",
        8000,
      );
      assert.ok(saved);
    });

    test("quien administra el espacio dice quién escribe en su canal", async () => {
      const chat = (page) => page.locator('[data-ui="chat"]');
      for (const { page } of [jefa, luis]) {
        await openPlace(page, "Chat");
        await chat(page)
          .getByRole("button", { name: new RegExp(`^${org}`) })
          .click();
        await page.locator('[data-ui="chat-text"]').waitFor();
      }
      await jefa.page.getByRole("button", { name: "Opciones de la conversación" }).click();
      await jefa.page.getByRole("menuitem", { name: "Quién puede escribir" }).click();
      const dialog = jefa.page.locator('[data-ui="chat-posting"]');
      await dialog.getByLabel("Lo que pueden todos").selectOption("read");
      // At once, without reloading.
      await luis.page.locator('[data-ui="chat-read-only"]').waitFor();
      assert.equal(await luis.page.locator('[data-ui="chat-text"]').count(), 0);
      await shot(jefa.page, "posting");
      await dialog.getByLabel(`Lo que puede ${luis.name}`).selectOption("write");
      await luis.page.locator('[data-ui="chat-text"]').fill("Gracias");
      assert.equal(
        await luis.page.getByRole("button", { name: "De la Carpeta Personal" }).count(),
        0,
        "escribir no es adjuntar",
      );
      await luis.page.keyboard.press("Enter");
      await jefa.page.keyboard.press("Escape");
      await jefa.page.locator('[data-ui="chat-messages"]').getByText("Gracias").waitFor();
      // Luis does not run the workspace: he is not offered it.
      await luis.page.getByRole("button", { name: "Opciones de la conversación" }).click();
      await luis.page.getByRole("menuitem", { name: "Guardar una copia" }).waitFor();
      assert.equal(
        await luis.page.getByRole("menuitem", { name: "Quién puede escribir" }).count(),
        0,
      );
    });

    test("sin errores en la página", () => assert.deepEqual(errors, []));
  });
}
