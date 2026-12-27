/**
 * What is around a person, a project and a package, drawn from Grafeno and as far as who looks may
 * see. Against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/work-graph.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `R${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`work graph (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    const team = randomUUID();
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
    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 6, 0, 0)`,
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
      people.root = await member(`graph-root-${stamp}`);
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
      await query(
        `update work_package set assignee_id = $1, start_date = current_date, end_date = current_date
         where project_id = $2`,
        [people.root.userId, project],
      );
      people.blas = await member(`graph-blas-${stamp}`);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        people.blas.userId,
      ]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'integrante', $3, 0)`,
        [randomUUID(), project, people.blas.userId],
      );
      await query(
        "insert into work_team (id, org_id, name, created_at) values ($1, $2, 'Redes', 0)",
        [team, org],
      );
      const [first, second, hidden] = [randomUUID(), randomUUID(), randomUUID()];
      await query(
        `insert into work_package (id, project_id, number, type_id, title, status_id, position,
           author_id, assignee_id, team_id, reserved, created_at, updated_at)
         select x.id, $4, x.number, 'task', x.title, 'status-new', x.number, $5, x.who, x.team, x.reserved, 0, 0
         from (values ($1, 2, 'Preparar la red', $6, $7, false), ($2, 3, 'Probarla', null, null, false),
           ($3, 4, 'Cosa reservada', null, null, true)) x(id, number, title, who, team, reserved)`,
        [first, second, hidden, project, people.root.userId, people.blas.userId, team],
      );
      await query(
        `insert into work_relation (id, from_id, to_id, kind, created_at)
         values ($1, $2, $3, 'blocks', 0), ($4, $5, $3, 'relates', 0)`,
        [randomUUID(), first, second, randomUUID(), hidden],
      );
      for (const who of ["root", "blas"]) {
        const { page } = await signIn(browser, people[who]);
        page.on("pageerror", (error) => errors.push(error.message));
        pages[who] = page;
      }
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

    const list = (page) => ui(page, "around-list");
    /** The copy goes by itself, some seconds behind. */
    const shown = async (page, address, name) => {
      for (let attempt = 0; ; attempt += 1) {
        await page.goto(`${base}${address}`);
        await ui(page, "work-around").waitFor();
        const found = list(page).getByRole("button", { name });
        try {
          return await found.first().waitFor({ timeout: 4000 });
        } catch (error) {
          if (attempt === 8) throw error;
        }
      }
    };

    step("from a project: what is around it, and what stands out", async () => {
      const { root } = pages;
      await shown(root, `/projects?graph=project:${project}`, /Cosa reservada/);
      const out = ui(root, "around-out");
      await out.getByText("Bloqueados (1)").click();
      await out
        .getByRole("button", { name: /Probarla/ })
        .first()
        .click();
      const detail = ui(root, "around-detail");
      await detail.getByText("Lo bloquea (1)").waitFor();
      await detail.getByRole("button", { name: /Preparar la red/ }).click();
      await detail.getByRole("heading", { name: "Preparar la red" }).waitFor();
      await shot(root, "grafo-proyecto");
      await press(detail, "Abrir");
      await ui(root, "work-title").getByText("Preparar la red").waitFor();
      await press(root, "Ver sus relaciones");
      await ui(root, "work-around")
        .getByRole("heading", { name: "Relaciones de Preparar la red" })
        .waitFor();
      await press(root, "Volver");
      await ui(root, "work-title").waitFor();
    });

    step("each one from themselves, without what they may not see", async () => {
      const { blas } = pages;
      await shown(blas, "/projects?tab=relaciones", /Preparar la red/);
      await blas.locator(`[data-node="project:${project}"]`).click();
      const detail = ui(blas, "around-detail");
      await press(detail, "Poner en el centro");
      await list(blas)
        .getByRole("button", { name: /Probarla/ })
        .waitFor();
      assert.equal(await blas.getByText("Cosa reservada").count(), 0);
      await shot(blas, "grafo-persona");
      // With the keyboard too.
      const node = blas.locator("[data-node]").filter({ hasText: "Redes" }).first();
      await node.focus();
      await blas.keyboard.press("Enter");
      await detail.getByRole("heading", { name: "Redes" }).waitFor();
    });

    step("what changes reaches it by itself", async () => {
      const { blas } = pages;
      await query("update work_package set assignee_id = $1 where project_id = $2 and number = 3", [
        people.blas.userId,
        project,
      ]);
      await shown(blas, "/projects?tab=relaciones", /Probarla/);
    });

    step("what an assistant proposed: seen whole, and applied by a person", async () => {
      const { root } = pages;
      const id = randomUUID();
      const made = randomUUID();
      await query(
        `insert into work_proposal (id, project_id, title, reason, items, author_id, author_name, created_at)
         select $1, $2, 'Revisar antes', 'Falta una revisión', jsonb_build_array(
           jsonb_build_object('do', 'create', 'key', $3::text, 'title', 'Revisar la red', 'type', 'task',
             'description', '', 'assignee', $4::text),
           jsonb_build_object('do', 'change', 'package', w.id, 'parent', $3::text)),
           $4, 'Blas', 1790000000000
         from work_package w where w.project_id = $2 and w.number = 3`,
        [id, project, made, people.blas.userId],
      );
      await root.goto(`${base}/projects?project=${project}`);
      await press(ui(root, "project-tabs"), "Planificación");
      const box = ui(root, "proposals");
      await box.getByText("Revisar antes").waitFor();
      assert.equal((await query("select 1 from work_package where id = $1", [made])).length, 0);
      await press(box, "Ver qué haría");
      const look = ui(root, "proposal");
      await look.getByText("Revisar la red").first().waitFor();
      await shot(root, "propuesta");
      await press(look, "Aplicar todo");
      await look.waitFor({ state: "detached" });
      await box.getByText("Decididas (1)").waitFor();
      const [inside] = await query(
        "select c.number from work_package c where c.parent_id = $1 and c.project_id = $2",
        [made, project],
      );
      assert.equal(Number(inside.number), 3);
    });

    step("on a phone, whole; and no page failed", async () => {
      const { root } = pages;
      await root.setViewportSize({ width: 390, height: 844 });
      await shown(root, `/projects?graph=project:${project}`, /Probarla/);
      assert.ok(
        await root.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          return screen.scrollWidth <= screen.clientWidth;
        }),
      );
      await shot(root, "grafo-movil");
      assert.deepEqual(errors, []);
    });
  });
