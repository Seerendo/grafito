/**
 * The service desk with a real mailbox: a portal without an account, mails that come and go, and
 * deadlines. Against the local test stack (project grafito-e2e) with its test IMAP and SMTP
 * servers. Not part of `npm test`. It empties the mailbox of ana@prueba.test.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/desk.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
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

const { ImapFlow } = createRequire(import.meta.url)("imapflow");
const SMTP_API = (process.env.E2E_SMTP_API ?? "http://127.0.0.1:18025").replace(/\/+$/, "");
const BOX = ["ana@prueba.test", "Correo-Ana-2026"];
const stamp = Date.now().toString(36);
const CODE = `D${stamp.slice(-6).toUpperCase()}`;
const SLUG = `ayuda-${stamp}`;
const ROSA = `rosa-${stamp}@fuera.test`;

/** The letters somebody got, the latest first, once there are so many. */
async function letters(to, many = 1) {
  let found = [];
  await until(async () => {
    const ask = encodeURIComponent(`to:"${to}"`);
    const list = await (await fetch(`${SMTP_API}/api/v1/search?query=${ask}`)).json();
    found = list.messages ?? [];
    return found.length >= many;
  }, `${many} letters for ${to}`);
  return Promise.all(
    found.map(async ({ ID }) => ({
      ...(await (await fetch(`${SMTP_API}/api/v1/message/${ID}`)).json()),
      headers: await (await fetch(`${SMTP_API}/api/v1/message/${ID}/headers`)).json(),
    })),
  );
}

