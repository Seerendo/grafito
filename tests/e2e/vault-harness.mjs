/**
 * Shared pieces of the import, trash and no-OCR browser tests (bulk-import, trash, no-ocr):
 * fresh members, sign-in, folder drops the way a browser hands them over, gates that hold
 * responses until the test lets them through (order of arrival without sleeps), and reads of
 * the server's state. Each test file creates its own members, with its own prefix.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";
import { PDFDocument, StandardFonts } from "pdf-lib";

export const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
export const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
export const engines = (process.env.E2E_BROWSERS ?? "chromium").split(",");
export const WAIT = Number(process.env.E2E_WAIT ?? 120_000);
export const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";

export async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** Poll the database (not the app) until check passes; the app is never slowed down by it. */
export async function until(check, label, ms = WAIT) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** A fresh member with an empty vault holding one destination portfolio. */
export async function member(prefix) {
  const login = `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
  const userId = `${prefix}-${randomUUID()}`;
  const email = `${login}@grafito.app`;
  await query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, false, now(), now())`,
    [userId, login, email],
  );
  await query(
    `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), userId, await hashPassword(PASSWORD)],
  );
  await query(
    `insert into app_user_role (user_id, role_id, login_name) values ($1, 'miembro', $2)`,
    [userId, login],
  );
  const state = await query(
    `insert into vault_state (user_id, revision) values ($1, 1) returning revision`,
    [userId],
  );
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, 'Destino', null, $3)`,
    [userId, `${prefix}-dest-${userId.slice(-8)}`, Number(state[0].revision)],
  );
  return { userId, email, dest: `${prefix}-dest-${userId.slice(-8)}` };
}

/**
 * A new destination portfolio for one test, so tests of one member stay apart (sign-in is rate
 * limited on the gateway: one member per test file). A new tab picks it up when it opens.
 */
