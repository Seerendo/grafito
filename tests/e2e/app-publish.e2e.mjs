/**
 * Published applications, against the local test stack (project grafito-e2e): what someone without
 * an account can do with the link, and above all what the link never gives. Not part of
 * `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/app-publish.e2e.mjs
 *
 * E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  apiKey,
  base,
  copiedWithoutHttps,
  destination,
  engines,
  made,
  mcpTool,
  member,
  openDocument,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 10_000;

for (const engine of engines) {
  describe(`aplicaciones publicadas (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let app;
    let works;
    let people;
    let unused;
    let inner;
    const ids = {};
    const errors = [];
    /** What must never reach whoever has the link. */
    const secrets = [
      "ClienteOculto",
      "Coste",
      "77777",
      `Personas ${stamp}`,
      `Obras ${stamp}`,
      `Nóminas ${stamp}`,
      "TelefonoOculto",
      "{Importe}",
    ];
    const mcp = async (who, name, args) => {
      const answer = await mcpTool(who, name, args);
      assert.equal(answer.error, false, JSON.stringify(answer.data));
      return answer.data;
    };
    const view = (where = page) => where.locator('[data-ui="app-view"]').last();
    const card = (name, where = page) =>
      view(where).locator("[data-widget]").filter({ hasText: name });
    const shot = async (name, where = page) => {
      if (process.env.E2E_SHOTS)
        await where.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
    };
    const dialog = () => page.getByRole("dialog", { name: "Publicar la aplicación" });
    const link = async () =>
      (await query(`select public_token, expires_at from app_link where doc_id = $1`, [app]))[0];
    const address = async () => `${base}/a/${(await link()).public_token}`;

    /** A browser that never signed in, and everything it was sent. */
    const visitor = async (url, size = { width: 1280, height: 860 }) => {
      const context = await browser.newContext({ viewport: size });
      const tab = await context.newPage();
      tab.setDefaultTimeout(FAST);
      const bodies = [];
      const pending = [];
      tab.on("pageerror", (error) => errors.push(String(error)));
      tab.on("console", (one) => one.type() === "error" && errors.push(one.text()));
      tab.on("response", (response) => {
        if (/\.(js|css|woff2?|png|svg)(\?|$)/.test(response.url())) return;
        pending.push(
          response
            .body()
            .then((body) => bodies.push(body.toString("utf8")))
            .catch(() => undefined),
        );
      });
      await tab.goto(url);
      return {
        tab,
        sent: async () => {
          await Promise.all(pending);
          return bodies.join("\n");
        },
        close: () => context.close(),
      };
    };
    const closed = async (url) => {
      const who = await visitor(url);
      await who.tab.getByText("Este enlace no existe o dejó de ser público.").waitFor();
      const sent = await who.sent();
      assert.ok(!sent.includes("Norte"));
      await who.close();
    };
    const table = async (title, folder, fields) => {
      const id = (await made(ana, "/tables", { title, portfolioId: folder })).table.id;
      for (const field of fields) await made(ana, `/tables/${id}/fields`, field);
      const rows = await query(`select id, name from data_field where doc_id = $1`, [id]);
      return { id, of: Object.fromEntries(rows.map((row) => [row.name, row.id])) };
    };
    const row = (tableId, position, cells) => {
      const id = randomUUID();
      return query(
        `insert into data_row (owner_id, doc_id, id, position, cells, created_at, updated_at, updated_by)
         values ($1, $2, $3, $4, $5::jsonb, 1, 1, $1)`,
        [ana.userId, tableId, id, position, JSON.stringify(cells)],
      ).then(() => id);
    };
    const classify = (folder, level) =>
      query(
        `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, $3)
         on conflict (owner_id, portfolio_id) do update set level = excluded.level`,
        [ana.userId, folder, level],
      );

    before(async () => {
      ana = await destination(await member("e2epub-ana"));
      await apiKey(ana);
      inner = `dentro-${randomUUID()}`;
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev)
         select user_id, $2, 'Dentro', id, rev from vault_portfolio
         where user_id = $1 and id = $3`,
        [ana.userId, inner, ana.dest],
      );
      people = await table(`Personas ${stamp}`, inner, [
        { name: "Nombre", type: "text" },
        { name: "Telefono", type: "text" },
      ]);
      ids.eva = await row(people.id, 1, {
        [people.of.Nombre]: "Eva Prado",
        [people.of.Telefono]: "TelefonoOculto",
      });
      works = await table(`Obras ${stamp}`, ana.dest, [
        { name: "Cliente", type: "text" },
        { name: "Zona", type: "select", choices: ["Norte", "Sur"] },
        { name: "Importe", type: "number" },
        { name: "Coste", type: "number" },
        { name: "Margen", type: "formula", formula: "{Importe} - {Coste}" },
        { name: "Encargada", type: "relation", relatedTableId: people.id },
      ]);
      for (const [index, zone] of ["Norte", "Norte", "Sur"].entries())
        await row(works.id, index + 1, {
          [works.of.Cliente]: `ClienteOculto${index}`,
          [works.of.Zona]: zone,
          [works.of.Importe]: 80000 + index,
          [works.of.Coste]: 77777,
          [works.of.Encargada]: [{ tableId: people.id, rowId: ids.eva }],
        });
      unused = await table(`Nóminas ${stamp}`, ana.dest, [{ name: "Sueldo", type: "number" }]);
      app = (
        await mcp(ana, "create_app", { title: `Obras a la vista ${stamp}`, portfolio_id: ana.dest })
      ).id;
      await mcp(ana, "set_app_tables", { app, tables: JSON.stringify([works.id, unused.id]) });
      await mcp(ana, "save_app_page", {
        app,
        page: "Resumen",
        canvas: '{"background":"none"}',
        cards: JSON.stringify([
          {
            type: "chart",
            table: works.id,
            kind: "columns",
            group_by: "Zona",
            value: "Margen",
            calculate: "sum",
            title: "Margen por zona",
            x: 0,
            y: 0,
            w: 24,
            h: 20,
          },
          {
            type: "slicer",
            table: works.id,
            column: "Zona",
            look: "buttons",
            x: 24,
            y: 0,
            w: 24,
            h: 8,
          },
          {
            type: "list",
            table: works.id,
            title: "Todas",
            columns: ["Zona", "Margen", "Encargada"],
            x: 24,
            y: 8,
            w: 24,
            h: 20,
          },
        ]),
      });
      await mcp(ana, "save_app_page", {
        app,
        page: "Detalle",
        cards: JSON.stringify([{ type: "text", text: "Solo texto aquí" }]),
      });
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      page = (await signIn(browser, ana)).page;
      page.on("pageerror", (error) => errors.push(String(error)));
    });
    after(async () => {
      await query(`delete from folder_class where owner_id = $1`, [ana.userId]);
      await browser?.close();
    });

    test("se publica diciendo antes qué quedará a la vista", async () => {
      await openDocument(page, app);
      page.setDefaultTimeout(FAST);
      await view().getByRole("button", { name: "Publicar", exact: true }).click();
      const shown = dialog()
        .getByRole("listitem")
        .filter({ hasText: `Obras ${stamp}` });
      await shown.waitFor();
      assert.match(await shown.innerText(), /: Zona, Margen, Encargada$/);
      assert.equal(await dialog().getByText(`Nóminas ${stamp}`).count(), 0);
      await shot("publish-before");
      await dialog().getByRole("button", { name: "Publicar", exact: true }).click();
      await dialog().getByLabel("Enlace público").waitFor();
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      assert.equal(
        await copiedWithoutHttps(page, () =>
          dialog().getByRole("button", { name: "Copiar", exact: true }).click(),
        ),
        await dialog().getByLabel("Enlace público").inputValue(),
        "also without HTTPS",
      );
      assert.equal(
        new URL(await dialog().getByLabel("Enlace público").inputValue()).pathname,
        new URL(await address()).pathname,
      );
      await shot("publish-after");
      await dialog().getByRole("button", { name: "Cerrar" }).last().click();
      await view().getByRole("button", { name: "Publicada" }).waitFor();
    });

    test("sin cuenta se recorre y se filtra, y no llega nada que no esté a la vista", async () => {
      const who = await visitor(await address());
      const { tab } = who;
      await tab.getByRole("heading", { name: `Obras a la vista ${stamp}` }).waitFor();
      const list = card("Todas", tab);
      await list.getByText("Eva Prado").first().waitFor();
      await list.getByText("2223").waitFor();
      await list.getByText("2225").waitFor();
      await shot("public-app", tab);
      await view(tab).getByRole("button", { name: "Sur", exact: true }).click();
      await list.getByText("2223").waitFor({ state: "detached" });
      await list.getByText("2225").waitFor();
      for (const name of ["Diseñar", "Publicada", "Publicar"])
        assert.equal(await view(tab).getByRole("button", { name, exact: true }).count(), 0);
      // The right button offers only what does not change it.
      await view(tab).getByRole("heading", { name: "Resumen" }).click({ button: "right" });
      const offered = await tab.getByRole("menuitem").allInnerTexts();
      assert.ok(offered.includes("Limpiar filtros") && offered.includes("Imprimir…"), `${offered}`);
      assert.ok(!offered.some((name) => /Diseñar|Publicar/.test(name)));
      await tab.keyboard.press("Escape");
      await view(tab).getByRole("button", { name: "Detalle" }).click();
      await tab.getByText("Solo texto aquí").waitFor();

      const sent = await who.sent();
      assert.ok(sent.includes("Eva Prado"));
      const found = [...secrets, ana.userId, ids.eva, ana.email].filter((one) =>
        sent.includes(one),
      );
      assert.deepEqual(found, []);
      assert.match(await tab.locator('meta[name="robots"]').getAttribute("content"), /noindex/);
      await who.close();

      const phone = await visitor(await address(), { width: 390, height: 800 });
      await card("Todas", phone.tab).getByText("Eva Prado").first().waitFor();
      const wide = await phone.tab.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(wide <= 0, `sobra ${wide}`);
      await shot("public-app-phone", phone.tab);
      await phone.close();
      assert.deepEqual(errors, []);
    });

    test("los cambios no salen hasta publicarlos, con el mismo enlace", async () => {
      const url = await address();
      await mcp(ana, "save_app_page", {
        app,
        page: "Interna",
        cards: JSON.stringify([
          { type: "list", table: unused.id, columns: ["Sueldo"], title: "Pagos" },
        ]),
      });
      const before = await visitor(url);
      await card("Todas", before.tab).getByText("Eva Prado").first().waitFor();
      assert.equal(await before.tab.getByText("Interna").count(), 0);
      assert.ok(!(await before.sent()).includes("Interna"));
      await before.close();

      await openDocument(page, app);
      await view().getByRole("button", { name: "Publicada" }).click();
      await dialog().getByText("La has cambiado desde entonces").waitFor();
      await dialog().getByText(`Nóminas ${stamp}`).waitFor();
      await dialog().getByRole("button", { name: "Publicar los cambios" }).click();
      await dialog().getByText("La has cambiado desde entonces").waitFor({ state: "detached" });
      await dialog().getByText("Abrió el enlace").first().waitFor();
      await dialog().getByRole("button", { name: "Cerrar" }).last().click();
      assert.equal(await address(), url);
      const now = await visitor(url);
      await view(now.tab).getByRole("button", { name: "Interna" }).waitFor();
      await now.close();
      await mcp(ana, "remove_app_page", { app, page: "Interna" });
      assert.equal((await mcp(ana, "publish_app", { app, publish: "sí" })).published, true);
      assert.equal(await address(), url);
    });

    test("lo clasificado se cierra, aunque ya estuviera publicado", async () => {
      const url = await address();
      // The table the relation comes from: its names go, the rest stays.
      await classify(inner, "confidential");
      await query(`update app_link set published_at = published_at + 1 where doc_id = $1`, [app]);
      const some = await visitor(url);
      await card("Todas", some.tab).getByText("2223").waitFor();
      assert.ok(!(await some.sent()).includes("Eva Prado"));
      await some.close();

      // Only the table, with the application outside.
      await query(`update vault_doc set portfolio_id = $2 where id = $1`, [works.id, inner]);
      const none = await visitor(url);
      await view(none.tab).getByText("No puedes ver esta tabla, o ya no está.").first().waitFor();
      assert.ok(!(await none.sent()).includes("Norte"));
      await none.close();
      const refused = await mcpTool(ana, "publish_app", { app, publish: "sí" });
      assert.equal(refused.error, true);
      assert.match(JSON.stringify(refused.data), /clasificación/);
      await query(`update vault_doc set portfolio_id = $2 where id = $1`, [works.id, ana.dest]);

      await classify(ana.dest, "confidential");
      await closed(url);
      await query(`delete from folder_class where owner_id = $1`, [ana.userId]);
    });

    test("en la papelera, caducado, retirado o hecho privado, no se abre", async () => {
      const url = await address();
      await query(`update vault_doc set deleted = true where id = $1`, [app]);
      await closed(url);
      await query(`update vault_doc set deleted = false where id = $1`, [app]);

      const late = await mcpTool(ana, "publish_app", { app, publish: "sí", expires: "2020-01-01" });
      assert.equal(late.error, true);
      const until2099 = await mcp(ana, "publish_app", {
        app,
        publish: "sí",
        expires: "2099-01-01",
      });
      assert.match(until2099.expires, /^2099-01-01/);
      assert.equal(new URL(until2099.link).pathname, new URL(url).pathname);
      await query(`update app_link set expires_at = $2 where doc_id = $1`, [app, Date.now() - 1]);
      await closed(url);
      assert.equal(await link(), undefined);

      await mcp(ana, "publish_app", { app, publish: "sí" });
      const second = await address();
      assert.notEqual(second, url);
      await openDocument(page, app);
      await view().getByRole("button", { name: "Publicada" }).click();
      await dialog().getByText("Caducado").first().waitFor();
      await dialog().getByRole("button", { name: "Dejar de publicar" }).click();
      await dialog().getByRole("button", { name: "Sí, dejar de publicar" }).click();
      await until(async () => !(await link()), "retirado", FAST);
      await dialog().getByText("Revocado").first().waitFor();
      await dialog().getByRole("button", { name: "Cerrar" }).last().click();
      await closed(second);

      await mcp(ana, "publish_app", { app, publish: "sí" });
      const third = await address();
      await mcp(ana, "set_visibility", { item: app, kind: "document", visibility: "private" });
      await closed(third);
    });

    test("quien solo la edita no la publica", async () => {
      const leo = await member("e2epub-leo");
      await apiKey(leo);
      const shareId = `e2epub-${randomUUID()}`;
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'edit')`,
        [shareId, ana.userId, ana.dest, `Compartido ${stamp}`],
      );
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'edit', $3)`,
        [shareId, leo.userId, Date.now()],
      );
      const refused = await mcpTool(leo, "publish_app", { app, publish: "sí" });
      assert.equal(refused.error, true);
      assert.equal(await link(), undefined);
      const other = (await signIn(browser, leo)).page;
      other.setDefaultTimeout(FAST);
      await other.goto(`${base}/shared/${shareId}`);
      await other.getByText(`Obras a la vista ${stamp}`).first().click();
      await view(other).getByRole("button", { name: "Diseñar" }).waitFor();
      assert.equal(await view(other).getByRole("button", { name: "Publicar" }).count(), 0);
      await other.context().close();
      assert.deepEqual(errors, []);
    });
  });
}
