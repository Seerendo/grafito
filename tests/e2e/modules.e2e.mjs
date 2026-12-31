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
  folderMenu,
  hasTab,
  engines,
  jobEnds,
  made,
  mcpTool,
  member,
  openAdmin,
  openDocument,
  pickNew,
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
  /** From the administration, as a person does: every window open knows at once. */
  const flip = async (id, on) => {
    const toggle = page.locator(`[data-extension="${id}"]`).getByRole("switch");
    if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
    await until(async () => {
      const [row] = await query(`select enabled from app_plugin where id = $1`, [id]);
      return row.enabled === on && (await toggle.getAttribute("aria-checked")) === String(on);
    }, `${id} ${on}`);
  };
  async function home() {
    await page.goto(`${base}/`);
    await page.locator('[data-ui="taskbar"]').waitFor();
  }
  const section = (win, name) => win.getByRole("button", { name: new RegExp(`^${name}`) });

  before(async () => {
    start = await query(`select id, enabled from app_plugin`);
    await query(`update app_plugin set enabled = true`);
    browser = await playwright.chromium.launch({
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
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
    await query("delete from project where org_id = $1", [org]);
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

  test("the bridges of the graph: those that hold two parts together are pointed out", async () => {
    const graph = page.locator('[data-ui="window"][data-kind="graph"]');
    const bridges = graph.getByRole("button", { name: /^Puentes/ });
    // Once Grafeno has analysed the vault. It takes a couple at a time, those of other suites first:
    // they are left as done.
    await until(
      async () => {
        await query(
          `insert into graph_analysis (owner_id, rev, analyzed_at)
           select owner_id, rev, $2::bigint from graph_sync where owner_id <> $1 and rev >= 0
           on conflict (owner_id) do nothing`,
          [who.userId, Date.now()],
        );
        await home();
        await openDocument(page, ids.Uno);
        await page.keyboard.press("Control+g");
        return bridges.waitFor({ timeout: 6_000 }).then(
          () => true,
          () => false,
        );
      },
      "the bridges",
      SLOW,
    );
    assert.match(await bridges.innerText(), /[1-9]/);
    await bridges.click();
    assert.equal(await bridges.getAttribute("aria-pressed"), "true");
    await bridges.click();
    assert.equal(await bridges.getAttribute("aria-pressed"), "false");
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

  test("with everything of the chat refused, the bell, the calls and the projects arrive", async () => {
    const luis = await member("e2emod-luis");
    await apiKey(luis);
    const nameOf = async (id) =>
      (await query(`select name from "user" where id = $1`, [id]))[0].name;
    const [luisName, whoName] = [await nameOf(luis.userId), await nameOf(who.userId)];
    const { page: his, context } = await signIn(browser, luis);
    his.on("pageerror", (error) => errors.push(error.message));
    try {
      await turn("chat", false);
      assert.deepEqual(await status("/api/chat/files/x"), [403, "module_off"]);

      const code = `MD${Math.random()
        .toString(36)
        .replaceAll(/[^a-z]/g, "")
        .slice(0, 5)}`.toUpperCase();
      await query("insert into app_org (id, name) values ($1, $1) on conflict do nothing", [org]);
      await made(who, "/projects", { name: `Obra ${code}`, code, orgId: org });
      const { package: task } = await made(who, "/work-packages", {
        projectId: code,
        typeId: "task",
        title: "Antes",
      });
      const listening = page.waitForResponse("**/api/live");
      await page.goto(`${base}/projects?work=${code}-0001`);
      assert.equal((await listening).status(), 200);
      await page.getByText("Antes", { exact: true }).first().waitFor();

      // A change made elsewhere is seen without asking for it.
      const changed = await fetch(`${base}/api/v1/work-packages/${code}-0001`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${who.api}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Después", version: task.version }),
      });
      assert.equal(changed.status, 200, await changed.text());
      await page.getByText("Después", { exact: true }).first().waitFor();

      // The bell.
      const { note } = await made(luis, "/notes", {
        title: "Para todos",
        content: "",
        portfolioId: luis.dest,
      });
      const given = await mcpTool(luis, "set_permission", {
        item: note.id,
        to: whoName,
        access: "read",
      });
      assert.equal(given.error, false, JSON.stringify(given.data));
      await page.locator('[data-ui="fresh-notices"]').getByText("Para todos").waitFor();

      // A call.
      await his.goto(`${base}/calls`);
      await his.getByRole("button", { name: "Nueva videollamada" }).click();
      await his.getByRole("button", { name: "Entrar ahora" }).click();
      await his.locator('[data-ui="call-room"]').waitFor();
      await his
        .getByRole("toolbar", { name: "Controles de la videollamada" })
        .getByRole("button", { name: "Personas" })
        .click();
      await his.getByRole("button", { name: "Llamar a más personas" }).click();
      const invite = his.getByRole("dialog", { name: "Llamar a más personas" });
      await invite.getByRole("searchbox").fill(whoName);
      await invite.getByRole("button", { name: whoName }).click();
      await invite.getByRole("button", { name: "Llamar", exact: true }).click();
      const ringing = page.locator('[data-ui="call-ringing"]');
      await ringing.getByText(`${luisName} te llama`).waitFor();
      await ringing.getByRole("button", { name: "Rechazar" }).click();
      await ringing.waitFor({ state: "detached" });
    } finally {
      await turn("chat", true);
      await context.close();
    }
  });

  test("Calendario, Chat, API, Asistentes and WebDAV: off from the administration, and back", async () => {
    const { page: hers, context } = await signIn(browser, who);
    hers.on("pageerror", (error) => errors.push(error.message));
    const disk = async () =>
      (
        await fetch(`${base}/dav/Personal/`, {
          method: "PROPFIND",
          headers: { depth: "0", authorization: `Basic ${btoa(`x:${who.api}`)}` },
        })
      ).status;
    const places = async (where) => {
      await where.locator('[data-ui="start"]').click();
      const menu = where.locator('[data-ui="start-menu"]');
      await menu.waitFor();
      const names = await menu.getByRole("menuitem").allInnerTexts();
      await where.keyboard.press("Escape");
      return names.map((name) => name.trim());
    };
    const all = ["calendario", "chat", "api", "asistentes", "webdav"];
    // Something of each, which has to be there afterwards.
    const count = async () =>
      (
        await query(
          `select (select count(*)::int from calendar) as c, (select count(*)::int from calendar_event) as e,
            (select count(*)::int from chat_message) as m, (select count(*)::int from api_token) as t`,
        )
      )[0];
    try {
      assert.equal(await disk(), 207);
      const was = await count();
      await hers.goto(`${base}/calendar`);
      await hers.locator('[data-ui="chat-button"]').waitFor();
      const before = await places(hers);
      for (const name of ["Calendario", "Chat"]) assert.ok(before.includes(name), before.join());

      await openAdmin(page, "Extensiones");
      await page.locator("[data-extension]").first().waitFor();
      for (const id of all) await flip(id, false);

      // In a window that was open all along: without loading it again.
      await hers.locator('[data-ui="chat-button"]').waitFor({ state: "detached" });
      await hers.locator('[data-ui="agenda-toggle"]').waitFor({ state: "detached" });
      const now = await places(hers);
      assert.deepEqual(
        before.filter((name) => !now.includes(name)),
        ["Calendario", "Chat"],
      );
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      assert.deepEqual(await status("/api/v1/notes"), [403, "module_off"]);
      assert.deepEqual(await status("/api/mcp", { method: "POST" }), [403, "module_off"]);
      assert.equal(await disk(), 403);
      // Its address opens Grafito, and says why there is nothing.
      for (const place of ["calendar", "chat"]) {
        await hers.goto(`${base}/${place}`);
        await hers.locator('[data-ui="taskbar"]').waitFor();
        await hers
          .locator('[data-ui="window"][data-focused="true"]')
          .getByText("Esta parte de Grafito está desactivada.")
          .first()
          .waitFor();
      }
      // What was made is still there to be revoked, and no more is made.
      await hers.goto(`${base}/account?section=api`);
      await hers.getByRole("button", { name: "Revocar" }).first().waitFor();
      assert.equal(await hers.getByRole("button", { name: "Crear token" }).count(), 0);
      // The core goes on.
      const win = await openDocument(hers, ids.Uno);
      await win.getByText("Sigue").first().waitFor();

      for (const id of all) await flip(id, true);
      await hers.locator('[data-ui="chat-button"]').waitFor();
      assert.deepEqual(await places(hers), before);
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      assert.equal((await status("/api/v1/notes"))[0], 200);
      assert.equal(await disk(), 207);
      assert.ok((await tools()).includes("create_event"));
      assert.deepEqual(await count(), was);
    } finally {
      await query(`update app_plugin set enabled = true where id = any(string_to_array($1, ','))`, [
        all.join(),
      ]);
      await context.close();
    }
  });

  test("Tablas, Aplicaciones, Office, Firmas, Dibujos, Descubrimiento and Mesa: opened to be read, and back", async () => {
    const all = ["tablas", "aplicaciones", "office", "firmas", "dibujos", "descubrimiento", "mesa"];
    const { page: hers, context } = await signIn(browser, who);
    hers.on("pageerror", (error) => errors.push(error.message));
    const doc = async (tool, args) => {
      const answer = await mcpTool(who, tool, { portfolio_id: who.dest, ...args });
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      return answer.data.id;
    };
    /** What «Nuevo» offers in the folder. */
    const offered = async () => {
      await folderMenu(hers);
      await hers.getByRole("menuitem", { name: "Nuevo", exact: true }).click();
      const menu = hers.getByRole("menu", { name: "Nuevo", exact: true });
      await menu.waitFor();
      const names = (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
      await hers.keyboard.press("Escape");
      await hers.keyboard.press("Escape");
      return names;
    };
    const again = async () => {
      await hers.goto(`${base}/`);
      await hers.locator('[data-ui="taskbar"]').waitFor();
    };
    const open = async (id) => {
      await again();
      return openDocument(hers, id);
    };
    /** The three links that people without an account have: whether they work. */
    const outside = async (links, works) => {
      const visitor = await browser.newContext();
      try {
        const tab = await visitor.newPage();
        for (const [link, text] of links) {
          await tab.goto(`${base}${link}`);
          await tab
            .getByText(works ? text : "Esta parte de Grafito está desactivada.")
            .first()
            .waitFor();
          assert.equal(await tab.getByText(works ? "desactivada" : text).count(), 0, link);
        }
      } finally {
        await visitor.close();
      }
    };
    try {
      const table = await doc("create_table", { title: "Bombas", columns: "Nombre" });
      await mcpTool(who, "add_table_row", { table, cells: JSON.stringify({ Nombre: "Fila uno" }) });
      const [field] = await query(`select id from data_field where doc_id = $1`, [table]);
      await query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         values ($1, $2, 'r-e2e', 9, $3::jsonb, 1, 1, $1)`,
        [who.userId, table, JSON.stringify({ [field.id]: "Bomba sur" })],
      );
      const app = await doc("create_app", { title: "Tablero" });
      const page1 = await mcpTool(who, "save_app_page", { app, page: "Resumen", cards: "[]" });
      assert.equal(page1.error, false, JSON.stringify(page1.data));
      const office = await doc("create_office_file", { kind: "spreadsheet", title: "Cuentas" });
      await again();
      const drawings = () =>
        query(`select id from vault_doc where user_id = $1 and file_name like '%.excalidraw'`, [
          who.userId,
        ]);
      await folderMenu(hers);
      await pickNew(hers, "Dibujo");
      const [drawing] = await until(async () => {
        const rows = await drawings();
        return rows.length ? rows : null;
      }, "a drawing");
      const [{ id: paper }] = await query(
        `select id from vault_doc where user_id = $1 and file_name = 'Informe.pdf'`,
        [who.userId],
      );

      // What is out: a form, an application and a portal.
      const token = (name) => `${name}-${org}-0123456789`;
      await query(
        `insert into data_form (owner_id, doc_id, title, fields, public_token, enabled, opened_at)
         values ($1, $2, 'Pedido de bombas', $3, $4, true, 1)
         on conflict (owner_id, doc_id) do update set public_token = excluded.public_token,
           enabled = true, title = excluded.title, fields = excluded.fields`,
        [who.userId, table, JSON.stringify([{ id: field.id, required: false }]), token("f")],
      );
      let win = await open(app);
      await win.getByRole("button", { name: "Publicar", exact: true }).click();
      const publish = hers.getByRole("dialog", { name: "Publicar la aplicación" });
      await publish.getByRole("button", { name: "Publicar", exact: true }).click();
      const [published] = await until(async () => {
        const rows = await query(`select public_token from app_link where doc_id = $1`, [app]);
        return rows.length ? rows : null;
      }, "the application is out");
      await query("insert into app_org (id, name) values ($1, $1) on conflict do nothing", [org]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $1, 'Con mesa', 'project-active', 0, 0, 0)`,
        [org],
      );
      const code = `MS${Date.now().toString(36).slice(-6).toUpperCase()}`;
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        code,
        org,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type where id = 'incident'`,
        [org],
      );
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $1, 'direccion', $2, 0)`,
        [org, who.userId],
      );
      await query(
        `insert into desk_queue (id, project_id, name, type_id, intake_by, portal, slug, created_at, updated_at)
         values ($1, $1, 'Ayuda con las bombas', 'incident', $2, true, $1, 0, 0)`,
        [org, who.userId],
      );
      const links = [
        [`/f/${token("f")}`, "Pedido de bombas"],
        [`/a/${published.public_token}`, "Tablero"],
        [`/desk/${org}`, "Ayuda con las bombas"],
      ];
      await outside(links, true);
      const support = async (there) => {
        await hers.goto(`${base}/projects?project=${code}`);
        await hers.getByRole("heading", { name: "Con mesa" }).first().waitFor();
        await until(async () => (await hasTab(hers, "Soporte")) === there, `Soporte: ${there}`);
      };
      await support(true);
      await again();
      const [before, hadTools] = [await offered(), await tools()];
      const made = ["Dibujo", "Tabla", "Aplicación"];
      for (const name of made) assert.ok(before.includes(name), before.join());

      // A table open to be changed when they are switched off.
      win = await open(table);
      await win.getByText("Bomba sur").first().waitFor();
      await win.getByRole("button", { name: "Importar CSV" }).waitFor();
      await openAdmin(page, "Extensiones");
      await page.locator("[data-extension]").first().waitFor();
      for (const id of all) await flip(id, false);
      await win.getByRole("button", { name: "Importar CSV" }).waitFor({ state: "detached" });
      assert.ok(await win.getByText("Bomba sur").first().isVisible());
      await new Promise((resolve) => setTimeout(resolve, 5_500));

      await outside(links, false);
      const left = await tools();
      const gone = hadTools.filter((name) => !left.includes(name));
      for (const name of ["create_table", "create_app", "create_office_file", "save_app_page"])
        assert.ok(gone.includes(name), name);
      for (const name of ["read_note", "create_note", "list_projects"])
        assert.ok(left.includes(name), name);
      await again();
      const now = await offered();
      assert.deepEqual(
        before.filter((name) => !now.includes(name) && made.includes(name)),
        made
          .filter((name) => before.includes(name))
          .sort((a, b) => before.indexOf(a) - before.indexOf(b)),
      );
      assert.equal(now.filter((name) => /Documento de|Hoja|Presentación/.test(name)).length, 0);
      await support(false);

      // Each document opens, to be read.
      win = await open(table);
      await win.getByText("Bomba sur").first().waitFor();
      assert.equal(await win.getByRole("button", { name: "Importar CSV" }).count(), 0);
      win = await open(app);
      await win.locator('[data-ui="app-view"]').waitFor();
      assert.equal(await win.getByRole("button", { name: "Añadir página" }).count(), 0);
      win = await open(drawing.id);
      await win.locator('[data-ui="drawing"] canvas').first().waitFor();
      assert.equal(await win.locator('[data-ui="drawing"] .App-toolbar').count(), 0);
      win = await open(paper);
      await win.locator("canvas").first().waitFor();
      assert.equal(await win.getByRole("button", { name: /firma/i }).count(), 0);
      win = await open(office);
      await win.getByText("Cuentas.xlsx").first().waitFor();
      assert.equal(await win.locator("iframe").count(), 0);
      // The search is that of always, without topics.
      await again();
      await hers.keyboard.press("Control+k");
      await hers.locator('[data-ui="search-extension"]').waitFor();
      assert.equal(
        await hers.locator('[data-ui="search-topic"], [data-ui="open-spaces"]').count(),
        0,
      );

      for (const id of all) await flip(id, true);
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      await outside(links, true);
      await support(true);
      assert.deepEqual((await tools()).sort(), hadTools.sort());
      await again();
      assert.deepEqual(await offered(), before);
      win = await open(table);
      await win.getByRole("button", { name: "Importar CSV" }).waitFor();
      win = await open(office);
      await win.locator("iframe").first().waitFor();
      win = await open(paper);
      await win.getByRole("button", { name: /firma/i }).first().waitFor();
    } finally {
      await query(`update app_plugin set enabled = true where id = any(string_to_array($1, ','))`, [
        all.join(),
      ]);
      await context.close();
    }
  });

  test("a module for one organization: each person and each document by where they are", async () => {
    const [north, south] = [`${org}-norte`, `${org}-sur`];
    const both = await member("e2emod-ada");
    const one = await member("e2emod-eva");
    const nameOf = async (id) =>
      (await query(`select name from "user" where id = $1`, [id]))[0].name;
    for (const id of [north, south])
      await query("insert into app_org (id, name) values ($1, $1)", [id]);
    for (const [id, user] of [
      [north, both],
      [south, both],
      [south, one],
    ])
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        id,
        user.userId,
      ]);
    const visits = [];
    try {
      for (const user of [both, one]) await apiKey(user);
      const table = async (user, title) => {
        const answer = await mcpTool(user, "create_table", {
          title,
          columns: "Nombre",
          portfolio_id: user.dest,
        });
        assert.equal(answer.error, false, JSON.stringify(answer.data));
        return answer.data.id;
      };
      const share = async (from, to, item) => {
        const given = await mcpTool(from, "set_permission", {
          item,
          to: await nameOf(to.userId),
          access: "edit",
        });
        assert.equal(given.error, false, JSON.stringify(given.data));
        const [row] = await query(
          "select id from share_item where owner_id = $1 and target_id = $2",
          [from.userId, item],
        );
        return row.id;
      };
      const ofBoth = await share(both, one, await table(both, "Tabla de Ada"));
      const ofOne = await share(one, both, await table(one, "Tabla de Eva"));

      // The administrator leaves the tables to one of the two.
      await openAdmin(page, "Extensiones");
      const row = page.locator('[data-extension="tablas"]');
      await row.getByRole("button", { name: "Todas las organizaciones" }).click();
      const dialog = page.getByRole("dialog", { name: "Tablas y formularios" });
      await dialog.getByLabel("Solo algunas organizaciones").check();
      await dialog.getByPlaceholder("Buscar organización").fill(north);
      await dialog.getByLabel(north, { exact: true }).check();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await dialog.waitFor({ state: "detached" });
      await row.getByRole("button", { name: "1 organización", exact: true }).waitFor();
      await new Promise((resolve) => setTimeout(resolve, 5_500));

      const enter = async (user) => {
        const visit = await signIn(browser, user);
        visit.page.on("pageerror", (error) => errors.push(error.message));
        visits.push(visit.context);
        return visit.page;
      };
      const offers = async (tab) => {
        await tab.goto(`${base}/`);
        await folderMenu(tab);
        await tab.getByRole("menuitem", { name: "Nuevo", exact: true }).click();
        const menu = tab.getByRole("menu", { name: "Nuevo", exact: true });
        await menu.waitFor();
        return (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
      };
      const [hers, his] = [await enter(both), await enter(one)];
      assert.ok((await offers(hers)).includes("Tabla"), "one of theirs has it");
      const without = await offers(his);
      assert.ok(!without.includes("Tabla") && !without.includes("Aplicación"), without.join());
      assert.ok(without.includes("Nota"));

      const change = (tab) => tab.getByRole("button", { name: "Importar CSV" });
      const open = async (tab, id, title) => {
        await tab.goto(`${base}/shared/${id}`);
        await tab.getByText(title).first().waitFor();
        await tab.getByText("Nombre").first().waitFor();
      };
      // Whoever has none of their own works on the one of somebody who has them.
      await open(his, ofBoth, "Tabla de Ada");
      await change(his).first().waitFor();
      // And whoever has them only reads the one of where there are none.
      await open(hers, ofOne, "Tabla de Eva");
      assert.equal(await change(hers).count(), 0);

      // The only one chosen is deleted: it is for none, and not for all.
      await query("delete from app_org where id = $1", [north]);
      await openAdmin(page, "Extensiones");
      const none = row.getByRole("button", { name: "Ninguna organización" });
      await none.click();
      await dialog.getByLabel("Todas las organizaciones").check();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await row.getByRole("button", { name: "Todas las organizaciones" }).waitFor();
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      assert.ok((await offers(his)).includes("Tabla"));
    } finally {
      await query(`update app_plugin set scope = 'all' where id = 'tablas'`);
      for (const context of visits) await context.close();
      await query("delete from app_org where id = any(string_to_array($1, ','))", [
        `${north},${south}`,
      ]);
    }
  });

  test("only the core: folders, notes, sharing, search and trash, with everything else off", async () => {
    const eva = await member("e2emod-solo");
    await apiKey(eva);
    const visits = [];
    try {
      await query("update app_plugin set enabled = false");
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      const enter = async (user) => {
        const visit = await signIn(browser, user);
        visit.page.on("pageerror", (error) => errors.push(error.message));
        visits.push(visit.context);
        return visit.page;
      };
      const [hers, his] = [await enter(who), await enter(eva)];

      // A folder and a note.
      await hers.goto(`${base}/`);
      await folderMenu(hers);
      await hers.getByRole("menuitem", { name: "Nuevo", exact: true }).click();
      const menu = hers.getByRole("menu", { name: "Nuevo", exact: true });
      await menu.waitFor();
      const offered = (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
      for (const name of ["Nota", "Portafolio"]) assert.ok(offered.includes(name), offered.join());
      for (const name of ["Tabla", "Aplicación", "Dibujo", "Documento LaTeX"])
        assert.ok(!offered.includes(name), offered.join());
      const notes = () => query("select id from vault_doc where user_id = $1", [who.userId]);
      const had = (await notes()).length;
      await menu.getByRole("menuitem", { name: "Nota", exact: true }).click();
      // While nothing is written in it, it is not kept.
      const fresh = hers.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await fresh.getByRole("button", { name: "Editar" }).click();
      await fresh.locator(".cm-content, textarea").first().click();
      await hers.keyboard.type("Escrita solo con el núcleo");
      await until(async () => (await notes()).length === had + 1, "a note");

      // One written before opens, with what it links to.
      const win = await openDocument(hers, ids.Uno);
      await win.getByText("Sigue").first().waitFor();

      // Shared, whoever it is for reads it and is told.
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'document', $3, 'Uno', 'shared', 'read')`,
        [`${org}-core`, who.userId, ids.Uno],
      );
      await query("insert into share_grant (share_id, user_id, access) values ($1, $2, 'read')", [
        `${org}-core`,
        eva.userId,
      ]);
      await his.goto(`${base}/shared/${org}-core`);
      await his.getByText("Sigue").first().waitFor();

      // The search, and the places there are.
      await hers.goto(`${base}/`);
      await hers.locator('[data-ui="taskbar"]').waitFor();
      await hers.keyboard.press("Control+k");
      await hers.keyboard.type("Cuatro");
      await hers
        .getByRole("option", { name: /Cuatro/ })
        .first()
        .waitFor();
      await hers.keyboard.press("Escape");
      await hers.locator('[data-ui="start"]').click();
      const start = hers.locator('[data-ui="start-menu"]');
      await start.waitFor();
      const places = (await start.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
      for (const name of ["Carpeta Personal", "Papelera", "Administración"])
        assert.ok(places.includes(name), places.join());
      for (const name of ["Calendario", "Chat", "Correo electrónico", "Proyectos", "Videollamadas"])
        assert.ok(!places.includes(name), places.join());
      // The administration opens, where they are turned on.
      await openAdmin(hers, "Extensiones");
      const [{ many }] = await query("select count(*)::int as many from app_plugin");
      assert.equal(await until(() => hers.locator("[data-extension]").count(), "extensions"), many);
    } finally {
      await query("update app_plugin set enabled = true");
      for (const context of visits) await context.close();
    }
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
