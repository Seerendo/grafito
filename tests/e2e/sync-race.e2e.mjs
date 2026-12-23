/**
 * Synchronization when things cross, in a real browser against the local test stack (project
 * grafito-e2e): the server reserves a revision and then writes, so a browser can read past a
 * change that is not there yet; and what was done without a connection meets what changed
 * elsewhere meanwhile. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/sync-race.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  base,
  engines,
  folderMenu,
  iconOf,
  mcpTool,
  member,
  pickNew,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";

for (const engine of engines)
  describe(`synchronization while writing (${engine})`, () => {
    let browser;
    let who;
    let page;
    const token = `gft_${randomBytes(32).toString("base64url")}`;

    async function api(method, path, body) {
      const response = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
      return JSON.parse(text);
    }
    const wake = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const revision = async () =>
      Number(
        (await query(`select revision from vault_state where user_id = $1`, [who.userId]))[0]
          .revision,
      );
    /** The browser has read up to this revision. */
    const reads = (rev) =>
      page.waitForFunction(
        ([key, at]) => JSON.parse(localStorage.getItem(key) ?? "{}").rev >= at,
        [`grafito.sync:${who.userId}`, rev],
      );

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2esync");
      await query(
        `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
        [
          randomUUID(),
          who.userId,
          token.slice(0, 10),
          createHash("sha256").update(token).digest("hex"),
        ],
      );
    });
    after(async () => {
      await browser?.close();
    });

    test("a change written after a later revision was read still arrives", async () => {
      const notes = [];
      for (const title of ["lenta", "rápida"])
        notes.push(
          (await api("POST", "/notes", { title, content: "antes", portfolioId: who.dest })).note,
        );
      const [slow, quick] = notes;
      ({ page } = await signIn(browser, who));
      page.setDefaultTimeout(20_000);
      const icon = await iconOf(page, `doc:${slow.id}`);
      await reads(await revision());

      // Its row is held: the change has its revision, and waits to be written.
      const holder = new pg.Client({ connectionString: DATABASE_URL });
      await holder.connect();
      try {
        const from = await revision();
        await holder.query("begin");
        await holder.query(`select 1 from vault_doc where user_id = $1 and id = $2 for update`, [
          who.userId,
          slow.id,
        ]);
        const saving = api("PATCH", `/notes/${slow.id}`, { title: "lenta cambiada" });
        await until(async () => (await revision()) > from, "the slow change has its revision");
        await api("PATCH", `/notes/${quick.id}`, { title: "rápida cambiada" });
        await wake();
        await reads(await revision());
        await holder.query("commit");
        await saving;
      } finally {
        await holder.end();
      }
      await wake();
      await icon.getByText("lenta cambiada").waitFor();
    });

    test("a folder renamed right after another change of it keeps its new name", async () => {
      const name = `Carpeta ${Date.now()}`;
      const { portfolio } = await api("POST", "/portfolios", { name });
      await wake();
      await reads(await revision());
      const icon = await iconOf(page, `port:${portfolio.id}`);
      await icon.click();
      await page.keyboard.press("F2");
      const box = page.getByRole("dialog").getByRole("textbox");
      await box.fill("Otro nombre");
      await box.press("Enter");
      const stored = async () =>
        (
          await query(`select name from vault_portfolio where user_id = $1 and id = $2`, [
            who.userId,
            portfolio.id,
          ])
        )[0].name;
      await until(async () => (await stored()) === "Otro nombre", "renamed", 15_000);
      await wake();
      await page.waitForTimeout(1500);
      assert.equal(await stored(), "Otro nombre");
      await icon.getByText("Otro nombre").waitFor();
    });

    /** In the note just created, which opens to be read. */
    async function startWriting() {
      const note = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await note.getByRole("button", { name: "Editar" }).click();
      await note.locator(".cm-content, textarea").first().click();
    }
    async function agent(name, args) {
      const answer = await mcpTool({ api: token }, name, args);
      assert.ok(!answer.error, JSON.stringify(answer.data));
    }
    /** Do something without a connection while something else happens on the server. */
    async function apart(here, there) {
      await page.context().setOffline(true);
      try {
        await here();
        await page.waitForTimeout(2000);
        await there();
      } finally {
        await page.context().setOffline(false);
      }
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    }

    test("a note written in a folder deleted elsewhere meanwhile is not lost", async () => {
      const { portfolio } = await api("POST", "/portfolios", { name: `Borrada ${Date.now()}` });
      await wake();
      const win = await showFolder(page, portfolio.id);
      await apart(
        async () => {
          await folderMenu(page, win);
          await pickNew(page, "Nota");
          await startWriting();
          await page.keyboard.type("Texto escrito sin conexión");
        },
        () => agent("delete_portfolio", { id: portfolio.id, confirm: portfolio.name }),
      );
      const stored = async () =>
        (
          await query(
            `select id, portfolio_id from vault_doc
             where user_id = $1 and not deleted and content like '%escrito sin conexión%'`,
            [who.userId],
          )
        )[0];
      await until(async () => await stored(), "the note reached the server", 15_000);
      const note = await stored();
      assert.equal(note.portfolio_id, null, "it is in a folder that exists");
      await iconOf(page, `doc:${note.id}`);
    });

    test("nor one that is on its way when its folder is deleted", async () => {
      const { portfolio } = await api("POST", "/portfolios", { name: `Al vuelo ${Date.now()}` });
      await wake();
      const win = await showFolder(page, portfolio.id);
      let held = false;
      const deleteFirst = async (route) => {
        if (!held && (route.request().postData() ?? "").includes("escrito al vuelo")) {
          held = true;
          await agent("delete_portfolio", { id: portfolio.id, confirm: portfolio.name });
        }
        await route.continue();
      };
      await page.route("**/_serverFn/**", deleteFirst);
      await folderMenu(page, win);
      await pickNew(page, "Nota");
      await startWriting();
      await page.keyboard.insertText("Texto escrito al vuelo");
      const stored = async () =>
        (
          await query(
            `select id, portfolio_id from vault_doc
             where user_id = $1 and not deleted and content like '%escrito al vuelo%'`,
            [who.userId],
          )
        )[0];
      await until(async () => await stored(), "the note reached the server", 15_000);
      await page.unroute("**/_serverFn/**", deleteFirst);
      assert.equal(held, true, "the folder was deleted while the note was on its way");
      const note = await stored();
      assert.equal(note.portfolio_id, null, "it is in a folder that exists");
      await wake();
      await iconOf(page, `doc:${note.id}`);
    });

    test("two folders moved into each other at once do not both disappear", async () => {
      const folders = [];
      for (const name of ["Una", "Otra"])
        folders.push(
          (await api("POST", "/portfolios", { name: `${name} ${Date.now()}` })).portfolio,
        );
      const [first, second] = folders;
      await wake();
      const icon = await iconOf(page, `port:${first.id}`);
      const target = await iconOf(page, `port:${second.id}`);
      await apart(
        () => icon.dragTo(target),
        () => agent("update_portfolio", { id: second.id, parent_id: first.id }),
      );
      const parents = async () =>
        Object.fromEntries(
          (
            await query(
              `select id, parent_id from vault_portfolio where user_id = $1 and id in ($2, $3)`,
              [who.userId, first.id, second.id],
            )
          ).map((row) => [row.id, row.parent_id]),
        );
      await wake();
      await page.waitForTimeout(4000);
      assert.deepEqual(await parents(), { [first.id]: null, [second.id]: first.id });
      await iconOf(page, `port:${second.id}`);
    });
  });
