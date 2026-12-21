/**
 * Choosing whom to share with in an installation with more people than fit in a list: the first
 * ones, the rest by searching, and those already chosen always there. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/share-people.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { iconOf, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

for (const engine of engines)
  describe(`compartir con muchas personas (${engine})`, () => {
    let browser;
    let who;
    let page;
    const stamp = Date.now().toString(36);
    const last = `zzz-${stamp}-150`;
    before(async () => {
      browser = await (engine === "chrome"
        ? playwright.chromium.launch({ channel: "chrome" })
        : playwright[engine].launch());
      who = await member("e2esp");
      for (const text of [
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         select 'e2esp-' || $1 || '-' || i, 'Zzz ' || $1 || ' ' || i,
           'zzz-' || $1 || '-' || i || '@grafito.app', false, now(), now()
         from generate_series(1, 150) i`,
        `insert into app_user_role (user_id, role_id, login_name)
         select 'e2esp-' || $1 || '-' || i, 'miembro', 'zzz-' || $1 || '-' || i
         from generate_series(1, 150) i`,
      ])
        await query(text.replaceAll("$1", "$1::text"), [stamp]);
      ({ page } = await signIn(browser, who));
    });
    after(async () => {
      await browser?.close();
      await query(`delete from "user" where id like 'e2esp-%'`);
    });

    const open = async () => {
      await (await iconOf(page, `port:${who.dest}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Compartir/ }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Compartida" }).click();
      return dialog;
    };
    const people = (dialog) => dialog.getByRole("checkbox").count();

    test("the list stops at a hundred and searching reaches the rest", async () => {
      const dialog = await open();
      await until(async () => (await people(dialog)) >= 90, "the first people");
      assert.ok((await people(dialog)) <= 220, "it is not the whole installation");
      await dialog.getByPlaceholder("Buscar usuario u organización").fill(last);
      const found = dialog.getByRole("checkbox", { name: new RegExp(`${stamp} 150`) });
      await found.waitFor();
      assert.equal(await people(dialog), 1);
      await found.click();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      // It stays open to say that this person has no address for the notice.
      await dialog.getByText(/no tiene correo|El correo no está configurado/).waitFor();
      const grants = await query(
        `select g.user_id from share_grant g join share_item s on s.id = g.share_id where s.owner_id = $1`,
        [who.userId],
      );
      assert.deepEqual(
        grants.map((row) => row.user_id),
        [`e2esp-${stamp}-150`],
      );
    });

    test("whoever is chosen is in the list without searching, and can be taken out", async () => {
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      const dialog = await open();
      const chosen = dialog.getByRole("checkbox", { name: new RegExp(`${stamp} 150`) });
      await chosen.waitFor();
      assert.equal(await chosen.getAttribute("aria-checked"), "true");
      await dialog.getByPlaceholder("Buscar usuario u organización").fill("nadie-se-llama-asi");
      await dialog.getByText("Ningún usuario coincide.").waitFor();
      await dialog.getByPlaceholder("Buscar usuario u organización").fill("");
      await dialog.getByRole("button", { name: "Revocar" }).click();
      await until(
        async () =>
          !(
            await query(
              `select 1 from share_grant g join share_item s on s.id = g.share_id where s.owner_id = $1`,
              [who.userId],
            )
          ).length,
        "the grant gone",
      );
    });
  });
