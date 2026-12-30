/**
 * The extensions off and on again in the application, with things inside (docs/MODULES-DESIGN.md):
 * what is theirs is not there, says no when asked for, and is as it was when it comes back.
 *
 * Against the test stack, with Grafeno: node --test tests/e2e/modules.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  base,
  dropTree,
  engines,
  jobEnds,
  made,
  mcpTool,
  member,
  openAdmin,
  openDocument,
  pdf,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

/** The whole test stack may have to be copied to the graph: thousands of vaults. */
const SLOW = 600_000;

describe("modules", { timeout: 1_800_000 }, () => {
  let browser;
  let who;
  let page;
  let start;
  const errors = [];
  const ids = {};
  const org = `e2emod-${Date.now()}`;

  /** Straight in the database, as another replica would: each process asks again within 5 s. */
  async function turn(id, enabled) {
    await query(`update app_plugin set enabled = $2 where id = $1`, [id, enabled]);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
  }
  const tools = async () => {
    const response = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${who.api}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    return (await response.json()).result.tools.map((tool) => tool.name);
  };
  const status = async (path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${who.api}`, ...init.headers },
    });
    return [response.status, (await response.json().catch(() => ({}))).code];
  };
  const linksOf = async (id) =>
    JSON.parse(
      (await query(`select links_json from vault_doc where id = $1`, [id]))[0].links_json ?? "[]",
    );
  async function home() {
    await page.goto(`${base}/`);
    await page.locator('[data-ui="taskbar"]').waitFor();
  }
  const section = (win, name) => win.getByRole("button", { name: new RegExp(`^${name}`) });

  before(async () => {
    start = await query(`select id, enabled from app_plugin`);
    await query(`update app_plugin set enabled = true`);
    browser = await playwright.chromium.launch(
      engines.includes("chrome") ? { channel: "chrome" } : {},
    );
    who = await member("e2emod");
    await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [who.userId]);
    await apiKey(who);
    // A chain, with one apart: Uno → Dos → Tres → Cuatro.
    const note = async (title, content) =>
      (ids[title] = (await made(who, "/notes", { title, content, portfolioId: who.dest })).note.id);
    await note("Cuatro", "El final.");
    await note("Tres", "Sigue [[Cuatro]].");
    await note("Dos", "Sigue [[Tres]].");
    await note("Uno", "Sigue [[Dos]].");
    await note("Suelta", "```mermaid\nflowchart LR\n A --> B\n```\n");
    ({ page } = await signIn(browser, who));
    page.on("pageerror", (error) => errors.push(error.message));
  });
  after(async () => {
    for (const { id, enabled } of start ?? [])
      await query(`update app_plugin set enabled = $2 where id = $1`, [id, enabled]);
    await query("delete from app_org where id = $1", [org]);
    await browser?.close();
  });

  test("a document is linked by hand, and the other one says who mentions it", async () => {
    await home();
    let win = await openDocument(page, ids.Suelta);
    await win.getByRole("button", { name: "Vincular", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Vincular" });
    await dialog.getByPlaceholder("Buscar destino").fill("Cuatro");
    await dialog
      .getByRole("button", { name: /Cuatro/ })
      .first()
      .click();
    await until(async () => (await linksOf(ids.Suelta)).length === 1, "the link is kept");
    assert.equal((await linksOf(ids.Suelta))[0].targetId, ids.Cuatro);
    await win
      .getByRole("button", { name: /Cuatro/ })
      .first()
      .waitFor();
    // Grafeno has it a moment later; more if it was catching up with many vaults.
    await until(
      async () => {
        const { data } = await mcpTool(who, "graph_neighbors", { id: ids.Cuatro });
        return data.around?.length === 2;
      },
      "the graph has the link",
      SLOW,
    );
    await home();
    win = await openDocument(page, ids.Cuatro);
    await section(win, "Menciones").waitFor();
    await win
      .getByRole("button", { name: /Suelta/ })
      .first()
      .waitFor();
  });

  test("a phrase of a PDF is linked, and the link stays in it", async () => {
    await home();
    await dropTree(page, who.dest, {
      "Informe.pdf": { file: [0, await pdf("El caudal medio del canal"), "application/pdf"] },
    });
    await jobEnds(page);
    const [file] = await query(
      `select id from vault_doc where user_id = $1 and file_name = 'Informe.pdf'`,
      [who.userId],
    );
    const link = (phrase) =>
      mcpTool(who, "link_pdf_phrase", { pdf: file.id, phrase, target: ids.Suelta });
    // Once its text has been read.
    await until(async () => !(await link("caudal medio")).error, "the phrase is linked");
    const [kept, ...others] = await linksOf(file.id);
    assert.equal(others.length, 0);
    assert.equal(kept.targetId, ids.Suelta);
    assert.match(JSON.stringify(kept.anchor), /caudal medio/);
    assert.equal((await link("esto no está")).error, true);
    assert.equal((await linksOf(file.id)).length, 1);
  });

  test("Vínculos off: nothing to link with, and what was linked comes back", async () => {
    await turn("vinculos", false);
    await home();
    let win = await openDocument(page, ids.Suelta);
    await win.locator("article, .cm-editor, textarea").first().waitFor();
    await until(
      async () => (await win.getByRole("button", { name: "Vincular", exact: true }).count()) === 0,
      "no button to link",
    );
    assert.equal(await section(win, "Vínculos").count(), 0);
    const offered = await tools();
    assert.ok(!offered.includes("link_documents") && !offered.includes("link_pdf_phrase"));
    assert.ok(offered.includes("read_note") && offered.includes("graph_path"));
    assert.equal((await linksOf(ids.Suelta)).length, 1);
    await turn("vinculos", true);
    await home();
    win = await openDocument(page, ids.Suelta);
    await win.getByRole("button", { name: "Vincular", exact: true }).waitFor();
    await win
      .getByRole("button", { name: /Cuatro/ })
      .first()
      .waitFor();
    assert.ok((await tools()).includes("link_documents"));
  });

  test("Mermaid off: the text of the diagram; on, the drawing", async () => {
    const reading = async () => {
      await home();
      const win = await openDocument(page, ids.Suelta);
      const read = win.getByRole("button", { name: "Leer", exact: true });
      if (await read.count()) await read.first().click();
      return win;
    };
    let win = await reading();
    await win.locator("svg").filter({ hasText: "A" }).first().waitFor();
    await turn("mermaid", false);
    win = await reading();
    await win.getByText("flowchart LR").first().waitFor();
    assert.equal(await win.locator("svg").filter({ hasText: "A" }).count(), 0);
    await turn("mermaid", true);
    win = await reading();
    await win.locator("svg").filter({ hasText: "A" }).first().waitFor();
  });

  test("the graph: what is around, the way between two, and those with no link", async () => {
    await home();
    await openDocument(page, ids.Uno);
    const graph = page.locator('[data-ui="window"][data-kind="graph"]');
    await until(async () => {
      if (await graph.isVisible()) return true;
      await page.keyboard.press("Control+g");
      return graph.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      );
    }, "the graph opens");
    await graph.getByText(/6 documentos/).waitFor();
    await graph.getByText(/5 vínculos/).waitFor();
    await graph.getByRole("button", { name: "Entorno", exact: true }).click();
    await graph.getByText(/^2 documentos/).waitFor();
    const levels = graph.getByRole("group", { name: "Niveles del entorno" });
    await levels.getByRole("button", { name: "2" }).click();
    await graph.getByText(/^3 documentos/).waitFor();
    await graph.getByRole("button", { name: "Todo", exact: true }).click();
    await graph.getByRole("button", { name: "Camino", exact: true }).click();
    await graph.getByLabel("Documento de destino").fill("Cuatro");
    await page.keyboard.press("Enter");
    await graph.getByText("3 saltos").waitFor();
    await graph.getByRole("button", { name: "Cerrar camino" }).click();
    const orphans = graph.getByRole("button", { name: /Huérfanas/ });
    if (await orphans.count()) {
      assert.match(await orphans.innerText(), /0/);
      await orphans.click();
      assert.equal(await orphans.getAttribute("aria-pressed"), "true");
    }
  });

  test("the graph is copied again from the administration", async () => {
    const synced = async () =>
      Number(
        (await query(`select rev from graph_sync where owner_id = $1`, [who.userId]))[0]?.rev ?? -1,
      );
    await until(async () => (await synced()) > 0, "copied once", SLOW);
    await openAdmin(page, "Monitorización y logs", "Grafo");
    await page.getByRole("button", { name: "Reconstruir" }).first().click();
    const confirm = page.getByRole("dialog").getByRole("button", { name: "Reconstruir" });
    if (await confirm.count()) await confirm.click();
    await until(async () => (await synced()) > 0, "copied again", SLOW);
    await until(
      async () =>
        JSON.stringify(
          (await mcpTool(who, "graph_path", { from: ids.Uno, to: ids.Cuatro })).data,
        ).includes("Tres"),
      "the way is there again",
      SLOW,
    );
  });

  test("Grafo off: no graph nor mentions; the notes are the same", async () => {
    await turn("grafo", false);
    await home();
    const win = await openDocument(page, ids.Cuatro);
    await section(win, "Vínculos").waitFor();
    assert.equal(await section(win, "Menciones").count(), 0);
    assert.ok(!(await tools()).some((name) => name.startsWith("graph_")));
    await turn("grafo", true);
    await home();
    await section(await openDocument(page, ids.Cuatro), "Menciones").waitFor();
  });

  test("the addresses programs call say the module is off, and only its own", async () => {
    assert.deepEqual(await status("/api/v1/projects"), [200, undefined]);
    await turn("proyectos", false);
    assert.deepEqual(await status("/api/v1/projects"), [403, "module_off"]);
    assert.deepEqual(await status("/api/v1/work-packages"), [403, "module_off"]);
    assert.equal((await status("/api/v1/notes"))[0], 200);
    assert.ok(!(await tools()).includes("list_projects"));
    // The page opens Grafito, as always.
    assert.equal((await fetch(`${base}/projects`)).status, 200);
    await turn("proyectos", true);
    assert.deepEqual(await status("/api/v1/projects"), [200, undefined]);
    await turn("git", false);
    assert.deepEqual(await status("/api/git/hook/x", { method: "POST" }), [403, "module_off"]);
    await turn("git", true);
  });

  test("a window left open when its module goes off gets a no, and not an error", async () => {
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    await page.goto(`${base}/projects`);
    await page.getByRole("button", { name: "Nuevo proyecto" }).first().click();
    const form = page.locator('[data-ui="project-new"]');
    await form.locator("input").first().fill("No debe crearse");
    await form.locator("input.font-mono").fill("NODEBE");
    await form.locator('[data-ui="org-field"]').click();
    await page.getByRole("listbox", { name: "Organización" }).getByText(org).click();
    const codes = [];
    page.on("response", (response) => {
      if (response.url().includes("/_serverFn/")) codes.push(response.status());
    });
    await turn("proyectos", false);
    await form.getByRole("button", { name: "Crear", exact: true }).click();
    await page.getByText("Esta parte de Grafito está desactivada.").first().waitFor();
    assert.deepEqual(
      codes.filter((code) => code !== 200),
      [],
    );
    assert.equal((await query(`select 1 from project where name = 'No debe crearse'`)).length, 0);
    await turn("proyectos", true);
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
