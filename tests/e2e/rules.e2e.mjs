/**
 * The rules of a project, against the local test stack (project grafito-e2e). Not part
 * of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/rules.e2e.mjs
 *
 * With E2E_SHOTS=<folder>, it leaves pictures of the screens there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `R${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`rules (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const ids = {};
    const org = randomUUID();
    const project = randomUUID();
    const flow = randomUUID();
    let broken = false;
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    /** Each step goes on from the one before: when one fails, the rest would only wait. */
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
    const fits = (page) =>
      page.evaluate(() => {
        const screen = document.querySelector('[data-ui="window-screen"]');
        return screen.scrollWidth <= screen.clientWidth;
      });
    const open = async (page, part) => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await press(ui(page, "project-tabs"), part);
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
      for (const [who, role] of [
        ["ana", "direccion"],
        ["blas", "integrante"],
      ]) {
        people[who] = await member(`rule-${who}-${stamp}`);
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
        await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
          org,
          people[who].userId,
        ]);
        await query('update "user" set name = $1 where id = $2', [
          `${who[0].toUpperCase()}${who.slice(1)} ${stamp}`,
          people[who].userId,
        ]);
      }
      // A flow of its own, with a step that lets rules in and another one that does not.
      await query("insert into work_flow (id, name) values ($1, $2)", [flow, `Flujo ${stamp}`]);
      await query(
        `insert into work_flow_version (flow_id, number, state, definition, created_at, published_at)
         values ($1, 1, 'published', $2::jsonb, 0, 0)`,
        [
          flow,
          JSON.stringify({
            start: "status-new",
            statuses: ["status-new", "status-doing", "status-done"],
            transitions: [
              { id: "a", name: "Empezar", from: ["status-new"], to: "status-doing", rules: true },
              { id: "b", name: "Terminar", from: ["status-doing"], to: "status-done" },
            ],
            readOnly: {},
          }),
        ],
      );
      await query("update project_type set flow_id = $1 where project_id = $2", [flow, project]);
      for (const [index, title] of ["Plano", "Montaje"].entries()) {
        ids[title] = randomUUID();
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, assignee_id,
             position, author_id, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $3::bigint, $6, 0, 0)`,
          [ids[title], project, index + 1, title, people.blas.userId, people.ana.userId],
        );
      }
      for (const who of ["ana", "blas"]) {
        const { page } = await signIn(browser, people[who]);
        page.on("pageerror", (error) => errors.push(`${who}: ${error.message}`));
        pages[who] = page;
      }
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await query("update app_plugin set enabled = false where id = 'proyectos'");
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from work_flow_version where flow_id = $1", [flow]);
      await query("delete from work_flow where id = $1", [flow]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    const field = (page, label) =>
      page
        .locator("label")
        .and(page.locator(`:has(> span:text-is("${label}"))`))
        .locator("input, select, textarea");
    const pick = (place, label, option) =>
      place
        .getByRole("combobox", { name: label, exact: true })
        .first()
        .selectOption({ label: option });
    const card = (page, name) => ui(page, "rules").locator(`[data-rule="${name}"]`);
    const labels = async (title) =>
      (await query("select labels from work_package where id = $1", [ids[title]]))[0].labels;

    step("a rule is written, tried without a change, saved and turned on", async () => {
      const { ana } = pages;
      await open(ana, "Reglas");
      await press(ui(ana, "rules"), "Nueva regla");
      const form = ui(ana, "rule-form");
      await form.getByLabel("Nombre").fill("Lo de Blas");
      await pick(form, "Cuándo", "Cambia un campo");
      await form.getByRole("checkbox", { name: "Estado", exact: true }).uncheck();
      await form.getByRole("checkbox", { name: "Prioridad", exact: true }).check();
      await press(form, "Añadir condición");
      await pick(form, "Valor", `Blas ${stamp}`);
      await pick(form, "Qué hace", "Pasar a un estado");
      await pick(form, "Estado", "Terminado");
      await form.getByText("Ninguna transición a ese estado deja pasar").waitFor();
      await pick(form, "Estado", "En curso");
      await press(form, "Añadir acción");
      await form.getByLabel("Etiqueta", { exact: true }).fill("revisar");
      await press(form, "Probar sin cambiar nada");
      await ui(ana, "rule-trials").waitFor();
      await shot(ana, "reglas-editar");
      assert.deepEqual(await labels("Plano"), []);
      await press(form, "Guardar");
      const mine = card(ana, "Lo de Blas");
      await mine.getByText("Apagada", { exact: true }).waitFor();
      await press(mine, "Encender");
      await mine.getByText("Encendida", { exact: true }).waitFor();
      await shot(ana, "reglas");
    });

    step("somebody changes a package and the rule does its part by itself", async () => {
      const { ana, blas } = pages;
      await blas.goto(`${base}/projects?work=${CODE}-0001`);
      await blas.getByText("Plano", { exact: true }).first().waitFor();
      await field(blas, "Prioridad").selectOption({ index: 1 });
      await until(async () => (await labels("Plano")).includes("revisar"), "the rule", 20_000);
      const [row] = await query("select status_id from work_package where id = $1", [ids.Plano]);
      assert.equal(row.status_id, "status-doing");
      // Without touching anything: what the rule did arrives by itself.
      await blas
        .locator('[data-ui="work-steps"]')
        .getByRole("button", { name: "Terminar" })
        .waitFor();
      const mine = card(ana, "Lo de Blas");
      await mine.getByText("En 7 días, hechas: 1. Sin hacer: 0").waitFor();
      await mine.getByText("Lo último que hizo").click();
      await mine.getByText("Dio el paso «Empezar». Puso la etiqueta.").waitFor();
      await shot(ana, "reglas-hecho");
      await open(blas, "Historial");
      assert.equal(
        await ui(blas, "project-tabs").getByRole("button", { name: "Reglas" }).count(),
        0,
      );
    });

    step("each one says what they want to be told of", async () => {
      const { blas } = pages;
      await blas.goto(`${base}/projects?tab=avisos`);
      const mine = ui(blas, "work-notices");
      const bell = mine.locator('[data-notice="state"]').getByRole("checkbox");
      assert.ok(await bell.isChecked());
      await bell.uncheck();
      await until(
        async () =>
          (
            await query(
              "select bell from work_notice_choice where user_id = $1 and kind = 'state'",
              [people.blas.userId],
            )
          )[0]?.bell === false,
        "the choice",
      );
      await shot(blas, "avisos");
      await blas.setViewportSize({ width: 390, height: 844 });
      assert.ok(await fits(blas));
      await shot(blas, "avisos-movil");
    });

    step("on a phone, whole and with nothing cut; and it is turned off and deleted", async () => {
      const { ana } = pages;
      await ana.setViewportSize({ width: 390, height: 844 });
      await open(ana, "Reglas");
      const mine = card(ana, "Lo de Blas");
      await mine.waitFor();
      assert.ok(await fits(ana));
      await shot(ana, "reglas-movil");
      await press(mine, "Editar");
      const form = ui(ana, "rule-form");
      await form.waitFor();
      assert.ok(await form.evaluate((node) => node.scrollWidth <= node.clientWidth));
      await shot(ana, "reglas-editar-movil");
      await press(form, "Cancelar");
      await press(mine, "Apagar");
      await mine.getByText("Apagada", { exact: true }).waitFor();
      await press(mine, "Eliminar");
      await ana.getByRole("dialog").getByRole("button", { name: "Eliminar", exact: true }).click();
      await ui(ana, "rules").getByText("Todavía no hay ninguna.").waitFor();
      assert.deepEqual(errors, []);
    });
  });
