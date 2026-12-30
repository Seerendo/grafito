/**
 * What people do every day and no other suite covers, in a real browser against the local test
 * stack (project grafito-e2e): public links, the form of a table filled by strangers, CSV in and
 * out, the views of a table, the search, the graph, the keyboard, the account and the webhook of a
 * repository. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/everyday.e2e.mjs
 *
 * Each run creates a fresh "e2eday" member.
 */
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import {
  base,
  dropTree,
  engines,
  iconOf,
  jobEnds,
  member,
  openDocument,
  PASSWORD,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

for (const engine of engines) {
  describe(`uso diario (${engine})`, () => {
    let browser;
    let ana;
    let token;
    let page;
    const errors = [];

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      ana = await member("e2eday-ana");
      token = `gft_${randomBytes(32).toString("base64url")}`;
      await query(
        `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
        [
          randomUUID(),
          ana.userId,
          token.slice(0, 10),
          createHash("sha256").update(token).digest("hex"),
        ],
      );
      ({ page } = await signIn(browser, ana));
      page.setDefaultTimeout(30_000);
      page.on("pageerror", (error) => errors.push(String(error)));
    });
    after(async () => {
      await browser?.close();
    });

    async function api(method, path, body) {
      const response = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : null;
    }
    const note = async (title, content, portfolioId = null) =>
      (await api("POST", "/notes", { title, content, portfolioId })).note;
    const table = async (title, columns, rows = []) => {
      const made = (await api("POST", "/tables", { title })).table;
      for (const column of columns) await api("POST", `/tables/${made.id}/fields`, column);
      for (const cells of rows) await api("POST", `/tables/${made.id}/rows`, { cells });
      return made;
    };
    const rowsOf = async (id) => (await api("GET", `/tables/${id}?limit=5000`)).table.rows;
    /** The desktop from the start, with what the API made a moment ago. */
    const home = async () => {
      await page.goto(`${base}/`);
      await page.locator('[data-ui="taskbar"]').waitFor();
    };
    /** A shortcut, once the page has loaded what it needs to answer it. */
    const shortcut = async (keys, shown) => {
      for (let index = 0; index < 10; index += 1) {
        await page.keyboard.press(keys);
        if (
          await shown.waitFor({ timeout: 3000 }).then(
            () => true,
            () => false,
          )
        )
          return;
      }
      assert.fail(`${keys} did nothing`);
    };
    /** Somebody without an account. */
    const stranger = async () => {
      const context = await browser.newContext();
      const tab = await context.newPage();
      tab.setDefaultTimeout(20_000);
      return { context, tab };
    };

    test("a public link opens without an account, for reading, until it is revoked", async () => {
      const { portfolio } = await api("POST", "/portfolios", { name: `Pública ${stamp}` });
      await note("Portada", `Texto público ${stamp}\n\nSigue en [[Detalle]].`, portfolio.id);
      await note("Detalle", `Segunda página ${stamp}`, portfolio.id);
      const secret = await note(`Secreta ${stamp}`, `no compartida ${stamp}`);
      await home();
      await (await iconOf(page, `port:${portfolio.id}`)).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Compartir…" }).click();
      const dialog = page.getByRole("dialog", { name: /^Compartir/ });
      await dialog.getByRole("radio", { name: "Pública" }).click();
      await dialog.getByRole("button", { name: "Crear enlace" }).click();
      const link = await dialog.locator('[title*="/p/"]').getAttribute("title");
      const path = new URL(link).pathname;

      const { context, tab } = await stranger();
      await tab.goto(`${base}${path}`);
      await tab.getByText("Portada").first().click();
      await tab.getByText(`Texto público ${stamp}`).waitFor();
      assert.equal(await tab.getByRole("button", { name: "Editar", exact: true }).count(), 0);
      await tab.locator('[data-ui="markdown"]').getByText("Detalle").click();
      await tab.getByText(`Segunda página ${stamp}`).waitFor();
      const tree = `${base}/api/public/${path.split("/").pop()}/tree?fresh=1`;
      const before = await fetch(tree);
      assert.equal(before.status, 200);
      const shown = await before.text();
      assert.ok(!shown.includes(secret.id) && !shown.includes(`Secreta ${stamp}`));

      await dialog.getByRole("button", { name: "Revocar enlace" }).click();
      await until(async () => (await fetch(tree)).status === 404, "revoked", 15_000);
      await tab.reload();
      await tab.getByText("Este enlace no existe o dejó de ser público.").waitFor();
      await context.close();
    });

    test("strangers fill the form of a table: one row each, required and unique columns", async () => {
      const made = await table(`Inscripción ${stamp}`, [
        { name: "Nombre" },
        { name: "DNI", type: "identifier" },
        { name: "Turno", type: "select", choices: ["Mañana", "Tarde"] },
        { name: "Interno", type: "text" },
      ]);
      await api("POST", `/tables/${made.id}/rows`, { cells: { Nombre: "Ya estaba", DNI: "1" } });
      await home();
      const win = await openDocument(page, made.id);
      await win.getByRole("button", { name: "Formulario" }).click();
      const dialog = page.getByRole("dialog", { name: "Formulario" });
      const line = (name) => dialog.locator("li").filter({ hasText: name });
      await line("Interno").getByRole("checkbox").first().uncheck();
      await line("DNI").getByLabel("Obligatoria").check();
      await dialog.getByLabel("Enlace público").last().check();
      await dialog.getByRole("button", { name: "Crear enlace" }).click();
      const box = dialog.getByRole("textbox", { name: "Enlace público" });
      const path = new URL(await box.inputValue()).pathname;

      const { context, tab } = await stranger();
      const fill = async (name, dni) => {
        await tab.goto(`${base}${path}`);
        await tab.getByLabel("Nombre").fill(name);
        if (dni) await tab.getByLabel("DNI").fill(dni);
        await tab.getByLabel("Turno").selectOption("Tarde");
        await tab.getByRole("button", { name: "Enviar" }).click();
      };
      await fill("Sin documento", "");
      await tab.getByText("Falta «DNI».").waitFor();
      assert.equal(await tab.getByLabel("Interno").count(), 0, "a column left out is not asked");
      assert.ok(!(await tab.content()).includes("Ya estaba"), "nor the rows shown");
      await fill("Repetida", "1");
      await tab.getByText("«1» ya está en esta columna.").waitFor();
      await fill("Nueva", "2");
      await tab.getByText("Enviado. Gracias.").waitFor();
      const rows = await rowsOf(made.id);
      assert.deepEqual(rows.map((row) => row.cells.Nombre).sort(), ["Nueva", "Ya estaba"]);
      assert.equal(rows.find((row) => row.cells.DNI === "2").cells.Turno, "Tarde");

      await dialog.getByRole("button", { name: "Revocar enlace" }).click();
      await dialog.getByText("El enlace ya no sirve.").first().waitFor();
      await tab.goto(`${base}${path}`);
      await tab.getByText("Este formulario no está disponible.").waitFor();
      await context.close();
    });

    test("a CSV comes in whole and goes out the same, codes and formulas included", async () => {
      const made = await table(`Contactos ${stamp}`, []);
      await home();
      const win = await openDocument(page, made.id);
      const csv = [
        "Nombre;CP;Importe;Alta;Nota",
        'Ñandú, S.L.;08001;12,5;2026-01-31;"dos\nlíneas y ""comillas"""',
        "=1+1;28013;7;2026-02-28;+34 600 111 222",
        ...Array.from({ length: 700 }, (_, i) => `Cliente ${i};0${1000 + i};${i};2026-03-01;🎉`),
      ].join("\n");
      await win
        .locator('input[type="file"]')
        .first()
        .setInputFiles({ name: "c.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      await win.getByText("Importadas 702 filas.").waitFor();
      const rows = await rowsOf(made.id);
      assert.equal(rows.length, 702);
      assert.deepEqual(rows[0].cells, {
        Nombre: "Ñandú, S.L.",
        CP: "08001",
        Importe: 12.5,
        Alta: "2026-01-31",
        Nota: 'dos\nlíneas y "comillas"',
      });
      const download = page.waitForEvent("download");
      await win.getByRole("button", { name: "Exportar CSV" }).click();
      const out = readFileSync(await (await download).path(), "utf8");
      assert.match(out, /^\ufeffNombre,CP,Importe,Alta,Nota\r\n/);
      assert.ok(out.includes('"Ñandú, S.L.",08001,12.5,2026-01-31,'));
      assert.ok(out.includes("\r\n'=1+1,28013,"), "a formula leaves as text");
      assert.ok(out.includes("+34 600 111 222"));
      assert.equal(out.split("\r\n").length, 704);
    });

    test("board, gallery and calendar show the rows, and the choice is remembered", async () => {
      const made = await table(
        `Tareas ${stamp}`,
        [
          { name: "Tarea" },
          { name: "Estado", type: "select", choices: ["Pendiente", "Hecha"] },
          { name: "Día", type: "date" },
        ],
        [
          { Tarea: "Pintar", Estado: "Pendiente", Día: new Date().toISOString().slice(0, 10) },
          { Tarea: "Barrer", Estado: "Hecha" },
        ],
      );
      await home();
      let win = await openDocument(page, made.id);
      const view = win.locator('[data-ui="table-view"]');
      for (const mode of ["Tablero", "Galería", "Calendario"]) {
        await view.getByTitle(mode, { exact: true }).click();
        await view.getByText("Pintar").first().waitFor();
      }
      await view.getByTitle("Tablero", { exact: true }).click();
      await view.getByText("Hecha").first().waitFor();
      await until(
        async () =>
          (
            await query(`select layout from data_meta where doc_id = $1`, [made.id])
          )[0]?.layout?.includes("kanban"),
        "layout kept",
        15_000,
      );
      await home();
      win = page.locator('[data-ui="window"]').filter({ hasText: `Tareas ${stamp}` });
      if ((await win.count()) === 0) win = await openDocument(page, made.id);
      const chosen = win.last().getByTitle("Tablero", { exact: true });
      await until(async () => (await chosen.getAttribute("aria-pressed")) === "true", "board kept");
    });

    test("the search finds a title at once and words inside, with or without accents", async () => {
      const word = `Murciélago${stamp}`;
      const made = await note(`Cueva ${stamp}`, `En la cueva vive un ${word} muy grande.`);
      await home();
      const palette = page.getByPlaceholder("Buscar por título, contenido o comandos");
      const hit = page.locator('[data-ui="overlay"]').getByRole("option", {
        name: new RegExp(`Cueva ${stamp}`),
      });
      await page.keyboard.press("Control+k");
      await palette.fill(`cueva ${stamp}`);
      await hit.first().waitFor();
      await palette.fill(`murcielago${stamp}`);
      await hit.first().click();
      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await win.getByText(word).first().waitFor();
      await page.keyboard.press("Control+k");
      await palette.fill(`nada-de-nada-${stamp}`);
      await page.getByText("Sin resultados").waitFor();
      await page.keyboard.press("Escape");
      await palette.waitFor({ state: "detached" });
      const found = await until(
        async () => {
          const { notes } = await api("GET", `/notes?q=murcielago${stamp}`);
          return notes.length ? notes : null;
        },
        "indexed",
        60_000,
      );
      assert.deepEqual(
        found.map((one) => one.id),
        [made.id],
      );
    });

    test("the graph opens with the keyboard, counts what is linked and closes", async () => {
      await note(`Origen ${stamp}`, `Va a [[Llegada ${stamp}]].`);
      await note(`Llegada ${stamp}`, "Fin.");
      await home();
      const count = page
        .locator('[data-ui="window"][data-focused="true"]')
        .getByText(/\d+ documentos? · \d+ vínculos?/);
      await shortcut("Control+g", count);
      await until(
        async () => {
          const text = (await count.count()) ? await count.first().textContent() : "";
          const [docs, links] = (text.match(/\d+/g) ?? []).map(Number);
          return docs >= 2 && links >= 1;
        },
        "nodes and links in the graph",
        60_000,
      );
      await page.keyboard.press("Control+g");
      await count.waitFor({ state: "detached" });
    });

    test("a note from the keyboard: written, saved by itself, and there after a reload", async () => {
      await home();
      const win = page.locator('[data-ui="window"][data-kind="document"][data-focused="true"]');
      await win.waitFor({ state: "detached", timeout: 3000 }).catch(() => undefined);
      await shortcut("Control+n", win.getByText("Sin título").first());
      const area = win.getByRole("textbox", { name: "Contenido de la nota" });
      await shortcut("Control+e", area);
      await area.fill(
        `# Rápida ${stamp}\n\n- [ ] uno\n- [x] dos\n\n| a | b |\n| - | - |\n| 1 | 2 |`,
      );
      const [saved] = await until(async () => {
        const rows = await query(
          `select id from vault_doc where user_id = $1 and content like $2`,
          [ana.userId, `# Rápida ${stamp}%`],
        );
        return rows.length ? rows : null;
      }, "saved by itself");
      await home();
      const again = page.locator('[data-ui="window"][data-kind="document"]').last();
      if ((await again.count()) === 0) await openDocument(page, saved.id);
      await until(
        async () =>
          (await page.locator('[data-ui="window"]').allTextContents()).join().includes("Rápida"),
        "shown after a reload",
      );
    });

    test("a note file with null characters is kept, and what comes after it too", async () => {
      await home();
      const bytes = Buffer.from(`antes\u0000después ${stamp}`).toString("base64");
      await dropTree(page, ana.dest, {
        [`Rara ${stamp}`]: {
          folder: {
            "rara.md": { file: [bytes.length, bytes, "text/markdown"] },
            "normal.md": { file: [6, Buffer.from("normal").toString("base64"), "text/markdown"] },
          },
        },
      });
      await jobEnds(page);
      const rows = await query(
        `select title, content from vault_doc where user_id = $1 and title in ('rara', 'normal')`,
        [ana.userId],
      );
      assert.equal(rows.length, 2, JSON.stringify(rows));
      assert.equal(rows.find((row) => row.title === "rara").content, `antesdespués ${stamp}`);
    });

    test("a session that cannot be read for a moment is asked again, not taken as closed", async () => {
      const { context, page: own } = await signIn(browser, ana);
      let refused = 0;
      await own.route("**/api/auth/get-session*", (route) =>
        refused++ < 2
          ? route.fulfill({ status: 429, contentType: "application/json", body: "{}" })
          : route.continue(),
      );
      await own.reload();
      await own.locator('[data-ui="taskbar"]').waitFor({ timeout: 20_000 });
      assert.ok(refused > 2);
      await context.close();
    });

    test("the account: name, language, and a new password closes other sessions", async () => {
      const eva = await member("e2eday-eva");
      const { context: other, token: old } = await signIn(browser, eva, { fresh: true });
      const { context, page: own } = await signIn(browser, eva, { fresh: true });
      const alive = async (bearer) => {
        const response = await fetch(`${base}/api/auth/get-session`, {
          headers: { authorization: `Bearer ${bearer}` },
        });
        return Boolean((await response.json())?.user);
      };
      const section = async (name) => {
        await own.goto(`${base}/account?section=${name}`);
        await own.locator('[data-ui="taskbar"]').waitFor();
      };
      await section("profile");
      const name = own.getByLabel("Nombre", { exact: true });
      await name.fill(`Eva Núñez ${stamp}`);
      await own.getByRole("button", { name: "Guardar", exact: true }).click();
      await own.getByText("Guardado", { exact: true }).waitFor();

      await section("preferences");
      await own.getByLabel("Idioma").selectOption("en");
      await own.getByRole("button", { name: "Guardar", exact: true }).click();
      await own.getByRole("button", { name: "Save", exact: true }).waitFor();
      await section("profile");
      await own.getByLabel("Name", { exact: true }).waitFor();
      assert.equal(
        await own.getByLabel("Name", { exact: true }).inputValue(),
        `Eva Núñez ${stamp}`,
      );

      await section("preferences");
      await own.getByLabel("Language").selectOption("es");
      await own.getByRole("button", { name: "Save", exact: true }).click();
      await own.getByRole("button", { name: "Guardar", exact: true }).waitFor();

      await section("password");
      const change = async (current, next) => {
        await own.getByLabel("Contraseña actual").fill(current);
        await own.getByLabel("Nueva contraseña").fill(next);
        await own.getByRole("button", { name: "Cambiar contraseña" }).click();
      };
      await change("no-es-esta-clave", `Otra-${stamp}-2026`);
      await own.getByText("No se cambió. Revisa la contraseña actual").waitFor();
      await change(PASSWORD, "corta");
      await own.getByText("La nueva contraseña necesita al menos 8 caracteres.").waitFor();
      assert.equal(await alive(old), true);
      await change(PASSWORD, `Otra-${stamp}-2026`);
      await own.getByText("Contraseña actualizada").waitFor();
      assert.equal(await alive(old), false, "the other session is closed");
      const kept = await own.evaluate(() => localStorage.getItem("grafito-auth.bearer-token"));
      assert.equal(await alive(kept), true, "this one goes on");
      await context.close();
      await other.close();
    });

    test("a theme is kept for the person, in another browser too", async () => {
      const shown = (where) => where.evaluate(() => document.documentElement.dataset.theme);
      await page.goto(`${base}/account?section=appearance`);
      await page.locator('[data-ui="themes"]').getByRole("button", { name: /Papel/ }).click();
      await until(
        async () =>
          (await query(`select theme from app_profile where user_id = $1`, [ana.userId]))[0]
            ?.theme === "papel",
        "the theme is kept",
      );
      assert.equal(await shown(page), "papel");
      const { page: other, context } = await signIn(browser, ana);
      await until(async () => (await shown(other)) === "papel", "the other browser has it");
      await context.close();
      await page
        .locator('[data-ui="themes"]')
        .getByRole("button", { name: /^Grafito/ })
        .click();
      await until(async () => (await shown(page)) === "grafito", "back to the first");
    });

    test("a document fills the screen and goes back", async () => {
      const { id } = await note(`Pantalla ${stamp}`, "entera");
      await home();
      const win = await openDocument(page, id);
      await win.getByRole("button", { name: "Pantalla completa", exact: true }).click();
      const back = page.getByRole("button", { name: "Salir de pantalla completa" }).first();
      await back.waitFor();
      await page.locator('[data-ui="taskbar"]').waitFor({ state: "detached" });
      await page.getByText("entera").first().waitFor();
      await back.click();
      await page.locator('[data-ui="taskbar"]').waitFor();
      await win.getByText("entera").first().waitFor();
    });

    test("the webhook of a repository only listens to who signs", async () => {
      const id = `e2eday-${randomUUID()}`;
      const hook = (link, headers, body = "{}") =>
        fetch(`${base}/api/git/hook/${link}`, { method: "POST", headers, body }).then(
          (response) => response.status,
        );
      const signed = (body, secret) => ({
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      });
      await query(
        `insert into git_link (id, user_id, portfolio_id, provider, base_url, repo, branch, token,
           hook_secret, pending, last_sync_at, created_at)
         values ($1, $2, $3, 'gitlab', 'http://127.0.0.1:9', 'a/b', 'main', 'x', 'secreto', false, $4, $4)`,
        [id, ana.userId, ana.dest, Date.now()],
      );
      const [git] = await query(`select enabled from app_plugin where id = 'git'`);
      try {
        await query(`update app_plugin set enabled = false where id = 'git'`);
        // Each process asks which extensions are on every five seconds.
        await until(async () => (await hook(id, signed("{}", "otro"))) === 403, "Git is off");
        assert.equal(await hook(id, signed("{}", "secreto")), 403);
        await query(`update app_plugin set enabled = true where id = 'git'`);
        await until(async () => (await hook(id, {})) !== 403, "Git is on");
        assert.equal(await hook(id, {}), 401);
        assert.equal(await hook("no-existe", signed("{}", "secreto")), 404);
        assert.equal(await hook(id, signed("{}", "otro")), 401);
        assert.equal(await hook(id, signed("{ }", "secreto")), 401, "the body is what is signed");
        assert.equal(await hook(id, { "x-gitlab-token": "secret" }), 401);
        assert.equal(
          await hook(id, { "x-gitlab-token": "secreto" }, "x".repeat(1024 * 1024 + 1)),
          413,
        );
        const [link] = await query(`select pending from git_link where id = $1`, [id]);
        assert.equal(link.pending, false, "nothing started");
      } finally {
        await query(`update app_plugin set enabled = $1 where id = 'git'`, [git.enabled]);
        await query(`delete from git_link where id = $1`, [id]);
      }
    });

    test("no screen threw an error", () => {
      assert.deepEqual(errors, []);
    });
  });
}
