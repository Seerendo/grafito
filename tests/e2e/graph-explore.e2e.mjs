/**
 * What the window of the graph has to find one's way in it, in a real browser against the local
 * test stack (project grafito-e2e): the search, only the relations between documents, and the
 * legend of the communities. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/graph-explore.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const EACH = 12;

for (const engine of engines)
  describe(`finding one's way in the graph (${engine})`, () => {
    let browser;
    let who;
    let page;
    const tail = () => who.userId.slice(-8);
    const graph = () => page.locator('[data-ui="window"][data-kind="graph"]');
    const search = () => graph().locator('[data-ui="graph-search"]');
    const relations = () => graph().locator('[data-ui="graph-relations"]');
    const legend = () => graph().locator('[data-ui="graph-legend"]');

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2egrafo");
      await query(`update vault_state set revision = 10 where user_id = $1`, [who.userId]);
      // Two folders. Every document is linked to its folder and to the next one of it; the last
      // of the first folder only to its folder.
      for (const name of ["Vacunación", "Rabia"]) {
        const folder = `${name}-${tail()}`;
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 10)`,
          [who.userId, folder, name],
        );
        for (let n = 1; n <= EACH; n++) {
          const alone = name === "Vacunación" && n === EACH;
          const links = [{ targetId: folder, kind: "referencia", target: "portfolio" }];
          const last = name === "Vacunación" ? EACH - 1 : EACH;
          for (const step of alone ? [] : [1, 2])
            links.push({
              targetId: `${folder}-${((n - 1 + step) % last) + 1}`,
              kind: "referencia",
            });
          await query(
            `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, links_json, created_at, updated_at, rev)
             values ($1, $2, $3, 'markdown', $4, 'Texto', $5, 1700000000000, 1700000000000, 10)`,
            [who.userId, `${folder}-${n}`, `${name} informe ${n}`, folder, JSON.stringify(links)],
          );
        }
      }
      ({ page } = await signIn(browser, who));
      await until(
        async () =>
          (await query(`select 1 from graph_sync where owner_id = $1 and rev >= 10`, [who.userId]))
            .length > 0,
        "the vault is in the graph",
      );
      await page.keyboard.press("Control+k");
      await page.getByRole("option", { name: /Mostrar u ocultar grafo/ }).click();
      await graph().locator("canvas").first().waitFor();
      const all = graph().getByRole("button", { name: "Todo", exact: true });
      if (await all.count()) await all.click();
    });
    after(() => browser?.close());

    test("a document is found by words of its title, in any order and without accents", async () => {
      await search().fill("3 vacunacion");
      const options = graph().getByRole("option");
      await options.first().waitFor();
      assert.deepEqual(
        await options.evaluateAll((all) => all.map((one) => one.firstChild.textContent)),
        ["Vacunación informe 3"],
      );
      await page.keyboard.press("Enter");
      await options.first().waitFor({ state: "detached" });
      assert.equal(await search().inputValue(), "Vacunación informe 3");
      // Esc clears the search, and does not close the window.
      await page.keyboard.press("Escape");
      assert.equal(await search().inputValue(), "");
      assert.equal(await graph().count(), 1);
      await search().fill("no existe");
      await graph().getByText("Ningún documento con ese título.").waitFor();
      await page.keyboard.press("Escape");
    });

    test("only relations: what has no other link is outside, and the choice stays", async () => {
      await relations().click();
      assert.equal(await relations().getAttribute("aria-pressed"), "true");
      await search().fill(`vacunacion informe ${EACH}`);
      await graph().getByText("Está fuera de lo que se ve ahora.").waitFor();
      await graph().getByRole("button", { name: "Ver todo el grafo" }).click();
      await graph().getByRole("option").first().waitFor();
      assert.equal(await relations().getAttribute("aria-pressed"), "false");
      await page.keyboard.press("Escape");
      await relations().click();
      assert.equal(await page.evaluate(() => localStorage.getItem("grafito.graph.relations")), "1");
      await relations().click();
    });

    test("the legend names the communities by their folder, and one can be highlighted", async () => {
      // The analysis runs behind; the graph asks for it when it is opened again.
      await until(async () => {
        if ((await legend().count()) > 0) return true;
        await page.reload();
        await page.locator('[data-ui="taskbar"]').waitFor();
        if ((await graph().count()) === 0) {
          await page.keyboard.press("Control+k");
          await page.getByRole("option", { name: /Mostrar u ocultar grafo/ }).click();
        }
        await graph().locator("canvas").first().waitFor();
        await page.waitForTimeout(3_000);
        return (await legend().count()) > 0;
      }, "the legend");
      for (const name of ["Vacunación", "Rabia"])
        await legend().getByRole("button", { name }).waitFor();
      const one = legend().getByRole("button", { name: "Rabia" });
      await one.click();
      assert.equal(await one.getAttribute("aria-pressed"), "true");
      await one.click();
      assert.equal(await one.getAttribute("aria-pressed"), "false");
      await legend().getByRole("button", { name: "Comunidades" }).click();
      assert.equal(await one.count(), 0);
    });
  });
