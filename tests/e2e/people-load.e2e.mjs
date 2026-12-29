/**
 * Hours, absences, load and progress of a project, against the local test stack (project
 * grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/people-load.e2e.mjs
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
  openTab,
  hasTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `H${stamp.slice(-6).toUpperCase()}`;
const HOURS = [
  [480, 720],
  [780, 1020],
];

for (const engine of engines)
  describe(`people and hours (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const ids = {};
    const org = randomUUID();
    const project = randomUUID();
    let calendar = null;
    let keyed = false;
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

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      [calendar = null] = await query("select * from work_calendar where scope = 'instance'");
      await query("delete from work_calendar where scope = 'instance'");
      // Every day is worked: the test says the same whatever day it runs on.
      await query(
        `insert into work_calendar (id, scope, week, time_zone, version, updated_at)
         values ($1, 'instance', $2, 'UTC', 1, 0)`,
        [randomUUID(), JSON.stringify(Array(7).fill(HOURS))],
      );
      const [had] = await query(
        "select 1 from app_role_permission where role_id = 'admin' and permission_key = 'resources.manage'",
      );
      keyed = !had;
      if (keyed)
        await query("insert into app_role_permission values ('admin', 'resources.manage')");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 3, 0, 0)`,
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
        ["carla", "integrante"],
      ]) {
        people[who] = await member(`load-${who}-${stamp}`);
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
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.ana.userId,
      ]);
      // Eighty hours in the next seven days are more than fit; ten of the other one are not.
      for (const [index, [title, who, minutes]] of [
        ["Montaje", "blas", 4800],
        ["Pintura", "blas", 600],
        ["Entrega", "carla", 600],
      ].entries()) {
        ids[title] = randomUUID();
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, assignee_id,
             start_date, end_date, estimated_minutes, remaining_minutes, position, author_id,
             created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $6, $7, $8, $8, $3::bigint, $9, 0, 0)`,
          [
            ids[title],
            project,
            index + 1,
            title,
            people[who].userId,
            day(0),
            day(6),
            minutes,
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
      await query("delete from work_calendar where scope = 'instance'");
      if (calendar)
        await query(
          `insert into work_calendar (id, scope, week, time_zone, version, updated_at)
           values ($1, 'instance', $2, $3, $4, $5)`,
          [
            calendar.id,
            JSON.stringify(calendar.week),
            calendar.time_zone,
            calendar.version,
            calendar.updated_at,
          ],
        );
      if (keyed)
        await query(
          "delete from app_role_permission where role_id = 'admin' and permission_key = 'resources.manage'",
        );
      await query("delete from work_time_entry where project_id = $1", [project]);
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    const open = async (page, ref, part) => {
      await page.goto(`${base}/projects?${ref}`);
      if (part) await openTab(page, part);
    };

    step(
      "hours are logged on a package, and what is left is proposed and not written",
      async () => {
        const { blas } = pages;
        await open(blas, `work=${CODE}-0002`);
        const hours = ui(blas, "work-time");
        const form = hours.getByRole("form", { name: "Apuntar horas" });
        await form.getByLabel("Cuánto").fill("2 h 30");
        await form.getByLabel("Nota (opcional)").fill("Primera mano");
        await press(form, "Apuntar");
        await hours.getByText("Primera mano").waitFor();
        const left = async () =>
          (
            await query("select remaining_minutes as n from work_package where id = $1", [
              ids.Pintura,
            ])
          )[0].n;
        assert.equal(await left(), 600, "nothing is written by itself");
        await press(hours, "Sí, quedan 7h 30m");
        await until(async () => (await left()) === 450);
        await shot(blas, "gente-1-horas");
      },
    );

    step("each one sees their own time, and says when they are away", async () => {
      const { blas } = pages;
      await open(blas, "", "Mi tiempo");
      await ui(blas, "my-time").waitFor();
      await ui(blas, "my-hours").getByText("Pintura").waitFor();
      const calendarForm = ui(blas, "work-calendar");
      await press(calendarForm, "Añadir periodo");
      await calendarForm.getByLabel("Desde").fill(day(1));
      await calendarForm.getByLabel("Hasta").fill(day(2));
      await press(calendarForm, "Guardar");
      await until(async () => {
        const [found] = await query(
          `select count(*)::int as n from work_calendar_exception x
           join work_calendar c on c.id = x.calendar_id where c.user_id = $1`,
          [people.blas.userId],
        );
        return found.n === 1;
      });
      await shot(blas, "gente-2-mi-tiempo");
      await open(blas, `project=${CODE}`);
      await blas
        .locator(`[data-ui="project-menu"], [data-ui="project-tabs"]`)
        .locator("visible=true")
        .first()
        .waitFor();
      assert.equal(
        await hasTab(blas, "Carga"),
        false,
        "the load of others is not for who works in it",
      );
    });

    step("who runs the project sees who has too much, and tries giving it to another", async () => {
      const { ana } = pages;
      await open(ana, `project=${CODE}`, "Carga");
      const load = ui(ana, "work-load");
      const row = (who) => load.getByRole("row", { name: new RegExp(`${who} ${stamp}`) });
      await row("Blas").locator("[data-over]").first().waitFor();
      assert.equal(await row("Carla").locator("[data-over]").count(), 0);
      await shot(ana, "gente-3-carga");
      await load.getByRole("combobox", { name: "Ver por" }).first().waitFor();
      await press(row("Blas"), `Blas ${stamp}`);
      const behind = ui(ana, "load-behind");
      await behind.getByText("Montaje").waitFor();
      await shot(ana, "gente-4-detras");
      const select = behind.getByRole("combobox", { name: `¿Y si ${CODE}-0001 lo hace…?` });
      await select.selectOption({ label: `Carla ${stamp}` });
      const trial = ui(ana, "load-what-if");
      await trial.waitFor();
      await row("Carla").locator("[data-over]").first().waitFor();
      await shot(ana, "gente-5-simulacion");
      const whose = async () =>
        (await query("select assignee_id as id from work_package where id = $1", [ids.Montaje]))[0]
          .id;
      assert.equal(await whose(), people.blas.userId, "nothing is written");
      await press(trial, "Guardar los cambios");
      await trial.waitFor({ state: "detached" });
      assert.equal(await whose(), people.carla.userId);
    });

    step("with the key, the people of all the organizations and their calendars", async () => {
      const { ana } = pages;
      await open(ana, "", "Carga");
      const load = ui(ana, "work-load");
      await load.getByLabel("Buscar a alguien").fill(stamp);
      const row = load.getByRole("row", { name: new RegExp(`Blas ${stamp}`) });
      await row.waitFor();
      await until(async () => (await load.getByRole("row").count()) === 4);
      await press(row, "Calendario");
      const dialog = ana.getByRole("dialog", { name: `Calendario de Blas ${stamp}` });
      assert.equal(await dialog.getByLabel("Desde", { exact: true }).inputValue(), day(1));
      await shot(ana, "gente-6-calendario");
      await ana.keyboard.press("Escape");
    });

    step("how far the project is, with its method", async () => {
      const { ana } = pages;
      await query(
        "update work_package set status_id = 'status-done', closed_at = $2 where id = $1",
        [ids.Entrega, Date.now()],
      );
      await open(ana, `project=${CODE}`);
      const progress = ui(ana, "project-progress");
      await progress.getByText("33 %").waitFor();
      await progress.getByText("por paquetes").waitFor();
      await openTab(ana, "Ajustes");
      const settings = ui(ana, "project-settings");
      await settings.getByRole("radio", { name: /^Por esfuerzo/ }).check();
      await press(settings, "Guardar cambios");
      await until(async () => {
        const [row] = await query("select progress_method as m from project where id = $1", [
          project,
        ]);
        return row.m === "effort";
      });
      await openTab(ana, "Resumen");
      await progress.getByText("3 de 3 paquetes tienen estimación").waitFor();
      await shot(ana, "gente-7-avance");
    });

    step("it fits a phone, and nothing failed on the way", async () => {
      const { ana, blas } = pages;
      for (const page of [ana, blas]) await page.setViewportSize({ width: 375, height: 800 });
      await open(ana, `project=${CODE}`, "Carga");
      await ui(ana, "work-load").getByRole("row").nth(1).waitFor();
      assert.ok(await fits(ana), "the load");
      await shot(ana, "gente-8-movil");
      await open(blas, "", "Mi tiempo");
      await ui(blas, "my-hours").getByText("Pintura").waitFor();
      assert.ok(await fits(blas), "one's own time");
      await shot(blas, "gente-9-movil");
      await open(blas, `work=${CODE}-0002`);
      await openPart(blas, "Plan y avance");
      await ui(blas, "work-time").waitFor();
      assert.ok(await fits(blas), "the hours");
      assert.deepEqual(errors, []);
    });
  });
