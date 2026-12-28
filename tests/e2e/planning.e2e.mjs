/**
 * The plan of a project in the window: the working calendar, what waits for what, what would move
 * and who may accept it, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/planning.e2e.mjs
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
  openPart,
  openTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `N${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`the plan (${engine})`, { concurrency: false }, () => {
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
    const fits = (page) =>
      page.evaluate(() => {
        const screen = document.querySelector('[data-ui="window-screen"]');
        return screen.scrollWidth <= screen.clientWidth;
      });

    /** The next Monday: whatever day it runs, its weeks are whole. */
    const monday = (weeks = 0) => {
      const at = new Date();
      at.setUTCDate(at.getUTCDate() + ((8 - at.getUTCDay()) % 7 || 7) + weeks * 7);
      return at;
    };
    const day = (more, weeks = 0) =>
      new Date(monday(weeks).getTime() + more * 86_400_000).toISOString().slice(0, 10);
    const dates = async (number) => {
      const [found] = await query(
        `select start_date::text as start, end_date::text as finish from work_package
         where project_id = $1 and number = $2`,
        [project, number],
      );
      return [found.start, found.finish];
    };
    /** The calendar of the installation as it was, to leave it as it was. */
    let calendar = null;

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      [calendar = null] = await query("select * from work_calendar where scope = 'instance'");
      await query("delete from work_calendar where scope = 'instance'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, start_date, created_at, updated_at)
         values ($1, $2, $3, 'project-active', $4, 0, 0)`,
        [project, org, `Obra ${stamp}`, day(0)],
      );
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        CODE,
        project,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type where id in ('task', 'milestone')`,
        [project],
      );
      for (const [who, role] of [
        ["ana", "direccion"],
        ["blas", "integrante"],
      ]) {
        people[who] = await member(`plan-${who}`);
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
      }
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.ana.userId,
      ]);
      const work = [
        ["Cimientos", "auto", 3],
        ["Paredes", "auto", 2],
        ["Tejado", "auto", 2],
        ["Permisos", "manual", null],
      ];
      for (const [index, [title, mode, days]] of work.entries())
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, schedule_mode,
             duration_days, position, author_id, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $6, $3::bigint, $7, $8, $8)`,
          [randomUUID(), project, index + 1, title, mode, days, people.ana.userId, Date.now()],
        );
      await query("update project set last_number = 4 where id = $1", [project]);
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
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    const preview = (page) => ui(page, "plan-preview");
    const planned = (page, number) =>
      ui(page, "plan").locator(`[data-planned="${CODE}-000${number}"]`);
    const open = async (page, number) => {
      await page.goto(`${base}/projects?work=${CODE}-000${number}`);
      // With no room for it beside the rest, it is a part of its own.
      if (page.viewportSize().width < 896) await openPart(page, "Plan y avance");
      await ui(page, "work-plan").waitFor();
    };
    const plan = async (page) => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await openTab(page, "Planificación");
      await ui(page, "plan").waitFor();
    };
    const wait = async (page, title, lag = "0") => {
      const part = ui(page, "work-plan");
      await press(part, "Añadir dependencia");
      await field(page, "Días después").fill(lag);
      await part.getByRole("textbox").or(part.getByRole("searchbox")).last().fill(title);
      await part.getByRole("button", { name: new RegExp(title) }).click();
    };

    step(
      "without a calendar it says so; one is proposed, and counts once it is saved",
      async () => {
        const { ana } = pages;
        await plan(ana);
        await ana.getByText("Las fechas escritas a mano se ven y valen.").waitFor();
        await shot(ana, "plan-1-sin-calendario");
        await ana.goto(`${base}/projects?tab=configuracion:calendario`);
        const part = ui(ana, "work-calendars");
        await part.getByText("Esto es una propuesta").waitFor();
        await press(part, "Añadir periodo");
        await field(part, "Desde").fill(day(2));
        await field(part, "Hasta").fill(day(2));
        await field(part, "Nombre").last().fill("Fiesta del barrio");
        await shot(ana, "plan-2-calendario");
        await press(part, "Guardar esta propuesta");
        await part.getByText("Guardado el").waitFor();
        const [saved] = await query("select week from work_calendar where scope = 'instance'");
        assert.equal(saved.week.filter((hours) => hours.length).length, 5);
      },
    );

    step("one waits for another: what moves is seen before, and then it moves", async () => {
      const { ana } = pages;
      await open(ana, 2);
      await wait(ana, "Cimientos");
      await preview(ana).locator(`[data-moves="${CODE}-0002"]`).waitFor();
      assert.deepEqual(await dates(2), [null, null], "nothing is written yet");
      await shot(ana, "plan-3-previa");
      await press(preview(ana), "Mover las fechas");
      await preview(ana).waitFor({ state: "detached" });
      // Wednesday is a holiday: three days are Monday, Tuesday and Thursday.
      await until(async () => (await dates(1))[1] === day(3));
      assert.deepEqual(await dates(2), [day(4), day(7)]);
      await ui(ana, "work-plan").getByText("Empieza cuando la otra termina").waitFor();
      await open(ana, 3);
      await wait(ana, "Paredes", "1");
      await press(preview(ana), "Mover las fechas");
      await until(async () => (await dates(3))[0] === day(9));
      await shot(ana, "plan-4-dependencias");
    });

    step("a circle is refused, and says which", async () => {
      const { ana } = pages;
      await open(ana, 1);
      await wait(ana, "Tejado");
      await ana.getByText("cierran un círculo").waitFor();
      await ana.getByText(new RegExp(`${CODE}-000\\d → .*${CODE}-000\\d`)).waitFor();
      await shot(ana, "plan-5-circulo");
    });

    step("who works in it sees what would move, and cannot accept it", async () => {
      const { blas } = pages;
      await open(blas, 1);
      const days = field(blas, "Duración en días");
      await days.fill("5");
      await days.press("Enter");
      await preview(blas).getByText("solo puede aceptarlo quien dirige el proyecto").waitFor();
      assert.equal(
        await preview(blas).getByRole("button", { name: "Mover las fechas" }).count(),
        0,
      );
      await shot(blas, "plan-6-blas");
      await press(preview(blas), "Cerrar");
      assert.deepEqual(await dates(1), [day(0), day(3)]);
    });

    step(
      "the plan: critical ones, a new holiday that asks for a review, and planning again",
      async () => {
        const { ana } = pages;
        await plan(ana);
        assert.match(await planned(ana, 3).innerText(), /Crítico/);
        await shot(ana, "plan-7-plan");
        await openTab(ana, "Ajustes");
        const part = ui(ana, "project-calendar");
        await press(part, "Añadir periodo");
        await field(part, "Desde").fill(day(0));
        await field(part, "Hasta").fill(day(0));
        await press(part, "Guardar");
        await part.getByText("Guardado el").waitFor();
        assert.deepEqual(await dates(1), [day(0), day(3)], "a holiday moves nothing by itself");
        await openTab(ana, "Planificación");
        await ana.getByText("El calendario laboral cambió").waitFor();
        await press(ui(ana, "plan"), "Planificar de nuevo");
        await press(preview(ana), "Mover las fechas");
        await until(async () => (await dates(1))[1] === day(4));
        assert.equal((await dates(1))[0], day(1));
        await ana.getByText("El calendario laboral cambió").waitFor({ state: "detached" });
        await press(ui(ana, "plan"), "Mover lo que queda…");
        await field(ana, "Desde el día").fill(day(0, 2));
        await ana.getByRole("button", { name: "Ver cómo queda", exact: true }).click();
        await press(preview(ana), "Mover las fechas");
        await until(async () => (await dates(1))[0] === day(0, 2));
        await ana.getByText("Lo que queda se planificó desde").waitFor();
        await ana.getByText("Hay fechas que ya no son").waitFor({ state: "detached" });
      },
    );

    step("a change in one window is seen in the other", async () => {
      const { ana, blas } = pages;
      await plan(blas);
      await planned(blas, 4).getByText("Sin fechas").waitFor();
      await open(ana, 4);
      await field(ana, "Termina").fill(day(4));
      await field(ana, "Termina").press("Enter");
      await planned(blas, 4).getByText("Sin fechas").waitFor({ state: "detached" });
    });

    step("it fits a phone, and nothing failed on the way", async () => {
      const { ana } = pages;
      await ana.setViewportSize({ width: 375, height: 800 });
      for (const [go, title] of [
        [() => plan(ana), "plan-8-movil"],
        [() => open(ana, 2), "plan-9-movil-paquete"],
      ]) {
        await go();
        assert.ok(await fits(ana), title);
        await shot(ana, title);
      }
      await ana.goto(`${base}/projects?tab=configuracion:calendario`);
      await ui(ana, "work-calendars").scrollIntoViewIfNeeded();
      assert.ok(await fits(ana), "calendar");
      await shot(ana, "plan-10-movil-calendario");
      assert.deepEqual(errors, []);
    });
  });
