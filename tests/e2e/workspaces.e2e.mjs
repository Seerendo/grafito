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
import {
  base,
  engines,
  folderMenu,
  member,
  openPlace,
  pickNew,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

/**
 * The administration's "Usuarios y permisos" cards. A reload brings back the board seen last
 * (an earlier test's), and its breadcrumb is the way back to the cards.
 */
async function adminSection(page) {
  await page.goto(`${base}/admin`);
  const win = page.locator('[data-ui="window"][data-kind="admin"]');
  await win.getByRole("button", { name: "Usuarios y permisos" }).first().waitFor();
  await win.getByRole("button", { name: "Usuarios y permisos" }).last().click();
  return win;
}

/** The workspace's window on the desktop, opened from "Espacios de trabajo". */
async function workspaceWindow(page, name) {
  const shares = await openPlace(page, "Espacios de trabajo");
  await shares.locator("[data-desktop-icon]", { hasText: name }).first().dblclick();
  const win = page.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
  await win.waitFor();
  return win;
}

/** A new folder in the window's folder, from its right-click menu. */
async function newFolder(page, win, folder) {
  await folderMenu(page, win);
  await pickNew(page, "Portafolio");
  await page.getByLabel("Nombre del portafolio").fill(folder);
  await page.getByLabel("Nombre del portafolio").press("Enter");
}

/** "Espacio y permisos" of the window's folder. */
async function permissions(page, win) {
  await folderMenu(page, win);
  await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
  const dialog = page.locator('[data-ui="space-dialog"]');
  await dialog.waitFor();
  return dialog;
}

for (const engine of engines) {
  describe(`organizaciones (${engine})`, () => {
    const run = Date.now().toString(36);
    const name = `Organización ${run}`;
    let browser;
    let admin;
    let people;
    let page;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      admin = await member("e2ews-admin");
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      people = [];
      for (const who of ["ana", "luis", "eva"]) people.push(await member(`e2ews-${run}-${who}`));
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
      await win.getByPlaceholder("Buscar usuario").fill(`e2ews-${run}-`);
      await until(async () => (await list.locator("li").count()) === people.length, "the search");
      const before = await list.boundingBox();
      const names = () => list.locator("li").allTextContents();
      const rows = await names();
      for (const one of people) {
        await list.getByLabel(one.email.split("@")[0], { exact: true }).click();
        const now = await list.boundingBox();
        assert.equal(now.y, before.y, "the list stays where it was");
        assert.equal(now.height, before.height);
      }
      assert.deepEqual(await names(), rows, "in the same order");
      await until(async () => (await members()).length >= people.length, "guardadas");
      for (const one of people) assert.ok((await members()).includes(one.userId));
    });

    test("el espacio de un espacio de trabajo se queda en GB y no se multiplica", async () => {
      const GB = 1024 ** 3;
      const win = await adminSection(page);
      await win.getByRole("button", { name: "Espacios de trabajo", exact: true }).first().click();
      const row = win.locator("tr", { hasText: name });
      // Where there are many organizations the list has pages, and this one may be in another.
      await win.locator("tr").nth(1).waitFor();
      const search = win.getByPlaceholder("Buscar organización");
      if (await search.count()) await search.fill(name);
      const create = row.getByRole("button", { name: "Crear espacio de trabajo" });
      const amount = win.getByLabel(`Espacio de ${name}`);
      // The board reads its rows when it opens: wait for one of the two before choosing.
      await create.or(amount).waitFor();
      if (await create.count()) await create.click();
      const unit = row.getByLabel("Unidad");
      await amount.waitFor();
      const bytes = async () =>
        Number(
          (
            await query(
              `select w.bytes from workspace w join app_org o on o.id = w.org_id where o.name = $1`,
              [name],
            )
          )[0]?.bytes ?? -1,
        );
      await unit.selectOption("GB");
      await amount.fill("60");
      await amount.press("Enter");
      await until(async () => (await bytes()) === 60 * GB, "60 GB guardados");
      assert.equal(await unit.inputValue(), "GB", "Enter keeps the unit");
      assert.equal(await amount.inputValue(), "60");
      for (let round = 0; round < 3; round++) {
        await unit.selectOption("MB");
        assert.equal(await amount.inputValue(), "61440");
        await unit.selectOption("GB");
        assert.equal(await amount.inputValue(), "60");
      }
      await amount.focus();
      await amount.blur();
      await page.waitForTimeout(500);
      assert.equal(await bytes(), 60 * GB, "changing units saved nothing");
    });

    test("el administrador del sistema entra y crea en el espacio sin ser miembro", async () => {
      const [ws] = await query(
        `select w.share_id, w.owner_id, w.root_portfolio_id from workspace w
         join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      assert.ok(ws, "the workspace exists");
      assert.equal(
        (await query(`select 1 from app_org_member where user_id = $1`, [admin.userId])).length,
        0,
        "the administrator is in no organization",
      );
      await page.goto(`${base}/`);
      const win = await workspaceWindow(page, name);
      const folder = `Del administrador ${Date.now().toString(36)}`;
      await newFolder(page, win, folder);
      await until(
        async () =>
          (
            await query(`select 1 from vault_portfolio where user_id = $1 and name = $2`, [
              ws.owner_id,
              folder,
            ])
          ).length === 1,
        "carpeta creada por el administrador",
      );
    });

    test("al administrador no le aplica el espacio por persona", async () => {
      const [ws] = await query(
        `select w.share_id from workspace w join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      // One byte for them and for a member: the member is stopped, the administrator is not.
      for (const who of [admin, people[1]])
        await query(
          `insert into space_user (user_id, bytes) values ($1, 1)
           on conflict (user_id) do update set bytes = 1`,
          [who.userId],
        );
      try {
        const start = (target) =>
          target.evaluate(async () => {
            const token = localStorage.getItem("grafito-auth.bearer-token");
            const response = await fetch("/api/files/uploads", {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: JSON.stringify({ name: "cuota.txt", mime: "text/plain", size: 4096 }),
            });
            return response.status;
          });
        assert.equal(await start(page), 200, "the administrator uploads past a per-person limit");
        const luis = await signIn(browser, people[1]);
        assert.equal(await start(luis.page), 413, "a member is still limited");
        await luis.context.close();
        const win = await adminSection(page);
        await win.getByRole("button", { name: "Espacio personal", exact: true }).first().click();
        await win.getByPlaceholder("Filtrar").fill(admin.email.split("@")[0]);
        const row = win.locator("tr", { hasText: admin.email.split("@")[0] });
        await row.locator('[data-ui="space-exempt"]').waitFor();
      } finally {
        await query(`delete from space_user where user_id = any($1)`, [
          [admin.userId, people[1].userId],
        ]);
      }
      assert.ok(ws);
    });

    /** The folder names a person sees in the workspace, from the tree the server gives them. */
    const folders = async (who, shareId) => {
      const { page: their, context } = await signIn(browser, who);
      const token = await their.evaluate(() => localStorage.getItem("grafito-auth.bearer-token"));
      await context.close();
      const response = await fetch(`${base}/api/shared/${shareId}/tree?fresh=1`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      const [portfolios] = JSON.parse(await response.text());
      return portfolios.map((row) => row[1]);
    };

    test("una carpeta creada después de dar acceso a las subcarpetas nace con ese acceso", async () => {
      const [ws] = await query(
        `select w.share_id, w.owner_id, w.root_portfolio_id from workspace w
         join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      const luis = people[1];
      await page.goto(`${base}/`);
      const win = await workspaceWindow(page, name);
      const dialog = await permissions(page, win);
      await dialog.getByLabel("Replicar en subportafolios").check();
      await dialog
        .getByLabel(`Permiso de ${luis.email.split("@")[0]}`)
        .selectOption({ label: "Puede editar" });
      await until(
        async () =>
          (
            await query(
              `select 1 from workspace_access where owner_id = $1 and portfolio_id = $2
                 and user_id = $3 and access = 'edit' and inherit`,
              [ws.owner_id, ws.root_portfolio_id, luis.userId],
            )
          ).length === 1,
        "acceso replicado guardado",
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      // A folder made afterwards, as an upload still running makes them.
      const later = `Subida en curso ${Date.now().toString(36)}`;
      await newFolder(page, win, later);
      const [made] = await until(
        async () =>
          query(`select id from vault_portfolio where user_id = $1 and name = $2`, [
            ws.owner_id,
            later,
          ]).then((rows) => (rows.length ? rows : null)),
        "carpeta nueva",
      );
      const [level] = await query(
        `select access from workspace_effective_access
         where owner_id = $1 and portfolio_id = $2 and user_id = $3`,
        [ws.owner_id, made.id, luis.userId],
      );
      assert.equal(level?.access, "edit", "born with the access");
      assert.ok((await folders(luis, ws.share_id)).includes(later), "and they see it");
    });

    test("toda la organización recibe un permiso de una vez, y una persona puede quedar fuera", async () => {
      const [ws] = await query(
        `select w.share_id, w.owner_id, w.root_portfolio_id from workspace w
         join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      const [ana, , eva] = people;
      const before = await folders(ana, ws.share_id);
      await page.goto(`${base}/`);
      const dialog = await permissions(page, await workspaceWindow(page, name));
      await dialog.getByLabel("Replicar en subportafolios").check();
      await dialog
        .getByLabel("Permiso de toda la organización")
        .selectOption({ label: "Solo lectura" });
      await until(
        async () =>
          (
            await query(
              `select 1 from workspace_default_access where owner_id = $1 and portfolio_id = $2
                 and access = 'read'`,
              [ws.owner_id, ws.root_portfolio_id],
            )
          ).length === 1,
        "permiso de la organización guardado",
      );
      const owned = (
        await query(`select name from vault_portfolio where user_id = $1 and not deleted`, [
          ws.owner_id,
        ])
      ).map((row) => row.name);
      const after = await folders(ana, ws.share_id);
      for (const folder of owned) assert.ok(after.includes(folder), `ana sees ${folder}`);
      assert.ok(after.length > before.length, "more than before");
      // Eva left out: her own "no access" wins over the organization's.
      await dialog
        .getByLabel(`Permiso de ${eva.email.split("@")[0]}`)
        .selectOption({ label: "Sin acceso" });
      await until(
        async () =>
          (
            await query(
              `select 1 from workspace_access where owner_id = $1 and portfolio_id = $2
                 and user_id = $3 and access = 'none'`,
              [ws.owner_id, ws.root_portfolio_id, eva.userId],
            )
          ).length === 1,
        "eva fuera",
      );
      const hers = await folders(eva, ws.share_id);
      assert.ok(hers.length < after.length, "eva sees less than the rest");
      await page.keyboard.press("Escape");
    });

    test("la búsqueda encuentra lo del espacio de trabajo que se puede leer, y nada más", async () => {
      const [ws] = await query(
        `select w.share_id, w.owner_id from workspace w
         join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      const [ana, luis, eva] = people;
      const word = `zafiro${Date.now().toString(36)}`;
      const [folder] = await query(
        `select id from vault_portfolio where user_id = $1 and name like 'Subida en curso %' limit 1`,
        [ws.owner_id],
      );
      const note = async (owner, id, title, portfolioId) => {
        const [state] = await query(
          `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
          [owner],
        );
        await query(
          `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
             updated_at, rev)
           values ($1, $2, $3, 'markdown', $4, $5, $6, $6, $7)`,
          [owner, id, title, portfolioId, `Texto con ${word} dentro.`, Date.now(), state.revision],
        );
      };
      const inWorkspace = `e2ews-busca-${Date.now().toString(36)}`;
      const private_ = `${inWorkspace}-ana`;
      await note(ws.owner_id, inWorkspace, "Nota del espacio", folder.id);
      await note(ana.userId, private_, "Nota privada de Ana", ana.dest);
      await until(
        async () =>
          (
            await query(`select 1 from content_index where doc_id = any($1)`, [
              [inWorkspace, private_],
            ])
          ).length === 2,
        "indexadas",
      );
      const search = async (who) => {
        const their = await signIn(browser, who);
        await their.page.keyboard.press("Control+k");
        await their.page.keyboard.type(word);
        // The answer of the content search, before reading what it listed.
        await their.page.waitForResponse((response) => response.url().includes("_serverFn"));
        await their.page.waitForTimeout(1500);
        const titles = await their.page.getByRole("option").allTextContents();
        return { titles, ...their };
      };
      const forLuis = await search(luis);
      assert.ok(
        forLuis.titles.some((title) => title.includes("Nota del espacio")),
        "luis finds the workspace note",
      );
      assert.ok(
        !forLuis.titles.some((title) => title.includes("Nota privada de Ana")),
        "but not what is not shared with him",
      );
      await forLuis.page
        .locator('[data-ui="search-shared-hit"]', { hasText: "Nota del espacio" })
        .click();
      await forLuis.page.locator('[data-ui="window"][data-kind="shared-doc"]').first().waitFor();
      await forLuis.context.close();
      const forEva = await search(eva);
      assert.ok(
        !forEva.titles.some((title) => title.includes("Nota del espacio")),
        "eva has no access to that folder and does not find it",
      );
      await forEva.context.close();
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

    test("una organización no se borra mientras su espacio de trabajo guarde documentos", async () => {
      const [ws] = await query(
        `select w.owner_id from workspace w join app_org o on o.id = w.org_id where o.name = $1`,
        [name],
      );
      const kept = async () =>
        (
          await query(
            `select count(*)::int n from vault_doc
             where user_id = $1 and (not deleted or deleted_at is not null)`,
            [ws.owner_id],
          )
        )[0].n;
      assert.ok((await kept()) > 0, "the workspace has documents");
      const win = await adminSection(page);
      await win.getByRole("button", { name: "Organizaciones", exact: true }).first().click();
      await win.locator('[data-ui="orgs-tree"] li, [data-ui="orgs-tree"] button').nth(1).waitFor();
      const search = win.getByPlaceholder("Buscar organización");
      if (await search.count()) await search.fill(name);
      await win.getByRole("button", { name, exact: false }).first().click();
      const remove = async () => {
        const yes = win.getByRole("button", { name: "Sí", exact: true });
        if (!(await yes.count()))
          await win.getByRole("button", { name: "Eliminar", exact: true }).click();
        await yes.click();
      };
      await remove();
      await win.getByText(/todavía guarda documentos/).waitFor();
      assert.equal((await query(`select 1 from app_org where name = $1`, [name])).length, 1);

      // Emptied, it goes, and nothing of its workspace stays.
      await query(`delete from vault_doc where user_id = $1`, [ws.owner_id]);
      await remove();
      await until(
        async () => !(await query(`select 1 from app_org where name = $1`, [name])).length,
        "deleted",
      );
      assert.equal((await query(`select 1 from "user" where id = $1`, [ws.owner_id])).length, 0);
    });
  });
}
