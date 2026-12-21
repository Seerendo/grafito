/**
 * Scheduled mail in a real browser against the local test stack (project grafito-e2e) with its
 * imap-test, smtp-test and caldav-test servers and the mail-sync workers: written, seen in the
 * calendar, cancelled, moved, sent on time and only once, and told when it cannot go out. Also
 * the calendars of the mail accounts inside the calendar. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/scheduled-mail.e2e.mjs
 *
 * Each run creates a fresh "e2esched" member; the IMAP user is reset first.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const SMTP = (process.env.E2E_SMTP_API ?? "http://127.0.0.1:18025").replace(/\/+$/, "");
const COMPOSE = (
  process.env.E2E_COMPOSE ?? "docker compose -p grafito-e2e -f docker-compose.test.yml"
).split(" ");
const docker = (...args) =>
  execFileSync(COMPOSE[0], [...COMPOSE.slice(1), ...args], {
    encoding: "utf8",
    env: { BACKUP_PASSWORD: "clave-de-prueba-de-copias-e2e", ...process.env },
    stdio: ["ignore", "pipe", "ignore"],
  });
const pad = (value) => String(value).padStart(2, "0");
const keyOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

async function arrived(subject) {
  const answer = await fetch(
    `${SMTP}/api/v1/search?limit=500&query=${encodeURIComponent(`subject:"${subject}"`)}`,
  );
  return (await answer.json()).messages ?? [];
}

for (const engine of engines) {
  describe(`correo programado (${engine})`, () => {
    let browser;
    let ana;
    let page;
    let account;

    const shot = (name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/env-${name}.png` })
        : null;
    const row = async (subject) =>
      (
        await query(`select * from mail_scheduled where user_id = $1 and subject = $2`, [
          ana.userId,
          subject,
        ])
      )[0];
    const write = async (subject, { to = "carlos.mena@prueba.test" } = {}) => {
      await page.goto(`${base}/mail`);
      await page.getByRole("button", { name: "Redactar" }).click();
      const form = page.locator('[data-ui="mail-compose"]');
      await form.getByLabel("Para", { exact: true }).fill(to);
      await form.getByLabel("Asunto").fill(subject);
      return form;
    };
    const schedule = async (subject, when = new Date(Date.now() + 26 * 3_600_000)) => {
      const form = await write(subject);
      await form.getByRole("button", { name: "Programar envío" }).click();
      const dialog = page.locator('[data-ui="mail-schedule"]');
      await dialog.getByLabel("Fecha").fill(keyOf(when));
      await dialog
        .getByLabel("Hora", { exact: true })
        .fill(`${pad(when.getHours())}:${pad(when.getMinutes())}`);
      return { form, dialog };
    };
    const confirm = async (dialog) => {
      await dialog.getByRole("button", { name: "Programar", exact: true }).click();
      await page.getByText(/^Saldrá el/).waitFor();
    };
    const mcp = async (name, args = {}) => {
      const response = await fetch(`${base}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ana.token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const { result } = await response.json();
      return JSON.parse(result.content[0].text);
    };
    /** Copies of a scheduled message, all due at `at`. */
    const copies = async (source, prefix, count, at) => {
      const from = await row(source);
      for (let index = 0; index < count; index++) {
        const input = JSON.parse(from.payload);
        input.subject = `${prefix} ${pad(index)}`;
        await query(
          `insert into mail_scheduled (id, user_id, account_id, subject, recipients, payload, message_id,
             send_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
          [
            randomUUID(),
            ana.userId,
            account,
            input.subject,
            from.recipients,
            JSON.stringify(input),
            `<${randomUUID()}@prueba.test>`,
            at,
            Date.now(),
          ],
        );
      }
    };

    before(async () => {
      await query(`update app_plugin set enabled = true where id = 'correo'`);
      const seed = fileURLToPath(new URL("./mail-seed.mjs", import.meta.url));
      for (const step of ["reset", "basic"])
        execFileSync(process.execPath, [seed, step, "ana@prueba.test", "Correo-Ana-2026"]);
      ana = await member("e2esched-ana");
      ana.token = `gft_${randomBytes(32).toString("base64url")}`;
      await query(
        `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
        [
          randomUUID(),
          ana.userId,
          ana.token.slice(0, 10),
          createHash("sha256").update(ana.token).digest("hex"),
        ],
      );
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      ({ page } = await signIn(browser, ana));
      await page.setViewportSize({ width: 1440, height: 900 });
      page.on("dialog", (dialog) => void dialog.accept());
      await page.goto(`${base}/account?section=mailboxes`);
      const form = page.locator('[data-ui="mail-add"]');
      await form.getByLabel("Dirección de correo").fill("ana@prueba.test");
      await form.getByLabel("Servidor IMAP").fill("imap-test");
      await form.getByLabel("Contraseña o contraseña de aplicación").fill("Correo-Ana-2026");
      await form.getByRole("button", { name: "Conectar" }).click();
      await page.locator('[data-ui="mail-account"]').waitFor();
      account = (await query(`select id from mail_account where user_id = $1`, [ana.userId]))[0].id;
      const smtp = page.locator('[data-ui="mail-smtp"]');
      await smtp.getByLabel("Servidor SMTP (envío)").fill("smtp-test");
      await smtp.getByLabel("Puerto SMTP").selectOption("587");
      await smtp.getByRole("button", { name: "Guardar envío" }).click();
      const web = page.locator('[data-ui="mail-web"]');
      await web.locator("summary").click();
      await web.getByLabel("Dirección CalDAV").fill("https://caldav-test:8443/.well-known/caldav");
      await web.getByRole("button", { name: "Guardar" }).click();
      await until(async () => {
        const [saved] = await query(
          `select smtp_host, caldav_url from mail_account where id = $1`,
          [account],
        );
        return saved.smtp_host === "smtp-test" && saved.caldav_url !== "";
      }, "the account ready");
    });
    after(async () => {
      docker("up", "-d", "--no-build", "--scale", "mail-sync=1", "mail-sync");
      await browser?.close();
    });

    test("nothing to schedule without a recipient, nor in the past", async () => {
      const form = await write(`Sin destino ${stamp}`, { to: "" });
      await form.getByRole("button", { name: "Programar envío" }).click();
      const { dialog } = await (async () => {
        const maybe = page.locator('[data-ui="mail-schedule"]');
        await page.waitForTimeout(500);
        return { dialog: maybe };
      })();
      // Either the browser asks for the recipient or the server refuses it: never scheduled.
      if (await dialog.count()) {
        await dialog.getByRole("button", { name: "Programar", exact: true }).click();
        await page.getByRole("alert").first().waitFor();
      }
      assert.equal(await row(`Sin destino ${stamp}`), undefined);
      const past = await schedule(`Pasado ${stamp}`, new Date(Date.now() - 3_600_000));
      assert.equal(
        await past.dialog.getByRole("button", { name: "Programar", exact: true }).isDisabled(),
        true,
      );
      await past.dialog.getByRole("button", { name: "Cancelar" }).click();
      assert.equal(await row(`Pasado ${stamp}`), undefined);
    });

    test("scheduled, it waits in its list and in the calendar, and nothing goes out", async () => {
      const subject = `Informe ${stamp}`;
      const when = new Date(Date.now() + 26 * 3_600_000);
      const { dialog } = await schedule(subject, when);
      await shot("programar");
      await confirm(dialog);
      const saved = await row(subject);
      assert.equal(saved.state, "waiting");
      assert.equal(new Date(Number(saved.send_at)).getMinutes(), when.getMinutes());
      await page.locator('[data-ui="mail-scheduled-entry"]').click();
      const listed = page.locator(`[data-ui="mail-scheduled"] [data-scheduled="${subject}"]`);
      await listed.getByText("carlos.mena@prueba.test").waitFor();
      await shot("programados");
      await page.goto(`${base}/calendar?view=week&date=${keyOf(when)}`);
      await page.locator(`[data-ui="calendar"] [data-event="${subject}"]`).click();
      const card = page.locator('[data-ui="calendar-scheduled"]');
      await card.getByText("carlos.mena@prueba.test").waitFor();
      await page.waitForTimeout(400);
      await shot("en-calendario");
      assert.equal((await arrived(subject)).length, 0);
    });

    test("moved to another time from the calendar", async () => {
      const subject = `Informe ${stamp}`;
      const later = new Date(Date.now() + 50 * 3_600_000);
      const card = page.locator('[data-ui="calendar-scheduled"]');
      await card.getByRole("button", { name: "Cambiar la hora" }).click();
      const dialog = page.locator('[data-ui="mail-schedule"]');
      await dialog.getByLabel("Fecha").fill(keyOf(later));
      await dialog.getByLabel("Hora", { exact: true }).fill("07:45");
      await dialog.getByRole("button", { name: "Programar", exact: true }).click();
      await page.getByText(/^Saldrá el/).waitFor();
      const at = new Date(Number((await row(subject)).send_at));
      assert.equal(`${keyOf(at)} ${at.getHours()}:${at.getMinutes()}`, `${keyOf(later)} 7:45`);
    });

    test("cancelled before its time, it stays in Drafts and never goes out", async () => {
      const subject = `Informe ${stamp}`;
      await page.goto(`${base}/mail?box=scheduled`);
      const listed = page.locator(`[data-ui="mail-scheduled"] [data-scheduled="${subject}"]`);
      await listed.getByRole("button", { name: "Cancelar envío" }).click();
      await page.getByText("Envío cancelado: quedó en Borradores").waitFor();
      await listed.waitFor({ state: "detached" });
      await until(
        async () =>
          (
            await query(
              `select 1 from mail_message m join mail_message_location l on l.message_id = m.id
                 join mail_folder f on f.id = l.folder_id
               where m.account_id = $1 and m.subject = $2 and f.special_use = 'drafts'`,
              [account, subject],
            )
          ).length === 1,
        "the draft",
        60_000,
      );
      assert.equal((await arrived(subject)).length, 0);
    });

    test("it goes out at its time, not before, and Enviados keeps it", async () => {
      const subject = `Puntual ${stamp}`;
      const when = new Date(Math.ceil((Date.now() + 20_000) / 60_000) * 60_000);
      const { dialog } = await schedule(subject, when);
      await confirm(dialog);
      let seen = [];
      while (Date.now() < when.getTime() - 500) {
        assert.equal((await arrived(subject)).length, 0, "not before");
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      await until(async () => (seen = await arrived(subject)).length > 0, "sent", 60_000);
      const late = Date.now() - when.getTime();
      assert.ok(late < 30_000, `${late} ms late`);
      assert.equal(seen.length, 1);
      await until(async () => (await row(subject)).state === "sent", "marked", 20_000);
      assert.equal((await row(subject)).payload, "", "its text is not kept twice");
      await until(
        async () =>
          (
            await query(
              `select 1 from mail_message m join mail_message_location l on l.message_id = m.id
                 join mail_folder f on f.id = l.folder_id
               where m.account_id = $1 and m.subject = $2 and f.special_use = 'sent'`,
              [account, subject],
            )
          ).length === 1,
        "in Enviados",
        60_000,
      );
      // Still in the calendar, as sent, with nothing left to do.
      await page.goto(`${base}/calendar?view=day&date=${keyOf(when)}`);
      await page.locator(`[data-ui="calendar"] [data-event="${subject}"]`).click();
      const card = page.locator('[data-ui="calendar-scheduled"]');
      await card.locator('[data-state="sent"]').waitFor();
      assert.equal(await card.getByRole("button", { name: "Cancelar envío" }).count(), 0);
    });

    test("three workers, sixty messages at once, half cancelled as they go: each once or never", async () => {
      docker("up", "-d", "--no-build", "--scale", "mail-sync=3", "mail-sync");
      const source = `Plantilla ${stamp}`;
      const { dialog } = await schedule(source);
      await confirm(dialog);
      await query(`update mail_account set mcp_access = true where id = $1`, [account]);
      const prefix = `Tanda ${stamp}`;
      await copies(source, prefix, 60, Date.now() + 8000);
      const { messages } = await mcp("list_scheduled_mail");
      const mine = messages.filter((item) => item.subject.startsWith(prefix));
      assert.equal(mine.length, 60);
      await new Promise((resolve) => setTimeout(resolve, 8000));
      // Cancelled while the workers are taking them.
      const asked = mine.filter((_, index) => index % 2);
      const cancelled = new Set();
      await Promise.all(
        asked.map(async (item) => {
          const answer = await mcp("cancel_scheduled_mail", { id: item.id });
          if (answer.cancelled) cancelled.add(item.subject);
          else assert.match(answer.error, /ya salió|no está programado/);
        }),
      );
      await until(
        async () =>
          (
            await query(
              `select 1 from mail_scheduled where user_id = $1 and subject like $2
               and state in ('waiting', 'sending')`,
              [ana.userId, `${prefix}%`],
            )
          ).length === 0,
        "all settled",
        90_000,
      );
      const got = (await arrived(prefix)).map((item) => item.Subject).sort();
      assert.equal(new Set(got).size, got.length, "none twice");
      const expected = mine
        .map((item) => item.subject)
        .filter((subject) => !cancelled.has(subject))
        .sort();
      assert.deepEqual(got, expected, `${cancelled.size} cancelled`);
    });

    test("a worker cut in the middle: the message is not sent twice and the person is told", async () => {
      const subject = `Cortado ${stamp}`;
      const { dialog } = await schedule(subject);
      await confirm(dialog);
      // As a worker leaves it when its machine goes down while sending.
      await query(
        `update mail_scheduled set state = 'sending', attempts = 1, updated_at = $2 where user_id = $1 and subject = $3`,
        [ana.userId, Date.now() - 6 * 60_000, subject],
      );
      await until(async () => (await row(subject)).state === "failed", "swept", 90_000);
      assert.equal((await arrived(subject)).length, 0);
      await page.goto(`${base}/`);
      const notice = page.locator(`[data-ui="calendar-notices"] [data-notice="${subject}"]`);
      await notice.waitFor({ timeout: 30_000 });
      await shot("fallo");
      await notice.getByText(subject).click();
      const listed = page.locator(`[data-ui="mail-scheduled"] [data-scheduled="${subject}"]`);
      await listed.getByText("No se envió").waitFor();
      await listed.getByRole("button", { name: "Enviar ahora" }).click();
      await until(async () => (await arrived(subject)).length === 1, "sent now", 60_000);
    });

    test("a server that refuses the recipient, or is down, does not lose the message", async () => {
      const subject = `Caído ${stamp}`;
      const { dialog } = await schedule(subject);
      await confirm(dialog);
      await query(`update mail_account set smtp_port = 465 where id = $1`, [account]);
      await query(`update mail_scheduled set send_at = $3 where user_id = $1 and subject = $2`, [
        ana.userId,
        subject,
        Date.now(),
      ]);
      await until(async () => (await row(subject)).attempts >= 1, "tried", 60_000);
      await until(
        async () => ["waiting", "failed"].includes((await row(subject)).state),
        "given back",
        90_000,
      );
      const after = await row(subject);
      assert.ok(after.payload, "its text is kept");
      assert.equal((await arrived(subject)).length, 0);
      await query(`update mail_account set smtp_port = 587 where id = $1`, [account]);
      await page.goto(`${base}/mail?box=scheduled`);
      await page
        .locator(`[data-ui="mail-scheduled"] [data-scheduled="${subject}"]`)
        .getByRole("button", { name: "Enviar ahora" })
        .click();
      await until(async () => (await arrived(subject)).length === 1, "sent at last", 60_000);
    });

    test("agents see scheduled mail only where the owner allows it", async () => {
      await query(`update mail_account set mcp_access = false where id = $1`, [account]);
      const waiting = await row(`Plantilla ${stamp}`);
      assert.deepEqual((await mcp("list_scheduled_mail")).messages, []);
      assert.match(
        (await mcp("cancel_scheduled_mail", { id: waiting.id })).error,
        /no permite el acceso por MCP/,
      );
      assert.equal((await row(`Plantilla ${stamp}`)).state, "waiting");
    });

    test("the calendars of the mail account show only when the person wants them", async () => {
      await page.goto(`${base}/calendar?view=week`);
      const list = page.locator('[data-ui="calendar-list"]');
      const box = list.locator('[data-calendar="Trabajo"]').getByRole("checkbox");
      await box.waitFor();
      assert.equal(await box.isChecked(), false);
      assert.equal(
        await page.locator('[data-ui="calendar"] [data-event="Guardia diaria"]').count(),
        0,
      );
      await box.check();
      await page.waitForTimeout(1500);
      assert.equal(await box.isChecked(), true);
      await page.reload();
      await box.waitFor();
      assert.equal(await box.isChecked(), true);
      await shot("con-correo");
      // The mail's Agenda, with its new look.
      await page.goto(`${base}/mail/calendar?view=week`);
      await page.locator('[data-ui="mail-agenda"] [data-mode="week"]').waitFor();
      await page.waitForTimeout(1500);
      await shot("agenda-semana");
      await page.locator('[data-ui="mail-agenda"]').getByRole("button", { name: "Mes" }).click();
      await page.waitForTimeout(1500);
      await shot("agenda-mes");
    });

    test("without the account, its scheduled mail goes too", async () => {
      await query(`delete from mail_account where id = $1`, [account]);
      assert.equal(await row(`Plantilla ${stamp}`), undefined);
    });
  });
}
