/**
 * Two people in the same shared note at once, in a real browser against the local test stack
 * (project grafito-e2e): each sees the other's caret with their name, what the other types
 * arrives by itself, and nothing either typed is lost. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/live-editing.e2e.mjs
 *
 * Each run creates two fresh "e2elv" members; one shares a note with the other.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  engines,
  member,
  openDocument,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

for (const engine of engines) {
  describe(`edición en vivo (${engine})`, () => {
    let browser;
    let mine;
    let theirs;
    let docId;

    const stored = async () =>
      (await query(`select content from vault_doc where id = $1`, [docId]))[0].content;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      const owner = await member("e2elv");
      const guest = await member("e2elvg");
      docId = `${owner.dest}-viva`;
      await query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
           updated_at, created_by, updated_by, rev)
         values ($1, $2, 'Nota viva', 'markdown', null, $3, $4, $4, $1, $1, 1)`,
        [owner.userId, docId, "Primera línea.\n\nSegunda línea.", Date.now() - 60_000],
      );
      const shareId = `${owner.dest}-share`;
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'document', $3, 'Nota viva', 'shared', 'edit')`,
        [shareId, owner.userId, docId],
      );
      await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
        shareId,
        guest.userId,
        Date.now(),
      ]);
      mine = (await signIn(browser, owner)).page;
      theirs = (await signIn(browser, guest)).page;

      await openDocument(mine, docId);
      await mine.getByRole("button", { name: "Editar", exact: true }).click();
      await openPlace(theirs, "Compartidos conmigo");
      await theirs.locator(`[data-desktop-icon^="share:"]`).dblclick();
      await theirs.getByText("Segunda línea.").first().waitFor();
      await theirs.getByRole("button", { name: "Editar", exact: true }).click();
    });

    after(async () => {
      await browser?.close();
    });

    const myText = () => mine.getByLabel("Contenido de la nota");
    const theirText = () => theirs.getByLabel("Editar Nota viva");

    test("cada una ve el cursor de la otra, con su nombre", async () => {
      await myText().click();
      await theirText().click();
      await mine.locator("[data-remote-caret]").waitFor({ state: "attached" });
      await theirs.locator("[data-remote-caret]").waitFor({ state: "attached" });
      await mine.locator('[data-ui="editing-now"]').waitFor();
      const name = await mine.locator("[data-remote-caret]").getAttribute("data-remote-caret");
      assert.match(name, /^e2elvg/);
      if (process.env.E2E_SHOTS) {
        await theirs.keyboard.press("Shift+Home");
        await mine.waitForTimeout(2500);
        await mine.screenshot({ path: `${process.env.E2E_SHOTS}/live-owner.png` });
        await theirs.screenshot({ path: `${process.env.E2E_SHOTS}/live-guest.png` });
      }
      // The caret moves with the other person's.
      const at = () =>
        mine.locator("[data-remote-caret]").evaluate((node) => node.getBoundingClientRect().top);
      await theirText().press("Control+Home");
      let top = 0;
      await mine.waitForTimeout(3000);
      top = await at();
      await theirText().press("Control+End");
      await until(async () => (await at()) > top + 20, "el cursor baja");
    });

    test("lo que escribe una llega sola a la otra, en los dos sentidos", async () => {
      await theirText().press("Control+End");
      await theirs.keyboard.type(" De la invitada.");
      await until(
        async () => (await myText().inputValue()).includes("De la invitada."),
        "llega a la dueña",
      );
      await myText().press("Control+Home");
      await mine.keyboard.type("De la dueña. ");
      await until(
        async () => (await theirText().inputValue()).includes("De la dueña."),
        "llega a la invitada",
      );
    });

    test("las dos escribiendo a la vez no pierden nada, ni se mueve su cursor", async () => {
      await myText().press("Control+Home");
      await theirText().press("Control+End");
      const a = "uno dos tres cuatro cinco seis siete ocho nueve diez ";
      const b = " once doce trece catorce quince dieciséis diecisiete";
      await Promise.all([
        mine.keyboard.type(a, { delay: 90 }),
        theirs.keyboard.type(b, { delay: 90 }),
      ]);
      const whole = (text) => text.startsWith(a) && text.endsWith(b);
      await until(async () => whole(await stored()), "guardado entero").catch(async (error) => {
        throw new Error(`${error.message}\n${await stored()}`);
      });
      await until(async () => (await myText().inputValue()) === (await stored()), "dueña al día");
      await until(
        async () => (await theirText().inputValue()) === (await stored()),
        "invitada al día",
      );
      assert.equal(await mine.getByText("cambió mientras").count(), 0);
      assert.equal(await theirs.getByText("cambió mientras").count(), 0);
    });

    test("en la misma línea también se juntan", async () => {
      await myText().press("Control+Home");
      await mine.keyboard.type("AAA ");
      await theirText().press("Control+Home");
      await theirText().press("End");
      await theirs.keyboard.type(" ZZZ");
      await until(
        async () => {
          const [first] = (await stored()).split("\n");
          return first.startsWith("AAA ") && first.endsWith(" ZZZ");
        },
        "los dos extremos de la línea",
        30_000,
      ).catch(async (error) => {
        const texts = [await stored(), await myText().inputValue(), await theirText().inputValue()];
        throw new Error(`${error.message}\n${JSON.stringify(texts, null, 1)}`);
      });
    });

    test("guardar las dos en el mismo instante, una y otra vez, no borra nada", async () => {
      const marks = [];
      for (let round = 0; round < 12; round += 1) {
        const [a, b] = [`[a${round}] `, ` [b${round}]`];
        marks.push(a.trim(), b.trim());
        await myText().press("Control+Home");
        await theirText().press("Control+End");
        // Both stop typing, and so save, at once.
        await Promise.all([mine.keyboard.type(a), theirs.keyboard.type(b)]);
        await mine.waitForTimeout(900 + round * 40);
      }
      const missing = (text) => marks.filter((mark) => !text.includes(mark));
      await until(async () => missing(await stored()).length === 0, "todo guardado", 30_000).catch(
        async (error) => {
          throw new Error(`${error.message}: falta ${missing(await stored()).join(" ")}`);
        },
      );
    });

    test("quien deja de editar desaparece", async () => {
      await until(
        async () => (await theirText().inputValue()) === (await stored()),
        "nada sin guardar",
      );
      await theirs.getByRole("button", { name: "Leer", exact: true }).click();
      await mine.locator("[data-remote-caret]").waitFor({ state: "detached" });
    });
  });
}
