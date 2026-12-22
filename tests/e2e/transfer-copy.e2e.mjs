/**
 * Copy and paste in the Carpeta Personal, and giving a folder to another person, in a real
 * browser against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/transfer-copy.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  dismissJobs,
  folderMenu,
  iconOf,
  member,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

for (const engine of engines) {
  describe(`copiar, pegar y transferir (${engine})`, () => {
    let browser;
    let ana;
    let luis;
    let eva;
    let page;
    let folder;
    let sub;
    let table;
    let note;
    let loose;
    const live = (userId, title) =>
      query(`select * from vault_doc where user_id = $1 and title = $2 and not deleted`, [
        userId,
        title,
      ]).then((rows) => rows[0]);
    const made = async (path, body) => {
      const answer = await fetch(`${base}/api/v1${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${ana.api}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(answer.status, 201, path);
      return answer.json();
    };
    const folderOf = async (id, name, parent) => {
      const [{ revision }] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [ana.userId],
      );
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, $5)`,
        [ana.userId, id, name, parent, Number(revision)],
      );
      return id;
    };
    const noteOf = async (title, content, portfolioId, links = []) => {
      const [{ revision }] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [ana.userId],
      );
      const id = randomUUID();
      await query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, links_json,
           created_at, updated_at, rev, deleted) values ($1,$2,$3,'markdown',$4,$5,$6,$7,$7,$8,false)`,
        [
          ana.userId,
          id,
          title,
          portfolioId,
          content,
          JSON.stringify(links),
          Date.now(),
          Number(revision),
        ],
      );
      return id;
    };

    before(async () => {
      [ana, luis, eva] = [
        await member("e2etr-ana"),
        await member("e2etr-luis"),
        await member("e2etr-eva"),
      ];
      luis.name = `Luis Transfer ${stamp}`;
      await query(`update "user" set name = $1 where id = $2`, [luis.name, luis.userId]);
      ana.api = `gft_${randomBytes(32).toString("base64url")}`;
      await query(
        `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
        [
          randomUUID(),
          ana.userId,
          ana.api.slice(0, 10),
          createHash("sha256").update(ana.api).digest("hex"),
        ],
      );
      folder = await folderOf(`tr-${randomUUID()}`, `Entrega ${stamp}`, null);
      sub = await folderOf(`tr-${randomUUID()}`, "Dentro", folder);
      table = (await made("/tables", { title: `Datos ${stamp}`, portfolioId: sub })).table.id;
      await query(`update vault_doc set portfolio_id = $1 where id = $2`, [sub, table]);
      await made(`/tables/${table}/fields`, { name: "Tarea" });
      await made(`/tables/${table}/rows`, { cells: { Tarea: "Primera" } });
      note = await noteOf(`Informe ${stamp}`, `# Informe ${stamp}\n\ntexto`, folder);
      loose = await noteOf(`Suelta ${stamp}`, "mía", null, [
        { targetId: note, kind: "referencia" },
      ]);
      // Eva already has the folder shared; it has to go on being so.
      const share = randomUUID();
      await query(
        `insert into share_item (id, owner_id, kind, target_id, visibility, access)
         values ($1, $2, 'portfolio', $3, 'shared', 'read')`,
        [share, ana.userId, folder],
      );
      for (const who of [eva, luis])
        await query(`insert into share_grant (share_id, user_id) values ($1, $2)`, [
          share,
          who.userId,
        ]);
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      page.setDefaultTimeout(15_000);
    });
    after(() => browser?.close());

    test("un archivo y una carpeta se copian y se pegan con todo lo suyo", async () => {
      const [upload] = await Promise.all([
        page.waitForEvent("filechooser"),
        showFolder(page).then((win) => win.getByRole("button", { name: "Subir archivo" }).click()),
      ]);
      await upload.setFiles({
        name: `plano-${stamp}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("contenido del plano"),
      });
      const file = await until(
        () =>
          query(
            `select * from vault_doc where user_id = $1 and file_name = $2 and file_key is not null and not deleted`,
            [ana.userId, `plano-${stamp}.txt`],
          ).then((rows) => rows[0]),
        "el archivo subido",
        30_000,
      );
      const icon = await iconOf(page, `doc:${file.id}`);
      await icon.click();
      await page.keyboard.press("Control+c");
      await page.keyboard.press("Control+v");
      const copy = await until(
        () =>
          query(`select * from vault_doc where user_id = $1 and file_name = $2 and not deleted`, [
            ana.userId,
            `plano-${stamp} copia.txt`,
          ]).then((rows) => rows[0]),
        "la copia del archivo",
        20_000,
      );
      assert.notEqual(copy.file_key, file.file_key);
      assert.equal(copy.file_size, file.file_size);
      await dismissJobs(page);

      await (await iconOf(page, `port:${folder}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Copiar", exact: true }).click();
      await folderMenu(page);
      await page.getByRole("menuitem", { name: "Pegar", exact: true }).click();
      const [pasted] = await until(
        () =>
          query(`select id from vault_portfolio where user_id = $1 and name = $2 and not deleted`, [
            ana.userId,
            `Entrega ${stamp} copia`,
          ]).then((rows) => rows.length && rows),
        "la copia de la carpeta",
        20_000,
      );
      const rows = await query(
        `select r.cells from data_row r join vault_doc d on d.user_id = r.owner_id and d.id = r.doc_id
         join vault_portfolio p on p.user_id = d.user_id and p.id = d.portfolio_id
         where d.user_id = $1 and p.parent_id = $2`,
        [ana.userId, pasted.id],
      );
      assert.equal(rows.length, 1);
      assert.match(JSON.stringify(rows[0].cells), /Primera/);
      await page.locator(`[data-desktop-icon="port:${pasted.id}"]`).waitFor();
    });

    test("una carpeta transferida sale de la mía y aparece en la de la otra persona", async () => {
      await (await iconOf(page, `port:${folder}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Transferir a otro usuario…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("Buscar usuario").fill(`transfer ${stamp}`);
      await dialog.getByText(luis.name).click();
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/transfer.png` });
      await dialog.getByRole("button", { name: "Transferir", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.locator(`[data-desktop-icon="port:${folder}"]`).waitFor({ state: "detached" });

      assert.equal(await live(ana.userId, `Informe ${stamp}`), undefined);
      assert.equal((await live(luis.userId, `Informe ${stamp}`)).portfolio_id, folder);
      const [mine] = await query(`select links_json from vault_doc where id = $1`, [loose]);
      assert.deepEqual(JSON.parse(mine.links_json), []);
      assert.equal(
        (
          await query(`select 1 from data_row where owner_id = $1 and doc_id = $2`, [
            luis.userId,
            table,
          ])
        ).length,
        1,
      );
      // It is in no trash of the one who gave it, and nobody else lost it.
      assert.equal(
        (
          await query(`select 1 from vault_doc where user_id = $1 and deleted_at is not null`, [
            ana.userId,
          ])
        ).length,
        0,
      );
      const grants = await query(
        `select g.user_id from share_item s join share_grant g on g.share_id = s.id
         where s.owner_id = $1 and s.target_id = $2`,
        [luis.userId, folder],
      );
      assert.deepEqual(
        grants.map((row) => row.user_id),
        [eva.userId],
      );
      const gone = await fetch(`${base}/api/v1/tables/${table}`, {
        headers: { authorization: `Bearer ${ana.api}` },
      });
      assert.equal(gone.status, 404);

      const his = await signIn(browser, luis);
      his.page.setDefaultTimeout(15_000);
      await iconOf(his.page, `port:${folder}`);
    });

    test("lo que ya existe allí con el mismo id o nombre no se pisa", async () => {
      // The sample folders have the same id for everyone.
      const id = `same-${stamp}`;
      const name = `Muestra ${stamp}`;
      await folderOf(id, name, null);
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 1)`,
        [luis.userId, id, name],
      );
      const inside = await noteOf(`Nota ${stamp}`, "de ana", id, [
        { targetId: id, target: "portfolio", kind: "referencia" },
      ]);
      await query(
        `insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev, deleted)
         values ($1, $2, $3, 'markdown', 'de luis', 1, 1, 1, false)`,
        [luis.userId, inside, `Nota ${stamp}`],
      );
      await page.reload();
      await (await iconOf(page, `port:${id}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Transferir a otro usuario…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("Buscar usuario").fill(`transfer ${stamp}`);
      await dialog.getByText(luis.name).click();
      await dialog.getByRole("button", { name: "Transferir", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      const folders = await query(
        `select id, name from vault_portfolio where user_id = $1 and name like $2 and not deleted order by name`,
        [luis.userId, `${name}%`],
      );
      assert.deepEqual(
        folders.map((row) => row.name),
        [name, `${name} 2`],
      );
      const notes = await query(
        `select id, title, content, portfolio_id, links_json from vault_doc
         where user_id = $1 and title like $2 and not deleted order by title`,
        [luis.userId, `Nota ${stamp}%`],
      );
      assert.equal(notes.length, 2);
      assert.equal(notes[0].content, "de luis");
      assert.equal(notes[1].content, "de ana");
      assert.equal(notes[1].portfolio_id, folders[1].id);
      assert.equal(JSON.parse(notes[1].links_json)[0].targetId, folders[1].id);
    });

    test("un archivo transferido se abre y se renombra en la otra bóveda", async () => {
      const [file] = await query(
        `select id, file_key from vault_doc where user_id = $1 and file_name = $2 and not deleted`,
        [ana.userId, `plano-${stamp}.txt`],
      );
      await (await iconOf(page, `doc:${file.id}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Transferir a otro usuario…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("Buscar usuario").fill(`transfer ${stamp}`);
      await dialog.getByText(luis.name).click();
      await dialog.getByRole("button", { name: "Transferir", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.reload();
      await showFolder(page);
      assert.equal(await page.locator(`[data-desktop-icon="doc:${file.id}"]`).count(), 0);

      const his = (await signIn(browser, luis)).page;
      his.setDefaultTimeout(15_000);
      const icon = await iconOf(his, `doc:${file.id}`);
      await icon.click();
      await his.keyboard.press("F2");
      const rename = his.getByRole("dialog");
      await rename.getByRole("textbox").fill("Plano nuevo");
      await rename.getByRole("textbox").press("Enter");
      const kept = await until(
        () => live(luis.userId, "Plano nuevo"),
        "el archivo renombrado",
        20_000,
      );
      assert.equal(kept.file_key, file.file_key);
      await (await iconOf(his, `doc:${file.id}`)).dblclick();
      const [download] = await Promise.all([
        his.waitForEvent("download"),
        his.getByRole("link", { name: "Descargar", exact: true }).first().click(),
      ]);
      assert.equal(await readFile(await download.path(), "utf8"), "contenido del plano");

      // Its key still names ana, who can no longer write to it.
      const upload = new URLSearchParams({ key: file.file_key, uploadId: "x", part: "1" });
      const refused = await fetch(`${base}/api/files/uploads/part?${upload}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${ana.api}` },
        body: "otro",
      });
      assert.equal(refused.status, 403);
    });
  });
}