/** Leave a mail in the mailbox, as its server would after looking at who sends it. */
async function arrives({ from, subject, body, head = [] }) {
  const client = new ImapFlow({
    host: "127.0.0.1",
    port: Number(process.env.MAIL_TEST_PORT || 1993),
    secure: true,
    servername: "imap-test",
    tls: { ca: [readFileSync(new URL("../../.data/imap-test/certs/ca.crt", import.meta.url))] },
    auth: { user: BOX[0], pass: BOX[1] },
    logger: false,
  });
  await client.connect();
  const raw = [
    `Authentication-Results: mx.prueba.test; dmarc=pass header.from=${from.split("@")[1]}`,
    ...head,
    `From: Rosa <${from}>`,
    `To: ${BOX[0]}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@fuera.test>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
  ].join("\r\n");
  await client.append("INBOX", raw, [], new Date());
  await client.logout();
}

for (const engine of engines)
  describe(`service desk (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    let guest;
    let link = "";
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    let broken = false;
    const shot = (where, title) =>
      process.env.E2E_SHOTS
        ? where.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`), fullPage: true })
        : null;
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        try {
          await run();
        } catch (error) {
          await shot(page, "fallo-equipo");
          if (guest) await shot(guest, "fallo-solicitante");
          throw error;
        }
        broken = false;
      });
    const ui = (name, where = page) => where.locator(`[data-ui="${name}"]`);
    const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
    const support = async () => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await openTab(page, "Soporte");
      await ui("desk").waitFor();
    };
    const ticketRows = () =>
      query(
        `select w.id, w.title, t.channel, t.verified from desk_ticket t
         join work_package w on w.id = t.package_id where w.project_id = $1 order by w.number`,
        [project],
      );

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      const seed = fileURLToPath(new URL("mail-seed.mjs", import.meta.url));
      execFileSync(process.execPath, [seed, "reset", ...BOX]);
      await query("update app_plugin set enabled = true where id in ('proyectos', 'correo')");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 0, 0, 0)`,
        [project, org, `Soporte ${stamp}`],
      );
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        CODE,
        project,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type where id in ('incident', 'task')`,
        [project],
      );
      // All the week, all the day: what goes by is what is worked.
      await query(
        `insert into work_calendar (id, scope, project_id, time_zone, week, updated_at)
         values ($1, 'project', $1, 'UTC', $2::jsonb, 0)`,
        [project, JSON.stringify(Array(7).fill([[0, 1440]]))],
      );
      ana = await member(`desk-${stamp}`);
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [ana.userId]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'direccion', $3, 0)`,
        [randomUUID(), project, ana.userId],
      );
      ({ page } = await signIn(browser, ana));
      page.on("pageerror", (error) => errors.push(error.message));
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      await query("delete from mail_account where user_id = $1", [ana.userId]);
      await query('delete from "user" where id = $1', [ana.userId]);
      await query("update app_plugin set enabled = false where id = 'proyectos'");
      await browser?.close();
    });

    step("a queue with a mailbox and a portal, and what it promises", async () => {
      await page.goto(`${base}/account?section=mailboxes`);
      const add = ui("mail-add");
      await add.getByLabel("Dirección de correo").fill(BOX[0]);
      await add.getByLabel("Servidor IMAP").fill("imap-test");
      await add.getByLabel("Contraseña o contraseña de aplicación").fill(BOX[1]);
      await press(add, "Conectar");
      await ui("mail-account").waitFor();
      await query(
        "update mail_account set smtp_host = 'smtp-test', smtp_port = 587 where user_id = $1",
        [ana.userId],
      );
      await support();
      await press(ui("desk-queues"), "Nueva cola");
      const form = ui("queue-form");
      await form.getByLabel("Nombre", { exact: true }).fill("Mesa de ayuda");
      await form.getByLabel("De qué tipo son los paquetes").selectOption({ label: "Incidente" });
      await form.getByLabel("Buzón").selectOption({ label: BOX[0] });
      await form.getByLabel(/^Servidor que comprueba/).fill("mx.prueba.test");
      await form.getByLabel("Con un portal para pedir sin cuenta").check();
      await form.getByLabel(/^Dirección del portal/).fill(SLUG);
      await form.getByLabel(/^Texto de bienvenida/).fill("Cuéntanos qué falla.");
      await shot(page, "mesa-cola");
      await press(form, "Guardar");
      const queue = page.locator('[data-queue="Mesa de ayuda"]');
      await queue.getByText(BOX[0]).waitFor();
      await press(queue, "Plazos");
      const times = ui("sla-form");
      await times.getByLabel("Primera respuesta en").fill("1 h");
      await times.getByLabel("Resuelto en").fill("8 h");
      await shot(page, "mesa-plazos");
      await press(times, "Guardar");
      await times.waitFor({ state: "detached" });
    });

    step("somebody without an account asks, and it counts once they confirm", async () => {
      const context = await browser.newContext({
        viewport: { width: 375, height: 760 },
        locale: "es-ES",
      });
      guest = await context.newPage();
      guest.on("pageerror", (error) => errors.push(error.message));
      await guest.goto(`${base}/desk/${SLUG}`);
      await guest.getByRole("heading", { name: "Mesa de ayuda" }).waitFor();
      await guest.getByLabel("Tu nombre").fill("Rosa");
      await guest.getByLabel("Tu correo").fill(ROSA);
      await guest.getByLabel("Asunto").fill("La impresora no va");
      await guest.getByLabel("Cuéntanos qué necesitas").fill("Desde esta mañana.");
      const wide = await guest.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(wide <= 375, `${wide} px wide`);
      await shot(guest, "mesa-portal");
      await press(guest, "Enviar la solicitud");
      await guest.getByRole("heading", { name: "Mira tu correo" }).waitFor();
      assert.equal((await ticketRows()).length, 0);
      const [mail] = await letters(ROSA);
      const confirm = /https?:\/\/\S+\/desk\/c\/[\w-]+/.exec(mail.Text)[0];
      await guest.goto(confirm);
      await guest.getByText("La impresora no va").waitFor();
      assert.equal((await ticketRows()).length, 0, "opening the link makes nothing");
      await press(guest, "Confirmar");
      await guest.getByText("Todavía no te hemos respondido", { exact: false }).waitFor();
      link = guest.url();
      const [ticket] = await ticketRows();
      assert.deepEqual([ticket.channel, ticket.verified], ["portal", true]);
      // Used, the link opens nothing.
      await guest.goto(confirm);
      await guest.getByText("Esta página no existe o ya no está.").waitFor();
      await guest.goto(`${base}/desk/no-hay-tal`);
      await guest.getByText("Esta página no existe o ya no está.").waitFor();
    });

    step("the team answers: what is public goes out, and what is internal stays", async () => {
      await support();
      await shot(page, "mesa-soporte");
      await ui("desk-tickets").getByText("La impresora no va").click();
      await ui("requester").getByText(ROSA).waitFor();
      const comments = ui("work-comments");
      const write = async (text, forWhom) => {
        await comments.getByLabel(forWhom).check();
        await comments.locator("textarea").last().fill(text);
        await press(comments, "Comentar");
        await comments.getByText(text).waitFor();
      };
      await write("Será el cable, como siempre", /^Interna/);
      await write("Prueba a cambiar el cable", /^Pública/);
      await shot(page, "mesa-ticket");
      const mails = await letters(ROSA, 3);
      const answer = mails.find((one) => one.Text.includes("Prueba a cambiar el cable"));
      assert.match(answer.Subject, new RegExp(`^\\[${CODE}-0001\\] La impresora no va$`));
      assert.equal(answer.headers["Auto-Submitted"]?.[0], "auto-generated");
      assert.ok(mails.every((one) => !one.Text.includes("como siempre")));
      await guest.goto(link);
      await guest.getByText("Prueba a cambiar el cable").waitFor();
      assert.equal(await guest.getByText("como siempre").count(), 0);
      await guest.getByLabel("Escribe una respuesta").fill("Lo pruebo");
      await press(guest, "Responder");
      await guest.getByText("Lo pruebo").waitFor();
      await shot(guest, "mesa-solicitud");
      await comments.getByText("Lo pruebo").waitFor();
    });

    step("a mail that answers goes to its ticket, and another one is a new ticket", async () => {
      const mails = await letters(ROSA, 3);
      const answer = mails.find((one) => one.Text.includes("Prueba a cambiar el cable"));
      await arrives({
        from: ROSA,
        subject: "Re: gracias",
        head: [`In-Reply-To: <${answer.MessageID}>`],
        body: `Con el cable nuevo va\r\n\r\nEl lun, 5 ene 2027, Mesa escribió:\r\n> ${answer.Text.split("\n")[0]}\r\n> Hola`,
      });
      await arrives({ from: `leo-${stamp}@fuera.test`, subject: "Sin red", body: "Nada" });
      await arrives({
        from: `bot-${stamp}@fuera.test`,
        subject: "Fuera de la oficina",
        head: ["Auto-Submitted: auto-replied"],
        body: "Vuelvo el lunes",
      });
      // Its turn is every few minutes: here, now.
      await query("update mail_account set next_sync_at = 0 where user_id = $1", [ana.userId]);
      await until(async () => (await ticketRows()).length === 2, "the second ticket", 180_000);
      const rows = await ticketRows();
      assert.deepEqual(
        [rows[1].title, rows[1].channel, rows[1].verified],
        ["Sin red", "mail", true],
      );
      await until(async () => {
        const said = await query(
          "select body from work_comment where package_id = $1 and requester_id is not null",
          [rows[0].id],
        );
        return said.some((one) => one.body === "Con el cable nuevo va");
      }, "the answer in its ticket");
      const [ack] = await letters(`leo-${stamp}@fuera.test`);
      assert.match(ack.Subject, /Sin red/);
      const [bot] = await query(
        `select count(*)::int as n from desk_mail m join desk_queue q on q.id = m.queue_id
         where q.project_id = $1 and m.outcome = 'ignored'`,
        [project],
      );
      assert.equal(bot.n, 1);
    });

    step("a deadline that passes is seen", async () => {
      const rows = await ticketRows();
      await query("update desk_state set at = at - 1209600000 where package_id = $1", [rows[1].id]);
      await query("update desk_clock set look_at = 0 where package_id = $1", [rows[1].id]);
      await until(
        async () =>
          (
            await query(
              "select 1 from desk_clock where package_id = $1 and breached_at is not null",
              [rows[1].id],
            )
          ).length === 2,
        "both clocks over",
        90_000,
      );
      await support();
      await ui("desk-tickets").getByText("Fuera de plazo").waitFor();
      await page.setViewportSize({ width: 375, height: 760 });
      await shot(page, "mesa-soporte-movil");
      await ui("desk-tickets").getByText("Sin red").click();
      await ui("requester")
        .getByText(/fuera del plazo de 1 ?h/)
        .waitFor();
      await shot(page, "mesa-ticket-movil");
      assert.deepEqual(errors, []);
    });
  });
