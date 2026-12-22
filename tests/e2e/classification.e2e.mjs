/**
 * Classified folders and the export of one's own data, against the local test stack (project
 * grafito-e2e): what each level closes in downloads, WebDAV, MCP, public links and search, who
 * may lower it, and what the .zip with a person's data holds. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/classification.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { base, iconOf, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const PREFIX = "e2ecls";
const mark = randomBytes(5).toString("hex");

/** A personal token of someone; returns what they can do with it. */
async function client(who) {
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [randomUUID(), who.userId, token.slice(0, 10), hash],
  );
  const [{ login_name }] = await query(`select login_name from app_user_role where user_id = $1`, [
    who.userId,
  ]);
  const bearer = { authorization: `Bearer ${token}` };
  return {
    hash,
    get: (path) => fetch(`${base}${path}`, { headers: bearer }),
    dav: (method, path, init = {}) =>
      fetch(`${base}/dav/${path.split("/").map(encodeURIComponent).join("/")}`, {
        method,
        ...init,
        headers: {
          authorization: `Basic ${Buffer.from(`${login_name}:${token}`).toString("base64")}`,
          ...init.headers,
        },
      }),
    async tool(name, args = {}) {
      const response = await fetch(`${base}/api/mcp`, {
        method: "POST",
        headers: {
          ...bearer,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const { result } = await response.json();
      return { error: Boolean(result.isError), text: result.content[0].text };
    },
  };
}

const bump = async (userId) =>
  Number(
    (
      await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [userId],
      )
    )[0].revision,
  );

async function folder(userId, name, parent = null) {
  const id = `${PREFIX}-f-${randomUUID().slice(0, 12)}`;
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, $5)`,
    [userId, id, name, parent, await bump(userId)],
  );
  return id;
}

async function note(userId, title, portfolioId, content) {
  const id = `${PREFIX}-n-${randomUUID().slice(0, 12)}`;
  await query(
    `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at, updated_at, rev)
     values ($1, $2, $3, 'markdown', $4, $5, $6, $6, $7)`,
    [userId, id, title, portfolioId, content, Date.now(), await bump(userId)],
  );
  return id;
}

const classify = async (userId, id, level) => {
  await query(
    `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, $3)
     on conflict (owner_id, portfolio_id) do update set level = excluded.level`,
    [userId, id, level],
  );
  await bump(userId);
};

/** The names and contents of a stored (uncompressed) .zip, from its central directory. */
function unzip(bytes) {
  const files = new Map();
  let at = bytes.readUInt32LE(bytes.length - 22 + 16);
  while (bytes.readUInt32LE(at) === 0x02014b50) {
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const start = bytes.readUInt32LE(at + 42);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    const from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
    files.set(name, bytes.subarray(from, from + size));
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return files;
}

describe("classified folders and personal data", () => {
  let browser;
  let owner;
  let friend;
  let mine;
  let theirs;
  let page;
  const ids = {};

  before(async () => {
    browser = await playwright.chromium.launch({ channel: "chrome" });
    owner = await member(PREFIX);
    friend = await member(`${PREFIX}b`);
    mine = await client(owner);
    theirs = await client(friend);
    ids.open = await folder(owner.userId, "Abierta");
    ids.closed = await folder(owner.userId, "Nóminas");
    ids.inside = await folder(owner.userId, "Dentro", ids.closed);
    ids.openNote = await note(owner.userId, `Libre ${mark}`, ids.open, `texto libre ${mark}`);
    ids.closedNote = await note(
      owner.userId,
      `Secreta ${mark}`,
      ids.inside,
      `texto secreto ${mark}`,
    );
    for (const [place, name] of [
      ["Abierta", "libre.txt"],
      ["Nóminas/Dentro", "secreto.txt"],
    ]) {
      const put = await mine.dav("PUT", `Personal/${place}/${name}`, {
        body: `archivo ${name} ${mark}`,
        headers: { "content-type": "text/plain" },
      });
      assert.equal(put.status, 201);
    }
    const files = await query(
      `select id, file_name from vault_doc where user_id = $1 and kind = 'file'`,
      [owner.userId],
    );
    ids.openFile = files.find((row) => row.file_name === "libre.txt").id;
    ids.closedFile = files.find((row) => row.file_name === "secreto.txt").id;
    ({ page } = await signIn(browser, owner));
  });

  after(async () => {
    await browser?.close();
    await query(`delete from app_setting where key = 'classification_policy'`);
  });

  test("until something is classified nothing is closed", async () => {
    for (const id of [ids.openFile, ids.closedFile])
      assert.equal((await mine.get(`/api/v1/notes/${id}/file`)).status, 200);
    assert.equal((await mine.tool("read_note", { id: ids.closedNote })).error, false);
  });

  test("the owner classifies a folder where its space and permissions are", async () => {
    await (await iconOf(page, `port:${ids.closed}`)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
    const dialog = page.locator('[data-ui="space-dialog"]');
    const box = dialog.locator('[data-ui="folder-class"] select');
    await box.selectOption("restricted");
    await until(
      async () =>
        (
          await query(`select level from folder_class where owner_id = $1 and portfolio_id = $2`, [
            owner.userId,
            ids.closed,
          ])
        )[0]?.level === "restricted",
      "classified",
    );
    const [log] = await query(
      `select message from app_log where actor like $1 or message like $2 order by at desc limit 1`,
      ["%", `%${ids.closed}%`],
    ).then((rows) => rows.filter((row) => row.message.includes(ids.closed)));
    assert.match(log?.message ?? "", /Restringido/);
    await page.keyboard.press("Escape");
    // The folder inside says which level applies to it.
    await (await iconOf(page, `port:${ids.inside}`)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Espacio y permisos…" }).click();
    await dialog.getByText("Se aplica: Restringido").waitFor();
    await page.keyboard.press("Escape");
  });

  test("a restricted folder closes downloads, also in the folders inside", async () => {
    // Even a laxer mark inside does not open it.
    await classify(owner.userId, ids.inside, "public");
    for (const path of [
      `/api/v1/notes/${ids.closedFile}/file`,
      `/api/files/${ids.closedFile}?download=1`,
    ])
      assert.equal((await mine.get(path)).status, 403, path);
    for (const name of ["secreto.txt", `Secreta ${mark}.md`])
      assert.equal((await mine.dav("GET", `Personal/Nóminas/Dentro/${name}`)).status, 403, name);
    // Opening it in Grafito still works, and so does everything in the other folder.
    assert.equal((await mine.get(`/api/files/${ids.closedFile}`)).status, 200);
    assert.equal((await mine.get(`/api/v1/notes/${ids.openFile}/file`)).status, 200);
    assert.equal((await mine.dav("GET", "Personal/Abierta/libre.txt")).status, 200);
  });

  test("its notes are not saved as files from the menu either", async () => {
    await (await iconOf(page, `doc:${ids.closedNote}`)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Exportar .md" }).click();
    await page.getByText("Su clasificación no permite descargarlo.").waitFor();
    await page.getByRole("button", { name: "Entendido" }).click();
    await (await iconOf(page, `doc:${ids.openNote}`)).click({ button: "right" });
    const saved = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Exportar .md" }).click();
    assert.equal(readFileSync(await (await saved).path(), "utf8"), `texto libre ${mark}`);
  });

  test("agents neither see, find, open, move nor empty what is restricted", async () => {
    const folders = await mine.tool("list_portfolios");
    assert.match(folders.text, /Abierta/);
    assert.doesNotMatch(folders.text, /Nóminas|Dentro/);
    for (const [name, args] of [
      ["list_notes", {}],
      ["search_notes", { query: mark }],
      ["list_trash", {}],
      ["graph_overview", {}],
    ])
      assert.doesNotMatch((await mine.tool(name, args)).text, /Secreta|secreto/i, name);
    for (const id of [ids.closedNote, ids.closedFile, `Secreta ${mark}`])
      for (const name of ["read_note", "note_outline", "list_versions", "list_comments"]) {
        const answer = await mine.tool(name, { id, note_id: id, document_id: id });
        assert.equal(answer.error, true, `${name} ${id}`);
        assert.doesNotMatch(answer.text, /texto secreto/);
      }
    const gone = await mine.tool("delete_portfolio", {
      portfolio_id: ids.closed,
      question: "¿Elimino «Nóminas»?",
    });
    assert.equal(gone.error, true);
    await query(
      `update vault_doc set deleted = true, deleted_at = $3 where user_id = $1 and id = $2`,
      [owner.userId, ids.closedNote, Date.now()],
    );
    assert.doesNotMatch((await mine.tool("list_trash")).text, /Secreta/);
    await query(
      `update vault_doc set deleted = false, deleted_at = null where user_id = $1 and id = $2`,
      [owner.userId, ids.closedNote],
    );
  });

  test("a public link stops showing what is classified after it was given", async () => {
    const parent = await folder(owner.userId, "Publicada");
    const child = await folder(owner.userId, "Aparte", parent);
    const shown = await note(owner.userId, `Visible ${mark}`, parent, "a la vista");
    const hidden = await note(owner.userId, `Oculta ${mark}`, child, "no a la vista");
    const token = randomBytes(16).toString("hex");
    await query(
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, public_token, link_granted_at)
       values ($1, $2, 'portfolio', $3, 'Publicada', 'public', $4, $5)`,
      [randomUUID(), owner.userId, parent, token, Date.now()],
    );
    const tree = async () => {
      const response = await fetch(`${base}/api/public/${token}/tree`);
      return { status: response.status, text: await response.text() };
    };
    const all = await tree();
    assert.ok(all.text.includes(shown) && all.text.includes(hidden));
    await classify(owner.userId, child, "confidential");
    const less = await tree();
    assert.ok(less.text.includes(shown));
    assert.ok(!less.text.includes(hidden) && !less.text.includes("Aparte"));
    await classify(owner.userId, parent, "confidential");
    assert.equal((await tree()).status, 404);
  });

  test("who only edits a shared folder cannot take things out to a laxer one", async () => {
    const shared = await folder(owner.userId, "Equipo");
    const strict = await folder(owner.userId, "Estricta", shared);
    await folder(owner.userId, "Laxa", shared);
    await note(owner.userId, `Ficha ${mark}`, strict, "ficha");
    await classify(owner.userId, strict, "confidential");
    const shareId = randomUUID();
    await query(
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       values ($1, $2, 'portfolio', $3, 'Equipo', 'shared', 'edit')`,
      [shareId, owner.userId, shared],
    );
    await query(
      `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'edit', $3)`,
      [shareId, friend.userId, Date.now()],
    );
    const move = (from, to) =>
      theirs.dav("MOVE", `Compartidos/Equipo/${from}`, {
        headers: {
          destination: `${base}/dav/Compartidos/Equipo/${to.split("/").map(encodeURIComponent).join("/")}`,
        },
      });
    assert.equal((await move(`Estricta/Ficha ${mark}.md`, `Laxa/Ficha ${mark}.md`)).status, 403);
    await query(`update share_grant set access = 'admin' where share_id = $1`, [shareId]);
    assert.equal((await move(`Estricta/Ficha ${mark}.md`, `Laxa/Ficha ${mark}.md`)).status, 201);
  });

  test("an administrator decides what each level allows, and it applies at once", async () => {
    const admin = await member(`${PREFIX}a`);
    await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
    const { page: board } = await signIn(browser, admin);
    await board.goto(`${base}/admin`);
    await board.getByRole("button", { name: "Seguridad" }).first().click();
    await board.getByRole("button", { name: "Clasificación", exact: true }).first().click();
    const form = board.locator('[data-ui="classification"]');
    await form.getByLabel("Restringido: Descargar").check();
    await form.getByLabel("Restringido: Buscar en el contenido").uncheck();
    await form.getByRole("button", { name: "Guardar" }).click();
    await form.getByText("Guardado.").waitFor();
    assert.equal((await mine.get(`/api/v1/notes/${ids.closedFile}/file`)).status, 200);
    // What is not to be searched leaves the index by itself.
    await until(
      async () =>
        (
          await query(
            `select error from content_index where user_id = $1 and doc_id = $2 and rev >= 0`,
            [owner.userId, ids.closedNote],
          )
        )[0]?.error === "skipped" &&
        (
          await query(`select 1 from doc_index where user_id = $1 and doc_id = $2`, [
            owner.userId,
            ids.closedNote,
          ])
        ).length === 0,
      "out of the index",
      180_000,
    );
  });

  test("a person takes all their data, without secrets nor anyone else's", async () => {
    await query(
      `update vault_doc set deleted = true, deleted_at = $3 where user_id = $1 and id = $2`,
      [owner.userId, ids.openNote, Date.now()],
    );
    await note(friend.userId, `Ajena ${mark}`, friend.dest, `de otra persona ${mark}`);
    await page.goto(`${base}/account?section=profile`);
    const waiting = page.waitForEvent("download");
    await page.getByRole("button", { name: "Descargar todos mis datos" }).click();
    const download = await waiting;
    const files = unzip(readFileSync(await download.path()));
    const json = (name) => JSON.parse(files.get(`datos/${name}.json`).toString());
    assert.equal(json("cuenta")[0].email, owner.email);
    assert.ok(json("documentos").some((row) => row.id === ids.closedNote));
    assert.equal(
      json("carpetas").find((row) => row.id === ids.closed).classification,
      "restricted",
    );
    assert.ok(json("sesiones").length > 0);
    assert.equal(json("tokens").length, 1);
    assert.ok(json("actividad").some((row) => row.action === "download"));
    assert.equal(files.get("documentos/Abierta/libre.txt").toString(), `archivo libre.txt ${mark}`);
    assert.equal(files.get(`papelera/Libre ${mark}.md`).toString(), `texto libre ${mark}`);
    const everything = [...files.values()].map(String).join("\n");
    for (const secret of [mine.hash, `de otra persona ${mark}`, friend.email])
      assert.ok(!everything.includes(secret), secret);
    assert.doesNotMatch(everything, /"(password|token_hash|secret|accessToken|refreshToken)"/);
    // Its link is of one person and cannot be altered.
    const url = new URL(download.url());
    const ticket = url.searchParams.get("t");
    url.searchParams.set("t", `${ticket.slice(0, 10)}x${ticket.slice(11)}`);
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(`${base}/api/account/data`)).status, 403);
  });
});