export async function destination(who) {
  const id = `${who.dest}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const state = await query(
    `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
    [who.userId],
  );
  await query(
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, $4)`,
    [who.userId, id, `Destino ${id.slice(-6)}`, Number(state[0].revision)],
  );
  return { ...who, dest: id };
}

const tokens = new Map();

/** A signed-in tab. Several contexts of the same member are two sessions of one person. */
export async function signIn(browser, who, options = {}) {
  // The day of the browser is the one the tests write, at any hour and wherever they run.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT);
  let token = options.fresh ? "" : (tokens.get(who.email) ?? "");
  if (!token) {
    await page.goto(`${base}/login`);
    const attempt = () =>
      page.evaluate(
        async ({ email, password }) => {
          const response = await fetch("/api/auth/sign-in/email", {
            method: "POST",
            credentials: "omit",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, password }),
          });
          return { status: response.status, token: response.headers.get("set-auth-token") ?? "" };
        },
        { email: who.email, password: PASSWORD },
      );
    // Sign-in is rate limited (three every ten seconds): wait for the window and try again.
    let result = await attempt();
    for (let left = 3; result.status === 429 && left > 0; left--) {
      await new Promise((resolve) => setTimeout(resolve, 11_000));
      result = await attempt();
    }
    assert.equal(result.status, 200, "sign-in");
    token = result.token;
    if (!options.fresh) tokens.set(who.email, token);
  }
  await context.addInitScript((value) => {
    localStorage.setItem("grafito-auth.bearer-token", value);
  }, token);
  if (!options.unprotected) await protectChat(page);
  await page.goto(`${base}/`);
  // The vault opens as a desktop: its taskbar shows once the person and their vault are loaded.
  await page.locator('[data-ui="taskbar"]').waitFor();
  return { context, page, token };
}

/** The first time the chat is opened it gives a recovery code: say that it was saved. */
async function protectChat(page) {
  await page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
}

/**
 * Hold matching responses until released: the request reaches the server, its answer waits.
 * `pass(n)` lets the first n through untouched.
 */
export async function gate(page, pattern, { pass = 0 } = {}) {
  const held = [];
  const delivering = [];
  let open = false;
  let seen = 0;
  const arrived = [];
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    seen += 1;
    for (const wake of arrived.splice(0)) wake();
    if (!open && seen > pass) await new Promise((resolve) => held.push(resolve));
    // A request the page gave up on meanwhile (a cancelled upload, a reload) has no one to
    // answer: that is the case being tested, not a failure of the harness.
    const delivered = route.fulfill({ response }).catch((error) => {
      if (!/already handled|Target page.*closed/i.test(String(error?.message))) throw error;
    });
    delivering.push(delivered);
    await delivered;
  });
  return {
    get seen() {
      return seen;
    },
    get held() {
      return held.length;
    },
    /** Resolves once at least n responses arrived. */
    async reached(n) {
      while (seen < n) await new Promise((resolve) => arrived.push(resolve));
    },
    release() {
      open = true;
      for (const resume of held.splice(0)) resume();
    },
    /**
     * Let everything through and stop matching. Held answers are delivered first: removing the
     * route while one is held would make Playwright send that request again.
     */
    async close() {
      this.release();
      await Promise.all(delivering);
      await page.unroute(pattern);
    },
  };
}

/**
 * Open a place from the desktop's start menu (the Grafito mark in the taskbar): «Carpeta
 * Personal», «Compartidos conmigo», «Papelera»… Returns the window it opened or brought forward.
 */
export async function openPlace(page, name) {
  await page.locator('[data-ui="start"]').click();
  await page.locator('[data-ui="start-menu"]').getByRole("menuitem", { name, exact: true }).click();
  const win = page.locator('[data-ui="window"][data-focused="true"]');
  await win.waitFor();
  return page.locator(`[data-ui="window"][data-window="${await win.getAttribute("data-window")}"]`);
}

/**
 * The right-click menu of a folder window's background (new notes, files, folders…), as the
 * Carpeta Personal shows it when `win` is not given.
 */
export async function folderMenu(page, win) {
  const target = win ?? (await openPlace(page, "Carpeta Personal"));
  const grid = target.locator('[data-ui="desktop-grid"], [data-ui="desktop-list"]').first();
  // A window coming back from the taskbar is still growing.
  await target.evaluate((win) => Promise.all(win.getAnimations().map((move) => move.finished)));
  const box = await grid.boundingBox();
  await grid.click({ button: "right", position: { x: box.width - 40, y: box.height - 40 } });
  await page.getByRole("menuitem").first().waitFor();
}

/** «Nuevo ▸ …» in the menu that is open: "Nota", "Portafolio", "Dibujo", "Documento LaTeX"… */
export async function pickNew(page, item, group = "Nuevo") {
  await page.getByRole("menuitem", { name: group, exact: true }).click();
  await page
    .getByRole("menu", { name: group, exact: true })
    .getByRole("menuitem", { name: item, exact: true })
    .click();
}

/** The ancestors of a personal folder, from the top down, and the folder itself last. */
async function folderChain(folderId) {
  const chain = [];
  for (let id = folderId; id;) {
    const rows = await query(`select parent_id from vault_portfolio where id = $1 limit 1`, [id]);
    chain.unshift(id);
    id = rows[0]?.parent_id ?? null;
  }
  return chain;
}

/**
 * A window of the Carpeta Personal showing `folderId` (null: the top), reached the way a person
 * does: the start menu, then a double click on each folder down to it.
 */
export async function showFolder(page, folderId = null) {
  const win = await openPlace(page, "Carpeta Personal");
  for (const id of folderId ? await folderChain(folderId) : []) {
    await win.locator(`[data-desktop-icon="port:${id}"]`).dblclick();
    await win.locator('[data-ui="desktop-grid"], [data-ui="desktop-list"]').first().waitFor();
    await until(
      async () => (await win.locator(`[data-desktop-icon="port:${id}"]`).count()) === 0,
      `dentro de ${id}`,
    );
  }
  return win;
}

/** The icon of a personal folder or document, in a window of the folder that holds it. */
export async function iconOf(page, key) {
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  const parent =
    kind === "port"
      ? (await query(`select parent_id from vault_portfolio where id = $1 limit 1`, [id]))[0]
          ?.parent_id
      : (await query(`select portfolio_id from vault_doc where id = $1 limit 1`, [id]))[0]
          ?.portfolio_id;
  const win = await showFolder(page, parent ?? null);
  const icon = win.locator(`[data-desktop-icon="${key}"]`);
  await icon.waitFor();
  return icon;
}

/** Open a personal document in its own window, from the folder that holds it. */
export async function openDocument(page, docId) {
  await (await iconOf(page, `doc:${docId}`)).dblclick();
  const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
  await win.waitFor();
  return win;
}

/**
 * Drop a folder tree on a personal folder's desktop icon the way a browser hands it over (filesystem entries).
 * tree: { name: { file: [size, base64?, mime?] } | { folder: tree } }; several roots = several
 * folders dropped together. hold: the name of a folder whose listing waits until
 * window.__releaseDrop() is called, as a slow disk would.
 */
export async function dropTree(page, portfolioId, tree, { hold = null } = {}) {
  // On the folder's icon in a window of the folder above it, as a person drops it.
  const icon = await iconOf(page, `port:${portfolioId}`);
  const selector = `[data-ui="window"][data-window="${await icon
    .locator("xpath=ancestor::*[@data-window][1]")
    .getAttribute("data-window")}"] [data-desktop-icon="port:${portfolioId}"]`;
  await page.evaluate(
    ({ selector, tree, hold }) => {
      const held = new Promise((resolve) => (window.__releaseDrop = resolve));
      const makeFile = (name, [size, b64, type]) =>
        new File(
          [b64 ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) : new Uint8Array(size)],
          name,
          { type: type ?? "" },
        );
      const entry = (name, node) =>
        "folder" in node
          ? {
              isFile: false,
              isDirectory: true,
              name,
              createReader: () => {
                let done = false;
                return {
                  readEntries: (ok) => {
                    const list = done
                      ? []
                      : Object.entries(node.folder).map(([child, value]) => entry(child, value));
                    done = true;
                    if (name === hold) void held.then(() => ok(list));
                    else setTimeout(() => ok(list));
                  },
                };
              },
            }
          : { isFile: true, isDirectory: false, name, file: (ok) => ok(makeFile(name, node.file)) };
      const roots = Object.entries(tree).map(([name, node]) => entry(name, node));
      const data = {
        types: ["Files"],
        files: [],
        items: roots.map((root) => ({ kind: "file", webkitGetAsEntry: () => root })),
        dropEffect: "copy",
        effectAllowed: "all",
        getData: () => "",
      };
      const target = document.querySelector(selector);
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: data });
        target.dispatchEvent(event);
      }
    },
    { selector, tree, hold },
  );
}

