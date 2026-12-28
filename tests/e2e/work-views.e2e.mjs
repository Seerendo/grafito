/**
 * The views of the work in the window: my tasks, the table, the board and the saved views, against
 * the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/work-views.e2e.mjs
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
  openView,
  workMenu,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `V${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`views of the work (${engine})`, { concurrency: false }, () => {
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
        people[who] = await member(`vis-${who}`);
        people[who].login = people[who].email.split("@")[0];
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
      }
      const day = (more) => new Date(Date.now() + more * 86_400_000).toISOString().slice(0, 10);
      const work = [
        ["Preparar la sala", people.blas.userId, day(-3), "priority-high"],
        ["Pedir los equipos", people.blas.userId, day(1), null],
        ["Instalar el servidor", people.ana.userId, day(20), "priority-high"],
        ["Escribir el manual", null, null, null],
      ];
      for (const [index, [title, who, end, priority]] of work.entries())
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, assignee_id,
             end_date, priority_id, position, author_id, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $5, $6, $7, $3::bigint, $8, $9, $9)`,
          [
            randomUUID(),
            project,
            index + 1,
            title,
            who,
            end,
            priority,
            people.ana.userId,
            Date.now(),
          ],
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
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    const titles = (page) =>
      ui(page, "work-table").locator('[data-column="title"]').allInnerTexts();
    const cards = (page, column) =>
      ui(page, "work-board").locator(`[data-column="${column}"] [data-work]`);

    step("my tasks: each count opens the list it counts", async () => {
      const { blas } = pages;
      await blas.goto(`${base}/projects`);
      await openTab(blas, "Mis tareas");
      const mine = ui(blas, "my-work");
      await mine.locator('[data-list="assigned"]:has-text("2")').waitFor();
      await until(async () => (await titles(blas)).length === 2, "the two of Blas");
      await mine.locator('[data-moment="late"]:has-text("1")').click();
      await until(async () => (await titles(blas)).join().includes("Preparar"), "the late one");
      assert.equal((await titles(blas)).length, 1);
      await shot(blas, "mis-tareas");
      await blas.setViewportSize({ width: 375, height: 760 });
      await until(() => fits(blas), "it fits a phone");
      await shot(blas, "mis-tareas-movil");
      await blas.setViewportSize({ width: 1280, height: 800 });
    });

    step(
      "the summary of a project opens what it counts, and a cell changes in its place",
      async () => {
        const { blas } = pages;
        await blas.goto(`${base}/projects?project=${CODE}`);
        const counts = ui(blas, "work-counts");
        await counts.locator('[data-count="nobody"]:has-text("1")').waitFor();
        await shot(blas, "resumen-cuentas");
        await counts.locator('[data-count="nobody"]').click();
        await until(
          async () => (await titles(blas)).join().includes("manual"),
          "the one of nobody",
        );
        await press(ui(blas, "work-views"), "Quitar los filtros");
        await until(async () => (await titles(blas)).length === 4, "all four");
        const line = ui(blas, "work-table").locator(`[data-work="${CODE}-0004"]`);
        await line.locator('[data-column="priorityId"] button').click();
        await blas
          .getByRole("listbox", { name: "Prioridad" })
          .getByText("Alta", { exact: true })
          .click();
        await until(async () => (await row(4)).priority_id === "priority-high", "the priority");
        await line.getByRole("button", { name: /^Cambiar el título de/ }).click();
        await line.getByLabel("Título", { exact: true }).fill("Escribir el manual de uso");
        await line.getByLabel("Título", { exact: true }).press("Enter");
        await until(async () => (await row(4)).title === "Escribir el manual de uso", "the title");
        await line.getByText("Escribir el manual de uso").waitFor();
        await shot(blas, "tabla");
      },
    );

    step("several at once", async () => {
      const { blas } = pages;
      const table = ui(blas, "work-table");
      for (const number of [2, 4]) await table.getByLabel(`Elegir ${CODE}-000${number}`).check();
      const bar = ui(blas, "work-many");
      await bar.getByText("Elegidos: 2").waitFor();
      await bar.getByLabel("Qué cambiar").selectOption({ label: "Asignado" });
      await bar.getByLabel("Valor").selectOption({ label: "Yo" });
      await shot(blas, "varios");
      await press(bar, "Cambiar");
      await until(async () => (await row(4)).assignee_id === people.blas.userId, "both are his");
      await bar.waitFor({ state: "detached" });
    });

    step("who only reads has nothing to change with", async () => {
      const { carla } = pages;
      await carla.goto(`${base}/projects?project=${CODE}&tab=vistas`);
      await until(async () => (await titles(carla)).length === 4, "she sees them");
      assert.equal(await ui(carla, "work-table").getByRole("checkbox").count(), 0);
      assert.equal(await carla.getByRole("button", { name: /^Cambiar/ }).count(), 0);
      await press(ui(carla, "work-views"), "Tablero");
      await cards(carla, "status-new").first().waitFor();
      assert.equal(await carla.getByRole("button", { name: /^Mover / }).count(), 0);
    });

    step("the board: dragged to another state, by its menu, and to another place", async () => {
      const { ana, blas } = pages;
      await ana.goto(`${base}/projects?project=${CODE}&tab=vistas`);
      await press(ui(ana, "work-views"), "Tablero");
      await until(async () => (await cards(ana, "status-new").count()) === 4, "all are new");
      const board = ui(ana, "work-board");
      const doing = board.locator('[data-column="status-doing"]');
      await cards(ana, "status-new").first().dragTo(doing.locator("ul"));
      await until(async () => (await row(1)).status_id === "status-doing", "it is being done");
      await cards(ana, "status-doing").first().waitFor();
      await ana.getByRole("button", { name: `Mover ${CODE}-0002` }).click();
      await ana.getByRole("menuitem", { name: /En curso$/ }).click();
      await until(async () => (await row(2)).status_id === "status-doing", "by its menu too");
      await until(async () => (await cards(ana, "status-doing").count()) === 2, "both are there");
      const before = (await row(4)).version;
      await cards(ana, "status-new")
        .nth(1)
        .dragTo(cards(ana, "status-new").first(), {
          targetPosition: { x: 40, y: 4 },
        });
      await until(async () => (await row(4)).position < (await row(3)).position, "its place");
      assert.equal((await row(4)).version, before, "a place is no change of the package");
      await shot(ana, "tablero");
      // The other window hears of it.
      await blas.goto(`${base}/projects?project=${CODE}&tab=vistas`);
      await until(async () => (await titles(blas)).length === 4, "the table of Blas");
      await ui(blas, "work-table").getByText("En curso").first().waitFor();
      await ana.setViewportSize({ width: 375, height: 760 });
      await until(() => fits(ana), "it fits a phone");
      await shot(ana, "tablero-movil");
      await ana.setViewportSize({ width: 1280, height: 800 });
    });

    step("a board saved for everybody, with a column that takes no more", async () => {
      const { ana, blas } = pages;
      await ana.getByRole("button", { name: "Límite de En curso" }).click();
      const limit = ui(ana, "work-limit");
      await field(limit, "Paquetes como mucho (vacío: sin límite)").fill("2");
      await field(limit, "Si se pasa").selectOption("hard");
      await shot(ana, "limite");
      await press(limit, "Aplicar");
      await workMenu(ana, "Guardar vista");
      const save = ui(ana, "work-save-view");
      await field(save, "Nombre").fill("Tablero del equipo");
      await field(save, "Para quién").selectOption("all");
      await press(save, "Guardar");
      await ana.getByText("Vista guardada").locator("visible=true").first().waitFor();
      await blas.reload();
      await blas.goto(`${base}/projects?project=${CODE}&tab=vistas`);
      await openView(blas, "Tablero del equipo");
      await until(async () => (await cards(blas, "status-doing").count()) === 2, "the same board");
      await cards(blas, "status-new")
        .first()
        .dragTo(ui(blas, "work-board").locator('[data-column="status-doing"] ul'));
      await blas.getByText("Esa columna está llena: saca algo antes.").waitFor();
      assert.equal((await row(4)).status_id, "status-new");
      await shot(blas, "columna-llena");
    });

    step("filters, groups and a file", async () => {
      const { blas } = pages;
      await press(ui(blas, "work-views"), "Tabla");
      await press(ui(blas, "work-views"), "Filtros");
      const form = ui(blas, "work-filters");
      await form.getByLabel("Campo").selectOption({ label: "Asignado" });
      await form.getByLabel("Valor").selectOption({ label: "Yo" });
      await shot(blas, "filtros");
      await press(ui(blas, "dialog-actions"), "Aplicar");
      await until(async () => (await titles(blas)).length === 3, "only his");
      await ui(blas, "work-views").getByLabel("Agrupar por").selectOption({ label: "Prioridad" });
      await until(
        async () =>
          (await ui(blas, "work-table").locator('th[scope="colgroup"]').allInnerTexts())
            .join()
            .startsWith("Alta 2"),
        "how many of each",
      );
      await shot(blas, "tabla-grupos");
      const [download] = await Promise.all([
        blas.waitForEvent("download"),
        workMenu(blas, "Datos en CSV"),
      ]);
      const { readFile } = await import("node:fs/promises");
      const file = await readFile(await download.path(), "utf8");
      assert.match(file, /Referencia,Título,Tipo,Estado/);
      assert.equal(file.trim().split("\r\n").length, 4);
      assert.match(file, /Preparar la sala/);
      const [report] = await Promise.all([
        blas.waitForEvent("download"),
        workMenu(blas, "Informe en XLSX"),
      ]);
      assert.match(report.suggestedFilename(), /^Informe de .+\.xlsx$/);
      const { openZip } = await import("../../src/server/imports/zip.ts");
      const { readXlsx } = await import("../../src/domain/imports/sheet.ts");
      const { rows } = readXlsx(openZip(new Uint8Array(await readFile(await report.path()))));
      const first = rows.map((row) => String(row[0] ?? ""));
      assert.equal(first.at(-1), "Total (3)");
      assert.ok(first.filter((text) => /\(\d+\)$/.test(text)).length > 1, "its groups");
    });

    test("no errors on the pages", () => assert.deepEqual(errors, []));
  });
