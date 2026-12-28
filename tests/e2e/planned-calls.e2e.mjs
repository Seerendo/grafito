/**
 * Video calls for a day and an hour, from a package, a project, the calls and the calendar, with
 * two people at once, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/planned-calls.e2e.mjs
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
const CODE = `V${stamp.slice(-6).toUpperCase()}`;
const FAST = 15_000;

for (const engine of engines)
  describe(`planned video calls (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    const NAME = `Repaso ${stamp}`;
    let broken = false;
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        await run();
        broken = false;
      });
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    const ui = (page, name) => page.locator(`[data-ui="${name}"]`);
    const press = (at, name) => at.getByRole("button", { name, exact: true }).click();
    const plan = async () =>
      (await query("select * from call_plan where name = $1 order by created_at desc", [NAME]))[0];
    const told = async (who, kind) =>
      until(
        async () =>
          (
            await query("select title from notice where user_id = $1 and kind = $2", [
              people[who].userId,
              kind,
            ])
          )[0],
        `${who}: ${kind}`,
        FAST,
      );
    /** The day and the hour of a moment where the browser is. */
    const clockOf = (page, moment) =>
      page.evaluate((at) => {
        const two = (value) => String(value).padStart(2, "0");
        const day = new Date(at);
        return [
          `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`,
          `${two(day.getHours())}:${two(day.getMinutes())}`,
        ];
      }, moment);
    const fits = (page) =>
      page.evaluate(() => {
        const screen = document.querySelector('[data-ui="window-screen"]');
        return screen.scrollWidth <= screen.clientWidth;
      });

    before(async () => {
      browser = await playwright.chromium.launch({
        args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        ...(engine === "chrome" ? { channel: "chrome" } : {}),
      });
      await query(
        "update app_plugin set enabled = true where id in ('proyectos', 'videollamadas')",
      );
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Obras ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 0, 0)`,
        [project, org, `Puente ${stamp}`],
      );
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        CODE,
        project,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type`,
        [project],
      );
      for (const [who, role] of [
        ["ana", "direccion"],
        ["blas", "integrante"],
      ]) {
        people[who] = await member(`plan-${who}`);
        people[who].name = `${who} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [
          people[who].name,
          people[who].userId,
        ]);
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
        const { page } = await signIn(browser, people[who]);
        page.setDefaultTimeout(FAST);
        page.on("pageerror", (error) => errors.push(`${who}: ${error.message}`));
        pages[who] = page;
      }
      // The switch is kept for some seconds in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await browser?.close();
      await query("delete from call_plan where host_id = $1", [people.ana?.userId]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
    });

    step(
      "from a package: with its people and itself chosen, and those invited are told",
      async () => {
        const { ana, blas } = pages;
        await ana.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
        await ana.getByRole("button", { name: "Nuevo paquete" }).first().click();
        const making = ana.getByRole("dialog");
        await making.getByLabel("Título").first().fill("Pilares");
        await making.getByRole("button", { name: "Crear", exact: true }).click();
        await ui(ana, "work-title").getByText("Pilares").waitFor();
        await query("update work_package set assignee_id = $1 where project_id = $2", [
          people.blas.userId,
          project,
        ]);
        await ana.goto(`${base}/projects?work=${CODE}-0001`);
        await ui(ana, "work-title").getByText("Pilares").waitFor();
        await ana.getByRole("button", { name: "Más acciones" }).click();
        await ana.getByRole("menuitem", { name: "Agendar una videollamada" }).click();
        const form = ui(ana, "plan-form");
        assert.equal(await form.getByLabel("Nombre").inputValue(), `${CODE}-0001 Pilares`);
        await form.getByLabel("Nombre").fill(NAME);
        await form.getByText(people.blas.name).first().waitFor();
        await ui(ana, "plan-packages").getByText(`${CODE}-0001`).waitFor();
        await form.getByLabel("Descripción").fill(`Ver los **pilares** de ${CODE}-0001`);
        await form.getByLabel("Duración").selectOption("60");
        await shot(ana, "llamada-agendar");
        await press(ana.getByRole("dialog"), "Agendar");
        await form.waitFor({ state: "detached" });
        await openPart(ana, "Videollamadas");
        await ui(ana, "work-calls").getByText(NAME).waitFor();
        const made = await plan();
        assert.equal(Number(made.end_at) - Number(made.start_at), 3_600_000);
        assert.equal(made.project_id, project);
        assert.equal((await told("blas", "call-planned")).title, NAME);
        await blas.getByText(`te convoca a la videollamada «${NAME}»`).first().waitFor();
      },
    );

    step("each one sees it in the calendar, and says whether they will come", async () => {
      const { ana, blas } = pages;
      const [date] = await clockOf(ana, Number((await plan()).start_at));
      for (const [who, page] of [
        ["ana", ana],
        ["blas", blas],
      ]) {
        await page.goto(`${base}/calendar?view=day&date=${date}`);
        await page.getByText(NAME).first().click();
        const card = ui(page, "plan-card");
        await card.getByText(`Puente ${stamp} · ${CODE}-0001`).waitFor();
        await shot(page, `llamada-calendario-${who}`);
        if (who === "blas") {
          await press(card, "Asistiré");
          await until(
            async () =>
              (
                await query("select answer from call_plan_person where plan_id = $1", [
                  (await plan()).id,
                ])
              )[0].answer === "yes",
            "the answer",
            FAST,
          );
          await page.keyboard.press("Escape");
        } else {
          await press(card, "Ver la videollamada");
          await ui(page, "call-plan").getByText(NAME).first().waitFor();
        }
      }
      // Turned off, it leaves the calendar.
      const toggle = ui(blas, "calls-calendar").getByRole("checkbox");
      if (!(await toggle.count())) await blas.getByRole("button", { name: /calendarios/i }).click();
      await toggle.uncheck();
      await blas.getByText(NAME).first().waitFor({ state: "detached" });
      await toggle.check();
      await blas.getByText(NAME).first().waitFor();
    });

    step("its page says what it is about, and opens the work", async () => {
      const { ana } = pages;
      const page = ui(ana, "call-plan");
      await page.locator("strong").getByText("pilares").waitFor();
      await ui(ana, "plan-work").getByText("Pilares").waitFor();
      await ui(ana, "plan-people").getByText(people.blas.name).waitFor();
      await shot(ana, "llamada-pagina");
      assert.ok(await fits(ana));
    });

    step("moved to another hour, they are told", async () => {
      const { ana } = pages;
      await press(ui(ana, "call-plan"), "Editar");
      const form = ui(ana, "plan-form");
      const [date, hour] = await clockOf(ana, Date.now() + 5 * 60_000);
      await form.getByLabel("Fecha").fill(date);
      await form.locator('input[type="time"]').fill(hour);
      await press(ana.getByRole("dialog"), "Guardar");
      await form.waitFor({ state: "detached" });
      await told("blas", "call-moved");
    });

    step("near its hour they are reminded, and enter without knocking", async () => {
      const { ana, blas } = pages;
      await until(
        async () =>
          (
            await query("select user_id from notice where kind = 'call-soon' and title = $1", [
              NAME,
            ])
          ).length === 2,
        "both reminded",
        60_000,
      );
      await press(ui(ana, "call-plan"), "Entrar");
      await ui(ana, "call-before").waitFor();
      await press(ui(ana, "call-before"), "Entrar ahora");
      await ui(ana, "call-room").waitFor();
      // Not a call that rings: they were told already.
      assert.equal(await ui(blas, "call-ringing").count(), 0);
      await blas.goto(`${base}/calls?plan=${(await plan()).id}`);
      await press(ui(blas, "call-plan"), "Entrar");
      await press(ui(blas, "call-before"), "Entrar ahora");
      await ui(blas, "call-room").waitFor();
      await until(async () => (await ui(ana, "call-tile").count()) === 2, "both inside", FAST);
      await shot(ana, "llamada-dentro");
      await ana
        .getByRole("button", { name: /Colgar|Salir/ })
        .first()
        .click();
      await blas
        .getByRole("button", { name: /Colgar|Salir/ })
        .first()
        .click();
    });

    step("in its project and in the calls, and cancelled it goes from everywhere", async () => {
      const { ana, blas } = pages;
      await blas.goto(`${base}/projects?project=${CODE}&tab=videollamadas`);
      const list = ui(blas, "project-calls");
      await list.locator(`[data-plan="${NAME}"]`).waitFor();
      await shot(blas, "llamada-proyecto");
      await blas.setViewportSize({ width: 382, height: 800 });
      assert.ok(await fits(blas));
      await press(list, "Agendar videollamada");
      const form = ui(blas, "plan-form");
      await form.getByText("Convocar a todo el proyecto").click();
      await form.getByText(people.ana.name).first().waitFor();
      await shot(blas, "llamada-agendar-movil");
      await press(blas.getByRole("dialog"), "Cancelar");
      await ana.goto(`${base}/calls`);
      await ui(ana, "calls-planned").getByText(NAME).waitFor();
      await shot(ana, "llamada-lista");
      await ana.goto(`${base}/calls?plan=${(await plan()).id}`);
      await press(ui(ana, "call-plan"), "Cancelar la videollamada");
      await press(ana.getByRole("dialog"), "Cancelar la videollamada");
      await told("blas", "call-off");
      await ui(ana, "calls-lobby").waitFor();
      await until(
        async () => !(await list.locator(`[data-plan="${NAME}"]`).count()),
        "gone",
        70_000,
      );
    });

    test("no page failed", () => assert.deepEqual(errors, []));
  });
