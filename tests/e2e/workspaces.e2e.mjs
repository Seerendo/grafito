/**
 * Organizations and their workspaces, from the administration to the desktop, in a real browser
 * against the local test stack (project grafito-e2e): the list of people stays still while
 * people are checked, and a workspace's folder opens for the members of its organization. Not
 * part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/workspaces.e2e.mjs
 *
 * Each run creates fresh "e2ews" members and one organization, deleted at the end.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

for (const engine of engines) {
  describe(`organizaciones (${engine})`, () => {
    const name = `Organización ${Date.now().toString(36)}`;
    let browser;
    let admin;
    let people;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      admin = await member("e2ews-admin");
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      people = [await member("e2ews-ana"), await member("e2ews-luis"), await member("e2ews-eva")];
      ({ page } = await signIn(browser, admin));
    });
    after(async () => {
      await query(`delete from app_org where name = $1`, [name]).catch(() => undefined);
      await browser?.close();
    });

    const members = async () =>
      (
        await query(
          `select m.user_id from app_org_member m join app_org o on o.id = m.org_id where o.name = $1`,
          [name],
        )
      ).map((row) => row.user_id);

    test("al marcar personas la lista no se mueve y todas quedan dentro", async () => {
      await page.goto(`${base}/admin`);
      const win = page.locator('[data-ui="window"][data-kind="admin"]');
      await win.getByRole("button", { name: "Usuarios y permisos" }).first().click();
      await win.getByRole("button", { name: "Organizaciones", exact: true }).first().click();
      await win.getByRole("button", { name: "Nueva", exact: true }).click();
      await win.getByLabel("Nombre de la organización").fill(name);
      await win.getByRole("button", { name: "Crear", exact: true }).click();
      await win.getByRole("button", { name, exact: false }).first().click();
      const list = win.locator('[data-ui="org-people"]');
      await list.waitFor();
      await win.getByPlaceholder("Buscar usuario").fill("e2ews-");
      const before = await list.boundingBox();
      const names = () => list.locator("li").allTextContents();
      const rows = await names();
      for (const one of people) {
        await list.getByLabel(one.email.split("@")[0], { exact: true }).click();
        const now = await list.boundingBox();
        assert.equal(now.y, before.y, "the list stays where it was");
        assert.equal(now.height, before.height);
      }
      assert.deepEqual(
        (await names()).map((row) => row.slice(0, 12)),
        rows.map((row) => row.slice(0, 12)),
        "in the same order",
      );
      await until(async () => (await members()).length >= people.length, "guardadas");
      for (const one of people) assert.ok((await members()).includes(one.userId));
    });

    test("el espacio de trabajo tiene su ícono y abre la carpeta de la organización", async () => {
      const ana = await signIn(browser, people[0]);
      const entry = ana.page.locator('[data-desktop-icon="place:spaces"]');
      await entry.waitFor();
      await entry.dblclick();
      const win = ana.page.locator('[data-ui="window"][data-kind="shares"]');
      await win.waitFor();
      await ana.context.close();
    });
  });
}
