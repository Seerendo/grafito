/**
 * The tracker in the window: a field, a workflow and a type made without code, an issue that asks
 * for them, its evidence and its approval, against the local test stack (project grafito-e2e). Not
 * part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/tracker.e2e.mjs
 *
 * With E2E_SHOTS=<folder>, it leaves pictures of the screens there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openPart,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `T${stamp.slice(-6).toUpperCase()}`;
const [FIELD, FLOW, TYPE] = ["Navegador", "Calidad", "Defecto"].map((name) => `${name} ${stamp}`);
const FAST = 12_000;

for (const engine of engines)
  describe(`tracker (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    let broken = false;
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
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    /** The control of a label, by its own text and not by that of the list inside it. */
    const field = (page, label) =>
      page
        .locator("label")
        .and(page.locator(`:has(> span:text-is("${label}"))`))
        .locator("input, select, textarea");
    const ui = (page, name) => page.locator(`[data-ui="${name}"]`);
    const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
    const row = async (number) => {
      const [found] = await query(
        "select * from work_package where project_id = $1 and number = $2",
        [project, number],
      );
      return found;
    };
    const fits = (page) =>
      page.evaluate(() => {
        const screen = document.querySelector('[data-ui="window-screen"]');
        return screen.scrollWidth <= screen.clientWidth;
      });

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 0, 0)`,
        [project, org, `Programa ${stamp}`],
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
        ["carla", "lectura"],
      ]) {
        people[who] = await member(`tra-${who}`);
        people[who].login = people[who].email.split("@")[0];
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
      }
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.ana.userId,
      ]);
      for (const who of Object.keys(people)) {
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
      await query("delete from app_org where id = $1", [org]);
      await query("delete from work_type where name = $1", [TYPE]);
      await query(
        "delete from work_flow_version where flow_id in (select id from work_flow where name = $1)",
        [FLOW],
      );
      await query("delete from work_flow where name = $1", [FLOW]);
      await query("delete from work_field where name = $1", [FIELD]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    step("a workflow that asks for an approval, drawn and published", async () => {
      const { ana } = pages;
      await ana.goto(`${base}/projects?tab=configuracion:flujos`);
      await press(ui(ana, "work-flows"), "Nuevo flujo");
      await field(ana.getByRole("dialog"), "Nombre").fill(FLOW);
      await press(ana.getByRole("dialog"), "Crear");
      const editor = ui(ana, "flow-editor");
      await editor
        .getByRole("button", { name: /^Terminar/ })
        .first()
        .click();
      const panel = ui(ana, "flow-panel");
      await panel.getByLabel("Pide aprobación antes de cambiar de estado").check();
      await panel
        .getByRole("group", { name: "Papeles que aprueban" })
        .getByLabel("Dirección", { exact: true })
        .check();
      await field(panel, "Evidencias").fill("1");
      await shot(ana, "flujo-transicion");
      await press(panel, "Aplicar");
      await press(ana.getByRole("dialog"), "Guardar borrador");
      const all = ana.getByRole("dialog");
      await until(async () => all.getByRole("button", { name: "Publicar" }).isEnabled(), "saved");
      await press(all, "Comprobar");
      await all.getByText("Todo en orden: se puede publicar.").waitFor();
      await press(editor, "Diagrama");
      await editor.locator("[data-status]").first().waitFor();
      assert.ok((await editor.locator("[data-transition]").count()) > 1, "its transitions");
      await shot(ana, "flujo");
      await press(all, "Publicar");
      await press(ana.getByRole("dialog").last(), "Publicar");
      await editor.getByText(/^Nombre, inicio y estados/).click();
      await editor.getByText("Sin borrador: partes de la versión 1.").waitFor();
      await press(all, "Cerrar");
      await editor.waitFor({ state: "detached" });
      await shot(ana, "flujos");
    });

    step("a field, a type and its form", async () => {
      const { ana } = pages;
      await ana.goto(`${base}/projects?tab=configuracion:campos`);
      await press(ui(ana, "work-fields"), "Nuevo campo");
      const dialog = ana.getByRole("dialog");
      await field(dialog, "Nombre").fill(FIELD);
      await press(dialog, "Guardar");
      await dialog.waitFor({ state: "detached" });
      await ana.goto(`${base}/projects?tab=configuracion:tipos`);
      await press(ui(ana, "work-types"), "Nuevo tipo");
      await field(dialog, "Nombre").fill(TYPE);
      await dialog.getByLabel("Sale en el tracker").check();
      await field(dialog, "Flujo").selectOption({ label: FLOW });
      await shot(ana, "tipo");
      await press(dialog, "Guardar");
      await dialog.waitFor({ state: "detached" });
      await press(ui(ana, "work-types"), `Formulario de ${TYPE}`);
      const form = ui(ana, "work-form");
      await form.getByLabel("Campo que añadir").selectOption({ label: FIELD });
      await press(form, "Añadir campo");
      await form.getByLabel("Obligatorio").check();
      await shot(ana, "formulario");
      await press(form, "Guardar");
      await form.waitFor({ state: "detached" });
      await shot(ana, "tipos");
    });

    step("the project uses that type, and has a version", async () => {
      const { ana } = pages;
      await ana.goto(`${base}/projects?project=${CODE}&tab=ajustes`);
      await press(ui(ana, "project-types"), `Activar ${TYPE} en este proyecto`);
      await ui(ana, "project-types")
        .getByRole("button", { name: `Quitar ${TYPE} de este proyecto` })
        .waitFor();
      await press(ui(ana, "project-versions"), "Nueva versión");
      await field(ana.getByRole("dialog"), "Nombre").fill("1.0");
      await press(ana.getByRole("dialog"), "Guardar");
      await ui(ana, "project-versions").locator("[data-version]", { hasText: "1.0" }).waitFor();
      await shot(ana, "proyecto-tipos");
      assert.ok(await fits(ana));
    });

    step("an issue asks for what its type asks for, and waits to be triaged", async () => {
      const { blas } = pages;
      await blas.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await press(blas, "Nuevo paquete");
      const form = blas.getByRole("dialog");
      await field(form, "Tipo").selectOption({ label: TYPE });
      await field(form, "Título").fill("No se guarda");
      const custom = form.getByLabel(new RegExp(`^${FIELD}`));
      await custom.waitFor();
      await shot(blas, "defecto-nuevo");
      await custom.fill("Firefox");
      await press(form, "Crear");
      await ui(blas, "work-title").getByText("No se guarda").waitFor();
      const made = await row(1);
      assert.deepEqual(Object.values(made.fields), ["Firefox"]);
      await blas.goto(`${base}/projects?project=${CODE}&tab=tracker`);
      await blas.locator(`[data-work="${CODE}-0001"]`).waitFor();
      await shot(blas, "tracker");
      assert.ok(await fits(blas));
    });

    step("it does not end without evidence, and then waits for whoever approves", async () => {
      const { ana, blas } = pages;
      await blas.goto(`${base}/projects?work=${CODE}-0001`);
      const steps = ui(blas, "work-steps");
      await press(steps, "Empezar");
      await openPart(blas, "Archivos");
      await ui(blas, "work-files").getByLabel("Es una evidencia").check();
      await ui(blas, "work-files")
        .locator("input[type=file]")
        .setInputFiles({ name: "prueba.txt", mimeType: "text/plain", buffer: Buffer.from("ok") });
      await ui(blas, "work-files").getByRole("link", { name: "prueba.txt", exact: true }).waitFor();
      await openPart(blas, "Resumen");
      await steps.getByRole("button", { name: "Terminar" }).click();
      const dialog = blas.getByRole("dialog");
      // It may ask before it is taken; if it does, there is nothing to fill in here.
      if (
        await dialog.waitFor({ timeout: 1500 }).then(
          () => true,
          () => false,
        )
      )
        await dialog.getByRole("button", { name: /Terminar|Pedir/ }).click();
      await ui(blas, "work-approval").waitFor();
      assert.equal((await row(1)).closed_at, null);
      await ui(blas, "work-approval").scrollIntoViewIfNeeded();
      await shot(blas, "espera-aprobacion");
      const told = await until(
        async () =>
          (
            await query("select title from notice where user_id = $1 and kind = 'work-approval'", [
              people.ana.userId,
            ])
          )[0],
        "the notice",
        FAST,
      );
      assert.match(told.title, /No se guarda/);

      await ana.goto(`${base}/projects?work=${CODE}-0001`);
      await openPart(ana, "Archivos");
      const [popup] = await Promise.all([
        ana.waitForEvent("popup"),
        ui(ana, "work-files").getByRole("link", { name: "prueba.txt", exact: true }).click(),
      ]);
      await popup.close();
      await shot(ana, "aprobar");
      await press(ui(ana, "work-approval"), "Aprobar");
      await until(async () => (await row(1)).closed_at, "closed", FAST);
      // Whoever asked sees it end without touching anything.
      await ui(blas, "work-approval").waitFor({ state: "detached", timeout: FAST });
    });

    step("a duplicate is closed with the other one", async () => {
      const { ana } = pages;
      await query(
        "update work_flow_version set definition = jsonb_set(definition, '{transitions}', (select jsonb_agg(case when x.value ->> 'name' = 'Terminar' then jsonb_set(jsonb_set(x.value, '{approval}', 'null'), '{require,evidence}', '0') || jsonb_build_object('from', definition -> 'statuses') else x.value end) from jsonb_array_elements(definition -> 'transitions') x)) where flow_id = (select id from work_flow where name = $1)",
        [FLOW],
      );
      await ana.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await press(ana, "Nuevo paquete");
      const form = ana.getByRole("dialog");
      await field(form, "Tipo").selectOption({ label: TYPE });
      await field(form, "Título").fill("Al guardar se pierde");
      await form.getByLabel(new RegExp(`^${FIELD}`)).fill("Chrome");
      await press(form, "Crear");
      await ui(ana, "work-title").getByText("Al guardar se pierde").waitFor();
      await press(ana, "Más acciones");
      await ana.getByRole("menuitem", { name: "Es un duplicado de…" }).click();
      const dialog = ui(ana, "work-duplicate");
      await dialog.locator("input").first().fill(`${CODE}-0001`);
      await dialog.getByRole("button", { name: /No se guarda/ }).click();
      await shot(ana, "duplicado");
      await press(dialog, "Marcar como duplicado");
      await until(async () => (await row(2)).closed_at, "closed", FAST);
      assert.equal((await row(2)).resolution_id, "resolution-duplicate");
    });

    step("what is reserved is not seen by the rest", async () => {
      const { ana, carla } = pages;
      await ana.getByLabel("Reservado").first().click();
      await until(async () => (await row(2)).reserved, "reserved", FAST);
      await carla.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await ui(carla, "work-views").waitFor();
      assert.equal(await carla.locator(`[data-work="${CODE}-0002"]`).count(), 0);
      await carla.goto(`${base}/projects?work=${CODE}-0002`);
      await carla.getByText("Ese paquete no existe o no puedes verlo.").waitFor();
    });

    step("on a phone nothing goes out of the screen", async () => {
      const { ana } = pages;
      await ana.setViewportSize({ width: 375, height: 740 });
      for (const [where, name, ready] of [
        [`work=${CODE}-0001`, "defecto-movil", "work-title"],
        [`project=${CODE}&tab=tracker`, "tracker-movil", "window-screen"],
        [`project=${CODE}&tab=ajustes`, "ajustes-movil", "project-types"],
      ]) {
        await ana.goto(`${base}/projects?${where}`);
        await ui(ana, ready).waitFor();
        await ana.waitForTimeout(600);
        assert.ok(await fits(ana), name);
        await shot(ana, name);
      }
      await ana.goto(`${base}/projects?tab=configuracion:flujos`);
      await press(ui(ana, "work-flows"), `Editar ${FLOW}`);
      await ui(ana, "flow-editor").waitFor();
      await shot(ana, "flujo-movil");
    });

    test("no page failed", () => assert.deepEqual(errors, []));
  });
