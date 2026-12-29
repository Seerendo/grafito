/**
 * The tasks in the chat: named with #, shown as a card, changed from it, and made from a message.
 * Against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/chat-tasks.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `T${stamp.slice(-6).toUpperCase()}`;
const ref = (number) => `${CODE}-${String(number).padStart(4, "0")}`;
const LONG = "Zócalo de la fachada norte con un nombre que no cabe en una sola línea de su ficha";

for (const engine of engines)
  describe(`tasks in the chat (${engine})`, { concurrency: false }, () => {
    let browser;
    const people = {};
    const pages = {};
    const errors = [];
    const [org, project, chat] = [randomUUID(), randomUUID(), randomUUID()];
    const name = `Obra ${stamp}`;
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    const step = (title, run) =>
      test(title, async () => {
        try {
          await run();
        } catch (error) {
          for (const [who, page] of Object.entries(pages)) await shot(page, `fallo-${who}`);
          throw error;
        }
      });
    const ui = (page, id) => page.locator(`[data-ui="${id}"]`);
    const field = (page) => ui(page, "chat-text");
    const cards = (page, number) =>
      page.locator(`[data-ui="work-card"][data-ref="${ref(number)}"]`);
    const menu = (page, item) => page.getByRole("menuitem", { name: item, exact: true }).click();
    const sent = async (page) => {
      await until(async () => (await field(page).inputValue()) === "", "sent");
      await ui(page, "chat-pending").waitFor({ state: "detached" });
    };
    const on = async (page, text, item) => {
      const message = ui(page, "chat-message").filter({ hasText: text }).first();
      await message.hover();
      await message.getByRole("button", { name: "Opciones del mensaje" }).click();
      await menu(page, item);
    };
    const row = async (number) =>
      (
        await query("select * from work_package where project_id = $1 and number = $2", [
          project,
          number,
        ])
      )[0];

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 3, 0, 0)`,
        [project, org, name],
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
      await query(
        "insert into chat_conversation (id, kind, name, last_at, created_at) values ($1, 'group', $2, $3, $3)",
        [chat, name, Date.now()],
      );
      await query(
        "insert into project_chat (project_id, conversation_id, linked_at) values ($1, $2, 0)",
        [project, chat],
      );
      for (const [key, role] of [
        ["ana", "direccion"],
        ["luis", "integrante"],
        ["eva", null],
      ]) {
        const who = await member(`tasks-${key}-${stamp}`);
        people[key] = who;
        await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
          org,
          who.userId,
        ]);
        await query(
          "insert into chat_member (conversation_id, user_id, role, joined_at) values ($1, $2, 'member', 0)",
          [chat, who.userId],
        );
        if (role)
          await query(
            `insert into project_member (id, project_id, role_id, user_id, added_at)
             values ($1, $2, $3, $4, 0)`,
            [randomUUID(), project, role, who.userId],
          );
      }
      for (const [number, title, late] of [
        [1, "Revisar el plano", true],
        [2, LONG, false],
        [3, "Pedir el material", false],
      ])
        await query(
          `insert into work_package (id, project_id, number, type_id, title, status_id, position,
             author_id, deadline, created_at, updated_at)
           values ($1, $2, $3::bigint, 'task', $4, 'status-new', $3::bigint, $5, $6, 0, 0)`,
          [randomUUID(), project, number, title, people.ana.userId, late ? "2026-01-10" : null],
        );
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 5500));
      for (const key of Object.keys(people)) {
        const { page } = await signIn(browser, people[key]);
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(`${key}: ${error.message}`));
        pages[key] = page;
        const listening = page.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
        await page.reload();
        await listening;
        await openPlace(page, "Chat");
        await ui(page, "chat-entry").filter({ hasText: name }).click();
        await field(page).waitFor();
      }
    });
    after(async () => {
      await query("delete from chat_conversation where id = $1", [chat]);
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
    });

    step("a # offers the tasks, and the one chosen is named", async () => {
      const { ana, eva } = pages;
      const list = ui(ana, "chat-tasks");
      await field(ana).pressSequentially("Mirad #plano");
      await list.getByRole("option").filter({ hasText: "Revisar el plano" }).waitFor();
      await until(async () => (await list.getByRole("option").count()) === 1, "only that one");
      await ana.keyboard.press("Enter");
      assert.equal(await field(ana).inputValue(), `Mirad ${ref(1)} `);
      // By its number, and with the button.
      await ana.getByRole("button", { name: "Nombrar una tarea (#)" }).click();
      await until(async () => (await list.getByRole("option").count()) === 3, "all of them");
      await shot(ana, "chat-tareas-lista");
      await field(ana).pressSequentially("2");
      await until(async () => (await list.getByRole("option").count()) === 1, "the second");
      await ana.keyboard.press("Tab");
      assert.equal(await field(ana).inputValue(), `Mirad ${ref(1)} ${ref(2)} `);
      // Closed with Escape it is only a #.
      await field(ana).pressSequentially("y #");
      await list.waitFor();
      await ana.keyboard.press("Escape");
      await list.waitFor({ state: "detached" });
      await ana.keyboard.press("Backspace");
      await ana.keyboard.press("Enter");
      await sent(ana);
      // Who has no project is offered nothing.
      await field(eva).pressSequentially("#plano");
      await eva.waitForTimeout(600);
      assert.equal(await ui(eva, "chat-tasks").count(), 0);
      assert.equal(await eva.getByRole("button", { name: "Nombrar una tarea (#)" }).count(), 0);
      await field(eva).fill("");
    });

    step("each one sees the card of what they reach, and nobody else", async () => {
      const { ana, luis, eva } = pages;
      for (const page of [ana, luis]) {
        await cards(page, 1).getByText("Venció el").waitFor();
        await cards(page, 2).getByText(LONG).waitFor();
      }
      await ui(eva, "chat-message")
        .filter({ hasText: ref(1) })
        .waitFor();
      await eva.waitForTimeout(500);
      assert.equal(await ui(eva, "work-card").count(), 0);
      // The last thing said stays in view, with its cards.
      const seen = await ana.evaluate(() => {
        const box = document.querySelector('[data-ui="chat-messages"]');
        return box.scrollHeight - box.scrollTop - box.clientHeight;
      });
      assert.ok(seen < 5, `${seen}px below`);
      await shot(ana, "chat-tareas-fichas");
    });

    step("its state and who has it are changed from the card, and the others see it", async () => {
      const { ana, luis } = pages;
      await cards(luis, 1)
        .getByRole("button", { name: /^Estado: / })
        .click();
      const options = luis.getByRole("option");
      await until(async () => (await options.count()) > 1, "the states");
      await shot(luis, "chat-tareas-estado");
      await options.filter({ hasText: "En curso" }).first().click();
      await cards(ana, 1).getByText("En curso").waitFor();
      assert.equal((await row(1)).status_id === "status-new", false);
      await cards(luis, 1)
        .getByRole("button", { name: `Acciones de ${ref(1)}` })
        .click();
      await menu(luis, "Asignármela");
      await until(async () => (await row(1)).assignee_id === people.luis.userId, "it is of Luis");
      await cards(ana, 1).getByText(`tasks-luis-${stamp}`).waitFor();
      // Now it is already theirs.
      await luis.waitForTimeout(800);
      await cards(luis, 1)
        .getByRole("button", { name: `Acciones de ${ref(1)}` })
        .click();
      assert.equal(await luis.getByRole("menuitem", { name: "Asignármela" }).count(), 0);
      await menu(luis, "Comentar en la tarea");
      const form = ui(luis, "chat-to-work");
      await form.getByLabel("Comentario").fill("Lo miro hoy");
      await form.getByRole("button", { name: "Comentar" }).click();
      await form.waitFor({ state: "detached" });
      const said = await query("select body from work_comment where package_id = $1", [
        (await row(1)).id,
      ]);
      assert.deepEqual(
        said.map((one) => one.body),
        ["Lo miro hoy"],
      );
    });

    step("a message becomes a task, and is answered with it", async () => {
      const { ana, luis } = pages;
      await field(luis).fill("Falta la firma del acta\nLa pide la oficina");
      await luis.keyboard.press("Enter");
      await sent(luis);
      await on(ana, "Falta la firma del acta", "Crear una tarea");
      const first = ui(ana, "chat-new-task");
      await first.getByText("Este texto sale del chat").waitFor();
      await until(
        async () =>
          /el de este chat/.test(
            await first.locator("select, [role=combobox]").first().innerText(),
          ),
        "the project of the chat",
      );
      await shot(ana, "chat-tareas-nueva");
      await first.getByRole("button", { name: "Continuar" }).click();
      const form = ui(ana, "work-new");
      await until(
        async () => (await form.getByLabel("Título").inputValue()) === "Falta la firma del acta",
        "its title",
      );
      await ana.getByRole("button", { name: "Crear", exact: true }).click();
      await cards(luis, 4).getByText("Falta la firma del acta").waitFor();
      const made = await row(4);
      assert.match(made.description, /La pide la oficina\n\nDe un mensaje de /);
      const answer = ui(luis, "chat-message").filter({ hasText: `Tarea creada: ${ref(4)}` });
      await answer.locator('[data-ui="chat-quote"]').waitFor();
    });

    step("a message is added to a task there is", async () => {
      const { ana } = pages;
      await on(ana, "La pide la oficina", "Añadir a una tarea…");
      const form = ui(ana, "chat-to-work");
      await form.getByPlaceholder("Buscar por título o referencia").fill("material");
      await form.getByRole("button", { name: /Pedir el material/ }).click();
      assert.match(await form.getByLabel("Comentario").inputValue(), /en el chat:\nFalta la firma/);
      await form.getByRole("button", { name: "Comentar" }).click();
      await form.waitFor({ state: "detached" });
      const rows = await query("select body from work_comment where package_id = $1", [
        (await row(3)).id,
      ]);
      assert.match(rows[0].body, /La pide la oficina$/);
    });

    step("from its page a task is taken to a chat, written and not sent", async () => {
      const { ana, luis } = pages;
      await field(ana).fill("Ojo con");
      await cards(ana, 1).getByText("Revisar el plano").first().click();
      const page = ui(ana, "work-title");
      await page.getByText("Revisar el plano").waitFor();
      await ana.getByRole("button", { name: "Más acciones" }).first().click();
      await menu(ana, "Llevar a un chat");
      await ui(ana, "to-chat").getByRole("button", { name }).click();
      await until(async () => (await field(ana).inputValue()) === `Ojo con ${ref(1)} `, "written");
      assert.equal(await ui(luis, "chat-message").filter({ hasText: "Ojo con" }).count(), 0);
      await field(ana).fill("");
    });

    step("on a phone the card fits, and its buttons are for a finger", async () => {
      // The same browser: the conversation is encrypted, and another one has not its key.
      const phone = pages.luis;
      const device = await phone.context().newCDPSession(phone);
      await device.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await phone.setViewportSize({ width: 382, height: 700 });
      await phone.reload();
      // The conversation that was open comes back.
      await field(phone).waitFor();
      const card = cards(phone, 2).first();
      await card.scrollIntoViewIfNeeded();
      await shot(phone, "chat-tareas-movil");
      const who = cards(phone, 1).first().getByTitle(`tasks-luis-${stamp}`).first();
      assert.ok((await who.boundingBox()).width >= 24, "who has it is still seen");
      const box = await card.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 382, JSON.stringify(box));
      for (const one of await card.getByRole("button", { name: /Estado|Acciones/ }).all())
        assert.ok((await one.boundingBox()).height >= 44);
      assert.equal(
        await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        false,
      );
    });

    step("no page failed", () => assert.deepEqual(errors, []));
  });
