/**
 * Access given to a workspace folder "and its subfolders", over folders that were there before
 * with their own access (rows of an earlier version, with inherit = false), in a real browser
 * against the local test stack (project grafito-e2e). What the permissions window shows five
 * levels down is compared with what each person can really do there: the tree, WebDAV and MCP,
 * with notes and files. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/workspace-permissions.e2e.mjs
 *
 * Each run creates fresh "e2eperm" members and one organization. E2E_SHOTS: a folder for
 * screenshots of the windows.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  base,
  engines,
  folderMenu,
  member,
  openPlace,
  playwright,
  query,
  signIn,
} from "./vault-harness.mjs";

const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";
const stamp = Date.now().toString(36);
const NAMES = ["Raíz", "Nivel 1", "Nivel 2", "Nivel 3", "Nivel 4"];
const word = `zafiro${stamp}`;

for (const engine of engines) {
  describe(`permisos en subcarpetas (${engine})`, () => {
    const name = `Permisos ${stamp}`;
    const org = `e2eperm-${stamp}`;
    const owner = `ws-${randomUUID()}`;
    const share = randomUUID();
    /** root > Nivel 1 > … > Nivel 4, a note and a file in each, as they were before. */
    const ids = NAMES.map((_, level) => `${org}-${level}`);
    const login = (who) => who.email.split("@")[0];
    let browser;
    let admin;
    let ana;
    let luis;
    let page;

    const shot = (file) =>
      process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${file}` }) : null;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      [admin, ana, luis] = [
        await member("e2eperm-admin"),
        await member("e2eperm-ana"),
        await member("e2eperm-luis"),
      ];
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      for (const who of [ana, luis]) {
        who.token = `gft_${randomBytes(32).toString("base64url")}`;
        await query(
          `insert into api_token (id, user_id, name, prefix, token_hash)
           values ($1, $2, 'e2e', $3, $4)`,
          [
            randomUUID(),
            who.userId,
            who.token.slice(0, 10),
            createHash("sha256").update(who.token).digest("hex"),
          ],
        );
      }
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
      for (const [level, id] of ids.entries()) {
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
          [owner, id, level ? NAMES[level] : name, level ? ids[level - 1] : null],
        );
        await query(
          `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at,
             updated_at, created_by, updated_by, rev)
           values ($1, $2, $3, 'markdown', $4, $5, $6, $6, 'e2e', 'e2e', 1)`,
          [owner, `${id}-nota`, `Nota ${level}`, `${word} nivel ${level}`, id, Date.now()],
        );
      }
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, ids[0], name],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [org, owner, ids[0], share, Date.now()],
      );
      // A file, not only notes: through the server, so it is stored and checked as any other.
      for (const level of [1, 4]) {
        const put = await dav(admin, "PUT", level, `archivo-${level}.txt`, `archivo ${level}`);
        assert.equal(put.status, 201, await put.text());
      }
      ({ page } = await signIn(browser, admin));
    });
    after(async () => {
      await query(`delete from app_org where id = $1`, [org]).catch(() => undefined);
      await browser?.close();
    });

    /** Access as an installation from before "to the subfolders" has it. */
    beforeEach(async () => {
      await query(`delete from workspace_access where owner_id = $1`, [owner]);
      await query(`delete from workspace_default_access where owner_id = $1`, [owner]);
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $4, 'edit'), ($1, $3, $4, 'read')`,
        [owner, ids[1], ids[3], ana.userId],
      );
      await page.goto(`${base}/`);
      await page.locator('[data-ui="taskbar"]').waitFor();
    });

    function dav(who, method, level, file = "", body = undefined) {
      const path = ["Compartidos", name, ...NAMES.slice(1, level + 1), ...(file ? [file] : [])];
      return fetch(`${base}/dav/${path.map(encodeURIComponent).join("/")}`, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${login(who)}:${PASSWORD}`).toString("base64")}`,
        },
        ...(body === undefined ? {} : { body }),
      });
    }

    async function tool(who, toolName, args) {
      const response = await fetch(`${base}/api/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${who.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      const { result, error } = await response.json();
      assert.ok(result, `${toolName}: ${JSON.stringify(error)}`);
      return { error: Boolean(result.isError), data: JSON.parse(result.content[0].text) };
    }

    /** The window of a folder of the workspace, gone down to as a person does. */
    async function folderWindow(level, on = page) {
      const shares = await openPlace(on, "Espacios de trabajo");
      await shares.locator("[data-desktop-icon]", { hasText: name }).first().dblclick();
      const win = on.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await win.waitFor();
      for (const id of ids.slice(1, level + 1)) {
        await win.locator(`[data-desktop-icon="port:${id}"]`).dblclick();
        await win.locator(`[data-desktop-icon="port:${id}"]`).waitFor({ state: "detached" });
      }
      return win;
    }

    async function permissions(level) {
      await page.goto(`${base}/`);
      await folderMenu(page, await folderWindow(level));
      await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
      const dialog = page.locator('[data-ui="space-dialog"]');
      await dialog.getByLabel("Permiso de toda la organización").waitFor();
      return dialog;
    }

    const personSelect = (dialog, who) => dialog.getByLabel(`Permiso de ${login(who)}`);
    const orgSelect = (dialog) => dialog.getByLabel("Permiso de toda la organización");
    const chosen = (select) =>
      select.evaluate((element) => element.selectedOptions[0]?.textContent ?? "");

    /** Choose a permission and wait until the server has it and the window shows it. */
    async function choose(select, label) {
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && response.url().includes("/_serverFn/"),
      );
      await select.selectOption({ label }, { timeout: 15_000 });
      assert.equal((await answered).status(), 200);
    }

    const effective = async (who) =>
      new Map(
        (
          await query(
            `select portfolio_id, access from workspace_effective_access
             where owner_id = $1 and user_id = $2`,
            [owner, who.userId],
          )
        ).map((row) => [row.portfolio_id, row.access]),
      );

    /** What someone can really do at each level: nothing, read or edit, notes and files. */
    async function really(who, expected, levels = [1, 2, 3, 4]) {
      const response = await fetch(`${base}/api/shared/${share}/tree?fresh=1`, {
        headers: { authorization: `Bearer ${who.session}` },
      });
      assert.equal(response.status, 200);
      const [, documents] = JSON.parse(await response.text());
      const inTree = JSON.stringify(documents);
      const rows = await effective(who);
      for (const level of levels) {
        const where = `${login(who)} at level ${level}`;
        const seen = expected !== null;
        assert.equal(rows.get(ids[level]) ?? null, expected, `${where}: the access`);
        assert.equal(inTree.includes(`${ids[level]}-nota`), seen, `${where}: the tree`);
        const note = await dav(who, "GET", level, `Nota ${level}.md`);
        assert.equal(note.status === 200, seen, `${where}: WebDAV reads the note ${note.status}`);
        const read = await tool(who, "read_note", { id: `${ids[level]}-nota` });
        assert.equal(read.error, !seen, `${where}: MCP reads the note`);
        if (level === 1 || level === 4) {
          const file = await dav(who, "GET", level, `archivo-${level}.txt`);
          assert.equal(file.status === 200, seen, `${where}: WebDAV reads the file`);
          const write = await dav(who, "PUT", level, `archivo-${level}.txt`, `otra ${Date.now()}`);
          assert.equal(write.ok, expected === "edit", `${where}: writes the file ${write.status}`);
        }
        const edit = await tool(who, "update_note", {
          id: `${ids[level]}-nota`,
          content: `${word} nivel ${level}, ${Date.now()}`,
        });
        assert.equal(!edit.error, expected === "edit", `${where}: MCP edits the note`);
      }
      const found = await tool(who, "search_notes", { query: word, portfolio_id: ids[1] });
      const hits = JSON.stringify(found.data);
      for (const level of levels)
        assert.equal(
          hits.includes(`${ids[level]}-nota`),
          expected !== null,
          `${login(who)}: MCP search at level ${level}`,
        );
    }

    const session = async (who) => {
      const opened = await signIn(browser, who);
      who.session = opened.token;
      await opened.context.close();
    };

    test("con permisos ya puestos, se aplican a las carpetas de dentro, hasta la última", async () => {
      await session(ana);
      await session(luis);
      assert.deepEqual(
        [...(await effective(ana))].sort(),
        [
          [ids[1], "edit"],
          [ids[3], "read"],
        ],
        "as the user had it",
      );
      let dialog = await permissions(1);
      assert.equal(await chosen(personSelect(dialog, ana)), "Puede editar");
      // Nothing to choose again: the access is there and only has to reach the folders inside.
      await dialog.getByLabel("Replicar en subportafolios").check();
      await shot("lote-boton.png");
      await dialog.locator('[data-ui="replicate-access"]').click();
      await dialog.getByText("Aplicados").waitFor();
      await really(ana, "edit");
      await really(luis, null);
      dialog = await permissions(4);
      assert.equal(await chosen(personSelect(dialog, ana)), "Puede editar", "shown at level 4");
      assert.equal(await chosen(personSelect(dialog, luis)), "Sin acceso");
      assert.ok(
        await dialog.getByLabel("Replicar en subportafolios").isChecked(),
        "the window says it reaches the folders inside",
      );
    });

    /** What the tree gives somebody to download the file with; null when it may not be. */
    async function downloadLink(who, level) {
      const response = await fetch(`${base}/api/shared/${share}/tree?fresh=1`, {
        headers: { authorization: `Bearer ${who.session}` },
      });
      const [, documents] = JSON.parse(await response.text());
      return documents.find((row) => row[1].startsWith(`archivo-${level}`))[8][3];
    }

    test("descargar: la casilla de la carpeta, la de una persona y lo elegido", async () => {
      const opened = { ana: await signIn(browser, ana), luis: await signIn(browser, luis) };
      ana.session = opened.ana.token;
      luis.session = opened.luis.token;
      const dialog = await permissions(1);
      await dialog.getByLabel("Replicar en subportafolios").check();
      await choose(orgSelect(dialog), "Puede editar");
      const before = await downloadLink(luis, 1);
      assert.equal((await fetch(new URL(before, base))).status, 200, "until said otherwise");

      const toggle = async (box) => {
        const answered = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" && response.url().includes("/_serverFn/"),
        );
        await box.click();
        assert.equal((await answered).status(), 200);
      };
      const everyone = dialog.locator('[data-ui="org-download"]');
      const only = dialog.getByLabel(`${login(ana)} puede descargar`);
      await toggle(everyone);
      await page.waitForFunction(
        (label) => !document.querySelector(`[aria-label="${label}"]`).checked,
        `${login(ana)} puede descargar`,
      );
      await toggle(only);
      await shot("descargar-dialogo.png");

      // Luis reads and edits, four levels down too, and takes nothing out.
      for (const level of [1, 4]) {
        assert.equal(await downloadLink(luis, level), null, `level ${level}`);
        assert.equal((await dav(luis, "GET", level, `archivo-${level}.txt`)).status, 403);
        assert.equal((await dav(luis, "GET", level, `Nota ${level}.md`)).status, 403);
        assert.ok(await downloadLink(ana, level), `ana at level ${level}`);
        assert.equal((await dav(ana, "GET", level, `archivo-${level}.txt`)).status, 200);
      }
      assert.equal((await fetch(new URL(before, base))).status, 403, "a link given before");
      assert.ok(!(await tool(luis, "read_note", { id: `${ids[1]}-nota` })).error, "he reads it");

      const menuOf = async (who, ...keys) => {
        const on = opened[who].page;
        await on.goto(`${base}/`);
        const win = await folderWindow(1, on);
        const icons = keys.map((key) => win.locator("[data-desktop-icon]", { hasText: key }));
        for (const [index, icon] of icons.entries())
          await icon.click(index ? { modifiers: ["Control"] } : {});
        await icons.at(-1).click({ button: "right" });
        return on;
      };
      const saved = async (on, item) => {
        const [download] = await Promise.all([
          on.waitForEvent("download"),
          on.getByRole("menuitem", { name: item, exact: true }).click(),
        ]);
        const chunks = [];
        for await (const chunk of await download.createReadStream()) chunks.push(chunk);
        return { name: download.suggestedFilename(), text: Buffer.concat(chunks).toString() };
      };
      const now = await (await dav(ana, "GET", 1, "archivo-1.txt")).text();
      const one = await saved(await menuOf("ana", "archivo-1"), "Descargar");
      assert.deepEqual(one, { name: "archivo-1.txt", text: now });
      const some = await saved(
        await menuOf("ana", "Nota 1", "archivo-1", "Nivel 2"),
        "Descargar (.zip)",
      );
      assert.equal(some.name, `${name}.zip`);
      for (const inside of [
        "Nota 1.md",
        "archivo-1.txt",
        "Nivel 2/Nota 2.md",
        "Nivel 2/Nivel 3/Nivel 4/archivo-4.txt",
      ])
        assert.ok(some.text.includes(inside), inside);
      const folder = await saved(await menuOf("ana", "Nivel 2"), "Descargar (.zip)");
      assert.equal(folder.name, "Nivel 2.zip");
      assert.ok(folder.text.includes("Nivel 3/Nota 3.md") && !folder.text.includes("Nota 1.md"));

      const his = await menuOf("luis", "archivo-1");
      await his.getByRole("menuitem", { name: "Propiedades" }).waitFor();
      assert.equal(await his.getByRole("menuitem", { name: /^Descargar/ }).count(), 0);

      // Allowed again further down: from there on he may.
      await query(
        `insert into workspace_download (owner_id, portfolio_id, allowed) values ($1, $2, true)`,
        [owner, ids[3]],
      );
      assert.ok(await downloadLink(luis, 4));
      assert.equal(await downloadLink(luis, 1), null);
      await query(`delete from workspace_download where owner_id = $1`, [owner]);
      for (const { context } of Object.values(opened)) await context.close();
    });

    test("primero en lote y después a una persona", async () => {
      let dialog = await permissions(1);
      // Ana follows the organization here; her own "read" at level 3 gives way.
      await choose(personSelect(dialog, ana), "Sin acceso");
      await dialog.getByLabel("Replicar en subportafolios").check();
      await choose(orgSelect(dialog), "Solo lectura");
      await really(ana, "read");
      await really(luis, "read");
      await choose(personSelect(dialog, luis), "Puede editar");
      await really(luis, "edit");
      await shot("lote-dialogo.png");
      dialog = await permissions(4);
      assert.equal(await chosen(orgSelect(dialog)), "Solo lectura");
      assert.equal(await chosen(personSelect(dialog, luis)), "Puede editar");
      assert.match(
        await chosen(personSelect(dialog, ana)),
        /Como la organización \(Solo lectura\)/,
      );
      // Left out from the top: out of every folder and file inside.
      dialog = await permissions(1);
      await choose(personSelect(dialog, ana), "Sin acceso");
      await really(ana, null);
      await really(luis, "edit");
    });

    test("primero a una persona y después en lote, y quitarlo", async () => {
      let dialog = await permissions(1);
      await dialog.getByLabel("Replicar en subportafolios").check();
      await choose(personSelect(dialog, luis), "Solo lectura");
      await really(luis, "read");
      await choose(orgSelect(dialog), "Puede editar");
      await really(luis, "read");
      dialog = await permissions(4);
      assert.equal(await chosen(orgSelect(dialog)), "Puede editar");
      assert.equal(await chosen(personSelect(dialog, luis)), "Solo lectura", "his own one stays");
      dialog = await permissions(1);
      await choose(orgSelect(dialog), "Persona por persona");
      await really(luis, "read");
      await choose(personSelect(dialog, luis), "Sin acceso");
      await really(luis, null);
    });

    test("solo en una subcarpeta profunda, sin tocar las de arriba", async () => {
      const dialog = await permissions(3);
      await dialog.getByLabel("Replicar en subportafolios").check();
      await choose(personSelect(dialog, luis), "Puede editar");
      await really(luis, "edit", [3, 4]);
      await really(luis, null, [1, 2]);
    });

    test("el texto de los permisos no se sale de su recuadro", async () => {
      const dialog = await permissions(1);
      await choose(orgSelect(dialog), "Puede editar");
      const fits = () =>
        dialog.locator("select").evaluateAll((all) =>
          all.map((select) => {
            const range = document.createRange();
            range.selectNodeContents(select);
            const text = [...range.getClientRects()].filter((rect) => rect.width > 0);
            const box = select.getBoundingClientRect();
            const row = select.closest("td")?.getBoundingClientRect();
            return {
              label: select.getAttribute("aria-label"),
              one: select.scrollHeight <= select.clientHeight + 1,
              inside:
                text.every((rect) => rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1) &&
                (!row || (box.left >= row.left - 1 && box.right <= row.right + 1)),
            };
          }),
        );
      for (const size of [
        { width: 1280, height: 860 },
        { width: 768, height: 900 },
        { width: 390, height: 800 },
      ]) {
        await page.setViewportSize(size);
        await shot(`lote-${size.width}.png`);
        for (const select of await fits())
          assert.ok(select.one && select.inside, `${size.width}: ${JSON.stringify(select)}`);
      }
      await page.setViewportSize({ width: 1280, height: 860 });
    });

    test("«Propiedades» en el menú de carpetas, archivos y el fondo", async () => {
      const win = await folderWindow(1);
      const facts = () => page.locator('[data-ui="properties"]');
      await win.locator(`[data-desktop-icon="port:${ids[2]}"]`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Propiedades" }).waitFor();
      await page
        .getByRole("menu")
        .evaluate((menu) =>
          Promise.all(menu.getAnimations({ subtree: true }).map((one) => one.finished)),
        );
      await shot("menu-carpeta.png");
      await page.getByRole("menuitem", { name: "Propiedades" }).click();
      await facts().getByText("2 carpetas, 3 notas, 1 archivos").waitFor();
      await facts().getByText(`${name} / Nivel 1`, { exact: true }).waitFor();
      await facts().getByText("Tamaño").waitFor();
      await shot("propiedades-carpeta.png");
      await page.keyboard.press("Escape");
      await win
        .locator("[data-desktop-icon^='doc:']", { hasText: "archivo-1" })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Propiedades" }).click();
      await facts().getByText("archivo-1.txt").waitFor();
      await facts().getByText("Creado").waitFor();
      await shot("propiedades-archivo.png");
      await page.keyboard.press("Escape");
      await folderMenu(page, win);
      await page.getByRole("menuitem", { name: "Propiedades" }).click();
      await facts().getByText("3 carpetas, 4 notas, 2 archivos").waitFor();
      await page.keyboard.press("Escape");

      // Someone who only reads has them too, and only counts what they can see.
      const theirs = await signIn(browser, ana);
      const shares = await openPlace(theirs.page, "Espacios de trabajo");
      await shares.locator("[data-desktop-icon]", { hasText: name }).first().dblclick();
      const folder = theirs.page.locator(`[data-desktop-icon="port:${ids[1]}"]`);
      await folder.click({ button: "right" });
      await theirs.page.getByRole("menuitem", { name: "Propiedades" }).click();
      const seen = theirs.page.locator('[data-ui="properties"]');
      await seen.getByText(/2 notas, 1 archivos/).waitFor();
      await theirs.context.close();
    });
  });
}
