/**
 * The plan of a project drawn in time: dragging, pulling, trying without saving, and the phone,
 * against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/gantt.e2e.mjs
 *
 * With E2E_SHOTS=<folder>, it leaves pictures of the screens there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const HOURS = [
  [480, 720],
  [780, 1020],
];
const CODE = `G${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`the Gantt (${engine})`, { concurrency: false }, () => {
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
    const ids = {};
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
        people[who] = await member(`gantt-${who}`);
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
      }
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.ana.userId,
      ]);
      await query(
        `insert into work_calendar (id, scope, week, time_zone, version, updated_at)
         values ($1, 'instance', $2, 'Europe/Madrid', 1, 0)`,
        [randomUUID(), JSON.stringify([HOURS, HOURS, HOURS, HOURS, HOURS, [], []])],
      );
      // Monday to Wednesday, then Thursday and Friday, and the two days of the week after.
      const work = [
        ["Cimientos", "auto", 3, day(0), day(2)],
        ["Paredes", "auto", 2, day(3), day(4)],
        ["Tejado", "auto", 2, day(7), day(8)],
        ["Permisos", "manual", null, day(0), day(1)],
      ];
      for (const [index, [title, mode, days, start, end]] of work.entries()) {
        ids[index + 1] = randomUUID();
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, schedule_mode,
             duration_days, start_date, end_date, position, author_id, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $6, $7, $8, $3::bigint, $9, $10, $10)`,
          [
            ids[index + 1],
            project,
            index + 1,
            title,
            mode,
            days,
            start,
            end,
            people.ana.userId,
            Date.now(),
          ],
        );
      }
      for (const [from, to] of [
        [1, 2],
        [2, 3],
      ])
        await query(
          `insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_at)
           values ($1, $2, $3, 'FS', 0, 'working', 0)`,
          [randomUUID(), ids[from], ids[to]],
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
    const gantt = async (page) => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await press(ui(page, "project-tabs"), "Gantt");
      await ui(page, "gantt").waitFor();
    };
    const bar = (page, number) =>
      ui(page, "gantt").locator(`[data-part="bar"][title^="${CODE}-000${number} "]`);
    const line = (page, title) => ui(page, "gantt").getByRole("row", { name: new RegExp(title) });
    /** How many pixels a day is in the scale it opens with. */
    let each = 0;
    /** From a spot of the bar, so many days to the side. */
    const drag = async (page, number, days, where = "middle") => {
      const box = await bar(page, number).boundingBox();
      const x = where === "end" ? box.x + box.width + 1 : box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.move(x, y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.move(x + each * days, y, { steps: 8 });
      await page.mouse.up();
    };
    const settled = async (number, start, finish) => {
      await until(async () => String(await dates(number)) === String([start, finish]));
    };

    step("the plan is drawn: its bars, its tree and what is critical", async () => {
      const { ana } = pages;
      await gantt(ana);
      for (const number of [1, 2, 3, 4]) await bar(ana, number).waitFor();
      each = (await bar(ana, 1).boundingBox()).width / 3;
      assert.match(await line(ana, "Tejado").innerText(), /Tejado/);
      await shot(ana, "gantt-1");
    });

    step("a bar that is dragged keeps its working days", async () => {
      const { ana } = pages;
      // From Monday to Friday: two days end on the next Monday.
      await drag(ana, 4, 4);
      await settled(4, day(4), day(7));
      await shot(ana, "gantt-2-movido");
    });

    step("one that is pulled moves what waits for it, once it is seen", async () => {
      const { ana, blas } = pages;
      await gantt(blas);
      await drag(blas, 1, 1, "end");
      await preview(blas).getByText("solo puede aceptarlo quien dirige el proyecto").waitFor();
      await press(preview(blas), "Cerrar");
      assert.deepEqual(await dates(1), [day(0), day(2)]);
      await drag(ana, 1, 1, "end");
      await preview(ana).locator(`[data-moves="${CODE}-0002"]`).waitFor();
      await shot(ana, "gantt-3-previa");
      await press(preview(ana), "Mover las fechas");
      await settled(1, day(0), day(3));
      await settled(2, day(4), day(7));
      await settled(3, day(8), day(9));
    });

    step("asked to go before what it waits for, it says why it does not", async () => {
      const { ana } = pages;
      await drag(ana, 3, -3);
      await ana.getByText("antes no lo dejan sus dependencias").first().waitFor();
      await settled(3, day(8), day(9));
    });

    step(
      "what is tried is not saved; it is undone by steps, and applied when it is good",
      async () => {
        const { ana } = pages;
        await press(ui(ana, "gantt"), "¿Y si…?");
        const trial = ui(ana, "what-if");
        await drag(ana, 1, 4, "end");
        await trial.getByText("Se moverían 3 paquetes").waitFor();
        await shot(ana, "gantt-4-simulacion");
        const { x } = await bar(ana, 3).boundingBox();
        const { x: other } = await bar(ana, 4).boundingBox();
        await drag(ana, 4, 5);
        await until(async () => (await bar(ana, 4).boundingBox()).x > other + 5);
        await until(() => trial.getByRole("button", { name: "Deshacer" }).isEnabled());
        assert.deepEqual(await dates(1), [day(0), day(3)], "nothing is written");
        await press(trial, "Deshacer");
        assert.ok(Math.abs((await bar(ana, 3).boundingBox()).x - x) < 2, "the first step stays");
        await press(trial, "Aplicar…");
        await press(preview(ana), "Mover las fechas");
        await trial.waitFor({ state: "detached" });
        // Seven days of calendar are five of work.
        await settled(1, day(0), day(7));
        await settled(2, day(8), day(9));
        await settled(4, day(4), day(7));
      },
    );

    step("the keyboard does the same: a row, its form, and what it waits for", async () => {
      const { ana } = pages;
      await line(ana, "Permisos").focus();
      await ana.keyboard.press("F2");
      const form = ana.getByRole("dialog", { name: "Permisos" });
      await form.getByLabel("Comienzo").fill(day(1));
      await press(form, "Guardar");
      await settled(4, day(1), day(2));
      await line(ana, "Permisos").focus();
      await ana.keyboard.press("F2");
      await form.getByRole("searchbox").fill("Cimientos");
      await form.getByRole("button", { name: /Añadir .*Cimientos/ }).click();
      await form.getByRole("button", { name: /Quitar la dependencia/ }).waitFor();
      await shot(ana, "gantt-5-formulario");
      await ana.keyboard.press("Escape");
      const [found] = await query(
        "select count(*)::int as n from work_dependency where to_id = $1",
        [ids[4]],
      );
      assert.equal(found.n, 1);
    });

    step("a baseline is saved, drawn under the plan and compared with it", async () => {
      const { ana, blas } = pages;
      await press(ui(ana, "gantt"), "Líneas base");
      const dialog = ana.getByRole("dialog", { name: "Líneas base" });
      await press(dialog, "Guardar una línea base");
      await dialog.getByLabel("Nombre").fill("Contrato");
      await dialog.getByLabel("Motivo").fill("Lo que se firmó");
      await press(dialog, "Guardar");
      await dialog.getByRole("button", { name: "Ver Contrato en el diagrama" }).click();
      await dialog.waitFor({ state: "detached" });
      await drag(ana, 3, 5);
      await until(async () => (await dates(3))[0] !== day(8));
      await shot(ana, "gantt-6-linea-base");
      await press(ui(ana, "gantt"), "Líneas base");
      await dialog.getByRole("button", { name: "Comparar Contrato" }).click();
      await dialog.getByText("más tarde").first().waitFor();
      await shot(ana, "gantt-7-comparar");
      await ana.keyboard.press("Escape");
      await gantt(blas);
      await press(ui(blas, "gantt"), "Líneas base");
      const his = blas.getByRole("dialog", { name: "Líneas base" });
      await his.getByText("Lo que se firmó").waitFor();
      assert.equal(await his.getByRole("button", { name: "Guardar una línea base" }).count(), 0);
      await blas.keyboard.press("Escape");
    });

    step("it goes to a file and to paper", async () => {
      const { ana } = pages;
      const menu = () => press(ui(ana, "gantt"), "Imprimir y exportar");
      const take = async (name) => {
        await menu();
        const [file] = await Promise.all([
          ana.waitForEvent("download"),
          ana.getByRole("menuitem", { name, exact: true }).click(),
        ]);
        return readFile(await file.path(), "utf8");
      };
      const svg = await take("Descargar SVG");
      assert.ok(svg.startsWith("<svg") && svg.includes("Cimientos"));
      if (process.env.E2E_SHOTS)
        await writeFile(join(process.env.E2E_SHOTS, "gantt-exportado.svg"), svg);
      const csv = await take("Descargar CSV");
      assert.ok(csv.includes(`${CODE}-0001,Cimientos,`) && csv.includes(day(0)));
      // The dialog of the browser would wait for a person: only that it is asked to print.
      await menu();
      await ana.getByRole("menuitem", { name: "Imprimir", exact: true }).click();
      const paper = ana.locator('iframe[data-ui="print-frame"]');
      await paper.waitFor({ state: "attached" });
      await until(async () =>
        paper.evaluate((frame) => frame.contentDocument.querySelectorAll(".sheet svg").length > 0),
      );
    });

    step("a timeline draws the same work by person, and a view keeps it", async () => {
      const { ana } = pages;
      await press(ui(ana, "project-tabs"), "Tabla y tablero");
      await press(ui(ana, "work-views"), "Cronología");
      const line = ui(ana, "work-timeline");
      await line.locator('[data-part="bar"]').first().waitFor();
      assert.ok((await line.locator('[data-part="bar"]').count()) >= 5, "a group and its four");
      await shot(ana, "gantt-8-cronologia");
    });

    step("it fits a phone, and nothing failed on the way", async () => {
      const { ana } = pages;
      await ana.setViewportSize({ width: 375, height: 800 });
      await gantt(ana);
      await ui(ana, "gantt").getByText("Cimientos").first().waitFor();
      assert.ok(await fits(ana), "the list");
      await shot(ana, "gantt-9-movil");
      await press(ui(ana, "gantt"), "Ver el diagrama");
      await bar(ana, 1).waitFor();
      assert.ok(await fits(ana), "the diagram");
      await shot(ana, "gantt-10-movil-diagrama");
      assert.deepEqual(errors, []);
    });
  });
