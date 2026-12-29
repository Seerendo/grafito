/**
 * The projects in the window, with people of different roles, against the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/projects.e2e.mjs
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
  openPlace,
  playwright,
  query,
  signIn,
  until,
  hasTab,
  openTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `P${stamp.slice(-6).toUpperCase()}`;
const FAST = 15_000;
/** The switch is kept for 5 s in the server. */
const SWITCH_MS = 6_000;

for (const engine of engines)
  describe(`projects (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    let broken = false;
    /** Each step goes on from the one before: when one fails, the rest would only wait. */
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        await run();
        broken = false;
      });
    const org = randomUUID();
    const name = `Migración ${stamp}`;

    const turn = async (on) => {
      await query("update app_plugin set enabled = $1 where id = 'proyectos'", [on]);
      await new Promise((resolve) => setTimeout(resolve, SWITCH_MS));
    };
    const enter = async (who) => {
      const { page } = await signIn(browser, people[who]);
      page.on("pageerror", (error) => errors.push(`${who}: ${error.message}`));
      pages[who] = page;
      return page;
    };
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    /** The control of a label: with a list inside, its name for getByLabel would be all of it. */
    const field = (page, label) =>
      page
        .locator("label")
        .and(page.locator(`:has(> span:text-is("${label}"))`))
        .locator("input, select, textarea");
    const tab = (page, label) =>
      page.locator('[data-ui="project-tabs"]').getByRole("button", { name: label, exact: true });
    const wide = (page) =>
      page.evaluate(() => {
        const screen = document.querySelector('[data-ui="window-screen"]');
        return screen.scrollWidth - screen.clientWidth;
      });

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Delegación ${stamp}`]);
      for (const who of ["ana", "blas", "carla"]) {
        people[who] = await member(`pro-${who}`);
        people[who].login = people[who].email.split("@")[0];
        await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
          org,
          people[who].userId,
        ]);
      }
      // Ana configures and makes them; the other two are as anybody.
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.ana.userId,
      ]);
    });
    after(async () => {
      await turn(false);
      await query("delete from project where org_id = $1 and parent_id is not null", [org]);
      await query("delete from project where org_id = $1", [org]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    step("off, there is nothing of it in the desktop", async () => {
      await turn(false);
      const page = await enter("blas");
      await page.locator('[data-ui="start"]').click();
      const menu = page.locator('[data-ui="start-menu"]');
      await menu.getByRole("menuitem", { name: "Chat", exact: true }).waitFor();
      assert.equal(await menu.getByRole("menuitem", { name: "Proyectos", exact: true }).count(), 0);
      await turn(true);
    });

    step("make a team and a project, and fill it in", async () => {
      const page = await enter("ana");
      await openPlace(page, "Proyectos");
      await openTab(page, "Equipos");
      const teams = page.locator('[data-ui="project-teams"]');
      await field(teams, "Organización").selectOption(org);
      await field(teams, "Nombre").fill(`Equipo ${stamp}`);
      await teams.getByRole("button", { name: "Crear", exact: true }).click();
      await teams.getByRole("button", { name: "Añadir", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("Buscar personas").fill(people.carla.login);
      await dialog.getByRole("button", { name: people.carla.login }).first().click();
      await until(
        async () =>
          (
            await query("select 1 from work_team_member where user_id = $1", [people.carla.userId])
          )[0],
        "carla in the team",
        FAST,
      );
      await dialog.getByRole("button", { name: "Hecho" }).click();
      await shot(page, "equipos");

      await openTab(page, "Proyectos");
      await page.getByRole("button", { name: "Nuevo proyecto" }).click();
      const form = page.locator('[data-ui="project-new"]');
      await field(form, "Nombre").fill(name);
      // A code is proposed from the name, until somebody writes one.
      await page.waitForFunction(
        () => document.querySelector('[data-ui="project-new"] input.font-mono').value.length > 1,
      );
      await form.locator("input.font-mono").fill(CODE.toLowerCase());
      assert.equal(await form.locator("input.font-mono").inputValue(), CODE);
      await form.locator('[data-ui="org-field"]').click();
      const orgs = page.getByRole("listbox", { name: "Organización" });
      await shot(page, "elegir-organizacion");
      await orgs.getByText(`Delegación ${stamp}`).click();
      await shot(page, "nuevo");
      await form.getByRole("button", { name: "Crear", exact: true }).click();
      await page.locator('[data-ui="project-name"]').getByText(name).waitFor();

      await openTab(page, "Ajustes");
      const settings = page.locator('[data-ui="project-settings"]');
      await field(settings, "Descripción").fill("Pasar **todo** a la plataforma nueva.");
      await field(settings, "Estado").selectOption({ label: "En curso" });
      await field(settings, "Prioridad").selectOption({ label: "Alta" });
      await field(settings, "Empieza").fill("2027-01-10");
      await field(settings, "Termina").fill("2027-06-30");
      await field(settings, "Etiquetas, separadas por comas").fill("infraestructura, 2027");
      await settings.getByRole("button", { name: "Guardar cambios" }).click();
      await page.getByText("Cambios guardados").waitFor();
      await shot(page, "ajustes");
      await openTab(page, "Resumen");
      await page.locator("strong").getByText("todo").waitFor();
      await page.getByText("30 jun 2027").waitFor();
      await shot(page, "resumen");
    });

    step(
      "somebody who is not in it sees nothing, neither in the list nor by its link",
      async () => {
        const page = pages.blas;
        await page.goto(`${base}/projects?project=${CODE}`);
        await page.getByText("Ese proyecto no existe o no participas en él.").waitFor();
        await page.getByRole("button", { name: "Volver a proyectos" }).click();
        await page.getByText("No participas en ningún proyecto todavía.").waitFor();
        assert.equal(await page.getByRole("button", { name: "Nuevo proyecto" }).count(), 0);
        assert.equal(await tab(page, "Configuración").count(), 0);
        assert.equal(await tab(page, "Equipos").count(), 0);
      },
    );

    step("add a person and a team: they enter, each as far as their role", async () => {
      const page = pages.ana;
      await openTab(page, "Participantes");
      await page.getByRole("button", { name: "Añadir participante" }).click();
      const dialog = page.locator('[data-ui="project-add"]');
      await dialog.locator('[data-ui="chat-people"] button').first().waitFor();
      // A search that is not answered says so, and goes on searching afterwards.
      await dialog.getByRole("button", { name: "Listo" }).click();
      await page.route("**/_serverFn/**", (route) => route.abort());
      await page.getByRole("button", { name: "Añadir participante" }).click();
      await dialog.getByText("No se pudo buscar a las personas.").waitFor();
      assert.equal(await dialog.getByText("No hay nadie más.").count(), 0);
      await shot(page, "participantes-sin-respuesta");
      await page.unroute("**/_serverFn/**");
      await dialog.getByRole("button", { name: "Reintentar" }).click();
      await dialog.getByRole("alert").waitFor({ state: "detached" });
      await dialog.getByPlaceholder("Buscar personas").fill(people.blas.login);
      await dialog.getByRole("button", { name: people.blas.login }).first().waitFor();
      assert.equal(await dialog.getByRole("alert").count(), 0);
      await field(dialog, "Con el papel de").selectOption({ label: "Lectura · Solo ver" });
      await dialog.getByPlaceholder("Buscar personas").fill(people.blas.login);
      await dialog.getByRole("button", { name: people.blas.login }).first().click();
      await page.locator(`[data-member="${people.blas.login}"]`).waitFor();
      // By some of their names, in any order and without accents; and who may not, with why.
      const [was] = await query('select name from "user" where id = $1', [people.carla.userId]);
      const long = `Óscar Guillermo Paredes ${stamp}`;
      await query('update "user" set name = $1 where id = $2', [long, people.carla.userId]);
      const [{ role_id: role }] = await query(
        "select role_id from app_user_role where user_id = $1",
        [people.carla.userId],
      );
      const search = dialog.getByPlaceholder("Buscar personas");
      await search.fill(`paredes oscar ${stamp}`);
      await dialog.getByRole("button", { name: long }).waitFor();
      await query("insert into app_role (id, name) values ($1, $1)", [`nada-${stamp}`]);
      await query("update app_user_role set role_id = $1 where user_id = $2", [
        `nada-${stamp}`,
        people.carla.userId,
      ]);
      await dialog.getByRole("button", { name: "Listo" }).click();
      await page.getByRole("button", { name: "Añadir participante" }).click();
      await search.fill(`oscar paredes ${stamp}`);
      const off = dialog.locator("[data-off]").filter({ hasText: long });
      await off.getByText("Su rol no permite usar los proyectos").waitFor();
      assert.equal(await dialog.getByRole("button", { name: long }).count(), 0);
      await shot(page, "participantes-sin-permiso");
      await query("update app_user_role set role_id = $1 where user_id = $2", [
        role,
        people.carla.userId,
      ]);
      await query("delete from app_role where id = $1", [`nada-${stamp}`]);
      await query('update "user" set name = $1 where id = $2', [was.name, people.carla.userId]);
      await search.fill("");
      await field(dialog, "Qué añadir").selectOption("team");
      await field(dialog, "Con el papel de").selectOption({ label: "Integrante · Trabajar" });
      await dialog.getByRole("button", { name: `Equipo ${stamp}` }).click();
      await page.locator(`[data-member="Equipo ${stamp}"]`).waitFor();
      await dialog.getByRole("button", { name: "Listo" }).click();
      await shot(page, "participantes");

      // Blas is told in the bell, and it opens there.
      const blas = pages.blas;
      const told = await until(
        async () =>
          (
            await query("select title from notice where user_id = $1 and kind = 'project'", [
              people.blas.userId,
            ])
          )[0],
        "the notice",
        FAST,
      );
      assert.equal(told.title, name);
      await blas.goto(`${base}/projects?project=${CODE}`);
      await blas.locator('[data-ui="project-name"]').getByText(name).waitFor();
      assert.equal(await hasTab(blas, "Ajustes"), false);
      await openTab(blas, "Participantes");
      await blas.locator('[data-ui="project-members"]').waitFor();
      assert.equal(await blas.getByRole("button", { name: "Añadir participante" }).count(), 0);

      const carla = await enter("carla");
      await openPlace(carla, "Proyectos");
      await carla.locator(`[data-project="${CODE}"]`).click();
      await carla.locator('[data-ui="project-name"]').getByText(name).waitFor();
    });

    step(
      "two windows on the settings: the one that is late is told, and keeps what it wrote",
      async () => {
        const page = pages.ana;
        await openTab(page, "Ajustes");
        const settings = page.locator('[data-ui="project-settings"]');
        await field(settings, "Objetivos").fill("Lo que escribe Ana");
        await query(
          "update project set name = $1, version = version + 1 where org_id = $2 and name = $3",
          [`${name} bis`, org, name],
        );
        await settings.getByRole("button", { name: "Guardar cambios" }).click();
        await settings.getByText("Alguien lo cambió mientras lo editabas.").waitFor();
        assert.equal(await field(settings, "Objetivos").inputValue(), "Lo que escribe Ana");
        await settings.getByRole("button", { name: "Ver cómo está ahora" }).click();
        await page.locator('[data-ui="project-name"]').getByText(`${name} bis`).waitFor();
        assert.equal(await field(settings, "Nombre").inputValue(), `${name} bis`);
        await field(settings, "Objetivos").fill("Otra vez");
        await settings.getByRole("button", { name: "Guardar cambios" }).click();
        await page.getByText("Cambios guardados").last().waitFor();
        await openTab(page, "Historial");
        const history = page.locator('[data-ui="project-history"]');
        await history.getByText(`añadió a ${people.blas.login} como Lectura`).waitFor();
        await history.getByText("Estado: Planificado → En curso").waitFor();
        await shot(page, "historial");
      },
    );

    step("a project inside, archiving, and the list as a tree", async () => {
      const page = pages.ana;
      await openTab(page, "Resumen");
      await page.getByRole("button", { name: "Añadir", exact: true }).click();
      const form = page.locator('[data-ui="project-new"]');
      await field(form, "Nombre").fill("Parte de dentro");
      await form.locator("input.font-mono").fill(`${CODE}X`);
      await form.getByRole("button", { name: "Crear", exact: true }).click();
      await page.locator('[data-ui="project-name"]').getByText("Parte de dentro").waitFor();
      await page.getByRole("button", { name: `En ${name} bis` }).waitFor();
      await openTab(page, "Ajustes");
      await page.getByRole("button", { name: "Volver a proyectos" }).click();
      const list = page.locator('[data-ui="project-list"]');
      const left = (code) =>
        list
          .locator(`[data-project="${code}"] > span`)
          .first()
          .evaluate((node) => node.getBoundingClientRect().left);
      await list.locator(`[data-project="${CODE}X"]`).waitFor();
      assert.ok((await left(`${CODE}X`)) > (await left(CODE)));
      await shot(page, "lista");

      await list.locator(`[data-project="${CODE}X"]`).click();
      await openTab(page, "Ajustes");
      await page.getByRole("button", { name: "Archivar", exact: true }).click();
      await page.getByText("Está archivado: se puede ver, pero no cambiar.").waitFor();
      await page.getByRole("button", { name: "Eliminar para siempre" }).click();
      const dialog = page.getByRole("dialog");
      const yes = dialog.getByRole("button", { name: "Eliminar para siempre" });
      assert.equal(await yes.isDisabled(), true);
      await dialog.locator("input").fill(`${CODE}X`);
      await yes.click();
      await list.locator(`[data-project="${CODE}"]`).waitFor();
      assert.equal(await list.locator(`[data-project="${CODE}X"]`).count(), 0);
    });

    step("what is common: a priority, a role and the organizations", async () => {
      const page = pages.ana;
      await page.getByRole("button", { name: "Configurar proyectos", exact: true }).click();
      await page.getByRole("button", { name: "Papeles", exact: true }).first().click();
      const config = page.locator('[data-ui="project-config"]');
      await config.getByText("Dirección", { exact: true }).waitFor();
      await shot(page, "configuracion");
      assert.equal(await wide(page), 0);
    });

    step("on a phone: nothing goes out of the screen", async () => {
      const page = await enter("carla");
      await page.setViewportSize({ width: 375, height: 740 });
      await page.goto(`${base}/projects`);
      await page.locator(`[data-project="${CODE}"]`).waitFor();
      await shot(page, "movil-lista");
      assert.ok((await wide(page)) <= 0);
      await page.locator(`[data-project="${CODE}"]`).click();
      await page.locator('[data-ui="project-name"]').waitFor();
      for (const label of ["Resumen", "Participantes", "Historial"]) {
        await openTab(page, label);
        await page.waitForTimeout(300);
        assert.ok((await wide(page)) <= 0, label);
      }
      await openTab(page, "Resumen");
      await shot(page, "movil-resumen");
    });

    test("no page failed", () => assert.deepEqual(errors, []));
  });
