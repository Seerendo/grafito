/**
 * A table shared from its window with another person, who opens it, reads and changes it, in a
 * real browser against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/share-table.e2e.mjs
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
  describe(`compartir una tabla (${engine})`, () => {
    let browser;
    let ana;
    let luis;
    let table;
    const seen = [];
    const listen = (page, who) => {
      page.on("pageerror", (error) => seen.push(`${who}: ${error.message}`));
      page.on("console", (line) => line.type() === "error" && seen.push(`${who}: ${line.text()}`));
      page.on("response", async (answer) => {
        if (answer.status() >= 400)
          seen.push(
            `${who}: ${answer.status()} ${answer.url()} ${(await answer.text().catch(() => "")).slice(0, 300)}`,
          );
      });
    };

    const made = async (path, body) => {
      const answer = await fetch(`${base}/api/v1${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${ana.api}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(answer.status, 201, path);
      return answer.json();
    };

    before(async () => {
      [ana, luis] = [await member("e2etab-ana"), await member("e2etab-luis")];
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
      luis.name = `Luis Mora ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [luis.name, luis.userId]);
      table = (await made("/tables", { title: `Tareas ${stamp}` })).table.id;
      await made(`/tables/${table}/fields`, { name: "Tarea" });
      await made(`/tables/${table}/fields`, { name: "Personas", type: "user" });
      await made(`/tables/${table}/rows`, { cells: { Tarea: "Primera" } });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
    });
    after(() => browser?.close());

    test("se comparte desde su ventana y quien la recibe la abre y la edita", async (t) => {
      const mine = await signIn(browser, ana);
      listen(mine.page, "ana");
      mine.page.setDefaultTimeout(15_000);
      await openDocument(mine.page, table);
      await mine.page.locator('[data-ui="table-view"]').waitFor();
      if (process.env.E2E_SHOTS)
        await mine.page.screenshot({ path: `${process.env.E2E_SHOTS}/tab-0.png` });
      try {
        await mine.page.getByRole("button", { name: "Más acciones" }).click();
        await mine.page.getByRole("button", { name: "Compartir…" }).click();
        const dialog = mine.page.getByRole("dialog");
        await dialog.getByRole("radio", { name: "Compartida" }).click();
        await dialog.getByRole("radio", { name: "Puede editar" }).click();
        await dialog.getByPlaceholder("Buscar usuario u organización").fill(luis.name);
        await dialog.getByRole("checkbox", { name: new RegExp(luis.name) }).click();
        await dialog.getByRole("button", { name: "Guardar" }).click();
        const share = await until(
          async () =>
            (
              await query(`select id from share_item where owner_id = $1 and target_id = $2`, [
                ana.userId,
                table,
              ])
            )[0]?.id,
          "la tabla compartida",
          8000,
        );
        const theirs = await signIn(browser, luis);
        luis.page = theirs.page;
        listen(theirs.page, "luis");
        theirs.page.setDefaultTimeout(15_000);
        await theirs.page.goto(`${base}/shared/${share}`);
        const grid = theirs.page.locator('[data-ui="table-view"]');
        await grid.getByText("Primera").waitFor();
        if (process.env.E2E_SHOTS)
          await theirs.page.screenshot({ path: `${process.env.E2E_SHOTS}/tab-1.png` });
        await grid.getByText("Primera").dblclick();
        await theirs.page.keyboard.press("Control+a");
        await theirs.page.keyboard.type("Cambiada");
        await theirs.page.keyboard.press("Enter");
        await until(
          async () =>
            (
              await query(
                `select 1 from data_row where owner_id = $1 and doc_id = $2 and cells::text like '%Cambiada%'`,
                [ana.userId, table],
              )
            ).length > 0,
          "el cambio de Luis",
          8000,
        );
      } catch (error) {
        if (process.env.E2E_SHOTS)
          await mine.page.screenshot({ path: `${process.env.E2E_SHOTS}/tab-fail.png` });
        if (process.env.E2E_SHOTS)
          await luis.page?.screenshot({ path: `${process.env.E2E_SHOTS}/tab-fail2.png` });
        t.diagnostic(seen.join("\n"));
        throw error;
      }
      assert.deepEqual(seen, []);
    });
  });
}
