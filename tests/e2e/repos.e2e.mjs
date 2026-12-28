/**
 * A repository linked to a project, told as GitHub tells it: signed, by its address. Against the
 * local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/repos.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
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
const CODE = `G${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`repositories (${engine})`, { concurrency: false }, () => {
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
    /** As GitHub would: the event in a header and the signature of the body in another. */
    const send = (event, body, key = secret) => {
      const text = JSON.stringify({
        repository: { id: 7, full_name: "casa/taller", html_url: "https://github.com/casa/taller" },
        ...body,
      });
      return fetch(hook, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(text).digest("hex")}`,
        },
        body: text,
      });
    };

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
         select $1, id, flow_id, 1 from work_type where id = 'task'`,
        [project],
      );
      people.root = await member(`repo-root-${stamp}`);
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

    step("a repository is linked, and its address and secret are shown once", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?project=${CODE}`);
      await openTab(root, "Ajustes");
      const repos = ui(root, "project-repos");
      await press(repos, "Enlazar repositorio");
      const form = ui(root, "repo-form");
      await form.getByLabel("Dirección del repositorio").fill("https://github.com/casa/taller");
      await press(form, "Enlazar");
      const shown = ui(root, "repo-secret");
      await shown.waitFor();
      const [address, key] = await shown.locator("code").allTextContents();
      hook = `${base}${new URL(address).pathname}`;
      secret = key;
      await shot(root, "repositorio-secreto");
      await press(shown, "Ya lo he copiado");
      await repos.getByText("Todavía no ha llegado ningún aviso.").waitFor();
    });

    step(
      "only what is signed is taken, and it shows in the package without reloading",
      async () => {
        const { root } = pages;
        const id = "a".repeat(40);
        const push = {
          ref: "refs/heads/main",
          commits: [
            {
              id,
              message: `${CODE}-0001: Implementar búsqueda`,
              timestamp: new Date().toISOString(),
              url: `https://github.com/casa/taller/commit/${id}`,
            },
          ],
        };
        await root.goto(`${base}/projects?work=${CODE}-0001`);
        await ui(root, "work-title").waitFor();
        assert.equal((await fetch(hook, { method: "POST", body: "{}" })).status, 401);
        assert.equal((await send("push", push, "otra")).status, 401);
        assert.equal((await send("push", push)).status, 202);
        await openPart(root, "Relaciones");
        const code = ui(root, "work-code");
        await code.getByRole("link", { name: `${CODE}-0001: Implementar búsqueda` }).waitFor();
        const pull = (action, more) => ({
          action,
          pull_request: {
            number: 5,
            title: `${CODE}-1 Búsqueda`,
            state: "open",
            html_url: "https://github.com/casa/taller/pull/5",
            head: { ref: "busqueda" },
            updated_at: new Date().toISOString(),
            ...more,
          },
        });
        await send("pull_request", pull("opened", {}));
        await code.getByText("Abierta", { exact: true }).waitFor();
        await send("pull_request", pull("closed", { state: "closed", merged: true }));
        await code.getByText("Integrada", { exact: true }).waitFor();
        const parts = ui(root, "work-parts");
        await parts.getByRole("button", { name: "Actividad" }).click();
        await root.getByText("Se integra una petición de cambios: ").waitFor();
        await parts.getByRole("button", { name: "Relaciones" }).click();
        await code.scrollIntoViewIfNeeded();
        await shot(root, "codigo");
      },
    );

    step("a rule can wait for the code", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?project=${CODE}`);
      await openTab(root, "Reglas");
      await press(ui(root, "rules"), "Nueva regla");
      const form = ui(root, "rule-form");
      await form
        .getByRole("combobox", { name: "Cuándo", exact: true })
        .selectOption({ label: "Pasa algo en el código" });
      assert.ok(
        await form.getByRole("checkbox", { name: "Se abre una petición de cambios" }).isChecked(),
      );
      await shot(root, "regla-codigo");
      await press(form, "Cancelar");
    });

    step("on a phone, whole; and no page failed", async () => {
      const { root } = pages;
      await root.setViewportSize({ width: 390, height: 844 });
      const fits = () =>
        root.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          return screen.scrollWidth <= screen.clientWidth;
        });
      await openTab(root, "Ajustes");
      const repos = ui(root, "project-repos");
      await repos.getByText("Último aviso").waitFor();
      await repos.scrollIntoViewIfNeeded();
      assert.ok(await fits());
      await shot(root, "repositorios-movil");
      await root.goto(`${base}/projects?work=${CODE}-0001`);
      await openPart(root, "Relaciones");
      await ui(root, "work-code").scrollIntoViewIfNeeded();
      assert.ok(await fits());
      await shot(root, "codigo-movil");
      assert.deepEqual(errors, []);
    });
  });
