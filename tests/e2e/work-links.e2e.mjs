/**
 * The projects in the calendar and in the chat: their dates, their conversation and the packages
 * that a message names. Against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/work-links.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, openTab } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `K${stamp.slice(-6).toUpperCase()}`;

for (const engine of engines)
  describe(`work links (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    const chat = randomUUID();
    let broken = false;
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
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
      people.root = await member(`links-root-${stamp}`);
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.root.userId,
      ]);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        people.root.userId,
      ]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'direccion', $3, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      await query(
        `insert into work_package (id, project_id, number, type_id, title, status_id, position,
           author_id, created_at, updated_at)
         values ($1, $2, 1, 'task', 'Buscar', 'status-new', 1, $3, 0, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      await query(
        `update work_package set assignee_id = $1, start_date = current_date, end_date = current_date
         where project_id = $2`,
        [people.root.userId, project],
      );
      await query(
        "insert into chat_conversation (id, kind, name, last_at, created_at) values ($1, 'group', $2, 0, 0)",
        [chat, `Taller ${stamp}`],
      );
      await query(
        "insert into chat_member (conversation_id, user_id, role, joined_at) values ($1, $2, 'admin', 0)",
        [chat, people.root.userId],
      );
      const { page } = await signIn(browser, people.root);
      page.on("pageerror", (error) => errors.push(error.message));
      pages.root = page;
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await query("update app_plugin set enabled = false where id = 'proyectos'");
      await query("delete from chat_conversation where id = $1", [chat]);
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    step("what I have to do is in the calendar, and opens its package", async () => {
      const { root } = pages;
      await root.goto(`${base}/calendar`);
      const calendars = ui(root, "work-calendars");
      await calendars.getByRole("checkbox", { name: "Mis tareas" }).waitFor();
      assert.ok(await calendars.getByRole("checkbox", { name: "Mis tareas" }).isChecked());
      const shown = root.locator('[data-event="Buscar"]').first();
      await shown.waitFor();
      await calendars.getByText("Por proyecto").click();
      await calendars.getByRole("checkbox", { name: `Taller ${stamp}` }).check();
      await shot(root, "calendario-proyectos");
      await shown.click();
      const card = ui(root, "work-date");
      await card.getByText("Sus fechas se cambian en el proyecto.").waitFor();
      await shot(root, "calendario-paquete");
      await press(card, "Abrir el paquete");
      await ui(root, "work-title").getByText("Buscar").waitFor();
      await root.goto(`${base}/calendar`);
      await calendars.getByRole("checkbox", { name: "Mis tareas" }).uncheck();
      await calendars.getByRole("checkbox", { name: `Taller ${stamp}` }).uncheck();
      await shown.waitFor({ state: "detached" });
      // With a slow server, two boxes one after another: none of them comes back, not for a moment.
      const mine = calendars.getByRole("checkbox", { name: "Mis tareas" });
      const project = calendars.getByRole("checkbox", { name: `Taller ${stamp}` });
      await root.route("**/_serverFn/**", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.continue().catch(() => null);
      });
      await mine.check();
      await project.check();
      for (let i = 0; i < 25; i++) {
        assert.deepEqual([await mine.isChecked(), await project.isChecked()], [true, true]);
        await root.waitForTimeout(100);
      }
      await root.unroute("**/_serverFn/**");
      await root.reload();
      await mine.waitFor();
      assert.deepEqual([await mine.isChecked(), await project.isChecked()], [true, true]);
      await mine.uncheck();
      await project.uncheck();
    });

    step("a chat is linked, a rule writes there and its reference opens the package", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?project=${CODE}&tab=ajustes`);
      const section = ui(root, "project-chat");
      await section
        .getByRole("combobox", { name: "Conversación" })
        .selectOption({ label: `Taller ${stamp}` });
      await root.getByRole("button", { name: `Abrir el chat Taller ${stamp}` }).waitFor();
      await section.scrollIntoViewIfNeeded();
      await shot(root, "proyecto-chat");
      await openTab(root, "Reglas");
      await press(ui(root, "rules"), "Nueva regla");
      const form = ui(root, "rule-form");
      await form.getByLabel("Nombre").fill("Llega trabajo");
      await form
        .getByRole("combobox", { name: "Cuándo", exact: true })
        .selectOption({ label: "Se crea un paquete" });
      await form
        .getByRole("combobox", { name: "Qué hace", exact: true })
        .selectOption({ label: "Avisar en el chat del proyecto" });
      await press(form, "Guardar");
      await form.waitFor({ state: "detached" });
      await press(ui(root, "rules"), "Encender");
      await ui(root, "rules").getByText("Encendida", { exact: true }).waitFor();
      await openTab(root, "Trabajo");
      await press(root, "Nuevo paquete");
      const made = root.getByRole("dialog");
      await made.getByLabel("Título").fill("Algo reservado de puertas adentro");
      await press(made, "Crear");
      await ui(root, "work-title").waitFor();
      await root.goto(`${base}/chat?conversation=${chat}`);
      const ref = ui(root, "work-ref").filter({ hasText: `${CODE}-0006` });
      await ref.waitFor({ timeout: 30_000 });
      // Its name and the reference, and not what the package says.
      assert.equal(await ref.locator("xpath=..").textContent(), `Llega trabajo: ${CODE}-0006`);
      await shot(root, "chat-regla");
      await ref.click();
      await ui(root, "work-title").getByText("Algo reservado de puertas adentro").waitFor();
    });

    step("on a phone, whole; and no page failed", async () => {
      const { root } = pages;
      await root.setViewportSize({ width: 390, height: 844 });
      const fits = () =>
        root.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          return screen.scrollWidth <= screen.clientWidth;
        });
      await root.goto(`${base}/projects?project=${CODE}&tab=ajustes`);
      await ui(root, "project-chat").scrollIntoViewIfNeeded();
      assert.ok(await fits());
      await shot(root, "proyecto-chat-movil");
      assert.deepEqual(errors, []);
    });
  });
