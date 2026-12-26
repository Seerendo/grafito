/**
 * Moving documents and folders inside a workspace by dragging them: onto a folder, onto a step of
 * the path, several at once, and what is refused. In a real browser against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/workspace-move.e2e.mjs
 *
 * Each run creates an organization, its workspace and a fresh "e2emove-" member who may edit
 * some of its folders. E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const run = Date.now().toString(36);

for (const engine of engines) {
  describe(`mover en un espacio de trabajo (${engine})`, { concurrency: false }, () => {
    const org = `e2emove-${run}-${engine}`;
    const owner = `ws-${randomUUID()}`;
    const share = randomUUID();
    const id = (name) => `${org}-${name}`;
    const errors = [];
    let browser;
    let luis;
    let page;
    let win;

    const folder = (name, parent) =>
      query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
        [owner, id(name), name, parent && id(parent)],
      );
    const access = (name, level) =>
      query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access) values ($1, $2, $3, $4)`,
        [owner, id(name), luis.userId, level],
      );
    const note = (key, title, parent, size = null) =>
      query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, file_name, file_mime,
           file_size, links_json, pinned, created_at, updated_at, created_by, updated_by, rev, deleted)
         values ($1, $2, $3, $4, $5, 'Texto', $6, $7, $8, '[]', false, $9, $9, 'x', 'x', 1, false)`,
        [
          owner,
          id(key),
          title,
          size ? "file" : "markdown",
          id(parent),
          size && `${title}.bin`,
          size && "application/octet-stream",
          size,
          Date.now() - 1000,
        ],
      );
    const placeOf = async (key) =>
      (
        await query(`select portfolio_id from vault_doc where user_id = $1 and id = $2`, [
          owner,
          id(key),
        ])
      )[0].portfolio_id;
    const parentOf = async (name) =>
      (
        await query(`select parent_id from vault_portfolio where user_id = $1 and id = $2`, [
          owner,
          id(name),
        ])
      )[0].parent_id;
    const icon = (kind, name) => win.locator(`[data-desktop-icon="${kind}:${id(name)}"]`);
    const step = (name) =>
      win.getByRole("navigation", { name: "Ruta" }).getByRole("button", { name, exact: true });
    const enter = async (name) => {
      await icon("port", name).dblclick();
      await win.locator('[aria-current="page"]', { hasText: name }).waitFor();
    };
    /** The message of the dialog that says why something did not move, closed afterwards. */
    const refused = async (text) => {
      const dialog = page.locator('[data-ui="dialog"]').filter({ hasText: text });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    };

    before(async () => {
      luis = await member("e2emove-luis");
      await query(`insert into app_org (id, name) values ($1, $1)`, [org]);
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
        org,
        luis.userId,
      ]);
      await query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         values ($1, $2, $3, false, now(), now())`,
        [owner, org, `${owner}@workspace.invalid`],
      );
      await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]);
      for (const [name, parent] of [
        ["Raiz", null],
        ["Obras", "Raiz"],
        ["Planos", "Obras"],
        ["Reservado", "Obras"],
        ["Archivo", "Raiz"],
        ["Normas", "Raiz"],
        ["Borradores", "Normas"],
      ])
        await folder(name, parent);
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, id("Raiz"), org],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [org, owner, id("Raiz"), share, Date.now()],
      );
      for (const name of ["Raiz", "Normas"]) await access(name, "read");
      for (const name of ["Obras", "Planos", "Reservado", "Archivo", "Borradores"])
        await access(name, "edit");
      await note("uno", "Uno", "Obras");
      await note("dos", "Dos", "Obras");
      await note("tres", "Tres", "Obras");
      await note("igual-a", "Igual", "Obras");
      await note("igual-b", "Igual", "Planos");
      await note("pesado", "Pesado", "Obras", 5000);
      await note("secreto", "Secreto", "Reservado");
      await note("norma", "Norma", "Normas");
      await query(
        `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, 'confidential')`,
        [owner, id("Reservado")],
      );

      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      Object.assign(luis, await signIn(browser, luis));
      ({ page } = luis);
      page.setDefaultTimeout(15_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      const spaces = await openPlace(page, "Espacios de trabajo");
      await spaces.locator("[data-desktop-icon]", { hasText: org }).dblclick();
      win = page.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await win.waitFor();
    });
    after(async () => {
      await query(`delete from app_org where id = $1`, [org]).catch(() => undefined);
      await browser?.close();
    });

    test("a folder takes a colour from its menu, where it may be edited", async () => {
      await enter("Obras");
      await icon("port", "Planos").click({ button: "right" });
      await page.getByRole("menuitemradio", { name: "Verde" }).click();
      await icon("port", "Planos").locator("svg.fill-green-500\\/90").waitFor();
      const [row] = await query(
        `select color from vault_portfolio where user_id = $1 and id = $2`,
        [owner, id("Planos")],
      );
      assert.equal(row.color, "green");
      await step("Raiz").click();
      await icon("port", "Normas").click({ button: "right" });
      await page.getByRole("menuitem").first().waitFor();
      assert.equal(await page.getByRole("menuitemradio").count(), 0, "Normas is only read");
      await page.keyboard.press("Escape");
    });

    test("one document, and several together, go into the folder they are dropped on", async () => {
      await enter("Obras");
      await icon("doc", "uno").dragTo(icon("port", "Planos"));
      await until(async () => (await placeOf("uno")) === id("Planos"), "Uno in Planos");
      await icon("doc", "uno").waitFor({ state: "detached" });
      await icon("doc", "dos").click();
      await icon("doc", "tres").click({ modifiers: ["Control"] });
      await icon("doc", "tres").dragTo(icon("port", "Planos"));
      for (const key of ["dos", "tres"])
        await until(async () => (await placeOf(key)) === id("Planos"), `${key} in Planos`);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/move-workspace.png` });
    });

    test("what is dropped on a step of the path goes up to that folder", async () => {
      await enter("Planos");
      await icon("doc", "dos").dragTo(step("Obras"));
      await until(async () => (await placeOf("dos")) === id("Obras"), "Dos back in Obras");
      await icon("doc", "dos").waitFor({ state: "detached" });
      await step("Obras").click();
      await icon("doc", "dos").waitFor();
    });

    test("nothing is written over, and a full folder takes nothing", async () => {
      await icon("doc", "igual-a").dragTo(icon("port", "Planos"));
      await refused("Ya hay algo con ese nombre en el destino: Igual.");
      assert.equal(await placeOf("igual-a"), id("Obras"));
      await query(
        `insert into space_portfolio (owner_id, portfolio_id, bytes) values ($1, $2, 1000)`,
        [owner, id("Planos")],
      );
      await icon("doc", "pesado").dragTo(icon("port", "Planos"));
      await refused("está lleno");
      assert.equal(await placeOf("pesado"), id("Obras"));
    });

    test("a document does not leave a classified folder for a laxer one", async () => {
      await enter("Reservado");
      await icon("doc", "secreto").dragTo(step("Obras"));
      await refused("menos estricta");
      assert.equal(await placeOf("secreto"), id("Reservado"));
      await step("Obras").click();
      await step("Raiz").click();
    });

    test("what may only be read stays where it is", async () => {
      await enter("Normas");
      await icon("doc", "norma").dragTo(icon("port", "Borradores"));
      await refused("No puedes mover «Norma».");
      assert.equal(await placeOf("norma"), id("Normas"));
      await step("Raiz").click();
      // Normas is only read: it takes nothing.
      await icon("port", "Archivo").dragTo(icon("port", "Normas"));
      await page.waitForTimeout(800);
      assert.equal(await parentOf("Archivo"), id("Raiz"));
    });

    test("a folder moves with everything in it, seen from the list too", async () => {
      await win.getByRole("button", { name: "Lista", exact: true }).click();
      await icon("port", "Archivo").dragTo(icon("port", "Obras"));
      await until(async () => (await parentOf("Archivo")) === id("Obras"), "Archivo in Obras");
      await icon("port", "Archivo").waitFor({ state: "detached" });
      await icon("port", "Obras").dblclick();
      await icon("port", "Archivo").waitFor();
      await icon("port", "Planos").dragTo(icon("port", "Archivo"));
      await until(async () => (await parentOf("Planos")) === id("Archivo"), "Planos in Archivo");
      assert.equal(await placeOf("uno"), id("Planos"), "with its documents");
      assert.deepEqual(errors, []);
    });
  });
}
