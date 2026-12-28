/**
 * What a scanner finds: sent with its token, listed once, with a reserved package. Against the local
 * test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/findings.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  playwright,
  query,
  signIn,
  openPart,
  openTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `F${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`findings (${engine})`, { concurrency: false }, () => {
    let browser;
    let secret = "";
    let hook = "";
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    let broken = false;
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        try {
          await run();
        } catch (error) {
          for (const [who, page] of Object.entries(pages)) await shot(page, `fallo-${who}`);
          throw error;
        }
        broken = false;
      });
    const ui = (page, name) => page.locator(`[data-ui="${name}"]`);
    const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
    /** What Grype writes, with one finding for each severity. */
    const report = (...severities) => ({
      descriptor: { name: "grype" },
      source: { type: "image", target: { userInput: "casa/app:1.0" } },
      matches: severities.map((severity, at) => ({
        vulnerability: {
          id: `CVE-2026-${1000 + at}`,
          severity,
          dataSource: `https://nvd.nist.gov/vuln/detail/CVE-2026-${1000 + at}`,
          description: "Una petición hecha a propósito puede leer memoria de otra.",
          fix: { versions: ["3.5.2"] },
        },
        artifact: {
          name: `libcripto${at}`,
          version: "3.5.1",
          type: "apk",
          locations: [{ path: "/lib/apk/db/installed" }],
        },
      })),
    });
    const send = (body, token = secret) =>
      fetch(`${hook}?target=casa/app`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 5, 0, 0)`,
        [project, org, `Taller ${stamp}`],
      );
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        CODE,
        project,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type where id in ('task', 'vulnerability')`,
        [project],
      );
      people.root = await member(`find-root-${stamp}`);
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.root.userId,
      ]);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        people.root.userId,
      ]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'direccion', $3, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      await query(
        `insert into work_package (id, project_id, number, type_id, title, status_id, position,
           author_id, created_at, updated_at)
         values ($1, $2, 1, 'task', 'Buscar', 'status-new', 1, $3, 0, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      const { page } = await signIn(browser, people.root);
      page.on("pageerror", (error) => errors.push(error.message));
      pages.root = page;
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await query("update app_plugin set enabled = false where id = 'proyectos'");
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    step("a scanner is added, and its token is shown once", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?project=${CODE}`);
      await openTab(root, "Hallazgos");
      const sources = ui(root, "finding-sources");
      await press(sources, "Nuevo analizador");
      const form = ui(root, "source-form");
      await form.getByLabel("Nombre").fill("Imágenes");
      await press(form, "Guardar");
      const shown = ui(root, "source-token");
      await shown.waitFor();
      const [token, command] = await shown.locator("code").allTextContents();
      secret = token;
      hook = `${base}${new URL(/https?:\/\/[^"?]+/.exec(command)[0]).pathname}`;
      await shot(root, "analizador-token");
      await press(shown, "Ya lo he copiado");
      await sources.getByText("Todavía no ha llegado ningún aviso.").waitFor();
    });

    step("a report is listed once, and what is grave has its reserved package", async () => {
      const { root } = pages;
      const body = report("Critical", "Medium");
      assert.equal((await fetch(hook, { method: "POST", body: "{}" })).status, 401);
      assert.equal((await send(body, "gff_otro")).status, 401);
      assert.equal((await send({ nada: 1 })).status, 422);
      const answer = await send(body);
      assert.equal(answer.status, 200);
      assert.deepEqual(await answer.json(), { found: 2, fresh: 2, gone: 0, back: 0, made: 1 });
      assert.equal((await (await send(body)).json()).made, 0);
      const list = ui(root, "findings-list");
      await list.getByText("CVE-2026-1000 · libcripto0").waitFor();
      assert.equal(await list.locator("[data-finding]").count(), 2);
      await press(list, "Crear paquete");
      await list.getByRole("button", { name: `${CODE}-0007` }).waitFor();
      await list.locator("summary").first().click();
      await shot(root, "hallazgos");
      await list.getByRole("button", { name: `${CODE}-0006` }).click();
      await ui(root, "work-title").getByText("CVE-2026-1000").waitFor();
      assert.ok(await root.getByRole("switch", { name: /Reservado/ }).isChecked());
      await openPart(root, "Relaciones");
      await ui(root, "work-findings").scrollIntoViewIfNeeded();
      await shot(root, "hallazgo-paquete");
    });

    step("when it is no longer seen it says so, and stays open", async () => {
      const { root } = pages;
      assert.equal((await (await send(report())).json()).gone, 2);
      await root.getByText("Ya no aparece, pero eso no lo cierra").waitFor();
      const parts = ui(root, "work-parts");
      await parts.getByRole("button", { name: "Actividad" }).click();
      await root.getByText("Grype ya no lo ve").waitFor();
      await parts.getByRole("button", { name: "Relaciones" }).click();
      const [row] = await query(
        "select closed_at from work_package where project_id = $1 and number = 6",
        [project],
      );
      assert.equal(row.closed_at, null);
    });

    step("on a phone, whole; and no page failed", async () => {
      const { root } = pages;
      await root.setViewportSize({ width: 390, height: 844 });
      const fits = () =>
        root.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          return screen.scrollWidth <= screen.clientWidth;
        });
      await ui(root, "work-findings").scrollIntoViewIfNeeded();
      assert.ok(await fits());
      await shot(root, "hallazgo-movil");
      await root.goto(`${base}/projects?project=${CODE}&tab=hallazgos`);
      await root.getByRole("button", { name: /^Ya no se ven/ }).click();
      await ui(root, "findings-list").waitFor();
      assert.ok(await fits());
      await shot(root, "hallazgos-movil");
      assert.deepEqual(errors, []);
    });
  });