/** The job card that ends with status (done, cancelled), and its summary text. */
export async function jobEnds(page, status = "done") {
  const card = page.locator(`[data-ui="upload-queue"] article[data-job="${status}"]`).last();
  await card.waitFor({ timeout: 20 * 60_000 });
  return (await card.textContent())?.replace(/\s+/g, " ") ?? "";
}

/** Dismiss every finished job card, so the next job's card is the only one. */
export async function dismissJobs(page) {
  for (;;) {
    const close = page.locator('[data-ui="upload-queue"]').getByRole("button", { name: "Cerrar" });
    if ((await close.count()) === 0) return;
    await close.first().click();
  }
}

export async function pdf(text, pages = 1) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 0; page < pages; page += 1)
    doc.addPage([400, 300]).drawText(text, { x: 30, y: 200, size: 16, font });
  return Buffer.from(await doc.save()).toString("base64");
}

/** A real Word document, the same bytes the Office text test reads. */
export function docx() {
  const source = readFileSync(new URL("../server/office-text.test.ts", import.meta.url), "utf8");
  const found = /const SAMPLE_DOCX =\s*"([^"]+)"/.exec(source);
  assert.ok(found, "SAMPLE_DOCX fixture");
  return found[1];
}

/**
 * The member's live tree on the server: every folder with its path, every document with the
 * path of its folder. Checks that no document or folder hangs from a folder that is not there.
 */
export async function serverTree(userId, rootId) {
  const all = await query(
    `select id, name, parent_id from vault_portfolio where user_id = $1 and not deleted`,
    [userId],
  );
  const byId = new Map(all.map((row) => [row.id, row]));
  for (const row of all)
    if (row.parent_id) assert.ok(byId.has(row.parent_id), `folder ${row.name} has a live parent`);
  // The destination and what hangs from it; its own name is shown as "Destino".
  const inside = (id) => {
    for (let cursor = byId.get(id); cursor; cursor = byId.get(cursor.parent_id))
      if (cursor.id === rootId) return true;
    return false;
  };
  const pathOf = (id) => {
    const parts = [];
    for (let cursor = byId.get(id); cursor; cursor = byId.get(cursor.parent_id)) {
      parts.unshift(cursor.id === rootId ? "Destino" : cursor.name);
      if (cursor.id === rootId) break;
    }
    return parts.join("/");
  };
  const folders = all.filter((row) => inside(row.id));
  const docs = (
    await query(
      `select id, title, kind, portfolio_id, file_name, file_key, file_size
       from vault_doc where user_id = $1 and not deleted`,
      [userId],
    )
  ).filter((row) => {
    if (row.portfolio_id) assert.ok(byId.has(row.portfolio_id), `${row.title} has a live folder`);
    return row.portfolio_id && inside(row.portfolio_id);
  });
  return {
    folders: folders.map((row) => pathOf(row.id)).sort(),
    files: docs.map((row) => `${pathOf(row.portfolio_id)}/${row.file_name ?? row.title}`).sort(),
    docs,
  };
}

