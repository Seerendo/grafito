/**
 * The work packages in the window, with two people at once, against the local test stack (project
 * grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/packages.e2e.mjs
 *
 * With E2E_SHOTS=<folder>, it leaves pictures of the screens there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `K${stamp.slice(-6).toUpperCase()}`;
const FAST = 12_000;

for (const engine of engines)
  describe(`work packages (${engine})`, { concurrency: false }, () => {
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
        await run();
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
    const list = (page) => page.locator('[data-ui="work-views"]');
    const title = (page) => page.locator('[data-ui="work-title"]');
    /** What is said and what happened are in a part of their own. */
    const part = (page, name) =>
      page.locator('[data-ui="work-parts"]').getByRole("button", { name }).click();
    const row = async (ref) => {
      const [found] = await query(
        `select w.* from work_package w join project_code c on c.project_id = w.project_id
         where c.code = $1 and w.number = $2`,
        [ref.split("-")[0], Number(ref.split("-")[1])],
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
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Taller ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 0, 0)`,
        [project, org, `Obra ${stamp}`],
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
        ["carla", "lectura"],
      ]) {
        people[who] = await member(`paq-${who}`);
        people[who].login = people[who].email.split("@")[0];
        await query(
          `insert into project_member (id, project_id, role_id, user_id, added_at)
           values ($1, $2, $3, $4, 0)`,
          [randomUUID(), project, role, people[who].userId],
        );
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

    step("make one, and one inside it", async () => {
      const { ana, carla } = pages;
      await ana.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await ana.getByRole("button", { name: "Nuevo paquete" }).click();
      const form = ana.getByRole("dialog");
      await field(form, "Tipo").selectOption({ label: "Fase" });
      await field(form, "Título").fill("Cimientos");
      await shot(ana, "paquete-nuevo");
      await form.getByRole("button", { name: "Crear", exact: true }).click();
      await title(ana).getByText("Cimientos").waitFor();
      await ana.getByRole("button", { name: "Añadir", exact: true }).first().click();
      await field(form, "Título").fill("Excavar");
      await form.getByRole("button", { name: "Crear", exact: true }).click();
      await title(ana).getByText("Excavar").waitFor();

      await carla.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await list(carla).locator(`[data-work="${CODE}-0002"]`).waitFor();
      assert.equal(await carla.getByRole("button", { name: "Nuevo paquete" }).count(), 0);
      await shot(carla, "paquetes-lista");
    });

    step("two people on one: each sees what the other changes, and nobody undoes it", async () => {
      const { ana, blas, carla } = pages;
      await blas.goto(`${base}/projects?work=${CODE}-0002`);
      await title(blas).waitFor();
      await field(ana, "Asignado").selectOption({ label: people.blas.login });
      await until(async () => (await row(`${CODE}-0002`)).assignee_id, "assigned", FAST);
      // Without touching anything: the change arrives by itself.
      await blas.waitForFunction(
        (id) => [...document.querySelectorAll("select")].some((one) => one.value === id),
        people.blas.userId,
        { timeout: FAST },
      );
      await blas.locator('[data-ui="work-steps"]').getByRole("button", { name: "Empezar" }).click();
      await ana
        .locator('[data-ui="work-steps"]')
        .getByRole("button", { name: "Pasar a revisión" })
        .waitFor({ timeout: FAST });
      await list(carla).locator(`[data-work="${CODE}-0002"]`).getByText("En curso").waitFor();
    });

    step("comments with somebody mentioned, who is told", async () => {
      const { blas } = pages;
      await part(blas, "Actividad");
      const comments = blas.locator('[data-ui="work-comments"]');
      const box = comments.locator("textarea").last();
      await box.fill("Listo para **ver** @pa");
      await comments.getByText(people.ana.login).first().click();
      await box.press("Control+Enter");
      await comments.locator("strong").getByText("ver").waitFor();
      const told = await until(
        async () =>
          (
            await query("select title from notice where user_id = $1 and kind = 'mention'", [
              people.ana.userId,
            ])
          )[0],
        "the mention",
        FAST,
      );
      assert.equal(told.title, `${CODE}-0002 Excavar`);
      await shot(blas, "paquete");
      assert.ok(await fits(blas));
    });

    step("a comment brings a file, and names another package", async () => {
      const { ana, blas } = pages;
      const comments = blas.locator('[data-ui="work-comments"]');
      const box = comments.locator("textarea").first();
      await comments
        .locator('input[type="file"]')
        .first()
        .setInputFiles({
          name: "plano.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
            "base64",
          ),
        });
      await comments.locator('[data-ui="comment-attached"]').getByText("plano.png").waitFor();
      await box.fill("Va antes @cimien");
      await comments.getByRole("option", { name: /Cimientos/ }).click();
      await shot(blas, "paquete-escribir");
      // The one before may be on its way still.
      await comments.getByRole("button", { name: "Comentar", exact: true }).click();
      const items = comments.locator('[data-ui="comment-items"]');
      const picture = items.locator('img[alt="plano.png"]');
      await picture.waitFor();
      await blas.waitForFunction(
        () => document.querySelector('[data-ui="comment-items"] img')?.naturalWidth > 0,
      );
      await comments.locator(`a[href="/projects?work=${CODE}-0001"]`).first().waitFor();
      // It is one more of the files of the package.
      const [kept] = await query(
        "select f.evidence from work_file f join work_comment_item i on i.file_id = f.id where f.package_id = $1",
        [(await row(`${CODE}-0002`)).id],
      );
      assert.equal(kept.evidence, false);
      await part(ana, "Actividad");
      await ana.locator('[data-ui="comment-items"] img').waitFor();
      await shot(ana, "paquete-actividad");
      assert.ok(await fits(ana));
      await part(ana, "Resumen");
    });

    step("finish it with a comment, and read its history", async () => {
      const { ana, blas } = pages;
      await part(blas, "Resumen");
      await blas
        .locator('[data-ui="work-steps"]')
        .getByRole("button", { name: "Terminar" })
        .click();
      const dialog = blas.getByRole("dialog");
      await dialog.locator("textarea").first().fill("Excavado");
      await dialog.getByRole("button", { name: "Terminar" }).click();
      await until(async () => (await row(`${CODE}-0002`)).closed_at, "closed", FAST);
      await part(ana, "Actividad");
      const activity = ana.locator('[data-ui="work-activity"]');
      await activity.getByRole("button", { name: "Cambios", exact: true }).click();
      const history = ana.locator('[data-ui="work-history"]');
      await history.getByText("Terminado").first().waitFor();
      await shot(ana, "paquete-historial");
    });

    step("who only reads changes nothing, and who is not in it sees nothing", async () => {
      const { carla } = pages;
      await list(carla)
        .locator(`[data-work="${CODE}-0001"]`)
        .getByRole("button", { name: "Cimientos" })
        .click();
      await title(carla).getByText("Cimientos").waitFor();
      assert.equal(await carla.locator('[data-ui="work-steps"] button').count(), 0);
      assert.equal(await field(carla, "Asignado").count(), 0);
      await query("delete from project_member where project_id = $1 and user_id = $2", [
        project,
        people.carla.userId,
      ]);
      await carla.goto(`${base}/projects?work=${CODE}-0001`);
      await carla.getByText("Ese paquete no existe o no puedes verlo.").waitFor();
    });

    step("on a phone nothing goes out of the screen", async () => {
      const { blas } = pages;
      await blas.setViewportSize({ width: 375, height: 740 });
      await blas.goto(`${base}/projects?work=${CODE}-0002`);
      await title(blas).waitFor();
      await blas.waitForTimeout(500);
      assert.ok(await fits(blas), "the package");
      await shot(blas, "paquete-movil");
      await blas.goto(`${base}/projects?project=${CODE}&tab=trabajo`);
      await list(blas).waitFor();
      assert.ok(await fits(blas), "the list");
      await shot(blas, "paquetes-movil");
    });

    test("no page failed", () => assert.deepEqual(errors, []));
  });
