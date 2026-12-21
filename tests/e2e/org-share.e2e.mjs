/**
 * Sharing run by organizations' administrators, in a real browser against the local test stack
 * (project grafito-e2e): whoever runs a workspace shares one of its folders with another
 * organization; that organization's administrator gives its people part of it (never more);
 * a folder is published with a public link for everything inside it; and one item is taken out
 * of the folder's link. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/org-share.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

/** An organization with a workspace (root folder `root`) run by `admin`. */
async function workspaceOf(org, name, admin, members) {
  const owner = `ws-${randomUUID()}`;
  const share = randomUUID();
  const root = `${org}-raiz`;
  await query(`insert into app_org (id, name) values ($1, $2)`, [org, name]);
  for (const who of [admin, ...members])
    await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [org, who.userId]);
  await query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, false, now(), now())`,
    [owner, name, `${owner}@workspace.invalid`],
  );
  await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]);
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 1)`,
    [owner, root, name],
  );
  await query(
    `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
     values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
    [share, owner, root, name],
  );
  await query(`insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`, [
    share,
    org,
    Date.now(),
  ]);
  await query(
    `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'admin', $3)`,
    [share, admin.userId, Date.now()],
  );
  await query(
    `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
     values ($1, $2, $3, $4, null, $5)`,
    [org, owner, root, share, Date.now()],
  );
  return { org, name, owner, share, root };
}

async function folder(owner, id, name, parentId) {
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
    [owner, id, name, parentId],
  );
}

async function note(owner, id, title, portfolioId) {
  await query(
    `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at,
       updated_at, created_by, updated_by, rev)
     values ($1, $2, $3, 'markdown', $4, $5, $6, $6, 'e2e', 'e2e', 1)`,
    [owner, id, title, `${title} ${stamp}`, portfolioId, Date.now()],
  );
}

/** What a person sees as shared with them, by the API, as the "Compartidos" list asks it. */
async function sharedTree(token, shareId) {
  const response = await fetch(`${base}/api/shared/${shareId}/tree`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return response.status;
}

for (const engine of engines) {
  describe(`compartir como administrador de organización (${engine})`, () => {
    let browser;
    let adminA;
    let adminB;
    let bea;
    let beto;
    let origin;
    let target;
    const projects = `proyectos-${stamp}`;
    const inside = `dentro-${stamp}`;
    const report = `informe-${stamp}`;
    const deep = `hondo-${stamp}`;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      [adminA, adminB, bea, beto] = [
        await member("e2eorg-admina"),
        await member("e2eorg-adminb"),
        await member("e2eorg-bea"),
        await member("e2eorg-beto"),
      ];
      origin = await workspaceOf(`e2eorg-a-${stamp}`, `Origen ${stamp}`, adminA, []);
      target = await workspaceOf(`e2eorg-b-${stamp}`, `Destino ${stamp}`, adminB, [bea, beto]);
      await folder(origin.owner, projects, "Proyectos", origin.root);
      await folder(origin.owner, inside, "Dentro", projects);
      await note(origin.owner, report, "Informe", projects);
      await note(origin.owner, deep, "Hondo", inside);
    });
    after(async () => {
      await browser?.close();
      for (const space of [origin, target]) {
        if (!space) continue;
        await query(`delete from app_org where id = $1`, [space.org]).catch(() => undefined);
        await query(`delete from "user" where id = $1`, [space.owner]).catch(() => undefined);
      }
    });

    /** The window of the workspace, from the start menu. */
    async function workspaceWindow(page) {
      const shares = await openPlace(page, "Espacios de trabajo");
      await shares.locator("[data-desktop-icon]", { hasText: origin.name }).first().dblclick();
      const focused = page.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await focused.waitFor();
      // The same window when a dialog takes the focus.
      return page.locator(
        `[data-ui="window"][data-window="${await focused.getAttribute("data-window")}"]`,
      );
    }

    async function shareDialogOf(page, icon) {
      await icon.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Compartir…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Privada" }).waitFor();
      return dialog;
    }

    test("comparte una carpeta del espacio con otra organización y su admin la reparte", async () => {
      const { page } = await signIn(browser, adminA);
      const win = await workspaceWindow(page);
      const dialog = await shareDialogOf(
        page,
        win.locator(`[data-desktop-icon="port:${projects}"]`),
      );
      await dialog.getByRole("radio", { name: "Compartida" }).click();
      await dialog.getByPlaceholder("Buscar usuario u organización").fill(`Destino ${stamp}`);
      await dialog.getByRole("checkbox", { name: new RegExp(`Destino ${stamp}`) }).click();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      const [shared] = await until(async () => {
        const rows = await query(
          `select s.id, s.access from share_item s join share_org_grant g on g.share_id = s.id
             where s.owner_id = $1 and s.target_id = $2 and g.org_id = $3`,
          [origin.owner, projects, target.org],
        );
        return rows.length ? rows : null;
      }, "la carpeta compartida con la organización");
      assert.equal(shared.access, "read");
      await page.context().close();

      // Antes de repartir: los dos de la organización destino la abren.
      const beaIn = await signIn(browser, bea);
      const betoIn = await signIn(browser, beto);
      assert.equal(await sharedTree(beaIn.token, shared.id), 200);
      assert.equal(await sharedTree(betoIn.token, shared.id), 200);

      const theirs = await signIn(browser, adminB);
      await theirs.page.goto(`${base}/shared`);
      const section = theirs.page.locator('[data-ui="org-shares"]');
      await section.getByText("Proyectos").waitFor();
      await section.locator('[data-ui="org-share-manage"]').first().click();
      const manage = theirs.page.getByRole("dialog");
      const whole = manage.getByLabel("Toda la organización");
      await whole.waitFor();
      // Se compartió solo lectura: nadie puede recibir edición.
      const levels = await whole.evaluate((select) =>
        [...select.options].map((option) => option.value),
      );
      assert.deepEqual(levels, ["", "none", "read"]);
      const answered = () =>
        theirs.page.waitForResponse(
          (response) =>
            response.request().method() === "POST" && response.url().includes("/_serverFn/"),
        );
      let saved = answered();
      await whole.selectOption("none");
      await saved;
      const beaLogin = (await query(`select name from "user" where id = $1`, [bea.userId]))[0].name;
      saved = answered();
      await manage.getByLabel(`Permiso de ${beaLogin}`).selectOption("read");
      await saved;
      await until(
        async () =>
          (
            await query(
              `select 1 from share_org_member where share_id = $1 and user_id = $2 and access = 'read'`,
              [shared.id, bea.userId],
            )
          ).length > 0,
        "el permiso de Bea",
      );
      // Ahora solo la elegida la abre.
      assert.equal(await sharedTree(beaIn.token, shared.id), 200);
      assert.notEqual(await sharedTree(betoIn.token, shared.id), 200);
      for (const one of [beaIn, betoIn, theirs]) await one.context.close();
    });

    test("publica una carpeta replicando y quita un elemento de su enlace", async () => {
      const { page, context } = await signIn(browser, adminA);
      const win = await workspaceWindow(page);
      const dialog = await shareDialogOf(
        page,
        win.locator(`[data-desktop-icon="port:${projects}"]`),
      );
      // Si la primera prueba la dejó compartida, se vuelve pública.
      await dialog.getByRole("radio", { name: "Pública" }).click();
      await dialog.locator('[data-ui="share-replicate"]').check();
      await dialog.getByRole("button", { name: /Crear enlace|Guardar/ }).click();
      await dialog.getByRole("status").waitFor();
      const links = await until(async () => {
        const rows = await query(
          `select target_id, public_token from share_item
             where owner_id = $1 and visibility = 'public' order by target_id`,
          [origin.owner],
        );
        return rows.length === 4 ? rows : null;
      }, "un enlace para la carpeta y otro para cada cosa dentro");
      assert.deepEqual(
        links.map((row) => row.target_id).sort(),
        [deep, inside, report, projects].sort(),
      );
      assert.equal(new Set(links.map((row) => row.public_token)).size, 4);
      const folderToken = links.find((row) => row.target_id === projects).public_token;
      const publicBody = async (token) =>
        (await fetch(`${base}/api/public/${token}/tree?fresh=1`)).text();
      assert.ok((await publicBody(folderToken)).includes(deep));
      await page.keyboard.press("Escape");

      // Quitar «Dentro» del enlace de la carpeta: se lleva lo que tiene dentro.
      await win.locator(`[data-desktop-icon="port:${projects}"]`).dblclick();
      const item = await shareDialogOf(page, win.locator(`[data-desktop-icon="port:${inside}"]`));
      await item.locator('[data-ui="share-public-places"]').getByText("Proyectos").waitFor();
      await item.locator('[data-ui="share-exclude"]').click();
      await item.getByRole("button", { name: "Volver a incluir" }).waitFor();
      const left = await query(
        `select target_id from share_item where owner_id = $1 and visibility = 'public' order by target_id`,
        [origin.owner],
      );
      assert.deepEqual(left.map((row) => row.target_id).sort(), [report, projects].sort());
      const body = await publicBody(folderToken);
      assert.ok(body.includes(report), "el informe sigue en el enlace de la carpeta");
      assert.ok(!body.includes(deep), "lo de «Dentro» ya no se ve");
      await context.close();
    });
  });
}
