/**
 * The administration screens in an installation with more people, organizations and portfolios
 * than fit in a page: pages, searching for somebody outside the first one, and every action on
 * them. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/admin-people.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const GB = 1024 ** 3;

for (const engine of engines)
  describe(`administrar a muchas personas (${engine})`, () => {
    let browser;
    let page;
    let win;
    const stamp = Date.now().toString(36);
    const last = `Zzz ${stamp} 150`;
    const lastId = `e2eap-${stamp}-150`;
    const org = (i) => `Zzz org ${stamp} ${String(i).padStart(3, "0")}`;
    const orgId = (i) => `e2eap-org-${stamp}-${i}`;

    before(async () => {
      browser = await (engine === "chrome"
        ? playwright.chromium.launch({ channel: "chrome" })
        : playwright[engine].launch());
      const admin = await member("e2eap");
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      for (const text of [
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         select 'e2eap-' || $1 || '-' || i, 'Zzz ' || $1 || ' ' || i,
           'zap-' || $1 || '-' || i || '@grafito.app', false, now(), now()
         from generate_series(1, 150) i`,
        `insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt")
         select id, id, 'credential', id, now(), now() from "user"
         where id like 'e2eap-' || $1 || '-%'`,
        `insert into app_user_role (user_id, role_id, login_name)
         select 'e2eap-' || $1 || '-' || i, 'miembro', 'zap-' || $1 || '-' || i
         from generate_series(1, 150) i`,
        `insert into vault_portfolio (user_id, id, name, parent_id, rev)
         select 'e2eap-' || $1 || '-150', 'f' || i, 'Carpeta ' || i, null, 1
         from generate_series(1, 120) i`,
        `insert into app_org (id, name, parent_id)
         select 'e2eap-org-' || $1 || '-' || i, 'Zzz org ' || $1 || ' ' || lpad(i::text, 3, '0'),
           case when i = 120 then 'e2eap-org-' || $1 || '-1' end
         from generate_series(1, 120) i`,
      ])
        await query(text.replaceAll("$1", "$1::text"), [stamp]);
      ({ page } = await signIn(browser, admin));
    });
    after(async () => {
      await browser?.close();
      await query(`delete from "user" where id in (select w.owner_id from workspace w
        where w.org_id like 'e2eap-org-%')`);
      await query(`delete from app_org where id like 'e2eap-org-%'`);
      await query(`delete from "user" where id like 'e2eap-%'`);
    });

    const board = async (name) => {
      await page.goto(`${base}/admin`);
      win = page.locator('[data-ui="window"][data-kind="admin"]');
      await win.getByRole("button", { name: "Usuarios y permisos" }).first().waitFor();
      await win.getByRole("button", { name: "Usuarios y permisos" }).last().click();
      await win.getByRole("button", { name, exact: true }).first().click();
    };
    const pager = () => win.locator('[data-ui="pager"]').first();
    const one = async (locator, label) => {
      await until(async () => (await locator.count()) === 1, label);
      return locator;
    };

    test("users: a page at a time, and the last one is found and changed", async () => {
      await board("Usuarios");
      const rows = win.locator('[data-ui="admin-content"] li');
      await pager().waitFor();
      assert.equal(await rows.count(), 100);
      const first = await rows.first().textContent();
      await pager().getByRole("button", { name: "Siguiente" }).click();
      await pager().getByText("Página 2").waitFor();
      await until(async () => (await rows.first().textContent()) !== first, "the second page");
      await pager().getByRole("button", { name: "Anterior" }).click();
      await until(async () => (await rows.first().textContent()) === first, "the first again");

      await win.getByPlaceholder("Buscar usuario").fill(`zap-${stamp}-150`);
      await one(rows, "only the one searched");
      await rows.getByText(last, { exact: true }).click();
      let dialog = page.getByRole("dialog", { name: "Actualizar usuario" });
      await dialog.locator("select").selectOption({ label: "Administrador" });
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await dialog.waitFor({ state: "detached" });
      const role = async () =>
        (await query(`select role_id from app_user_role where user_id = $1`, [lastId]))[0].role_id;
      assert.equal(await role(), "admin");
      assert.equal(await win.getByPlaceholder("Buscar usuario").inputValue(), `zap-${stamp}-150`);

      await rows.getByText(last, { exact: true }).click();
      dialog = page.getByRole("dialog", { name: "Actualizar usuario" });
      assert.equal(await dialog.locator("select").inputValue(), "admin", "the list was read again");
      await dialog.locator("select").selectOption("miembro");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await role(), "miembro");

      await rows.getByText(last, { exact: true }).click();
      // Without a connection it says so, and the form can be sent again.
      await page.route("**/_serverFn/**", (route) =>
        route.request().method() === "POST" ? route.abort() : route.continue(),
      );
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await dialog.getByText("No se pudo completar.").waitFor();
      assert.ok(await dialog.getByRole("button", { name: "Guardar" }).isEnabled());
      await page.unroute("**/_serverFn/**");
      await dialog.getByRole("button", { name: /Reenviar/ }).click();
      await win.getByText(/^(Se envió el acceso|No se envió el correo)/).waitFor();
      assert.equal(
        (await query(`select 1 from app_temp_access where user_id = $1`, [lastId])).length,
        1,
      );
    });

    test("users: somebody outside the first page is deleted", async () => {
      await board("Usuarios");
      await win.getByPlaceholder("Buscar usuario").fill(`zap-${stamp}-149`);
      const rows = win.locator('[data-ui="admin-content"] li');
      await one(rows, "only the one searched");
      await rows.getByRole("button", { name: "Eliminar" }).click();
      await rows.getByRole("button", { name: "Sí" }).click();
      await win.getByText("Ningún usuario coincide.").waitFor();
      assert.equal(
        (await query(`select 1 from "user" where id = $1`, [`e2eap-${stamp}-149`])).length,
        0,
      );
    });

    test("organizations: searched, with members from outside the first page", async () => {
      await board("Organizaciones");
      const tree = win.locator('[data-ui="orgs-tree"]');
      await tree.locator('[data-ui="pager"]').waitFor();
      assert.equal(await tree.locator("li").count(), 100);
      await tree.getByPlaceholder("Buscar organización").fill(org(120));
      await one(tree.locator("li"), "only the one searched");
      // Its parent is not in the list: it says where it is.
      await tree.getByText(`${org(1)} › ${org(120)}`).click();
      const list = win.locator('[data-ui="org-people"]');
      await list.waitFor();
      await win.getByPlaceholder("Buscar usuario").fill(last);
      const box = list.getByLabel(last, { exact: true });
      await one(list.locator("li"), "the person searched");
      await box.click();
      const inside = async () =>
        (
          await query(`select org_id from app_org_member where user_id = $1 order by org_id`, [
            lastId,
          ])
        ).map((row) => row.org_id);
      // Joining it joins the one above.
      await until(async () => (await inside()).length === 2, "in both");
      await win.getByText(/^1 miembros directos · 1/).waitFor();
      // Without searching, members come first.
      await win.getByPlaceholder("Buscar usuario").fill("");
      await until(async () => (await list.locator("li").count()) === 100, "a page of people");
      assert.ok(await list.locator("li").first().getByRole("checkbox").isChecked());
      assert.match(await list.locator("li").first().textContent(), new RegExp(last));
      await box.click();
      await until(async () => (await inside()).length === 1, "out of this one only");
      assert.deepEqual(await inside(), [orgId(1)]);

      await win.getByRole("button", { name: "Renombrar" }).click();
      await win.getByLabel("Nuevo nombre").fill(`${org(120)} bis`);
      await win.getByRole("button", { name: "Guardar" }).click();
      await win.getByRole("heading", { name: `${org(120)} bis` }).waitFor();
      await win.getByRole("button", { name: "Eliminar" }).click();
      await win.getByRole("button", { name: "Sí" }).click();
      // The one above stays selected.
      await win.getByRole("heading", { name: org(1), exact: true }).waitFor();
      assert.equal((await query(`select 1 from app_org where id = $1`, [orgId(120)])).length, 0);
    });

    test("workspaces: created, given space and an administrator among many", async () => {
      await query(
        `insert into app_org_member (org_id, user_id)
         select $1, id from "user" where id like $2 on conflict do nothing`,
        [orgId(110), `e2eap-${stamp}-%`],
      );
      await board("Espacios de trabajo");
      await win.getByPlaceholder("Buscar organización").fill(org(110));
      const row = win.locator("tbody tr");
      await one(row, "only the one searched");
      await row.getByRole("button", { name: "Crear espacio de trabajo" }).click();
      const amount = row.getByLabel(`Espacio de ${org(110)}`);
      await amount.waitFor();
      await row.getByLabel("Unidad").selectOption("GB");
      await amount.fill("3");
      await amount.press("Enter");
      const bytes = async () =>
        Number(
          (await query(`select bytes from workspace where org_id = $1`, [orgId(110)]))[0].bytes,
        );
      await until(async () => (await bytes()) === 3 * GB, "3 GB");

      await row.getByRole("button", { name: "Añadir administrador" }).click();
      const dialog = page.getByRole("dialog", { name: `Administrador de ${org(110)}` });
      await until(async () => (await dialog.locator("li").count()) === 100, "the first hundred");
      await dialog.getByPlaceholder("Buscar usuario").fill(`zap-${stamp}-150`);
      await one(dialog.locator("li"), "the person searched");
      await dialog.locator("li button").click();
      const remove = row.getByRole("button", { name: `Quitar a ${last}` });
      await remove.waitFor();
      const admins = () =>
        query(
          `select g.user_id from share_grant g join workspace w on w.share_id = g.share_id
           where w.org_id = $1 and g.access = 'admin'`,
          [orgId(110)],
        );
      assert.deepEqual(await admins(), [{ user_id: lastId }]);
      await remove.click();
      await remove.waitFor({ state: "detached" });
      assert.equal((await admins()).length, 0);
    });

    test("space by person and by portfolio, for somebody outside the first page", async () => {
      await board("Espacio personal");
      const rows = win.locator("tbody tr");
      await pager().waitFor();
      assert.equal(await rows.count(), 100);
      await win.getByPlaceholder("Filtrar").fill(`zap-${stamp}-150`);
      await one(rows, "only the one searched");
      await rows.getByLabel("Unidad").selectOption("GB");
      const amount = rows.getByLabel(`Espacio de ${last}`);
      await amount.fill("2");
      await amount.press("Enter");
      await until(
        async () =>
          Number(
            (await query(`select bytes from space_user where user_id = $1`, [lastId]))[0]?.bytes,
          ) ===
          2 * GB,
        "2 GB",
      );

      await board("Espacio por portafolio");
      await pager().waitFor();
      assert.equal(await rows.count(), 100);
      await win.getByPlaceholder("Filtrar").fill(`${last} Carpeta 117`);
      await one(rows, "only the one searched");
      await rows.getByLabel("Unidad").selectOption("GB");
      const folder = rows.getByLabel("Espacio de Carpeta 117");
      await folder.fill("1");
      await folder.press("Enter");
      await until(
        async () =>
          Number(
            (
              await query(
                `select bytes from space_portfolio where owner_id = $1 and portfolio_id = 'f117'`,
                [lastId],
              )
            )[0]?.bytes,
          ) === GB,
        "1 GB",
      );
    });

    test("assigned space: its lists have pages and search too", async () => {
      await page.goto(`${base}/admin`);
      await win.getByRole("button", { name: "Monitorización y logs" }).first().waitFor();
      await win.getByRole("button", { name: "Monitorización y logs" }).last().click();
      await win.getByRole("button", { name: "Espacio asignado", exact: true }).first().click();
      const people = win.locator('[data-ui="assigned-space"] section').last();
      await people.locator('[data-ui="pager"]').waitFor();
      assert.equal(await people.locator("tbody tr").count(), 100);
      await people.getByPlaceholder("Buscar usuario").fill(last);
      await one(people.locator("tbody tr"), "only the one searched");
      assert.match(await people.locator("tbody tr").textContent(), /2 GB/);
    });
  });
