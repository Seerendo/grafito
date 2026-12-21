/**
 * Personal space and that of a workspace are apart: each has its own use, its own limits and its
 * own administrator. In a real browser against the local test stack (project grafito-e2e). Not
 * part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/space.e2e.mjs
 *
 * Each run creates fresh "e2espace" members and one organization.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  folderMenu,
  member,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";
const stamp = Date.now().toString(36);
const MB = 1024 ** 2;

for (const engine of engines) {
  describe(`espacio personal y de espacios de trabajo (${engine})`, () => {
    const name = `Reparto ${stamp}`;
    const org = `e2espace-${stamp}`;
    const owner = `ws-${randomUUID()}`;
    const share = randomUUID();
    const root = `${org}-0`;
    const folder = `${org}-1`;
    const login = (who) => who.email.split("@")[0];
    let browser;
    let admin;
    let ana;
    let luis;
    /** The request ana's window made to limit a folder, to send it again as somebody else. */
    let saved;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      [admin, ana, luis] = [
        await member("e2espace-admin"),
        await member("e2espace-ana"),
        await member("e2espace-luis"),
      ];
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      await query(`insert into app_org (id, name) values ($1, $2)`, [org, name]);
      for (const who of [ana, luis])
        await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
          org,
          who.userId,
        ]);
      await query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         values ($1, $2, $3, false, now(), now())`,
        [owner, name, `${owner}@workspace.invalid`],
      );
      await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]);
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev)
         values ($1, $2, $3, null, 1), ($1, $4, 'Obra', $2, 1)`,
        [owner, root, name, folder],
      );
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, root, name],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at)
         values ($1, $2, 'admin', $3)`,
        [share, ana.userId, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [org, owner, root, share, 50 * MB, Date.now()],
      );
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $3, 'edit')`,
        [owner, folder, luis.userId],
      );
      // Luis has no personal space left for anything.
      await query(`insert into space_user (user_id, bytes) values ($1, 1)`, [luis.userId]);
    });
    after(async () => {
      await query(`delete from space_user where user_id = $1`, [luis?.userId]).catch(() => null);
      await query(`delete from app_org where id = $1`, [org]).catch(() => null);
      await browser?.close();
    });

    const put = async (who, path, bytes) => {
      const response = await fetch(`${base}/dav/${path.map(encodeURIComponent).join("/")}`, {
        method: "PUT",
        headers: {
          authorization: `Basic ${Buffer.from(`${login(who)}:${PASSWORD}`).toString("base64")}`,
        },
        body: "x".repeat(bytes),
      });
      return { status: response.status, text: await response.text() };
    };
    const inside = (file) => ["Compartidos", name, "Obra", file];

    const limitOf = async (id) => {
      const [row] = await query(
        `select bytes from space_portfolio where owner_id = $1 and portfolio_id = $2`,
        [owner, id],
      );
      return row ? Number(row.bytes) : null;
    };
    const total = async () =>
      Number((await query(`select bytes from workspace where org_id = $1`, [org]))[0].bytes);

    /** «Espacio y permisos» of the workspace, or of its folder. */
    async function spaceOf(page, deep) {
      await page.goto(`${base}/`);
      const shares = await openPlace(page, "Espacios de trabajo");
      await shares.locator("[data-desktop-icon]", { hasText: name }).first().dblclick();
      const win = page.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await win.waitFor();
      if (deep) {
        await win.locator(`[data-desktop-icon="port:${folder}"]`).dblclick();
        await win.locator(`[data-desktop-icon="port:${folder}"]`).waitFor({ state: "detached" });
      }
      await folderMenu(page, win);
      await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
      const dialog = page.locator('[data-ui="space-dialog"]');
      await dialog.waitFor();
      return dialog;
    }

    /** Send the request that limited the folder as whoever `page` is, changed if asked. */
    const again = (page, change = (body) => body) =>
      page.evaluate(
        async ({ url, headers, body }) => {
          const token = localStorage.getItem("grafito-auth.bearer-token");
          const response = await fetch(url, {
            method: "POST",
            headers: { ...headers, authorization: `Bearer ${token}` },
            body,
          });
          return response.text();
        },
        { ...saved, body: change(saved.body) },
      );

    test("a full personal space does not stop an upload to the workspace", async () => {
      const own = await put(luis, ["Personal", "propio.txt"], 4096);
      assert.ok([413, 507].includes(own.status), `personal: ${own.status} ${own.text}`);
      const shared = await put(luis, inside("obra.txt"), 4096);
      assert.equal(shared.status, 201, shared.text);
    });

    test("personal space leaves out what is in the workspace", async () => {
      const { page, context } = await signIn(browser, admin);
      await page.goto(`${base}/admin`);
      const win = page.locator('[data-ui="window"]').filter({ hasText: "Administración" }).last();
      await win.getByRole("button", { name: "Usuarios y permisos" }).last().click();
      await win.getByRole("button", { name: "Espacio personal", exact: true }).first().click();
      await win.getByPlaceholder("Filtrar").fill(login(luis));
      const rows = win.locator("tbody tr");
      await until(async () => (await rows.count()) === 1, "only Luis");
      assert.match(await rows.locator("td").nth(1).textContent(), /^0\s/);
      await context.close();
    });

    test("whoever administers the workspace limits its folders and people, not its total", async () => {
      const { page, context } = await signIn(browser, ana);
      let dialog = await spaceOf(page, false);
      await dialog.getByLabel(`Espacio de ${login(luis)} aquí`).waitFor();
      assert.equal(await dialog.getByLabel("Espacio del portafolio").count(), 0, "the total");

      dialog = await spaceOf(page, true);
      const amount = dialog.getByLabel("Espacio del portafolio");
      const request = page.waitForRequest(
        (item) =>
          item.method() === "POST" &&
          item.url().includes("/_serverFn/") &&
          (item.postData() ?? "").includes(folder) &&
          (item.postData() ?? "").includes('"bytes"'),
      );
      await amount.fill("1");
      await amount.press("Enter");
      const sent = await request;
      const headers = await sent.allHeaders();
      saved = {
        url: sent.url(),
        body: sent.postData(),
        headers: Object.fromEntries(
          Object.entries(headers).filter(([key]) => /^(content-type|accept|x-)/.test(key)),
        ),
      };
      await until(async () => (await limitOf(folder)) !== null, "folder limited");
      const limit = await limitOf(folder);

      const person = dialog.getByLabel(`Espacio de ${login(luis)} aquí`);
      await person.fill("2");
      await person.press("Enter");
      const theirs = () =>
        query(`select bytes from space_member where owner_id = $1 and user_id = $2`, [
          owner,
          luis.userId,
        ]);
      // More than the folder has is refused, whoever asks.
      await dialog
        .getByText(/asignad|supera|pasa|más/i)
        .first()
        .waitFor();
      assert.equal((await theirs()).length, 0);
      await person.fill("1");
      await person.press("Enter");
      await until(async () => (await theirs()).length === 1, "person limited");

      // The same request for the workspace's root is not theirs.
      const before = await total();
      const answer = await again(page, (body) => body.replaceAll(folder, root));
      assert.match(answer, /Solo el administrador del sistema/);
      assert.equal(await total(), before, "the total stays");
      assert.equal(await limitOf(root), null);
      assert.equal(await limitOf(folder), limit);
      await context.close();
    });

    test("a member who only edits sets no limit", async () => {
      const [{ bytes }] = await query(
        `update space_portfolio set bytes = 5000 where owner_id = $1 and portfolio_id = $2
         returning bytes`,
        [owner, folder],
      );
      const { page, context } = await signIn(browser, luis);
      const answer = await again(page);
      assert.match(answer, /Solo el administrador/);
      assert.equal(await limitOf(folder), Number(bytes));
      await context.close();
    });

    test("the folder's limit stops uploads inside it", async () => {
      await query(`delete from space_member where owner_id = $1`, [owner]);
      const refused = await put(luis, inside("otra.txt"), 4096);
      assert.ok([413, 507].includes(refused.status), `${refused.status} ${refused.text}`);
      const fits = await put(luis, inside("cabe.txt"), 100);
      assert.equal(fits.status, 201, fits.text);
    });
  });
}
