/**
 * Permissions of one document of a workspace, apart from its folder's, in a real browser against
 * the local test stack (project grafito-e2e). What the window of a document gives is compared
 * with what each person can really do with it: the tree, its links (also those handed out
 * before), search, graph, history, comments, tables, WebDAV, MCP, Office and the note open on
 * their screen. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/document-permissions.e2e.mjs
 *
 * Each run creates fresh "e2edoc" members and one organization, and removes the organization.
 * E2E_SHOTS: a folder for screenshots of the windows.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  base,
  docx,
  engines,
  folderMenu,
  member,
  openPlace,
  pdf,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";
const COMPOSE = (
  process.env.E2E_COMPOSE ?? "docker compose -p grafito-e2e -f docker-compose.test.yml"
).split(" ");
const stamp = Date.now().toString(36);
const word = `topacio${stamp}`;

/** WOPI as the editor calls it: straight to the app, from inside its container. */
function wopi(id, token, method, part = "/contents") {
  const body = method === "POST" ? `, body: Buffer.from(process.argv[2], "base64")` : "";
  const script = `fetch("http://127.0.0.1:" + (process.env.PORT || 3000) + "/wopi/files/${id}${part}?access_token=" + encodeURIComponent(process.argv[1]), { method: "${method}"${body} }).then((r) => console.log(r.status))`;
  const [command, ...rest] = COMPOSE;
  const out = execFileSync(
    command,
    [...rest, "exec", "-T", "app", "node", "-e", script, token, docx()],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  return Number(String(out).trim());
}

for (const engine of engines) {
  describe(`permisos por documento (${engine})`, () => {
    const name = `Documentos ${stamp}`;
    const org = `e2edoc-${stamp}`;
    const owner = `ws-${randomUUID()}`;
    const share = randomUUID();
    const folder = { root: `${org}-raiz`, open: `${org}-abierta`, shut: `${org}-cerrada` };
    const OPEN = "Abierta";
    /** The name nobody without access to the folder may read anywhere. */
    const SHUT = `Reservada ${stamp}`;
    /** The documents; those through the server are filled in by before(). */
    const ids = { note: `${org}-nota`, other: `${org}-otra`, open: `${org}-visible` };
    const login = (who) => who.email.split("@")[0];
    let browser;
    let admin;
    let ana;
    let luis;
    let page;

    const shot = (file, of = page) =>
      process.env.E2E_SHOTS ? of.screenshot({ path: `${process.env.E2E_SHOTS}/${file}` }) : null;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      [admin, ana, luis] = [
        await member("e2edoc-admin"),
        await member("e2edoc-ana"),
        await member("e2edoc-luis"),
      ];
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      for (const who of [admin, ana, luis]) {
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
      for (const [id, title, parent] of [
        [folder.root, name, null],
        [folder.open, OPEN, folder.root],
        [folder.shut, SHUT, folder.root],
      ])
        await query(
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
          [owner, id, title, parent],
        );
      for (const [id, title, content, where] of [
        [ids.note, "Acta", `${word} del acta. Ver [[Plan]].`, folder.shut],
        [ids.other, "Plan", `${word} del plan. Ver [[Acta]].`, folder.shut],
        [ids.open, "Visible", `${word} a la vista. Ver [[Plan]].`, folder.open],
      ])
        await query(
          `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at,
             updated_at, created_by, updated_by, rev)
           values ($1, $2, $3, 'markdown', $4, $5, $6, $6, 'e2e', 'e2e', 1)`,
          [owner, id, title, content, where, Date.now() - 60_000],
        );
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, folder.root, name],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [org, owner, folder.root, share, Date.now()],
      );
      for (const [key, file, body] of [
        ["file", "plano.txt", "plano uno"],
        ["pdf", "contrato.pdf", Buffer.from(await pdf("Contrato de prueba"), "base64")],
        ["office", "informe.docx", Buffer.from(docx(), "base64")],
      ]) {
        const put = await dav(admin, "PUT", [SHUT, file], body);
        assert.equal(put.status, 201, await put.text());
        ids[key] = (await named(file)).id;
      }
      const table = await tool(admin, "create_table", {
        title: "Gastos",
        portfolio_id: folder.shut,
        columns: "Nombre",
      });
      assert.ok(!table.error, JSON.stringify(table.data));
      ids.table = (
        await query(
          `select id from vault_doc where user_id = $1 and title like 'Gastos%' and not deleted`,
          [owner],
        )
      )[0].id;
      // MCP finds what was just created once its view of the workspace is read again.
      await until(
        async () =>
          !(await tool(admin, "add_table_row", { table: ids.table, cells: '{"Nombre":"Luz"}' }))
            .error,
        "the first row",
      );
      for (const who of [ana, luis]) {
        const opened = await signIn(browser, who);
        who.session = opened.token;
        await opened.context.close();
      }
      const mine = await signIn(browser, admin);
      page = mine.page;
      admin.session = mine.token;
    });
    after(async () => {
      await query(`delete from app_org where id = $1`, [org]).catch(() => undefined);
      await browser?.close();
    });

    /** Ana reads only the open folder; Luis edits the shut one. No document has its own. */
    beforeEach(async () => {
      for (const table of [
        "workspace_doc_access",
        "workspace_doc_default",
        "workspace_access",
        "workspace_default_access",
      ])
        await query(`delete from ${table} where owner_id = $1`, [owner]);
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $4, 'read'), ($1, $3, $5, 'edit')`,
        [owner, folder.open, folder.shut, ana.userId, luis.userId],
      );
      await page.goto(`${base}/`);
      await page.locator('[data-ui="taskbar"]').waitFor();
    });

    /** The live file of the workspace with that name. */
    const named = async (file) =>
      (
        await query(
          `select id from vault_doc where user_id = $1 and file_name = $2 and not deleted`,
          [owner, file],
        )
      )[0];

    const davUrl = (path) =>
      `${base}/dav/${["Compartidos", name, ...path].map(encodeURIComponent).join("/")}`;
    const dav = (who, method, path, body = undefined, headers = {}) =>
      fetch(davUrl(path), {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${login(who)}:${PASSWORD}`).toString("base64")}`,
          ...headers,
        },
        ...(body === undefined ? {} : { body }),
      });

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

    /** The workspace as the server sends it to someone: the text, and the documents by id. */
    async function tree(who) {
      const response = await fetch(`${base}/api/shared/${share}/tree?fresh=1`, {
        headers: { authorization: `Bearer ${who.session}` },
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      const docs = {};
      const walk = (value) => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value) && typeof value[0] === "string" && value.length >= 9)
          docs[value[0]] = value;
        Object.values(value).forEach(walk);
      };
      walk(JSON.parse(text));
      return { text, docs };
    }

    /** The window of a workspace folder, gone down to as a person does. */
    async function folderWindow(of, path = []) {
      const shares = await openPlace(of, "Espacios de trabajo");
      await shares.locator("[data-desktop-icon]", { hasText: name }).first().dblclick();
      const win = of.locator('[data-ui="window"][data-kind="share"][data-focused="true"]');
      await win.waitFor();
      for (const id of path) {
        await win.locator(`[data-desktop-icon="port:${id}"]`).dblclick();
        await win.locator(`[data-desktop-icon="port:${id}"]`).waitFor({ state: "detached" });
      }
      return win;
    }

    /** «Espacio y permisos…» on the document's own right-click menu. */
    async function permissions(docId) {
      await page.goto(`${base}/`);
      const win = await folderWindow(page, [folder.shut]);
      await win.locator(`[data-desktop-icon="doc:${docId}"]`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
      const dialog = page.locator('[data-ui="document-access"]');
      await orgSelect(dialog).waitFor();
      return dialog;
    }
    /** The same on a folder's background. */
    async function folderPermissions(path) {
      await page.goto(`${base}/`);
      await folderMenu(page, await folderWindow(page, path));
      await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
      const dialog = page.locator('[data-ui="space-dialog"]');
      await orgSelect(dialog).waitFor();
      return dialog;
    }
    const personSelect = (dialog, who) => dialog.getByLabel(`Permiso de ${login(who)}`);
    const orgSelect = (dialog) => dialog.getByLabel("Permiso de toda la organización");
    const chosen = (select) =>
      select.evaluate((element) => element.selectedOptions[0]?.textContent ?? "");
    async function answered(act) {
      const answer = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && response.url().includes("/_serverFn/"),
      );
      await act();
      assert.equal((await answer).status(), 200);
    }
    const choose = (select, label) =>
      answered(() => select.selectOption({ label }, { timeout: 15_000 }));
    /** Every permission of its own the documents have. */
    const ownRows = () =>
      query(
        `select doc_id from workspace_doc_access where owner_id = $1
         union all select doc_id from workspace_doc_default where owner_id = $1`,
        [owner],
      );

    /** What someone can really do with the documents of the shut folder: none, read or edit. */
    async function really(who, expected) {
      const at = `${login(who)} with ${expected}`;
      const seen = expected !== "none";
      const edits = expected === "edit";
      const { text, docs } = await tree(who);
      for (const key of ["note", "file", "pdf", "office", "table"]) {
        assert.equal(Boolean(docs[ids[key]]), seen, `${at}: ${key} in the tree`);
        for (const toolName of ["list_versions", "list_comments", "graph_neighbors"]) {
          const answer = await tool(who, toolName, { id: ids[key] });
          assert.equal(answer.error, !seen, `${at}: ${toolName} of ${key}`);
        }
      }
      const read = await tool(who, "read_note", { id: ids.note });
      assert.equal(read.error, !seen, `${at}: MCP reads`);
      const edit = await tool(who, "update_note", {
        id: ids.note,
        content: `${word} del acta. Ver [[Plan]]. ${Date.now()}`,
      });
      assert.equal(edit.error, !edits, `${at}: MCP edits`);
      const rows = await tool(who, "query_table", { table: ids.table });
      assert.equal(rows.error, !seen, `${at}: reads the table`);
      const add = await tool(who, "add_table_row", {
        table: ids.table,
        cells: '{"Nombre":"Agua"}',
      });
      assert.equal(add.error, !edits, `${at}: adds a row`);
      const found = JSON.stringify((await tool(who, "search_notes", { query: word })).data);
      assert.equal(found.includes(ids.note), seen, `${at}: search`);
      const notes = JSON.stringify((await tool(who, "list_notes", {})).data);
      assert.equal(notes.includes(ids.note), seen, `${at}: list_notes`);
      if (seen) {
        const file = await fetch(new URL(docs[ids.file][8][2], base));
        assert.equal(file.status, 200, `${at}: opens the file`);
        await file.arrayBuffer();
      }
      const session = await fetch(`${base}/api/files/${ids.file}`, {
        headers: { authorization: `Bearer ${who.session}` },
      });
      assert.notEqual(session.status, 200, `${at}: a session alone opens only one's own files`);
      return `${text}${found}${notes}`;
    }

    test("el diálogo distingue lo propio de lo heredado, y vuelve a la carpeta", async () => {
      let dialog = await permissions(ids.note);
      await dialog.getByText(`Permisos de la carpeta «${SHUT}»`).waitFor();
      assert.equal(await dialog.locator('[data-ui="follow-folder"]').count(), 0);
      assert.equal(await chosen(orgSelect(dialog)), "Como la carpeta (Persona por persona)");
      assert.equal(await chosen(personSelect(dialog, ana)), "Como la carpeta (Sin acceso)");
      assert.equal(await chosen(personSelect(dialog, luis)), "Como la carpeta (Puede editar)");
      await shot("documento-heredado.png");
      await choose(personSelect(dialog, ana), "Solo lectura");
      await dialog.getByText("Permisos propios").waitFor();
      assert.equal(await dialog.locator('tr[data-own="true"]').count(), 1);
      await choose(orgSelect(dialog), "Sin acceso");
      assert.equal(await chosen(personSelect(dialog, ana)), "Solo lectura");
      assert.equal(await chosen(personSelect(dialog, luis)), "Como la organización (Sin acceso)");
      for (const size of [
        { width: 1280, height: 860 },
        { width: 390, height: 800 },
      ]) {
        await page.setViewportSize(size);
        await shot(`documento-propio-${size.width}.png`);
        const over = await dialog.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return [...element.querySelectorAll("select, button, p, td > *")].filter((one) => {
            const rect = one.getBoundingClientRect();
            return rect.width > 0 && (rect.right > box.right + 1 || rect.left < box.left - 1);
          }).length;
        });
        assert.equal(over, 0, `${size.width}: nothing sticks out`);
      }
      await page.setViewportSize({ width: 1280, height: 860 });
      // Opened again it says the same, and the way back leaves nothing of its own.
      dialog = await permissions(ids.note);
      assert.equal(await chosen(orgSelect(dialog)), "Sin acceso");
      await answered(() => dialog.locator('[data-ui="follow-folder"]').click());
      await dialog.getByText(`Permisos de la carpeta «${SHUT}»`).waitFor();
      assert.equal(await chosen(personSelect(dialog, luis)), "Como la carpeta (Puede editar)");
      assert.equal((await ownRows()).length, 0);
    });

    test("quien solo tiene un documento llega a él sin ver el resto ni el nombre de la carpeta", async () => {
      await really(ana, "none");
      const dialog = await permissions(ids.note);
      await choose(personSelect(dialog, ana), "Solo lectura");
      const { text, docs } = await tree(ana);
      assert.ok(docs[ids.note], "the document");
      assert.equal(docs[ids.note][3], folder.root, "shown in the nearest folder they see");
      for (const hidden of [ids.other, ids.file, ids.pdf, ids.table, folder.shut, SHUT])
        assert.ok(!text.includes(hidden), `the tree does not say ${hidden}`);
      // Nothing MCP or WebDAV says names the folder or the documents next to it.
      const said = [];
      for (const [toolName, args] of [
        ["list_notes", {}],
        ["list_portfolios", {}],
        ["search_notes", { query: word }],
        ["read_note", { id: ids.note }],
        ["graph_overview", {}],
        ["graph_neighbors", { id: ids.note }],
      ])
        said.push(JSON.stringify((await tool(ana, toolName, args)).data));
      const listing = await dav(ana, "PROPFIND", [], undefined, { depth: "1" });
      assert.equal(listing.status, 207);
      const paths = decodeURIComponent(await listing.text());
      assert.ok(paths.includes("Acta.md"), "WebDAV shows the document at the top");
      for (const answer of [...said, paths]) {
        assert.ok(!answer.includes(SHUT), `no folder name in ${answer.slice(0, 400)}`);
        assert.ok(!answer.includes(folder.shut), "nor its id");
        assert.ok(!answer.includes(ids.other), "nor the document next to it");
      }
      assert.equal((await dav(ana, "GET", ["Acta.md"])).status, 200, "WebDAV reads it there");
      assert.equal((await dav(ana, "GET", [SHUT, "Acta.md"])).status, 404, "not by its folder");
      assert.ok(!(await dav(ana, "PUT", ["Acta.md"], "otra")).ok, "does not write it");
      assert.ok(!(await dav(ana, "DELETE", ["Acta.md"])).ok, "nor delete it");
      // In the browser: the icon is there and it opens.
      const theirs = await signIn(browser, ana);
      const win = await folderWindow(theirs.page);
      await win.locator(`[data-desktop-icon="port:${folder.open}"]`).waitFor();
      assert.equal(await win.locator(`[data-desktop-icon="port:${folder.shut}"]`).count(), 0);
      const icon = win.locator(`[data-desktop-icon="doc:${ids.note}"]`);
      await icon.click({ button: "right" });
      const facts = theirs.page.getByRole("menuitem", { name: "Propiedades" });
      await facts.waitFor();
      for (const item of ["Espacio y permisos…", "Eliminar"])
        assert.equal(await theirs.page.getByRole("menuitem", { name: item }).count(), 0, item);
      await facts.click();
      const properties = theirs.page.locator('[data-ui="properties"]');
      await properties.getByText("Acta").first().waitFor();
      assert.ok(!(await properties.innerText()).includes(SHUT), "Propiedades hides the folder");
      await theirs.page.keyboard.press("Escape");
      await icon.dblclick();
      await theirs.page.getByText(`${word} del acta`).first().waitFor();
      await shot("documento-solo.png", theirs.page);
      assert.equal(
        await theirs.page.getByRole("button", { name: "Editar", exact: true }).count(),
        0,
      );
      await theirs.context.close();
    });

    test("sin acceso, lectura y edición valen igual por todas las vías", async () => {
      const all = ["note", "file", "pdf", "office", "table"].map((key) => ids[key]);
      const give = async (who, access) => {
        for (const id of all)
          await query(
            `insert into workspace_doc_access (owner_id, doc_id, user_id, access)
             values ($1, $2, $3, $4)
             on conflict (owner_id, doc_id, user_id) do update set access = excluded.access`,
            [owner, id, who.userId, access],
          );
      };
      // Ana has nothing in the folder and Luis edits it: the documents' own rules for both.
      for (const access of ["read", "edit", "none"]) {
        await give(ana, access);
        await give(luis, access);
        assert.ok(!(await really(ana, access)).includes(SHUT), "no folder name for Ana");
        await really(luis, access);
        for (const [who, path] of [
          [ana, ["plano.txt"]],
          [luis, [SHUT, "plano.txt"]],
        ]) {
          const at = `${login(who)} with ${access}`;
          const got = await dav(who, "GET", path);
          assert.equal(got.status === 200, access !== "none", `${at}: WebDAV reads ${got.status}`);
          // With no access there is nothing there to overwrite; see the last check.
          if (access === "none") continue;
          const put = await dav(who, "PUT", path, `plano ${Date.now()}`);
          assert.equal(put.ok, access === "edit", `${at}: WebDAV writes ${put.status}`);
        }
        // Luis keeps the rest of the folder whatever these documents say.
        assert.ok(!(await tool(luis, "read_note", { id: ids.other })).error);
        assert.ok((await tool(ana, "read_note", { id: ids.other })).error);
      }
      // Writing over the name of a document closed to him does not touch it.
      const stored = async () =>
        (await query(`select file_key from vault_doc where id = $1`, [ids.file]))[0].file_key;
      const before = await stored();
      await dav(luis, "PUT", [SHUT, "plano.txt"], "encima");
      assert.equal(await stored(), before);
    });

    test("un enlace ya dado y un Office ya abierto dejan de valer al quitar el acceso", async () => {
      let dialog = await permissions(ids.file);
      await choose(personSelect(dialog, ana), "Solo lectura");
      dialog = await permissions(ids.office);
      await choose(personSelect(dialog, ana), "Puede editar");
      const { docs } = await tree(ana);
      const [, , view, download] = docs[ids.file][8];
      const links = [view, download].filter(Boolean).map((link) => new URL(link, base));
      for (const link of links) assert.equal((await fetch(link)).status, 200);
      const passed = new URL(links[0]);
      passed.searchParams.set("u", luis.userId);
      assert.equal((await fetch(passed)).status, 403, "the link names who it was given to");

      const theirs = await signIn(browser, ana);
      let token = "";
      theirs.page.on("request", (request) => {
        token ||= new URLSearchParams(request.postData() ?? "").get("access_token") ?? "";
      });
      const win = await folderWindow(theirs.page);
      await win.locator(`[data-desktop-icon="doc:${ids.office}"]`).dblclick();
      await until(() => token, "the editor's token");
      await theirs.context.close();
      assert.equal(wopi(ids.office, token, "GET"), 200);
      assert.equal(wopi(ids.office, token, "POST"), 200, "saves");
      dialog = await permissions(ids.office);
      await choose(personSelect(dialog, ana), "Solo lectura");
      assert.equal(wopi(ids.office, token, "POST"), 403, "with the editor open, no longer saves");
      await choose(personSelect(dialog, ana), "Sin acceso");
      assert.equal(wopi(ids.office, token, "GET"), 403);
      assert.equal(wopi(ids.office, token, "GET", ""), 403);
      dialog = await permissions(ids.file);
      await choose(personSelect(dialog, ana), "Sin acceso");
      for (const link of links)
        assert.equal((await fetch(link)).status, 403, "the links given before");
    });

    test("una nota abierta deja de editarse, y se cierra, al quitar el acceso", async () => {
      const dialog = await permissions(ids.note);
      await choose(personSelect(dialog, ana), "Puede editar");
      const theirs = await signIn(browser, ana);
      const win = await folderWindow(theirs.page);
      await win.locator(`[data-desktop-icon="doc:${ids.note}"]`).dblclick();
      await theirs.page.getByRole("button", { name: "Editar", exact: true }).click();
      const area = theirs.page.getByRole("textbox", { name: "Editar Acta" });
      await area.fill(`${word} del acta, escrito por Ana`);
      const stored = async () =>
        (await query(`select content from vault_doc where id = $1`, [ids.note]))[0].content;
      await until(async () => (await stored()).includes("escrito por Ana"), "saved by itself");
      await choose(personSelect(dialog, ana), "Solo lectura");
      await area.waitFor({ state: "detached" });
      await theirs.page.getByText("Ya no puedes editar esta nota.").waitFor();
      await choose(personSelect(dialog, ana), "Sin acceso");
      await theirs.page.getByText("Este documento ya no está.").waitFor();
      assert.equal(await theirs.page.getByText("escrito por Ana").count(), 0);
      assert.ok((await stored()).includes("escrito por Ana"), "what was saved stays");
      // Given back, the same window shows it again without reloading.
      await choose(personSelect(dialog, ana), "Solo lectura");
      await theirs.page.getByText("escrito por Ana").first().waitFor();
      await theirs.context.close();
    });

    test("aplicar a lo de dentro avisa de cuántos documentos cambia, y los iguala", async () => {
      const dialog = await permissions(ids.note);
      await choose(personSelect(dialog, ana), "Puede editar");
      await choose(personSelect(dialog, luis), "Sin acceso");
      await query(
        `insert into workspace_doc_default (owner_id, doc_id, access) values ($1, $2, 'read')`,
        [owner, ids.pdf],
      );
      const root = await folderPermissions([]);
      await root.getByLabel("Replicar en subportafolios").check();
      const count = root.locator('[data-ui="own-documents"]');
      await count.waitFor();
      assert.equal(await count.innerText(), "2 documentos de dentro perderán sus permisos propios");
      await shot("documento-replicar.png");
      await answered(() => root.locator('[data-ui="replicate-access"]').click());
      await root.getByText("Aplicados").waitFor();
      assert.equal(await count.count(), 0);
      // The top gives nobody anything, so nobody has anything inside.
      await really(ana, "none");
      await really(luis, "none");
      assert.equal((await ownRows()).length, 0);
      // A plain grant that reaches what is inside reaches the documents too.
      const inner = await folderPermissions([folder.shut]);
      await inner.getByLabel("Replicar en subportafolios").check();
      await choose(personSelect(inner, ana), "Puede editar");
      await really(ana, "edit");
    });

    test("mover, borrar y restaurar no abren el documento a nadie", async () => {
      const made = async (title) => {
        const answer = await dav(admin, "PUT", [SHUT, title], `reservado ${title}`);
        assert.equal(answer.status, 201);
        return (await named(title)).id;
      };
      const reads = async (who, id) => Boolean((await tree(who)).docs[id]);
      const moved = await made("mudado.txt");
      // Into the folder Ana reads: she had nothing in it, and still has nothing.
      const move = await dav(admin, "MOVE", [SHUT, "mudado.txt"], undefined, {
        destination: davUrl([OPEN, "mudado.txt"]),
      });
      assert.ok(move.ok, `${move.status}`);
      assert.equal(await reads(ana, moved), false, "moved");

      // Closed to Luis inside his own folder: deleted and restored it stays closed.
      const closed = await made("cerrado.txt");
      const dialog = await permissions(closed);
      await choose(personSelect(dialog, luis), "Sin acceso");
      assert.ok((await tool(luis, "delete_file", { id: closed, confirm: "cerrado.txt" })).error);
      assert.ok((await dav(admin, "DELETE", [SHUT, "cerrado.txt"])).ok);
      const trash = JSON.stringify((await tool(luis, "list_trash", {})).data);
      assert.ok(!trash.includes(closed), "not in his trash");
      assert.ok((await tool(luis, "restore_from_trash", { id: closed })).error, "nor restored");
      await query(
        `update vault_doc set deleted = false, rev = rev + 1 where user_id = $1 and id = $2`,
        [owner, closed],
      );
      assert.equal(await reads(luis, closed), false, "restored, it is still closed");
      assert.equal(await reads(ana, closed), false);
    });

    test("la copia para firmar tiene los permisos del original", async () => {
      let dialog = await permissions(ids.pdf);
      await choose(personSelect(dialog, luis), "Sin acceso");
      await choose(personSelect(dialog, ana), "Solo lectura");
      await page.goto(`${base}/`);
      const win = await folderWindow(page, [folder.shut]);
      await win.locator(`[data-desktop-icon="doc:${ids.pdf}"]`).dblclick();
      const view = page
        .locator('[data-ui="window"][data-focused="true"]')
        .filter({ has: page.locator('[data-ui="pdf-signatures"][data-state="ready"]') });
      const sheet = view.locator('div[data-page="1"]:not([data-text-layer])');
      await sheet.locator("canvas").waitFor();
      await view.getByRole("button", { name: "Añadir espacio de firma" }).click();
      const box = await sheet.boundingBox();
      await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.3);
      const signer = (who) => page.getByRole("radio", { name: new RegExp(login(who)) });
      await signer(ana).waitFor();
      assert.equal(await signer(luis).count(), 0, "who cannot open it is not offered to sign");
      await signer(ana).click();
      await page.getByRole("button", { name: "Asignar" }).click();
      const [copy] = await until(async () => {
        const rows = await query(
          `select doc_id from doc_signature_document where owner_id = $1 and source_doc_id = $2`,
          [owner, ids.pdf],
        );
        return rows.length ? rows : null;
      }, "the copy for signing");
      assert.ok((await tree(ana)).docs[copy.doc_id], "Ana finds what she signs");
      assert.ok(!(await tree(luis)).docs[copy.doc_id], "Luis, who edits its folder, does not");
      // Changed on the original, changed on its copy.
      dialog = await permissions(ids.pdf);
      await choose(personSelect(dialog, ana), "Sin acceso");
      assert.ok(!(await tree(ana)).docs[copy.doc_id]);
    });

    /** What is stored of the workspace's documents, to tell whether something changed. */
    const stored = async () =>
      JSON.stringify(
        await query(
          `select d.id, d.title, d.content, d.file_key, d.portfolio_id, d.deleted, d.links_json,
             (select jsonb_agg(r.cells order by r.id) from data_row r
               where r.owner_id = d.user_id and r.doc_id = d.id and not r.deleted) as rows,
             (select count(*) from vault_doc_version v
               where v.user_id = d.user_id and v.doc_id = d.id) as versions
           from vault_doc d where d.user_id = $1 order by d.id`,
          [owner],
        ),
      );
    const giveAll = async (who, access) => {
      for (const key of ["note", "file", "pdf", "office", "table"])
        await query(
          `insert into workspace_doc_access (owner_id, doc_id, user_id, access)
           values ($1, $2, $3, $4)
           on conflict (owner_id, doc_id, user_id) do update set access = excluded.access`,
          [owner, ids[key], who.userId, access],
        );
    };
    /** Every server function a page asks for about these documents, to ask again later. */
    function record(of) {
      const asked = new Map();
      of.on("request", (request) => {
        const url = request.url();
        if (!url.includes("/_serverFn/")) return;
        const body = request.postData() ?? "";
        const text = `${decodeURIComponent(url)}${body}`;
        if (!Object.values(ids).some((id) => text.includes(id))) return;
        const headers = request.headers();
        asked.set(`${url}${body}`, {
          url,
          method: request.method(),
          body: body || undefined,
          headers: Object.fromEntries(
            ["content-type", "accept", "x-tsr-serverfn"].flatMap((key) =>
              headers[key] ? [[key, headers[key]]] : [],
            ),
          ),
        });
      });
      return asked;
    }
    const replay = async (asked, who) => {
      const answers = [];
      for (const one of asked.values()) {
        const response = await fetch(one.url, {
          method: one.method,
          headers: { ...one.headers, authorization: `Bearer ${who.session}`, origin: base },
          ...(one.body ? { body: one.body } : {}),
        });
        answers.push({ ...one, status: response.status, text: await response.text() });
      }
      return answers;
    };

    test("repetir lo que pidió el navegador ya no sirve al quitar el acceso", async () => {
      await giveAll(ana, "edit");
      const secret = `secreto${stamp}`;
      await query(`update vault_doc set content = $2 where id = $1`, [ids.note, secret]);
      await tool(admin, "add_table_row", { table: ids.table, cells: `{"Nombre":"${secret}"}` });
      await tool(admin, "add_comment", { id: ids.note, body: `${secret} en un comentario` });
      const theirs = await signIn(browser, ana);
      const asked = record(theirs.page);
      for (const key of ["note", "table", "pdf", "file", "office"]) {
        await theirs.page.goto(`${base}/`);
        const win = await folderWindow(theirs.page);
        await win.locator(`[data-desktop-icon="doc:${ids[key]}"]`).dblclick();
        const opened = theirs.page.locator('[data-ui="window"][data-focused="true"]');
        await opened.waitFor();
        if (key === "note") {
          await theirs.page.getByRole("button", { name: "Editar", exact: true }).click();
          const area = theirs.page.getByRole("textbox", { name: "Editar Acta" });
          await area.fill(`${secret} cambiado por Ana`);
          await until(async () => (await stored()).includes("cambiado por Ana"), "saved");
          const box = theirs.page.getByRole("textbox", { name: "Escribe un comentario" });
          await box.fill("de Ana");
          await box.press("Control+Enter");
          await theirs.page.getByRole("button", { name: "Historial" }).click();
        }
        await theirs.page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      }
      await theirs.context.close();
      assert.ok(asked.size >= 8, `only ${asked.size} requests seen`);
      const open = await replay(asked, ana);
      assert.ok(
        open.some((one) => one.text.includes(secret)),
        "with access the same requests do answer: the check means something",
      );
      // Reading only: the same writes change nothing but comments, which readers may leave.
      await giveAll(ana, "read");
      await query(`update vault_doc set content = $2, updated_at = 1 where id = $1`, [
        ids.note,
        `${secret} otra vez`,
      ]);
      let before = await stored();
      await replay(asked, ana);
      assert.equal(await stored(), before, "reading, nothing she sent before is written");
      // Nothing at all: no answer carries anything, and nothing is written.
      await giveAll(ana, "none");
      const comments = `select count(*)::int as n from doc_comment where owner_id = $1`;
      const [{ n }] = await query(comments, [owner]);
      before = await stored();
      for (const answer of await replay(asked, ana))
        assert.ok(
          !answer.text.includes(secret),
          `${answer.method} ${answer.url} still answers: ${answer.text.slice(0, 300)}`,
        );
      assert.equal(await stored(), before);
      assert.equal((await query(comments, [owner]))[0].n, n, "nor a comment");
    });

    test("las peticiones del administrador no le sirven a otro para darse acceso", async () => {
      const asked = record(page);
      const dialog = await permissions(ids.note);
      await choose(personSelect(dialog, ana), "Puede editar");
      await choose(orgSelect(dialog), "Puede editar");
      await answered(() => dialog.locator('[data-ui="follow-folder"]').click());
      const rows = `select doc_id, user_id, access from workspace_doc_access where owner_id = $1
        union all select doc_id, '', access from workspace_doc_default where owner_id = $1`;
      const names = [login(admin), login(ana)];
      for (const who of [ana, luis]) {
        for (const answer of await replay(asked, who))
          assert.ok(
            !names.some((one) => one !== login(who) && answer.text.includes(one)),
            `${login(who)} is not told who has access: ${answer.text.slice(0, 300)}`,
          );
        assert.equal((await query(rows, [owner])).length, 0, `${login(who)} gives nothing`);
      }
    });

    test("guardar como Office, con un temporal que sustituye al archivo, conserva los permisos", async () => {
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $3, 'read')`,
        [owner, folder.shut, ana.userId],
      );
      const to = (file) => ({ destination: davUrl([SHUT, file]), overwrite: "T" });
      const put = async (file, body) => {
        const answer = await dav(luis, "PUT", [SHUT, file], body);
        assert.ok(answer.ok, `${file}: ${answer.status} ${await answer.text()}`);
      };
      const move = async (from, file) => {
        const answer = await dav(luis, "MOVE", [SHUT, from], undefined, to(file));
        assert.ok(answer.ok, `${from} → ${file}: ${answer.status} ${await answer.text()}`);
      };
      const ways = {
        "encima.docx": async (file) => {
          await put("tmp1.docx", "nuevo");
          await move("tmp1.docx", file);
        },
        "aparte.docx": async (file) => {
          await put("tmp2.docx", "nuevo");
          await move(file, "viejo.docx");
          await move("tmp2.docx", file);
          assert.ok((await dav(luis, "DELETE", [SHUT, "viejo.docx"])).ok);
        },
        "borrado.docx": async (file) => {
          assert.ok((await dav(luis, "DELETE", [SHUT, file])).ok);
          await put(file, "nuevo");
        },
        "nota borrada.md": async (file) => {
          assert.ok((await dav(luis, "DELETE", [SHUT, file])).ok);
          await put(file, "nuevo");
        },
      };
      for (const [file, save] of Object.entries(ways)) {
        await put(file, "original");
        const at = () =>
          query(
            `select id from vault_doc where user_id = $1 and not deleted
               and (file_name = $2 or title || '.md' = $2)`,
            [owner, file],
          );
        const [was] = await at();
        assert.equal((await dav(ana, "GET", [SHUT, file])).status, 200, `${file}: open at first`);
        await query(
          `insert into workspace_doc_access (owner_id, doc_id, user_id, access)
           values ($1, $2, $3, 'none')`,
          [owner, was.id, ana.userId],
        );
        assert.equal((await dav(ana, "GET", [SHUT, file])).status, 404, `${file}: closed to Ana`);
        await save(file);
        const [now] = await at();
        assert.notEqual(now.id, was.id, `${file}: another document took its place`);
        assert.equal(
          (await dav(ana, "GET", [SHUT, file])).status,
          404,
          `${file}: saved again, still closed to Ana`,
        );
        assert.equal(await (await dav(luis, "GET", [SHUT, file])).text(), "nuevo");
      }
    });

    test("dos documentos con el mismo nombre de carpetas ocultas no se confunden", async () => {
      const second = `${org}-cerrada2`;
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
        [owner, second, `${SHUT} dos`, folder.root],
      );
      const odd = `ñandú #1 100% «a+b» & 漢字.txt`;
      for (const [where, body] of [
        [SHUT, "uno"],
        [`${SHUT} dos`, "dos"],
      ])
        assert.equal((await dav(admin, "PUT", [where, odd], body)).status, 201);
      const both = await query(
        `select id, portfolio_id from vault_doc where user_id = $1 and file_name = $2`,
        [owner, odd],
      );
      for (const { id, portfolio_id } of both)
        await query(
          `insert into workspace_doc_access (owner_id, doc_id, user_id, access)
           values ($1, $2, $3, $4)`,
          [owner, id, ana.userId, portfolio_id === second ? "edit" : "read"],
        );
      const list = async () => {
        const answer = await dav(ana, "PROPFIND", [], undefined, { depth: "1" });
        return [...(await answer.text()).matchAll(/<[^>]*href>([^<]+)</g)]
          .map(([, href]) => href.replaceAll("&amp;", "&"))
          .filter((href) => decodeURIComponent(href).includes("ñandú"));
      };
      const hrefs = await list();
      assert.equal(hrefs.length, 2, "both are there, each with a name of its own");
      const auth = {
        authorization: `Basic ${Buffer.from(`${login(ana)}:${PASSWORD}`).toString("base64")}`,
      };
      const texts = {};
      for (const href of hrefs)
        texts[await (await fetch(new URL(href, base), { headers: auth })).text()] = href;
      assert.deepEqual(Object.keys(texts).sort(), ["dos", "uno"]);
      const write = (href) =>
        fetch(new URL(href, base), { method: "PUT", headers: auth, body: "de Ana" });
      assert.ok(!(await write(texts.uno)).ok, "the one she reads");
      assert.ok((await write(texts.dos)).ok, "the one she edits");
      assert.equal(await (await dav(admin, "GET", [SHUT, odd])).text(), "uno");
      assert.equal(await (await dav(admin, "GET", [`${SHUT} dos`, odd])).text(), "de Ana");
      for (const { id } of both)
        assert.equal(
          (await query(`select file_name from vault_doc where id = $1`, [id]))[0].file_name,
          odd,
          "saving does not rename it",
        );
      // And neither says the folder it is in.
      assert.ok(!decodeURIComponent(hrefs.join()).includes(SHUT));
    });

    test("un vínculo hacia algo que no ve no llega a quien lee el documento", async () => {
      const [{ revision }] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [owner],
      );
      await query(`update vault_doc set links_json = $2, rev = $3 where id = $1`, [
        ids.open,
        JSON.stringify([{ targetId: ids.other, kind: "referencia" }]),
        revision,
      ]);
      const links = async (who) => JSON.stringify((await tree(who)).docs[ids.open][7]);
      await until(async () => (await links(admin)).includes(ids.other), "the link, for an admin");
      const { text, docs } = await tree(ana);
      assert.ok(docs[ids.open]);
      assert.ok(!text.includes(ids.other));
    });

    test("quien deja la organización pierde también lo dado en documentos", async () => {
      await giveAll(ana, "edit");
      const { docs } = await tree(ana);
      const link = new URL(docs[ids.file][8][2], base);
      assert.equal((await fetch(link)).status, 200);
      await query(`delete from app_org_member where org_id = $1 and user_id = $2`, [
        org,
        ana.userId,
      ]);
      try {
        const answer = await fetch(`${base}/api/shared/${share}/tree?fresh=1`, {
          headers: { authorization: `Bearer ${ana.session}` },
        });
        assert.equal(answer.status, 404);
        assert.equal((await fetch(link)).status, 403);
        assert.equal((await dav(ana, "GET", ["plano.txt"])).status, 404);
        await until(
          async () => (await tool(ana, "read_note", { id: ids.note })).error,
          "MCP forgets it",
          15_000,
        );
        assert.ok((await tool(ana, "update_note", { id: ids.note, content: "x" })).error);
      } finally {
        await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
          org,
          ana.userId,
        ]);
      }
    });

    test("quitar el acceso mientras escribe: después no entra nada más", async () => {
      await giveAll(ana, "edit");
      let on = true;
      const codes = [];
      const writing = Array.from({ length: 6 }, async (_, lane) => {
        while (on) {
          const answer = await dav(ana, "PUT", ["plano.txt"], `carril ${lane} ${Date.now()}`);
          codes.push(answer.status);
        }
      });
      await until(() => codes.filter((code) => code < 300).length > 10, "she is writing");
      await giveAll(ana, "read");
      // What was already under way may end; from then on, nothing.
      const mark = codes.length;
      await until(() => codes.length > mark + 12, "the ones under way end");
      const key = async () =>
        (await query(`select file_key from vault_doc where id = $1`, [ids.file]))[0].file_key;
      const before = await key();
      const from = codes.length;
      await until(() => codes.length > from + 30, "she keeps trying");
      on = false;
      await Promise.all(writing);
      assert.equal(await key(), before);
      assert.ok(
        codes.slice(from).every((code) => code === 403),
        `refused: ${[...new Set(codes.slice(from))]}`,
      );
      assert.ok(!codes.some((code) => code >= 500), `no failures: ${[...new Set(codes)]}`);
    });

    test("el aviso de cambios solo se guarda para quien puede abrir el documento", async () => {
      const before = await query(`select key, value from app_setting where key like 'mail_%'`);
      const set = (key, value) =>
        query(
          `insert into app_setting (key, value) values ($1, $2)
           on conflict (key) do update set value = excluded.value`,
          [key, value],
        );
      const notices = async () =>
        (
          await query(`select recipient_id, doc_id from mail_notice where owner_id = $1`, [owner])
        ).map((row) => `${row.doc_id}:${row.recipient_id}`);
      try {
        await set("mail_host", "smtp-test");
        await set("mail_from", "grafito@grafito.test");
        await giveAll(luis, "none");
        await until(
          async () => {
            await tool(admin, "update_note", { id: ids.note, content: `cambio ${Date.now()}` });
            await tool(admin, "update_note", { id: ids.other, content: `cambio ${Date.now()}` });
            return (await notices()).includes(`${ids.other}:${luis.userId}`);
          },
          "the notice of a document he reads",
          90_000,
        );
        const all = await notices();
        assert.ok(!all.includes(`${ids.note}:${luis.userId}`), "not of the one closed to him");
        assert.ok(!all.some((one) => one.endsWith(`:${ana.userId}`)), "nor anything to Ana");
      } finally {
        await query(`delete from mail_notice where owner_id = $1`, [owner]);
        for (const key of ["mail_host", "mail_from"]) {
          const old = before.find((row) => row.key === key);
          if (old) await set(key, old.value);
          else await query(`delete from app_setting where key = $1`, [key]);
        }
      }
    });

    test("una carpeta borrada y recuperada en la papelera vuelve con sus documentos cerrados", async () => {
      assert.equal((await dav(admin, "MKCOL", ["Temporal"])).status, 201);
      const [{ id: inner }] = await query(
        `select id from vault_portfolio where user_id = $1 and name = 'Temporal' and not deleted`,
        [owner],
      );
      for (const file of ["abierto.txt", "reservado.txt"])
        assert.equal((await dav(admin, "PUT", ["Temporal", file], file)).status, 201);
      const [open, closed] = [await named("abierto.txt"), await named("reservado.txt")];
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $3, 'edit')`,
        [owner, inner, luis.userId],
      );
      await query(
        `insert into workspace_doc_default (owner_id, doc_id, access) values ($1, $2, 'none')`,
        [owner, closed.id],
      );
      const sees = async () => {
        const { docs } = await tree(luis);
        return [Boolean(docs[open.id]), Boolean(docs[closed.id])];
      };
      assert.deepEqual(await sees(), [true, false]);
      const refused = await dav(luis, "DELETE", ["Temporal"]);
      assert.equal(refused.status, 403, "he cannot delete a folder with something closed to him");
      assert.ok((await dav(admin, "DELETE", ["Temporal"])).ok);
      assert.deepEqual(await sees(), [false, false]);
      await openPlace(page, "Papelera");
      await page.getByRole("tab", { name }).click();
      const row = page.locator(`[data-trash-row][data-trash-id="${inner}"]`);
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Recuperar", exact: true }).click();
      await row.waitFor({ state: "detached" });
      assert.deepEqual(await sees(), [true, false], "back, and still closed");
    });
  });
}
