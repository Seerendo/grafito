/**
 * Sprints and versions of a project, against the local test stack (project grafito-e2e). Not part
 * of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/sprints.e2e.mjs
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
  playwright,
  query,
  signIn,
  until,
  openTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `S${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`sprints and versions (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const ids = {};
    const org = randomUUID();
    const project = randomUUID();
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
    const day = (more) => new Date(Date.now() + more * 86_400_000).toISOString().slice(0, 10);
    const open = async (page, part) => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await openTab(page, part);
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
        people[who] = await member(`sprint-${who}-${stamp}`);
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
      for (const [index, [title, points, end]] of [
        ["Plano", 5, day(3)],
        ["Montaje", 8, day(40)],
        ["Pintura", 3, null],
        ["Embalaje", null, null],
        ["Entrega", 2, null],
      ].entries()) {
        ids[title] = randomUUID();
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, assignee_id,
             start_date, end_date, story_points, position, author_id, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $6::date, $6::date, $7, $3::bigint, $8, 0, 0)`,
          [
            ids[title],
            project,
            index + 1,
            title,
            people.blas.userId,
            end,
            points,
            people.ana.userId,
          ],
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
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    const sprintOf = async (title) =>
      (await query("select sprint_id as id from work_package where id = $1", [ids[title]]))[0].id;
    /** By the button of the card, which is also what a keyboard uses. */
    const move = async (page, title, number, to) => {
      const card = ui(page, "sprints").locator(`[data-id="${ids[title]}"]`);
      await press(card, `Mover ${CODE}-000${number}`);
      await page.getByRole("menuitem", { name: `Llevar a ${to}`, exact: true }).click();
    };

    step("who runs it makes two sprints, and shares the backlog out", async () => {
      const { ana } = pages;
      await open(ana, "Sprints");
      const tab = ui(ana, "sprints");
      for (const name of ["Primer sprint", "Segundo sprint"]) {
        await press(tab, "Nuevo sprint");
        const form = ui(ana, "sprint-form");
        await form.getByLabel("Nombre").fill(name);
        if (name === "Primer sprint") {
          await form.getByLabel(/^Objetivo/).fill("El taller, montado");
          await form.getByLabel(/^Lo que cabe/).fill("15");
        }
        await press(form, "Guardar");
        await tab.getByRole("button", { name, exact: true }).waitFor();
      }
      const made = await query(
        `select id, name, start_date::text as start, end_date::text as "end" from project_sprint
         where project_id = $1 order by start_date`,
        [project],
      );
      [ids.first, ids.second] = made.map((row) => row.id);
      assert.equal(made[0].start, day(0));
      assert.equal(made[1].start, day(14), "the second one follows the first");
      await move(ana, "Plano", 1, "Primer sprint");
      await until(async () => (await sprintOf("Plano")) === ids.first);
      await move(ana, "Montaje", 2, "Primer sprint");
      await until(async () => (await sprintOf("Montaje")) === ids.first);
      await tab.getByText("Hecho: 0 de 13 puntos").first().waitFor();
      await tab.getByText("En el backlog: 3 abiertos, 1 sin puntos.").waitFor();
      await shot(ana, "sprint-1-backlog");
    });

    step("under way: what is left by day, its board, and what comes in is said", async () => {
      const { ana, blas } = pages;
      const card = ana.locator(`[data-sprint="${ids.first}"]`);
      await press(card, "Empezar");
      await card.getByRole("button", { name: "Terminar", exact: true }).waitFor();
      assert.equal(
        await ana
          .locator(`[data-sprint="${ids.second}"]`)
          .getByRole("button", { name: "Empezar", exact: true })
          .count(),
        0,
        "only one at a time",
      );
      // It started six days ago, and a day is missing: the server was off.
      await query("update project_sprint set start_date = $2::date where id = $1", [
        ids.first,
        day(-6),
      ]);
      for (const [ago, done] of [
        [6, 0],
        [5, 0],
        [3, 2],
        [2, 5],
        [1, 5],
      ])
        await query(
          `insert into project_sprint_day (sprint_id, day, packages, packages_done, points, points_done,
             minutes, minutes_left, taken_at)
           values ($1, $2::date, 2, $3, 13, $4, 0, 0, 0) on conflict do nothing`,
          [ids.first, day(-ago), done === 5 ? 1 : 0, done],
        );
      await open(blas, "Sprints");
      await press(blas.locator(`[data-sprint="${ids.first}"]`), "Primer sprint");
      const page = ui(blas, "sprint");
      await page.getByText("El taller, montado").waitFor();
      await page.getByText("Terminan después del sprint").waitFor();
      const chart = ui(blas, "sprint-burn");
      await chart.getByText(/Los huecos son días/).waitFor();
      await shot(blas, "sprint-2-queda");
      const slider = chart.getByRole("slider", { name: "Lo que queda cada día" });
      await slider.focus();
      await blas.keyboard.press("Home");
      await chart
        .locator('[data-part="day"]')
        .getByText(/quedan 13 puntos/)
        .waitFor();
      await chart.getByRole("combobox", { name: "Qué se dibuja" }).selectOption("up");
      await chart
        .locator('[data-part="day"]')
        .getByText(/en el sprint: 13 puntos/)
        .waitFor();
      await shot(blas, "sprint-3-hecho");
      assert.equal(
        await page.getByRole("button", { name: "Terminar", exact: true }).count(),
        0,
        "who works in it does not end it",
      );
      // What comes in now is a change of scope.
      await move(ana, "Pintura", 3, "Primer sprint");
      await ui(blas, "sprint-changes").getByText(`Entró ${CODE}-0003 Pintura`).waitFor();
      await press(page, "Escribir");
      const retro = ui(blas, "sprint-retro");
      await retro.getByLabel("Retrospectiva").fill("Fue **bien** el plano.");
      await press(retro, "Guardar");
      await page.locator("strong", { hasText: "bien" }).waitFor();
      await page.getByText("Retrospectiva").first().scrollIntoViewIfNeeded();
      await shot(blas, "sprint-4-tablero");
    });

    step("ending it takes what is open to the next one", async () => {
      const { ana } = pages;
      await query(
        "update work_package set status_id = 'status-done', closed_at = $2 where id = $1",
        [ids.Plano, Date.now()],
      );
      await open(ana, "Sprints");
      await press(ana.locator(`[data-sprint="${ids.first}"]`), "Terminar");
      const dialog = ui(ana, "sprint-end");
      await dialog.getByText(/^Terminados: 1 de 3/).waitFor();
      await shot(ana, "sprint-5-terminar");
      await press(dialog, "Terminar sprint");
      await until(async () => (await sprintOf("Montaje")) === ids.second);
      assert.equal(await sprintOf("Pintura"), ids.second);
      assert.equal(await sprintOf("Plano"), ids.first);
      await ui(ana, "sprints")
        .getByText(
          "Lo que termina el equipo por sprint, de media (sprints contados: 1): puntos, 5; paquetes, 1.",
        )
        .waitFor();
      await ui(ana, "sprints").getByText("5 de 16 puntos").waitFor();
      const [{ end }] = await query(
        "select end_date::text as end from work_package where id = $1",
        [ids.Montaje],
      );
      assert.equal(end, day(40), "no date is moved");
    });

    step("versions along time, with the draft of their notes", async () => {
      const { ana } = pages;
      await open(ana, "Versiones");
      const tab = ui(ana, "versions");
      await press(tab, "Nueva versión");
      const form = ui(ana, "version-form");
      await form.getByLabel("Nombre").fill("1.0");
      await form.getByLabel("Empieza (opcional)").fill(day(-20));
      await form.getByLabel("Fecha prevista").fill(day(20));
      await form.getByLabel("Responsable").selectOption({ label: `Blas ${stamp}` });
      await press(form, "Guardar");
      await tab.getByRole("button", { name: "1.0", exact: true }).waitFor();
      const [version] = await query("select id from project_version where project_id = $1", [
        project,
      ]);
      await query(
        `insert into project_version (id, project_id, name, state, due_date, created_at)
         values ($1, $2, '0.9', 'open', $3::date, 0), ($4, $2, 'Algún día', 'open', null, 0)`,
        [randomUUID(), project, day(-5), randomUUID()],
      );
      await query("update work_package set target_version_id = $1 where id in ($2, $3)", [
        version.id,
        ids.Plano,
        ids.Montaje,
      ]);
      await open(ana, "Versiones");
      const card = ana.locator(`[data-version="${version.id}"]`);
      await card.getByText(/^50 % ·/).waitFor();
      await card.getByText("1 paquete termina después de esa fecha.").waitFor();
      await tab.getByText("Ya pasó su fecha prevista.").waitFor();
      assert.equal(await ui(ana, "roadmap").getByRole("button").count(), 2);
      await shot(ana, "version-1-ruta");
      await press(card, "1.0");
      const page = ui(ana, "version");
      await page.locator('[data-group="done"]').getByText("Plano").waitFor();
      await page.locator('[data-group="planned"]').getByText("Montaje").waitFor();
      await press(page, "Editar");
      await press(form, "Proponer con lo terminado");
      const notes = form.getByLabel(/^Notas de la versión/);
      await until(async () => (await notes.inputValue()).includes("Plano"));
      await shot(ana, "version-2-notas");
      await press(form, "Guardar");
      await ui(ana, "version-notes").getByRole("heading", { name: "Novedades" }).waitFor();
      await shot(ana, "version-3-una");
    });

    step("it fits a phone, and nothing failed on the way", async () => {
      const { ana, blas } = pages;
      for (const page of [ana, blas]) await page.setViewportSize({ width: 375, height: 800 });
      await open(blas, "Sprints");
      await ui(blas, "sprints").getByText("Terminados").waitFor();
      assert.ok(await fits(blas), "the sprints");
      await shot(blas, "sprint-6-movil");
      await ui(blas, "sprints")
        .getByRole("button", { name: /^Primer sprint/ })
        .click();
      await ui(blas, "sprint-burn").waitFor();
      assert.ok(await fits(blas), "one sprint");
      await shot(blas, "sprint-7-movil");
      await open(ana, "Versiones");
      await ui(ana, "versions").getByText("Algún día").waitFor();
      assert.ok(await fits(ana), "the versions");
      await shot(ana, "version-4-movil");
      await open(ana, "Historial");
      await ana.getByText(/terminó el sprint Primer sprint/).waitFor();
      assert.deepEqual(errors, []);
    });
  });
