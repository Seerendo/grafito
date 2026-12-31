/**
 * A vault too big for localStorage, in a real browser against the local test stack (project
 * grafito-e2e): its copy goes to IndexedDB, the next visit asks only for what changed, and
 * nothing is lost or brought back on the way. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/large-copy.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  iconOf,
  member,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const NOTES = 1200;
/** As in src/app/vault/settle-mark.ts. */
const SETTLE_MS = 30_000;

for (const engine of engines)
  describe(`a vault too big for localStorage (${engine})`, () => {
    let browser;
    let who;
    let context;
    let page;
    const id = (n) => `big-${who.userId.slice(-8)}-${n}`;

    /** What the copy holds: documents, those without contents, and the revision read. */
    const copy = (target = page) =>
      target.evaluate(
        (owner) =>
          new Promise((resolve, reject) => {
            const request = indexedDB.open("grafito-vault");
            request.onupgradeneeded = () => request.transaction.abort();
            request.onerror = () => resolve(null);
            request.onsuccess = () => {
              const db = request.result;
              const tx = db.transaction(["docs", "rest"]);
              const docs = tx.objectStore("docs").getAll();
              const rest = tx.objectStore("rest").get(owner);
              tx.onerror = () => reject(tx.error);
              tx.oncomplete = () => {
                db.close();
                resolve({
                  docs: Object.fromEntries(
                    docs.result.map((row) => [row.id, row.value?.content.slice(0, 40) ?? null]),
                  ),
                  rev: rest.result?.sync?.rev ?? null,
                  settled: rest.result?.sync?.mark?.rev ?? null,
                });
              };
            };
          }),
        who.userId,
      );
    const row = async (n) =>
      (
        await query(`select content, deleted from vault_doc where user_id = $1 and id = $2`, [
          who.userId,
          id(n),
        ])
      )[0];
    /** Change a note as another device would. */
    const elsewhere = async (n, set, value) => {
      const [{ revision }] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [who.userId],
      );
      await query(
        `update vault_doc set ${set} = $3, updated_at = $4, rev = $5 where user_id = $1 and id = $2`,
        [who.userId, id(n), value, Date.now(), revision],
      );
    };
    /** Close the tab and open the vault again, telling how much its first pull received. */
    async function reopen(meanwhile, waitForCopy) {
      const next = await context.newPage();
      next.setDefaultTimeout(30_000);
      await page.close({ runBeforeUnload: false });
      await meanwhile?.();
      page = next;
      const isPull = (response) => decodeURIComponent(response.url()).includes('"since"');
      const bodies = [];
      const remember = (response) => {
        if (isPull(response)) bodies.push(response.body());
      };
      page.on("response", remember);
      const pull = page.waitForResponse(isPull);
      await page.goto(`${base}/`);
      await page.locator('[data-ui="taskbar"]').waitFor();
      await pull;
      if (waitForCopy) await until(waitForCopy, "all pull pages stored");
      await page.waitForTimeout(1500);
      page.off("response", remember);
      const sizes = (await Promise.all(bodies)).map((body) => body.length);
      return { received: sizes.reduce((sum, size) => sum + size, 0), sizes };
    }
    /** Write at the start of a note, in its own window. */
    async function write(n, text) {
      await (await iconOf(page, `doc:${id(n)}`)).dblclick();
      const note = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await note.getByRole("button", { name: "Editar" }).click();
      await note.locator(".cm-content, textarea").first().click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.insertText(text);
    }

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2ebig");
      await query(`update vault_state set revision = 100 where user_id = $1`, [who.userId]);
      await query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, links_json, created_at, updated_at, rev)
         select $1, $2 || g, 'Nota grande ' || g, 'markdown', $3, repeat(md5(g::text) || ' ', 300), '[]', 1700000000000, 1700000000000, 50
         from generate_series(1, $4::int) g`,
        [who.userId, id(""), who.dest, NOTES],
      );
      ({ context, page } = await signIn(browser, who));
      await until(async () => (await copy())?.rev >= 100, "the copy is written");
      // Until a revision settles (settle-mark.ts), pulls start before it: here, from the first.
      await page.waitForTimeout(SETTLE_MS + 1000);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await until(async () => (await copy()).settled >= 100, "the revision settled");
    });
    after(() => browser?.close());

    test("the next visit asks only for what changed", async () => {
      assert.equal(Object.keys((await copy()).docs).length, NOTES);
      const keys = await page.evaluate(() => Object.keys(localStorage).join());
      assert.doesNotMatch(keys, /grafito\.sync:/);
      const { received } = await reopen();
      assert.ok(received < 500_000, `${received} bytes received`);
    });

    test("what changed or was deleted elsewhere meanwhile arrives", async () => {
      await reopen(async () => {
        await elsewhere(1, "content", "cambiada en otro equipo");
        await elsewhere(2, "deleted", true);
      });
      await until(async () => {
        const { docs } = await copy();
        return docs[id(1)] === "cambiada en otro equipo" && !(id(2) in docs);
      }, "both changes are in the copy");
      assert.equal((await row(1)).content, "cambiada en otro equipo");
      assert.equal((await row(2)).deleted, true);
    });

    test("what was typed right before closing without connection is not lost", async () => {
      await write(3, "Escrito al cerrar ");
      await context.setOffline(true);
      // Closing without waiting: neither the server nor IndexedDB had time to take it.
      const next = await context.newPage();
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
      await page.close();
      await context.setOffline(false);
      assert.doesNotMatch((await row(3)).content, /Escrito al cerrar/);
      page = next;
      await page.goto(`${base}/`);
      await until(async () => /^Escrito al cerrar /.test((await row(3)).content), "it is sent");
      const mine = (await row(3)).content;
      assert.equal(mine.match(/Escrito al cerrar/g).length, 1);
      assert.ok(mine.length > 9000, "the rest of the note is still there");
    });

    test("with two tabs, the one left open keeps the copy up to date", async () => {
      const second = await context.newPage();
      await second.goto(`${base}/`);
      await second.locator('[data-ui="taskbar"]').waitFor();
      await second.waitForTimeout(1500);
      await page.close();
      page = second;
      await elsewhere(4, "content", "cambiada con dos pestañas");
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await until(
        async () => (await copy()).docs[id(4)] === "cambiada con dos pestañas",
        "the second tab writes the copy",
      );
      assert.equal(Object.keys((await copy()).docs).length, NOTES - 1);
      const { received } = await reopen();
      assert.ok(received < 500_000, `${received} bytes received`);
    });

    test("an unfinished copy is not used: the vault is read again", async () => {
      await page.evaluate(
        (owner) =>
          new Promise((resolve) => {
            const request = indexedDB.open("grafito-vault");
            request.onsuccess = () => {
              const tx = request.result.transaction(["rest"], "readwrite");
              tx.objectStore("rest").delete(owner);
              tx.oncomplete = () => resolve(request.result.close());
            };
          }),
        who.userId,
      );
      const { received, sizes } = await reopen(
        undefined,
        async () => Object.keys((await copy())?.docs ?? {}).length === NOTES - 1,
      );
      assert.ok(received > 4_000_000, `${received} bytes received`);
      assert.ok(sizes.length > 1, "recovery used more than one page");
      assert.ok(Math.max(...sizes) < 10_000_000, "no unbounded full response");
      await until(async () => (await copy())?.rev >= 100, "the copy is written again");
      assert.equal(Object.keys((await copy()).docs).length, NOTES - 1);
    });

    test("signing out leaves nothing of it in the browser", async () => {
      await page.locator('[aria-haspopup="menu"][aria-label="Cuenta"]').click();
      await page.getByRole("menuitem", { name: "Salir", exact: true }).click();
      await page.locator('[data-ui="taskbar"]').waitFor({ state: "detached" });
      await page.locator('input[type="password"]').waitFor();
      const left = await copy();
      assert.deepEqual(left, { docs: {}, rev: null, settled: null });
      const keys = await page.evaluate(() => Object.keys(localStorage).join());
      assert.doesNotMatch(keys, /grafito\.(vault|sync)/);
    });
  });