/** Bytes of a file through its own signed link, as the viewer and the download button get it. */
export async function fetchOwnFile(page, docId, download = false) {
  return page.evaluate(
    async ({ docId, download }) => {
      const token = localStorage.getItem("grafito-auth.bearer-token");
      const response = await fetch(`/api/files/${docId}${download ? "?download=1" : ""}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"),
        size: bytes.length,
        head: String.fromCharCode(...bytes.slice(0, 5)),
      };
    },
    { docId, download },
  );
}

/** A key of the API and MCP for a member, kept in `who.api`. */
export async function apiKey(who) {
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [
      randomUUID(),
      who.userId,
      token.slice(0, 10),
      createHash("sha256").update(token).digest("hex"),
    ],
  );
  who.api = token;
}

/** What POST /api/v1<path> made. */
export async function made(who, path, body) {
  const answer = await fetch(`${base}/api/v1${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${who.api}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (answer.status !== 201) throw new Error(`${path}: ${await answer.text()}`);
  return answer.json();
}

/** Call an MCP tool; { error, data } with its JSON answer. */
export async function mcpTool(who, name, args = {}) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${who.api}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const answer = await response.json();
  if (!answer.result) throw new Error(`${name}: ${JSON.stringify(answer.error)}`);
  return { error: answer.result.isError, data: JSON.parse(answer.result.content[0].text) };
}

/** A page of the administration, wherever it was left. */
export async function openAdmin(page, section, leaf) {
  await page.goto(`${base}/admin`);
  const sections = page.getByRole("button", { name: section });
  await sections.first().waitFor();
  const inside = leaf && page.getByRole("button", { name: leaf, exact: true });
  // Loaded again, it is still where it was, and pressing the open section closes it.
  if (!inside || !(await inside.count())) await sections.first().click();
  if (inside) await inside.first().click();
}

/**
 * What `click` copies on a page without HTTPS (a server on the local network), where the browser
 * gives no navigator.clipboard. The page needs the clipboard permissions to read it afterwards.
 */
export async function copiedWithoutHttps(page, click) {
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("(nada)");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });
  await click();
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    delete navigator.clipboard;
    return navigator.clipboard.readText();
  });
}

/**
 * The places of a project, or of the projects: in its menu at the left with room, which waits
 * behind the lists of the work; in tabs without it, those of now and then under «Más».
 */
export async function openTab(page, name) {
  const bars = page.locator('[data-ui="project-tabs"]');
  const menus = page.locator('[data-ui="project-menu"]');
  const place = bars.or(menus).getByRole("button", { name, exact: true });
  const back = page.getByTitle("Volver al menú del proyecto").locator("visible=true");
  const more = bars.locator('[aria-haspopup="menu"]:visible');
  // The inner bar comes with its page: until one of the menus has it, all are looked at again.
  await until(async () => {
    if (await place.count()) return (await place.first().click(), true);
    if (await back.count()) return (await back.first().click(), false);
    for (const menu of (await more.all()).reverse()) {
      await menu.click();
      const item = page.getByRole("menuitem", { name, exact: true });
      if (await item.count()) return (await item.click(), true);
      await page.keyboard.press("Escape");
    }
    return false;
  }, `the tab ${name}`);
}

/** Whether a project has a place for who looks. */
export async function hasTab(page, name) {
  const back = page.getByTitle("Volver al menú del proyecto").locator("visible=true");
  if (await back.count()) await back.first().click();
  const menu = page.locator('[data-ui="project-menu"]:visible');
  if (await menu.count())
    return (await menu.getByRole("button", { name, exact: true }).count()) > 0;
  const bar = page.locator('[data-ui="project-tabs"]:visible').first();
  await bar.locator('[aria-haspopup="menu"]').click();
  await page.getByRole("menuitem").first().waitFor();
  const found =
    (await page.getByRole("menuitem", { name, exact: true }).count()) +
    (await bar.getByRole("button", { name, exact: true }).count());
  await page.keyboard.press("Escape");
  return found > 0;
}

/** A part of a package: «Resumen», «Actividad», «Archivos»…; under «Más» what does not fit. */
export async function openPart(page, name) {
  const bar = page.locator('[data-ui="work-parts"]');
  const part = bar.getByRole("button", { name });
  await until(async () => {
    if (await part.count()) return (await part.first().click(), true);
    const more = bar.locator('[aria-haspopup="menu"]');
    if (!(await more.count())) return false;
    await more.click();
    const item = page.getByRole("menuitem", { name });
    if (await item.count()) return (await item.click(), true);
    await page.keyboard.press("Escape");
    return false;
  }, `the part ${name}`);
}

/** A list of the work, a saved view or one of the usual: in the panel, or in its choice when narrow. */
export async function openView(page, name) {
  const row = page
    .locator('[data-ui="work-panel"]:visible')
    .getByRole("button", { name, exact: true });
  const pick = page.locator('[data-ui="work-views"]').getByLabel("Vista guardada");
  await until(async () => {
    if (await row.count()) return (await row.click(), true);
    if (!(await pick.isVisible().catch(() => false))) return false;
    if (!(await pick.locator("option").allTextContents()).includes(name)) return false;
    return (await pick.selectOption({ label: name }), true);
  }, `the view ${name}`);
}

/** What is in the menu of the work of a project. */
export async function workMenu(page, name) {
  await page
    .locator('[data-ui="work-views"]')
    .getByRole("button", { name: "Más opciones", exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
